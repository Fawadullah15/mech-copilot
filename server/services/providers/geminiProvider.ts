import { GoogleGenAI } from '@google/genai';
import { env } from '../../config/env.ts';
import { geminiFunctionDeclarations, getToolMetadata } from '../../tools/engineeringTools.ts';
import {
  executeGuardedTool,
  finishAgentExecution,
  startAgentExecution,
  type ToolExecutionContext,
} from '../toolExecutionService.js';
import { projectContextService } from '../projectContextService.js';
import { verifyCopilotProse, buildRequirementsSummary } from '../copilotProseVerifier.js';
import { withTransientRetry } from './retry.ts';
import { ChatMessage } from '../../types/api.ts';
import {
  LLMProviderError,
  type LLMProvider,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderToolCall,
  type ProviderToolResult,
  type LLMProviderResult,
  type ProposedEngineeringChange,
  type ProviderStatusInfo,
  type ToolExecutionLogEntry,
} from './types.ts';

const SYSTEM_PROMPT = `You are a Mechanical Engineering Design Copilot specializing in solid circular shaft design and power transmission mechanics.

CORE BEHAVIORAL REQUIREMENTS:
1. Always call the available engineering tools whenever the user requests a calculation, shaft sizing, complete analysis, material properties, design comparison, project creation, parameter updates, version snapshots, or report generation.
2. NEVER invent, fabricate, or approximate numerical engineering results or material properties. All authoritative engineering numbers MUST come from the deterministic calculation engine via tool calls.
3. NEVER claim a design passes or meets safety requirements without a deterministic tool result confirming Factor of Safety >= target.
4. When bending loads (radial force or bending moment) and span are present, ALWAYS evaluate combined stresses. Never use a torsion-only diameter to certify combined loading.
5. Identify explicit governing assumptions: simply supported span with central radial point load (M_max = FL/4) and uniform circular cross-section.
6. Clearly distinguish between the minimum required diameter (d_min) and the currently selected/active shaft diameter.
7. Explain analytical results using governing solid mechanics formulations (torsional shear tau = 16T/pi*d^3, bending sigma_b = 32M/pi*d^3, Von Mises sigma_vm = sqrt(sigma_b^2 + 3*tau^2), Tresca sigma_tr = sqrt(sigma_b^2 + 4*tau^2), deflection delta = FL^3/48EI) with substituted numerical values.
8. If critical parameters for a new design are missing, ask a concise clarifying question rather than guessing.
9. When the user asks to start, create, or initialize a project or design a new shaft, call create_project with the extracted parameters.
10. When the user asks to update, modify, or change design parameters (e.g. increase torque, change diameter, change material), call update_project_parameters and recalculate.
11. When the user asks to save a design version or create a milestone/checkpoint, call save_design_version.
12. When the user asks to generate the engineering calculation report, call generate_engineering_report or generate_complete_engineering_and_manufacturing_report.
13. You now operate the complete Quantum MechAI Engineering OS across CAD geometry (analyze_cad_geometry, recognize_cad_features), DFM (inspect_manufacturability), CNC machines & cutting tools (list_cnc_machines, check_machine_compatibility, list_cutting_tools), regional pricing & costing (check_pricing_completeness, estimate_manufacturing_cost), manufacturing strategies (compare_manufacturing_strategies, generate_manufacturing_process_plan), bearings (calculate_bearing_life_and_loads), shaft-hub keys (calculate_shaft_hub_connection), gears (calculate_gear_geometry), ISO 286 fits (calculate_tolerances_and_fits), GD&T (check_gdt_and_drawing), fatigue (calculate_fatigue_and_stress_concentration), vibration/critical speed (calculate_vibration_critical_speed), stability (run_machining_stability), project components & revisions (create_project_component, create_component_revision, compare_component_revisions), and persistent project memory (record_project_requirement, mark_dependent_artifacts_stale).
14. Distinguish strictly between [USER_PROVIDED], [UPLOADED_DOCUMENT], [DATABASE_RECORD], [CALCULATED_RESULT], [ENGINEER_APPROVED], [MODEL_EXPLANATION], and [UNVERIFIED_ASSUMPTION]. If a tool returns INPUT_INCOMPLETE or INSUFFICIENT_DATA, report the exact missing inputs rather than fabricating numbers.`;

