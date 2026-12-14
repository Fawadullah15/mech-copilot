import OpenAI from 'openai';
import { env } from '../../config/env.ts';
import { engineeringTools, getToolMetadata } from '../../tools/engineeringTools.ts';
import {
  executeGuardedTool,
  finishAgentExecution,
  startAgentExecution,
  type ToolExecutionContext,
} from '../toolExecutionService.js';
import { projectContextService } from '../projectContextService.js';
import { verifyCopilotProse, buildRequirementsSummary } from '../copilotProseVerifier.js';
import { ChatMessage } from '../../types/api.ts';
import {
  LLMProviderError,
  LLMProviderResult,
  ProposedEngineeringChange,
  ProviderStatusInfo,
  ToolExecutionLogEntry,
} from './types.ts';
import { withTransientRetry } from './retry.ts';

/**
 * Classify an OpenAI SDK/transport error into the shared provider error
 * taxonomy. Transient: 429, 5xx, timeouts, network failures. Never
 * transient: 400/401/403/404 and quota exhaustion.
 */
export function classifyOpenAIError(err: any): LLMProviderError {
  if (err instanceof LLMProviderError) return err;
  const status = Number(err?.status ?? err?.statusCode ?? err?.response?.status);
  const code = String(err?.code || err?.cause?.code || '');
  const message = String(err?.message || err || '');
  const lower = message.toLowerCase();

  if (status === 401 || status === 403 || lower.includes('invalid api key') || lower.includes('incorrect api key')) {
    return new LLMProviderError('AUTH_ERROR', 'OpenAI API authentication failed. Verify server credentials.', 'openai', 401, false);
  }
  if (lower.includes('insufficient_quota') || lower.includes('quota')) {
    return new LLMProviderError('AI_QUOTA_EXCEEDED', 'OpenAI API quota exceeded.', 'openai', 429, false);
  }
  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return new LLMProviderError('RATE_LIMIT', 'OpenAI API rate limit reached. Retry shortly.', 'openai', 429, true);
  }
  if (status === 404 || (lower.includes('model') && (lower.includes('not found') || lower.includes('does not exist')))) {
    return new LLMProviderError('INVALID_MODEL', `Configured OpenAI model '${env.OPENAI_MODEL}' is unavailable or invalid.`, 'openai', 400, false);
  }
  if (
    code === 'ETIMEDOUT' ||
    err?.name === 'APIConnectionTimeoutError' ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted')
  ) {
    return new LLMProviderError('TIMEOUT', 'OpenAI API request timed out.', 'openai', 504, true);
  }
  if (
    ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code) ||
    err?.name === 'APIConnectionError' ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return new LLMProviderError('NETWORK_ERROR', 'Network error contacting OpenAI API.', 'openai', 503, true);
  }
  if (status >= 500 && status <= 599) {
    return new LLMProviderError('NETWORK_ERROR', 'OpenAI service returned a transient server error.', 'openai', status, true);
  }
  if (status === 400) {
    return new LLMProviderError('MALFORMED_RESPONSE', 'OpenAI rejected the request as invalid.', 'openai', 400, false);
  }
  return new LLMProviderError('UNKNOWN_ERROR', 'OpenAI provider invocation failed.', 'openai', 502, false);
}

const SYSTEM_PROMPT = `You are a Mechanical Engineering Design Copilot.

Your job is to help users reason about mechanical shaft design.
Use the available engineering tools whenever the user asks for a calculation that those tools can perform.
Do not invent engineering calculations when a deterministic tool exists.
Do not fabricate numerical results.
Do not claim that a calculation was performed unless a tool actually returned the result.
Before calling a tool, identify the required parameters and units.
If required information is missing, ask the user for it.
After receiving a tool result, explain the result clearly.
Keep engineering calculations separate from conversational reasoning.
Do not silently assume important engineering parameters.
When a tool returns awaitingApproval=true, summarize the proposed change accurately without claiming it was already applied.
Use the full set of registered deterministic domain tools for bearings, shaft-hub connections, gears, ISO 286 tolerances, GD&T, fatigue, vibration, CAD geometry, DFM, CNC machines/tools, pricing completeness, process plans, CAM inspections, components/revisions, and persistent memory. Report INPUT_INCOMPLETE or INSUFFICIENT_DATA transparently whenever files, modal inputs, or configured pricing rates are absent.`;

