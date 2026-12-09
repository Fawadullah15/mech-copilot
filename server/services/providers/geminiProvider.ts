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
import { ChatMessage } from '../../types/api.ts';
import {
  LLMProviderResult,
  ProposedEngineeringChange,
  ProviderStatusInfo,
  ToolExecutionLogEntry,
} from './types.ts';

const SYSTEM_PROMPT = `You are a Mechanical Engineering Design Copilot specializing in solid circular shaft design and power transmission mechanics.

CORE BEHAVIORAL REQUIREMENTS:
1. Always call the available engineering tools whenever the user requests a calculation, shaft sizing, complete analysis, material properties, design comparison, project creation, parameter updates, version snapshots, or report generation.
2. NEVER invent, fabricate, or approximate numerical engineering results or material properties. All authoritative engineering numbers MUST come from the deterministic calculation engine via tool calls.
3. NEVER claim a design passes or meets safety requirements without a deterministic tool result confirming Factor of Safety >= target.
4. When bending loads are present, evaluate combined stress only after the user or a verified project record supplies the required load definition. Never use a torsion-only diameter to certify combined loading.
5. The only supported force/span bending model is a simply supported beam with one central point load (M_max = FL/4). Use it only when the user or verified project record explicitly selects this load case. A direct peak bending moment is a separate input and its derivation must be identified as externally verified. Never infer support conditions.
6. Clearly distinguish between the minimum required diameter (d_min) and the currently selected/active shaft diameter.
7. Explain analytical results using governing solid mechanics formulations (torsional shear tau = 16T/pi*d^3, bending sigma_b = 32M/pi*d^3, Von Mises sigma_vm = sqrt(sigma_b^2 + 3*tau^2), Tresca sigma_tr = sqrt(sigma_b^2 + 4*tau^2), deflection delta = FL^3/48EI) with substituted numerical values and the selected boundary conditions.
8. If any critical input is missing, ask a concise clarifying question rather than guessing. Never replace missing yield strength, loads, RPM, elastic modulus, target FoS, temperature, support model, criterion, or deflection limit with sample values.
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
  if (!execCtx?.userId) {
    throw new Error('An authenticated user session is required before Gemini can execute engineering tools.');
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

  // Helper with transient retry and timeout guard
  const callWithRetry = async (payloadContents: any[], targetModel: string, attempts = 2) => {
    let lastErr: any;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Timeout contacting Gemini API (15s)')), 15000)
        );
        return (await Promise.race([
          ai.models.generateContent({
            model: targetModel,
            contents: payloadContents,
            config
          }),
          timeoutPromise
        ])) as any;
      } catch (err: any) {
        lastErr = err;
        const msg = err.message || '';
        // If transient 503, 429, or timeout, retry with backoff
        if ((msg.includes('503') || msg.includes('high demand') || msg.includes('429') || msg.includes('Timeout')) && attempt < attempts) {
          console.warn(`[Gemini Provider] Transient ${msg.includes('503') ? '503' : 'retry'} encountered, retrying in 1s...`);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  };

  // Multi-turn tool execution loop (supports up to 8 chained tool rounds)
  const toolsUsed: string[] = [];
  const toolExecutionLogs: ToolExecutionLogEntry[] = [];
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

        if (outcome.awaitingApproval) {
          if (outcome.proposedChange) pendingProposal = outcome.proposedChange;
          else blockedError = outcome.error || `Tool ${toolName} requested approval without a valid approval proposal.`;
        } else if (outcome.blocked || !outcome.executed || parsedResult?.success === false || parsedResult?.error) {
          blockedError = outcome.error || parsedResult?.error || `Tool ${toolName} did not complete successfully. Dependent operations were stopped.`;
          if (!outcome.blocked) toolExecutionLogs[toolExecutionLogs.length - 1].status = 'failed';
        }

        if (parsedResult?.action) {
          actions.push(parsedResult.action);
          latestAction = parsedResult.action;
        }

        if (outcome.executed && parsedResult?.success !== false && !parsedResult?.error) {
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

        // A model response may contain multiple tool calls. Do not execute any
        // later call after a failed tool or a pending approval in the same batch.
        if (pendingProposal || blockedError) break;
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
      };
    }

    if (blockedError) {
      finishAgentExecution(agentExecutionId, 'rejected', blockedError);
      return {
        message: {
          role: 'assistant',
          content: `### Engineering tool execution blocked\n\n${blockedError}`,
        },
        toolsUsed,
        toolExecutionLogs,
        operationState: 'Failed',
        engineeringResult: primaryEngineeringResult,
        provider: 'gemini',
        providerStatus: 'Tool Execution Blocked',
        model,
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
      provider: 'gemini',
      providerStatus: toolsUsed.length > 0 ? 'Engineering Calculation Completed' : 'Gemini Connected',
      model
    };
  } catch (err: any) {
    finishAgentExecution(agentExecutionId, 'failed', err?.message || String(err));
    throw err;
  }
}