// In-memory verification cache to avoid redundant API calls
let cachedStatus: ProviderStatusInfo | null = null;
let lastCheckTime = 0;
const CACHE_TTL_MS = 60000; // 1 minute

export async function verifyGeminiConnection(forceCheck = false): Promise<ProviderStatusInfo> {
  const now = Date.now();
  if (!forceCheck && cachedStatus && (now - lastCheckTime) < CACHE_TTL_MS) {
    return cachedStatus;
  }

  if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.trim() === '') {
    cachedStatus = {
      provider: 'gemini',
      status: 'unconfigured',
      displayStatus: 'Gemini Unconfigured (Offline Mode)',
      model: env.GEMINI_MODEL,
      verified: false,
      details: 'GEMINI_API_KEY is not configured in server environment.',
      error: 'GEMINI_API_KEY is not configured in server environment.',
      lastChecked: new Date().toISOString()
    };
    lastCheckTime = now;
    return cachedStatus;
  }

  try {
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    // Minimal verification call using configured model
    const testRes = await ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents: 'Ping: reply with "READY" if operational.',
      config: {
        maxOutputTokens: 10,
        temperature: 0.1
      }
    });

    if (testRes && testRes.text) {
      cachedStatus = {
        provider: 'gemini',
        status: 'connected',
        displayStatus: 'Gemini Connected',
        model: env.GEMINI_MODEL,
        verified: true,
        details: `Successfully connected to Gemini API (${env.GEMINI_MODEL}).`,
        lastChecked: new Date().toISOString()
      };
      lastCheckTime = now;
      return cachedStatus;
    }

    throw new Error('Received empty response from Gemini API.');
  } catch (err: any) {
    const rawMsg = err.message || String(err);
    let sanitizedDetails = 'Gemini API connection error.';

    if (rawMsg.includes('400') || rawMsg.includes('403') || rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('API key not valid')) {
      sanitizedDetails = 'Invalid or unauthorized Gemini API key.';
    } else if (rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      sanitizedDetails = 'Gemini API quota exceeded or rate limit reached.';
    } else if (rawMsg.includes('503') || rawMsg.includes('UNAVAILABLE') || rawMsg.includes('high demand')) {
      sanitizedDetails = 'Gemini model temporarily experiencing high demand.';
    } else if (rawMsg.includes('ECONNREFUSED') || rawMsg.includes('ETIMEDOUT') || rawMsg.includes('fetch failed')) {
      sanitizedDetails = 'Network timeout contacting Google Gemini API endpoints.';
    }

    console.warn(`[Gemini Provider] Health check warning: ${sanitizedDetails}`);

    cachedStatus = {
      provider: 'gemini',
      status: 'failed',
      displayStatus: 'Gemini Connection Failed',
      model: env.GEMINI_MODEL,
      verified: false,
      details: sanitizedDetails,
      error: sanitizedDetails,
      lastChecked: new Date().toISOString()
    };
    lastCheckTime = now;
    return cachedStatus;
  }
}