export async function verifyOpenAIConnection(): Promise<ProviderStatusInfo> {
  if (!env.OPENAI_API_KEY || env.OPENAI_API_KEY.trim() === '') {
    return {
      provider: 'openai',
      status: 'unconfigured',
      displayStatus: 'OpenAI Unconfigured (Offline Mode)',
      model: env.OPENAI_MODEL,
      verified: false,
      details: 'OPENAI_API_KEY is not configured in server environment.',
      error: 'OPENAI_API_KEY is not configured in server environment.',
      lastChecked: new Date().toISOString()
    };
  }

  try {
    const res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}` },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      return {
        provider: 'openai',
        status: 'connected',
        displayStatus: 'OpenAI Connected',
        model: env.OPENAI_MODEL,
        verified: true,
        details: `Verified connectivity to OpenAI API (${env.OPENAI_MODEL}).`,
        lastChecked: new Date().toISOString()
      };
    }
    const reason = `OpenAI health check failed (HTTP ${res.status}).`;
    return {
      provider: 'openai',
      status: 'failed',
      displayStatus: 'OpenAI Connection Failed',
      model: env.OPENAI_MODEL,
      verified: false,
      details: reason,
      error: reason,
      lastChecked: new Date().toISOString()
    };
  } catch (err: any) {
    const reason = err?.message || 'Network timeout contacting OpenAI API.';
    return {
      provider: 'openai',
      status: 'failed',
      displayStatus: 'OpenAI Connection Failed',
      model: env.OPENAI_MODEL,
      verified: false,
      details: reason,
      error: reason,
      lastChecked: new Date().toISOString()
    };
  }
}

export async function processOpenAIChat(
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): Promise<LLMProviderResult> {
  if (!env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not configured in server environment.');
  }

  // SDK-internal retries disabled: withTransientRetry owns the bounded
  // retry policy so attempt counts stay observable and total latency bounded.
  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });
  const model = env.OPENAI_MODEL;
  const projectId = execCtx?.projectId || projectParams?.projectId || projectParams?.id;
  const agentExecutionId = startAgentExecution({
    conversationId: execCtx?.conversationId,
    projectId,
    userId: execCtx?.userId,
    operationName: 'openai:chat',
  });

  const controlledCtx = projectContextService.buildControlledProjectContext({
    projectId,
    conversationId: execCtx?.conversationId,
    userId: execCtx?.userId,
    workspaceIds: execCtx?.workspaceIds,
  });
  const formattedProjectContext = projectContextService.formatContextForPrompt(controlledCtx);

  const conversation: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: 'system', content: `${SYSTEM_PROMPT}\n\n${formattedProjectContext}` },
    ...messages.map((m) => ({ role: m.role, content: m.content }) as OpenAI.Chat.ChatCompletionMessageParam)
  ];

  const toolsUsed: string[] = [];
  const toolExecutionLogs: ToolExecutionLogEntry[] = [];
  const executedToolOutputs: any[] = [];
  const executedToolInputs: any[] = [];
  const actions: any[] = [];
  let latestAction: any = undefined;
  let engineeringResult: any = undefined;
  let pendingProposal: ProposedEngineeringChange | undefined = undefined;
  let blockedError: string | undefined = undefined;
  let finalText = '';

  const MAX_TURNS = 8;
  let providerAttempts = 0;
  let providerCalls = 0;
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      providerCalls += 1;
      const { value: response } = await withTransientRetry(
        async () => {
          providerAttempts += 1;
          try {
            return await openai.chat.completions.create({
              model,
              messages: conversation,
              tools: engineeringTools,
              tool_choice: 'auto',
            });
          } catch (err: any) {
            throw classifyOpenAIError(err);
          }
        },
        {
          attempts: 3,
          onRetry: ({ attempt, delayMs, error }) => {
            console.warn(
              `[OpenAI Provider] Transient failure (${(error as LLMProviderError)?.code || 'unknown'}), retry ${attempt}/3 in ${delayMs}ms...`
            );
          },
        }
      );

      const responseMessage = response.choices[0].message;

      if (!responseMessage.tool_calls || responseMessage.tool_calls.length === 0) {
        finalText = responseMessage.content || '';
        break;
      }

      conversation.push(responseMessage);

      for (const rawToolCall of responseMessage.tool_calls) {
        if (rawToolCall.type !== 'function') continue;
        const toolCall = rawToolCall as any;
        const toolName = toolCall.function.name;
        const meta = getToolMetadata(toolName);
        if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName);

        const startMs = Date.now();
        const outcome = executeGuardedTool(toolName, toolCall.function.arguments, {
          provider: 'openai',
          projectId,
          conversationId: execCtx?.conversationId,
          userId: execCtx?.userId,
          userRole: execCtx?.userRole,
          workspaceId: execCtx?.workspaceId,
          workspaceIds: execCtx?.workspaceIds,
          agentExecutionId,
          parameters: projectParams,
        });
        const durationMs = Math.max(1, Date.now() - startMs);

        toolExecutionLogs.push({
          tool: toolName,
          category: meta.category,
          permission: meta.permission,
          status: outcome.awaitingApproval
            ? 'awaiting_approval'
            : outcome.blocked
            ? 'rejected'
            : outcome.executed
            ? 'executed'
            : 'failed',
          approvalRequestId: outcome.approvalRequestId,
          timestamp: new Date().toISOString(),
          durationMs,
        });

        if (outcome.awaitingApproval && outcome.proposedChange) {
          pendingProposal = outcome.proposedChange;
        } else if (outcome.blocked && outcome.error) {
          blockedError = outcome.error;
        }

        if (outcome.parsedResult?.action) {
          actions.push(outcome.parsedResult.action);
          latestAction = outcome.parsedResult.action;
        }

        if (outcome.parsedResult) {
          executedToolOutputs.push(outcome.parsedResult);
          try {
            executedToolInputs.push(JSON.parse(toolCall.function.arguments || '{}'));
          } catch {}
        }

        if (outcome.executed && !outcome.parsedResult?.error) {
          try {
            const parsedArgs = JSON.parse(toolCall.function.arguments || '{}');
            if (
              !engineeringResult ||
              toolName === 'run_complete_shaft_analysis' ||
              toolName === 'calculate_required_diameter' ||
              toolName === 'calculate_required_shaft_diameter' ||
              toolName === 'run_full_shaft_analysis'
            ) {
              engineeringResult = {
                tool: toolName,
                inputs: parsedArgs,
                outputs: outcome.parsedResult,
                action: outcome.parsedResult?.action,
              };
            }
          } catch {
            // Ignore malformed args logging
          }
        }

        conversation.push({
          tool_call_id: toolCall.id,
          role: 'tool',
          content: outcome.rawResult,
        });
      }

      if (pendingProposal || blockedError) {
        break;
      }
    }

    if (pendingProposal) {
      finishAgentExecution(agentExecutionId, 'awaiting_approval', `Awaiting user approval for ${pendingProposal.toolName}`);
      return {
        message: {
          role: 'assistant',
          content: `### ⚠️ Human Approval Required: ${pendingProposal.title}\n\n${pendingProposal.description}\n\nApproval Request ID: \`${pendingProposal.approvalRequestId}\`\n\nClick **Approve & Apply** to authorize and execute this change on the backend, or **Reject** to cancel.`,
        },
        toolsUsed,
        toolExecutionLogs,
        operationState: 'Waiting for Approval',
        proposedChange: pendingProposal,
        action: pendingProposal,
        actions: actions.length > 0 ? actions : undefined,
        engineeringResult,
        provider: 'openai',
        providerStatus: 'Waiting for Approval',
        model,
        providerMetadata: { servedBy: 'openai', attempts: providerAttempts, retries: Math.max(0, providerAttempts - providerCalls) },
      };
    }

    if (blockedError) {
      finishAgentExecution(agentExecutionId, 'rejected', blockedError);
      return {
        message: {
          role: 'assistant',
          content: `### 🔒 Permission Denied\n\n${blockedError}`,
        },
        toolsUsed,
        toolExecutionLogs,
        operationState: 'Failed',
        engineeringResult,
        provider: 'openai',
        providerStatus: 'Permission Denied',
        model,
        providerMetadata: { servedBy: 'openai', attempts: providerAttempts, retries: Math.max(0, providerAttempts - providerCalls) },
      };
    }

    const proseVerification = verifyCopilotProse({
      text: finalText || '',
      toolOutputs: executedToolOutputs,
      toolInputs: executedToolInputs,
      userMessage: [...messages].reverse().find((m: any) => m.role === 'user')?.content,
      projectParameters: projectParams,
    });
    if (proseVerification.replacementText) {
      finalText = proseVerification.replacementText;
    } else if (proseVerification.appendedNote) {
      finalText = `${finalText || ''}${proseVerification.appendedNote}`;
    }
    const requirements = buildRequirementsSummary({
      projectParameters: projectParams,
      toolInputs: executedToolInputs,
      toolOutputs: executedToolOutputs,
    });

    finishAgentExecution(agentExecutionId, 'completed', `OpenAI completed with ${toolsUsed.length} tool call(s)`);
    return {
      message: {
        role: 'assistant',
        content: finalText || '',
      },
      toolsUsed,
      toolExecutionLogs: toolExecutionLogs.length > 0 ? toolExecutionLogs : undefined,
      operationState: 'Completed',
      engineeringResult,
      action: latestAction,
      actions: actions.length > 0 ? actions : undefined,
      requirements,
      verificationSummary: proseVerification,
      provider: 'openai',
      providerStatus:
        proseVerification.status === 'RESULT_UNVERIFIED'
          ? 'Result Unverified — deterministic summary shown'
          : toolsUsed.length > 0
            ? 'Engineering Calculation Completed'
            : 'OpenAI Connected',
      model,
      providerMetadata: { servedBy: 'openai', attempts: providerAttempts, retries: Math.max(0, providerAttempts - providerCalls) },
    };
  } catch (err: any) {
    finishAgentExecution(agentExecutionId, 'failed', err?.message || String(err));
    throw err;
  }
}
