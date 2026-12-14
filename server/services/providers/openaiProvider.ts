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
  LLMProviderResult,
  ProposedEngineeringChange,
  ProviderStatusInfo,
  ToolExecutionLogEntry,
} from './types.ts';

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

  const openai = new OpenAI({ apiKey: env.OPENAI_API_KEY });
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
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const response = await openai.chat.completions.create({
        model,
        messages: conversation,
        tools: engineeringTools,
        tool_choice: 'auto',
      });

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
    };
  } catch (err: any) {
    finishAgentExecution(agentExecutionId, 'failed', err?.message || String(err));
    throw err;
  }
}