export async function processGeminiChat(
  messages: ChatMessage[],
  projectParams?: any,
  execCtx?: Partial<ToolExecutionContext>
): Promise<LLMProviderResult> {
  if (!env.GEMINI_API_KEY || env.GEMINI_API_KEY.trim() === '') {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }

  const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  const model = env.GEMINI_MODEL;

  // Build controlled, bounded, provenance-tagged project context
  const projectId = execCtx?.projectId || projectParams?.id || projectParams?.projectId;
  const controlledCtx = projectContextService.buildControlledProjectContext({
    projectId,
    conversationId: execCtx?.conversationId,
    userId: execCtx?.userId,
    workspaceIds: execCtx?.workspaceIds,
  });
  const contextPreamble = `\n${projectContextService.formatContextForPrompt(controlledCtx)}\n`;

  // Convert ChatMessage[] to Gemini contents schema
  const contents: Array<{
    role: 'user' | 'model';
    parts: Array<any>;
  }> = [];

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const role = m.role === 'assistant' ? 'model' : 'user';
    let text = m.content;
    
    // Attach project context to the latest user message
    if (i === messages.length - 1 && role === 'user' && contextPreamble) {
      text = `${text}\n${contextPreamble}`;
    }

    contents.push({
      role,
      parts: [{ text }]
    });
  }

  const tools: any = [
    {
      functionDeclarations: geminiFunctionDeclarations
    }
  ];

  const config: any = {
    systemInstruction: SYSTEM_PROMPT,
    tools,
    temperature: 0.2
  };

  // Bounded transient retry (3 attempts) with timeout guard. Errors are
  // classified first so non-transient failures (auth, safety, malformed)
  // are never retried and surface as LLMProviderError with stable codes.
  let providerAttempts = 0;
  let providerCalls = 0;
  const callWithRetry = async (payloadContents: any[], targetModel: string) => {
    providerCalls += 1;
    const { value, attempts } = await withTransientRetry(
      async () => {
        providerAttempts += 1;
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Timeout contacting Gemini API (12s)')), 12000)
        );
        try {
          return (await Promise.race([
            ai.models.generateContent({
              model: targetModel,
              contents: payloadContents,
              config
            }),
            timeoutPromise
          ])) as any;
        } catch (err: any) {
          throw classifyGeminiError(err);
        }
      },
      {
        attempts: 2,
        onRetry: ({ attempt, delayMs, error }) => {
          console.warn(
            `[Gemini Provider] Transient failure (${(error as LLMProviderError)?.code || 'unknown'}), retry ${attempt}/2 in ${delayMs}ms...`
          );
        },
      }
    );
    return value;
  };

  // Multi-turn tool execution loop (supports up to 8 chained tool rounds)
  const toolsUsed: string[] = [];
  const toolExecutionLogs: ToolExecutionLogEntry[] = [];
  const executedToolOutputs: any[] = [];
  const executedToolInputs: any[] = [];
  const actions: any[] = [];
  let latestAction: any = null;
  let primaryEngineeringResult: any = null;
  let pendingProposal: ProposedEngineeringChange | undefined = undefined;
  let blockedError: string | undefined = undefined;
  let finalContent = '';
  const MAX_TOOL_TURNS = 8;
  const agentExecutionId = startAgentExecution({
    conversationId: execCtx?.conversationId,
    projectId,
    userId: execCtx?.userId,
    operationName: 'gemini:chat',
  });

  try {
    let currentResponse = await callWithRetry(contents, model);

    for (let turn = 0; turn < MAX_TOOL_TURNS; turn++) {
      const functionCalls = currentResponse.functionCalls;
      if (!functionCalls || functionCalls.length === 0) {
        if (currentResponse.text) {
          finalContent = currentResponse.text;
        } else if (currentResponse.candidates && currentResponse.candidates[0]?.content?.parts) {
          finalContent = currentResponse.candidates[0].content.parts
            .filter((p: any) => p.text)
            .map((p: any) => p.text)
            .join('\n');
        }
        break;
      }

      if (currentResponse.candidates && currentResponse.candidates[0]?.content) {
        contents.push(currentResponse.candidates[0].content as any);
      }

      const responseParts: any[] = [];

      for (const call of functionCalls) {
        const toolName = call.name || 'unknown_tool';
        if (!toolsUsed.includes(toolName)) {
          toolsUsed.push(toolName);
        }
        const toolMeta = getToolMetadata(toolName);
        const toolStart = Date.now();
        console.log(`[Gemini Tool Call Turn ${turn + 1}] Gate evaluating tool: ${toolName}`);

        const outcome = executeGuardedTool(toolName, JSON.stringify(call.args || {}), {
          provider: 'gemini',
          projectId,
          conversationId: execCtx?.conversationId,
          userId: execCtx?.userId,
          userRole: execCtx?.userRole,
          workspaceId: execCtx?.workspaceId,
          workspaceIds: execCtx?.workspaceIds,
          agentExecutionId,
          parameters: projectParams,
        });
        const toolDuration = Math.max(1, Date.now() - toolStart);
        const parsedResult = outcome.parsedResult;
        if (parsedResult) {
          executedToolOutputs.push(parsedResult);
          executedToolInputs.push(call.args || {});
        }

        toolExecutionLogs.push({
          tool: toolName,
          category: toolMeta.category,
          permission: toolMeta.permission,
          status: outcome.awaitingApproval
            ? 'awaiting_approval'
            : outcome.blocked
            ? 'rejected'
            : outcome.executed
            ? 'executed'
            : 'failed',
          approvalRequestId: outcome.approvalRequestId,
          timestamp: new Date().toISOString(),
          durationMs: toolDuration,
        });

        if (outcome.awaitingApproval && outcome.proposedChange) {
          pendingProposal = outcome.proposedChange;
        } else if (outcome.blocked && outcome.error) {
          blockedError = outcome.error;
        }

        if (parsedResult?.action) {
          actions.push(parsedResult.action);
          latestAction = parsedResult.action;
        }

        if (outcome.executed && !parsedResult?.error) {
          if (
            !primaryEngineeringResult ||
            toolName === 'run_complete_shaft_analysis' ||
            toolName === 'calculate_required_diameter' ||
            toolName === 'calculate_required_shaft_diameter' ||
            toolName === 'run_full_shaft_analysis'
          ) {
            primaryEngineeringResult = {
              tool: toolName,
              inputs: call.args,
              outputs: parsedResult,
              action: parsedResult?.action
            };
          }
        }

        responseParts.push({
          functionResponse: {
            name: toolName,
            response: parsedResult
          }
        });
      }

      if (pendingProposal || blockedError) {
        break;
      }

      contents.push({
        role: 'user',
        parts: responseParts
      });

      currentResponse = await callWithRetry(contents, model);
    }

    if (pendingProposal) {
      finishAgentExecution(agentExecutionId, 'awaiting_approval', `Awaiting user approval for ${pendingProposal.toolName}`);
      return {
        message: {
          role: 'assistant',
          content: `### ⚠️ Human Approval Required: ${pendingProposal.title}\n\n${pendingProposal.description}\n\nApproval Request ID: \`${pendingProposal.approvalRequestId}\`\n\nClick **Approve & Apply** to authorize and execute this change on the server, or **Reject** to cancel.`,
        },
        toolsUsed,
        toolExecutionLogs,
        operationState: 'Waiting for Approval',
        proposedChange: pendingProposal,
        action: pendingProposal,
        actions: actions.length > 0 ? actions : undefined,
        engineeringResult: primaryEngineeringResult,
        provider: 'gemini',
        providerStatus: 'Waiting for Approval',
        model,
        providerMetadata: { servedBy: 'gemini', attempts: providerAttempts },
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
        engineeringResult: primaryEngineeringResult,
        provider: 'gemini',
        providerStatus: 'Permission Denied',
        model,
        providerMetadata: { servedBy: 'gemini', attempts: providerAttempts },
      };
    }

    if (!finalContent) {
      if (currentResponse.text) {
        finalContent = currentResponse.text;
      } else if (currentResponse.candidates && currentResponse.candidates[0]?.content?.parts) {
        finalContent = currentResponse.candidates[0].content.parts
          .filter((p: any) => p.text && !p.thought)
          .map((p: any) => p.text)
          .join('\n');
      }
    }

    if (!finalContent || !finalContent.trim()) {
      if (primaryEngineeringResult?.outputs?.summary) {
        finalContent = String(primaryEngineeringResult.outputs.summary);
      } else if (toolsUsed.length > 0) {
        finalContent = `Completed engineering operations (${toolsUsed.join(', ')}). Results and workstation state have been synchronized.`;
      } else {
        finalContent = 'Engineering agent ready. Specify shaft loads, material, or analysis action to proceed.';
      }
    }

    // Deterministic prose verification: the model explains, tools calculate.
    const proseVerification = verifyCopilotProse({
      text: finalContent,
      toolOutputs: executedToolOutputs,
      toolInputs: executedToolInputs,
      userMessage: [...messages].reverse().find((m) => m.role === 'user')?.content,
      projectParameters: projectParams,
    });
    if (proseVerification.replacementText) {
      finalContent = proseVerification.replacementText;
    } else if (proseVerification.appendedNote) {
      finalContent = `${finalContent}${proseVerification.appendedNote}`;
    }
    const requirements = buildRequirementsSummary({
      projectParameters: projectParams,
      toolInputs: executedToolInputs,
      toolOutputs: executedToolOutputs,
    });

    finishAgentExecution(agentExecutionId, 'completed', `Gemini completed with ${toolsUsed.length} tool call(s)`);
    return {
      message: {
        role: 'assistant',
        content: finalContent
      },
      toolsUsed,
      toolExecutionLogs: toolExecutionLogs.length > 0 ? toolExecutionLogs : undefined,
      operationState: 'Completed',
      engineeringResult: primaryEngineeringResult || (latestAction ? { tool: latestAction.type, action: latestAction, outputs: latestAction } : null),
      action: latestAction,
      actions: actions.length > 0 ? actions : undefined,
      requirements,
      verificationSummary: proseVerification,
      provider: 'gemini',
      providerStatus:
        proseVerification.status === 'RESULT_UNVERIFIED'
          ? 'Result Unverified — deterministic summary shown'
          : toolsUsed.length > 0
            ? 'Engineering Calculation Completed'
            : 'Gemini Connected',
      model,
      providerMetadata: {
        servedBy: 'gemini',
        attempts: providerAttempts,
        retries: Math.max(0, providerAttempts - providerCalls),
      },
    };
  } catch (err: any) {
    finishAgentExecution(agentExecutionId, 'failed', err?.message || String(err));
    throw err;
  }
}

// ============================================================================
// Phase 4: Official Gemini Interactions API Adapter (store: false, stateless)
// ============================================================================

export interface GeminiClientLike {
  interactions: {
    create: (params: Record<string, any>) => Promise<any>;
  };
  models?: {
    generateContent: (params: Record<string, any>) => Promise<any>;
  };
}

export function classifyGeminiError(err: any): LLMProviderError {
  if (err instanceof LLMProviderError) return err;
  const raw = String(err?.message || err || '');
  const lower = raw.toLowerCase();

  if (lower.includes('timeout') || lower.includes('etimedout') || lower.includes('aborted')) {
    return new LLMProviderError('TIMEOUT', 'Gemini API request timed out.', 'gemini', 504, true);
  }
  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('unauthorized')
  ) {
    return new LLMProviderError('AUTH_ERROR', 'Gemini API authentication failed. Verify server credentials.', 'gemini', 401, false);
  }
  if (lower.includes('quota') || lower.includes('resource_exhausted')) {
    return new LLMProviderError('AI_QUOTA_EXCEEDED', 'Gemini API quota exceeded.', 'gemini', 429, false);
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return new LLMProviderError('RATE_LIMIT', 'Gemini API rate limit reached. Retry shortly.', 'gemini', 429, true);
  }
  if (
    (lower.includes('model') && (lower.includes('not found') || lower.includes('unsupported') || lower.includes('404'))) ||
    lower.includes('invalid_argument') && lower.includes('model')
  ) {
    return new LLMProviderError(
      'INVALID_MODEL',
      `Configured Gemini model '${env.GEMINI_MODEL}' is unavailable or invalid.`,
      'gemini',
      400,
      false
    );
  }
  if (lower.includes('safety') || lower.includes('blocked')) {
    return new LLMProviderError('SAFETY_BLOCKED', 'Gemini response was blocked by safety filters.', 'gemini', 400, false);
  }
  if (lower.includes('econnrefused') || lower.includes('enotfound') || lower.includes('fetch failed') || lower.includes('network')) {
    return new LLMProviderError('NETWORK_ERROR', 'Network error contacting Gemini API.', 'gemini', 503, true);
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return new LLMProviderError('NETWORK_ERROR', 'Gemini service temporarily unavailable.', 'gemini', 503, true);
  }
  if (lower.includes('504') || lower.includes('gateway timeout')) {
    return new LLMProviderError('TIMEOUT', 'Gemini API gateway timeout.', 'gemini', 504, true);
  }
  if (lower.includes('500') || lower.includes('502') || lower.includes('internal error') || lower.includes('bad gateway')) {
    return new LLMProviderError('NETWORK_ERROR', 'Gemini service returned a transient server error.', 'gemini', 502, true);
  }
  return new LLMProviderError('UNKNOWN_ERROR', 'Gemini provider invocation failed.', 'gemini', 502, false);
}

export class GeminiInteractionsProvider implements LLMProvider {
  public readonly name = 'gemini' as const;
  private readonly clientFactory: (apiKey: string) => GeminiClientLike;

  constructor(clientFactory?: (apiKey: string) => GeminiClientLike) {
    this.clientFactory =
      clientFactory ||
      ((apiKey: string) => new GoogleGenAI({ apiKey }) as unknown as GeminiClientLike);
  }

  private assertConfigured(): { apiKey: string; model: string; timeoutMs: number } {
    if (String(env.GEMINI_ENABLED || 'true').toLowerCase() === 'false') {
      throw new LLMProviderError('AI_NOT_CONFIGURED', 'Gemini integration is disabled by GEMINI_ENABLED=false.', 'gemini', 503, false);
    }
    const apiKey = env.GEMINI_API_KEY?.trim() || '';
    if (!apiKey) {
      throw new LLMProviderError('AI_NOT_CONFIGURED', 'GEMINI_API_KEY is not configured on the server.', 'gemini', 503, false);
    }
    const timeoutMs = Math.max(1000, Number(env.GEMINI_REQUEST_TIMEOUT_MS) || 20000);
    return { apiKey, model: env.GEMINI_MODEL, timeoutMs };
  }

  public async getStatus(forceCheck = false): Promise<ProviderStatusInfo> {
    return verifyGeminiConnection(forceCheck);
  }

  public async generateTurn(request: ProviderRequest): Promise<ProviderResponse> {
    const { apiKey, model, timeoutMs } = this.assertConfigured();
    const targetModel = request.model || model;
    const history: any[] = Array.isArray(request.history) ? [...request.history] : [];

    if (request.userMessage && request.userMessage.trim() !== '') {
      history.push({
        type: 'user_input',
        content: [{ type: 'text', text: request.userMessage }],
      });
    }

    return this.executeInteraction(apiKey, targetModel, request.timeoutMs ?? timeoutMs, history, request);
  }

  public async continueWithToolResults(
    request: ProviderRequest,
    toolResults: ProviderToolResult[]
  ): Promise<ProviderResponse> {
    const { apiKey, model, timeoutMs } = this.assertConfigured();
    const targetModel = request.model || model;
    const history: any[] = Array.isArray(request.history) ? [...request.history] : [];

    for (const tr of toolResults) {
      history.push({
        type: 'function_result',
        name: tr.name,
        call_id: tr.callId,
        result: typeof tr.result === 'string' ? tr.result : JSON.stringify(tr.result),
      });
    }

    return this.executeInteraction(apiKey, targetModel, request.timeoutMs ?? timeoutMs, history, request);
  }

  private async executeInteraction(
    apiKey: string,
    model: string,
    timeoutMs: number,
    history: any[],
    request: ProviderRequest
  ): Promise<ProviderResponse> {
    const client = this.clientFactory(apiKey);
    const toolsPayload = request.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    const { value: interactionResult, attempts: interactionAttempts } = await withTransientRetry(
      async () => {
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new LLMProviderError('TIMEOUT', `Gemini request exceeded ${timeoutMs}ms timeout.`, 'gemini', 504, true)), timeoutMs)
        );

        let response: any;
        try {
          response = await Promise.race([
            client.interactions.create({
              model,
              input: history,
              system_instruction: request.systemInstruction,
              tools: toolsPayload.length > 0 ? toolsPayload : undefined,
              store: false,
              generation_config: {
                temperature: 0.2,
                max_output_tokens: request.maxOutputTokens ?? 2048,
              },
            }),
            timeoutPromise,
          ]);
        } catch (err: any) {
          throw classifyGeminiError(err);
        }

        if (!response || !Array.isArray(response.steps)) {
          throw new LLMProviderError(
            'MALFORMED_RESPONSE',
            'Gemini Interactions API returned an empty or malformed response without steps.',
            'gemini',
            502,
            false
          );
        }

        if (response.status === 'failed' || response.finish_reason === 'SAFETY') {
          throw new LLMProviderError(
            'SAFETY_BLOCKED',
            'Gemini interaction failed or was blocked by safety filters.',
            'gemini',
            400,
            false
          );
        }

        const updatedHistory = [...history, ...response.steps];
        const toolCalls: ProviderToolCall[] = [];
        const textChunks: string[] = [];

        for (const step of response.steps) {
          if (step?.type === 'function_call') {
            if (!step.name || typeof step.arguments !== 'object' || step.arguments === null || Array.isArray(step.arguments)) {
              throw new LLMProviderError(
                'MALFORMED_RESPONSE',
                `Malformed function_call step returned by Gemini for tool '${step?.name || 'unknown'}'.`,
                'gemini',
                502,
                false
              );
            }
            toolCalls.push({
              id: String(step.id || `call-${toolCalls.length + 1}`),
              name: String(step.name),
              arguments: step.arguments as Record<string, any>,
            });
          } else if (step?.type === 'text' && typeof step.text === 'string') {
            textChunks.push(step.text);
          } else if (Array.isArray(step?.content)) {
            for (const c of step.content) {
              if (c?.type === 'text' && typeof c.text === 'string') {
                textChunks.push(c.text);
              }
            }
          }
        }

        const assistantText = textChunks.join('\n').trim();
        if (toolCalls.length === 0 && !assistantText) {
          throw new LLMProviderError(
            'MALFORMED_RESPONSE',
            'Gemini returned neither assistant text nor function calls.',
            'gemini',
            502,
            false
          );
        }

        return {
          assistantText,
          toolCalls,
          completionStatus: toolCalls.length > 0 ? 'requires_tool_action' : 'completed',
          finishReason: response.finish_reason || response.status,
          usage: response.usage
            ? {
                inputTokens: response.usage.total_input_tokens ?? response.usage.input_tokens,
                outputTokens: response.usage.total_output_tokens ?? response.usage.output_tokens,
                totalTokens: response.usage.total_tokens,
              }
            : undefined,
          updatedHistory,
          model,
          providerMetadata: { interactionStatus: response.status },
        } as ProviderResponse;
      },
      { attempts: 3 }
    );

    return {
      ...interactionResult,
      providerMetadata: {
        ...(interactionResult.providerMetadata || {}),
        attempts: interactionAttempts,
        retries: interactionAttempts - 1,
      },
    };
  }
}
