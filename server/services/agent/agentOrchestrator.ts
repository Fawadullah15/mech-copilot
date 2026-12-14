import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { env } from '../../config/env.js';
import { checkProjectPermission, type AuthUser } from '../authService.js';
import { createConversation, getConversationById, addMessage } from '../conversationService.js';
import { getIdempotencyRecord, recordIdempotencyResult } from '../idempotencyService.js';
import { finishAgentExecution, startAgentExecution } from '../toolExecutionService.js';
import { redactSecrets } from '../../utils/security.js';
import { createLLMProvider } from '../providers/providerFactory.js';
import { LLMProviderError, type LLMProvider, type ProviderToolResult } from '../providers/types.js';
import { SHAFT_AGENT_SYSTEM_INSTRUCTION_V1 } from './systemInstruction.js';
import { verifyCopilotProse } from '../copilotProseVerifier.js';
import {
  confirmRequirementDraft,
  confirmRequirementDraftAsync,
  executeMvpShaftTool,
  executeMvpShaftToolAsync,
  getRequirementDraftById,
  getRequirementDraftByIdAsync,
  MVP_TOOL_PERMISSIONS,
  mvpShaftToolDeclarations,
} from './mvpShaftTools.js';
import { isPostgresEnabled } from '../../db/pgClient.js';
import { checkProjectPermissionPg } from '../authPgService.js';
import {
  addMessagePg,
  createConversationPg,
  finishAgentExecutionPg,
  getAgentConversationStateRowPg,
  getConversationByIdPg,
  getIdempotencyRecordPg,
  recordIdempotencyResultPg,
  recordToolAuditPg,
  saveAgentConversationStatePg,
  startAgentExecutionPg,
} from '../pgChatService.js';

export type AgentWorkflowState =
  | 'IDLE'
  | 'COLLECTING_INPUTS'
  | 'VALIDATING_INPUTS'
  | 'NEEDS_CLARIFICATION'
  | 'MATERIAL_REVIEW'
  | 'AWAITING_USER_CONFIRMATION'
  | 'CONFIRMED'
  | 'EXECUTING_ANALYSIS'
  | 'ANALYSIS_COMPLETED'
  | 'SAVING_RESULT'
  | 'RESULT_SAVED'
  | 'GENERATING_REPORT'
  | 'COMPLETED'
  | 'ERROR'
  | 'UNSUPPORTED';

export interface OrchestratorTurnResult {
  conversationId: string;
  projectId: string | null;
  createdProject?: any | null;
  workflowState: AgentWorkflowState;
  assistantMessage: string;
  toolsExecuted: Array<{
    tool: string;
    ok: boolean;
    errorCode?: string;
    dataSummary?: any;
  }>;
  activeRequirementDraft: any | null;
  activeCalculationResult: any | null;
  savedAnalysisRunId: string | null;
  generatedReport: any | null;
  generatedCadModel: any | null;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model: string;
  proseVerification?: {
    status: 'VERIFIED' | 'RESULT_UNVERIFIED' | 'NO_NUMERIC_CLAIMS';
    unverifiedNumbers: number[];
    verifiedCount: number;
  };
  /** True when the turn stopped at the tool-round cap with tool calls still pending. */
  limitReached?: boolean;
  /** Tool rounds actually executed this turn (0 when the model answered directly). */
  roundsUsed?: number;
}

const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_STEPS = 40;

export class AgentOrchestrator {
  private readonly providerFactory: () => LLMProvider;
  private readonly inFlightTurns = new Map<string, Promise<OrchestratorTurnResult>>();

  constructor(providerFactory?: () => LLMProvider) {
    this.providerFactory = providerFactory || (() => createLLMProvider());
  }

  public getConversationState(conversationId: string, projectId: string, userId: string) {
    const db = getDb();
    const row = db
      .prepare('SELECT * FROM agent_conversation_state WHERE conversation_id = ? LIMIT 1;')
      .get(conversationId) as any;

    if (!row) {
      return {
        conversationId,
        projectId,
        userId,
        workflowState: 'IDLE' as AgentWorkflowState,
        activeRequirementDraft: null,
        activeCalculationDraftId: null,
        providerHistory: [] as any[],
        lastError: null as string | null,
      };
    }

    const activeRequirementDraft = row.active_requirement_draft_id
      ? getRequirementDraftById(row.active_requirement_draft_id)
      : null;

    let providerHistory: any[] = [];
    try {
      providerHistory = JSON.parse(row.provider_history_json || '[]');
    } catch {
      providerHistory = [];
    }

    return {
      conversationId: row.conversation_id as string,
      projectId: row.project_id as string,
      userId: row.user_id as string,
      workflowState: row.workflow_state as AgentWorkflowState,
      activeRequirementDraft,
      activeCalculationDraftId: (row.active_calculation_draft_id as string | null) || null,
      providerHistory,
      lastError: (row.last_error as string | null) || null,
    };
  }

  private saveConversationState(params: {
    conversationId: string;
    projectId: string;
    userId: string;
    workflowState: AgentWorkflowState;
    activeRequirementDraftId?: string | null;
    activeCalculationDraftId?: string | null;
    providerHistory?: any[];
    lastError?: string | null;
  }) {
    const db = getDb();
    const now = new Date().toISOString();
    const boundedHistory = Array.isArray(params.providerHistory)
      ? params.providerHistory.slice(-MAX_HISTORY_STEPS)
      : [];

    db.prepare(
      `INSERT INTO agent_conversation_state (
        conversation_id, project_id, user_id, workflow_state,
        active_requirement_draft_id, active_calculation_draft_id,
        provider_history_json, last_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        workflow_state = excluded.workflow_state,
        active_requirement_draft_id = COALESCE(excluded.active_requirement_draft_id, agent_conversation_state.active_requirement_draft_id),
        active_calculation_draft_id = COALESCE(excluded.active_calculation_draft_id, agent_conversation_state.active_calculation_draft_id),
        provider_history_json = excluded.provider_history_json,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at;`
    ).run(
      params.conversationId,
      params.projectId,
      params.userId,
      params.workflowState,
      params.activeRequirementDraftId ?? null,
      params.activeCalculationDraftId ?? null,
      JSON.stringify(redactSecrets(boundedHistory)),
      params.lastError ?? null,
      now
    );
  }

  private recordToolAudit(
    agentExecutionId: string,
    toolName: string,
    args: Record<string, any>,
    outcome: { ok: boolean; data?: any; error?: { code: string; message: string } }
  ) {
    const now = new Date().toISOString();
    getDb()
      .prepare(
        `INSERT INTO tool_executions (
          id, agent_execution_id, tool_name, category, permission,
          input_summary, output_summary, execution_status, started_at, completed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        `texec-${randomUUID().slice(0, 12)}`,
        agentExecutionId,
        toolName,
        'mvp_shaft',
        MVP_TOOL_PERMISSIONS[toolName] || 'QUERY',
        JSON.stringify(redactSecrets(args)).slice(0, 2000),
        JSON.stringify(redactSecrets(outcome)).slice(0, 4000),
        outcome.ok ? 'success' : 'failed',
        now,
        now
      );
  }

  public async handleUserTurn(params: {
    authUser: AuthUser;
    projectId?: string;
    conversationId?: string;
    idempotencyKey?: string;
    userMessage: string;
  }): Promise<OrchestratorTurnResult> {
    const { authUser } = params;
    const workspaceId = authUser.workspaceIds[0] || 'ws-default';
    const idempKey = params.idempotencyKey?.trim() || '';

    if (isPostgresEnabled()) {
      return this.handleUserTurnPg(params, workspaceId, idempKey);
    }

    if (idempKey) {
      const existingTurn = getIdempotencyRecord<OrchestratorTurnResult>('mvp_chat_turn', workspaceId, idempKey);
      if (existingTurn?.response && existingTurn.response.conversationId) {
        if (existingTurn.response.projectId) {
          const access = checkProjectPermission(authUser, existingTurn.response.projectId, 'read');
          if (!access.allowed) {
            throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
          }
        }
        return existingTurn.response;
      }

      const inFlightKey = `${authUser.id}:${idempKey}`;
      const existingPromise = this.inFlightTurns.get(inFlightKey);
      if (existingPromise) {
        return existingPromise;
      }

      const turnPromise = this.executeUserTurnInternal(params, workspaceId, idempKey).finally(() => {
        this.inFlightTurns.delete(inFlightKey);
      });
      this.inFlightTurns.set(inFlightKey, turnPromise);
      return turnPromise;
    }

    return this.executeUserTurnInternal(params, workspaceId, '');
  }

  private async executeUserTurnInternal(
    params: {
      authUser: AuthUser;
      projectId?: string;
      conversationId?: string;
      idempotencyKey?: string;
      userMessage: string;
    },
    workspaceId: string,
    idempKey: string
  ): Promise<OrchestratorTurnResult> {
    const { authUser } = params;
    const messageText = String(params.userMessage || '').trim();

    if (!messageText) {
      throw new LLMProviderError('MALFORMED_RESPONSE', 'User message cannot be empty.', 'gemini', 400, false);
    }
    if (messageText.length > MAX_MESSAGE_CHARS) {
      throw new LLMProviderError(
        'MALFORMED_RESPONSE',
        `User message exceeds maximum length (${MAX_MESSAGE_CHARS} characters).`,
        'gemini',
        400,
        false
      );
    }

    let projectId: string | null = params.projectId?.trim() || null;
    const requestedConvId = params.conversationId?.trim() || '';
    const existingConv = requestedConvId ? getConversationById(requestedConvId) : null;

    if (projectId) {
      // 1. Verify explicit project ownership / access
      const access = checkProjectPermission(authUser, projectId, 'read');
      if (!access.allowed) {
        throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
      }
      if (existingConv && existingConv.projectId !== projectId) {
        throw new LLMProviderError('AUTH_ERROR', 'Conversation does not belong to target project.', 'gemini', 403, false);
      }
    } else if (existingConv) {
      // Recover linked project from existing conversation and verify access
      const access = checkProjectPermission(authUser, existingConv.projectId, 'read');
      if (!access.allowed) {
        throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
      }
      projectId = existingConv.projectId;
    }

    let convId = projectId ? requestedConvId || `conv-${projectId}-${randomUUID().slice(0, 8)}` : requestedConvId;
    const userMsgId = `msg-${randomUUID().slice(0, 12)}`;
    const userMsgTs = new Date().toISOString();
    let userMsgPersisted = false;
    let agentExecutionId = '';

    const ensureProjectConversationBound = (boundProjectId: string) => {
      if (!convId) {
        convId = `conv-${boundProjectId}-${randomUUID().slice(0, 8)}`;
      }
      const conv = getConversationById(convId);
      if (conv && conv.projectId !== boundProjectId) {
        throw new LLMProviderError('AUTH_ERROR', 'Conversation does not belong to target project.', 'gemini', 403, false);
      }
      if (!conv) {
        createConversation(convId, boundProjectId, 'Shaft Engineering Copilot', userMsgTs, authUser.id, {
          workspaceId,
        });
      }
      if (!userMsgPersisted) {
        addMessage(convId, {
          id: userMsgId,
          role: 'user',
          content: messageText,
          timestamp: userMsgTs,
        });
        userMsgPersisted = true;
      }
      if (!agentExecutionId) {
        agentExecutionId =
          startAgentExecution({
            conversationId: convId,
            projectId: boundProjectId,
            userId: authUser.id,
            operationName: 'mvp_shaft_copilot',
          }) || '';
      }
    };

    if (projectId) {
      ensureProjectConversationBound(projectId);
    }

    const prevState =
      projectId && convId
        ? this.getConversationState(convId, projectId, authUser.id)
        : {
            conversationId: convId,
            projectId: '',
            userId: authUser.id,
            workflowState: 'IDLE' as AgentWorkflowState,
            activeRequirementDraft: null,
            activeCalculationDraftId: null,
            providerHistory: [] as any[],
            lastError: null as string | null,
          };
    const userConfirmedReportRequest = /\b(report|pdf|json|export|generate report)\b/i.test(messageText);
    const userConfirmedCadRequest =
      /\b(cad|3d|step|model|geometry)\b/i.test(messageText) &&
      /\b(generate|create|build|make|confirm|yes|proceed|export|render)\b/i.test(messageText);

    const provider = this.providerFactory();
    const maxRounds = Math.max(1, Math.min(10, Number(env.GEMINI_MAX_TOOL_ROUNDS) || 6));

    let workflowState: AgentWorkflowState =
      prevState.workflowState === 'IDLE' ? 'COLLECTING_INPUTS' : prevState.workflowState;
    let activeRequirementDraftId = prevState.activeRequirementDraft?.id ?? null;
    let activeCalculationDraftId = prevState.activeCalculationDraftId;
    let activeCalculationResult: any = null;
    let savedAnalysisRunId: string | null = null;
    let generatedReport: any = null;
    let generatedCadModel: any = null;
    let createdProject: any = null;
    const toolsExecuted: OrchestratorTurnResult['toolsExecuted'] = [];
    const executedToolOutputs: any[] = [];
    const executedToolInputs: any[] = [];
    const seenToolSignatures = new Set<string>();
    const pendingToolAudits: Array<{ toolName: string; args: Record<string, any>; outcome: any }> = [];

    try {
      const contextualUserPrompt = `[ProjectID: ${projectId || 'NONE'}] [WorkflowState: ${workflowState}]${
        activeRequirementDraftId ? ` [ActiveDraftID: ${activeRequirementDraftId}]` : ''
      }\n${messageText}`;

      let providerResp = await provider.generateTurn({
        conversationId: convId || `pre-${randomUUID().slice(0, 8)}`,
        userMessage: contextualUserPrompt,
        history: prevState.providerHistory,
        systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
        tools: mvpShaftToolDeclarations,
      });

      let history = providerResp.updatedHistory;
      let totalUsage = providerResp.usage;
      let roundsUsed = 0;

      for (let round = 0; round < maxRounds && providerResp.toolCalls.length > 0; round++) {
        roundsUsed = round + 1;
        const toolResults: ProviderToolResult[] = [];

        for (const call of providerResp.toolCalls) {
          const sig = `${call.name}:${JSON.stringify(call.arguments)}`;
          if (seenToolSignatures.has(sig)) {
            const dupErr = {
              ok: false,
              tool: call.name,
              error: { code: 'DUPLICATE_TOOL_CALL', message: 'Identical tool call repeated in same turn.' },
            };
            if (agentExecutionId) {
              this.recordToolAudit(agentExecutionId, call.name, call.arguments, dupErr);
            } else {
              pendingToolAudits.push({ toolName: call.name, args: call.arguments, outcome: dupErr });
            }
            toolsExecuted.push({ tool: call.name, ok: false, errorCode: 'DUPLICATE_TOOL_CALL' });
            toolResults.push({ callId: call.id, name: call.name, result: dupErr });
            continue;
          }
          seenToolSignatures.add(sig);

          const outcome = executeMvpShaftTool(call.name, call.arguments, {
            projectId,
            conversationId: convId || null,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            userConfirmedReportRequest,
            userConfirmedCadRequest,
            turnIdempotencyKey: idempKey || convId || undefined,
          });

          if (call.name === 'create_project' && outcome.ok && outcome.data?.projectId) {
            projectId = outcome.data.projectId;
            createdProject = outcome.data.project;
            runInTransaction(getDb(), () => {
              ensureProjectConversationBound(projectId!);
              for (const pending of pendingToolAudits.splice(0)) {
                this.recordToolAudit(agentExecutionId, pending.toolName, pending.args, pending.outcome);
              }
            });
          }

          if (agentExecutionId) {
            this.recordToolAudit(agentExecutionId, call.name, call.arguments, outcome);
          } else {
            pendingToolAudits.push({ toolName: call.name, args: call.arguments, outcome });
          }

          toolsExecuted.push({
            tool: call.name,
            ok: outcome.ok,
            errorCode: outcome.error?.code,
            dataSummary: outcome.ok ? outcome.data : outcome.error,
          });
          if (outcome.ok) {
            executedToolOutputs.push(outcome.data);
            executedToolInputs.push(call.arguments);
          }

          // Update state machine deterministically based on actual tool outcome
          if (call.name === 'validate_shaft_requirements' && outcome.ok) {
            activeRequirementDraftId = outcome.data.requirementDraftId;
            if (outcome.data.validationStatus === 'VALID') {
              workflowState = 'AWAITING_USER_CONFIRMATION';
            } else if (outcome.data.validationStatus === 'UNSUPPORTED') {
              workflowState = 'UNSUPPORTED';
            } else {
              workflowState = 'NEEDS_CLARIFICATION';
            }
          } else if ((call.name === 'size_solid_shaft' || call.name === 'verify_solid_shaft') && outcome.ok) {
            activeCalculationDraftId = outcome.data.calculationDraftId;
            activeCalculationResult = outcome.data.result;
            workflowState = 'ANALYSIS_COMPLETED';
          } else if (call.name === 'save_calculation_result' && outcome.ok) {
            savedAnalysisRunId = outcome.data.analysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if (call.name === 'generate_cad_model' && outcome.ok) {
            generatedCadModel = outcome.data;
          } else if (call.name === 'generate_engineering_report' && outcome.ok) {
            generatedReport = outcome.data;
            workflowState = 'COMPLETED';
          } else if (!outcome.ok && outcome.error?.code === 'UNSUPPORTED_MODEL') {
            workflowState = 'UNSUPPORTED';
          }

          toolResults.push({
            callId: call.id,
            name: call.name,
            result: outcome,
          });
        }

        providerResp = await provider.continueWithToolResults(
          {
            conversationId: convId,
            history,
            systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
            tools: mvpShaftToolDeclarations,
          },
          toolResults
        );
        history = providerResp.updatedHistory;
        if (providerResp.usage) totalUsage = providerResp.usage;
      }

      // Structured tool-round limit outcome: when the cap stops the loop
      // with tool calls still pending, report exactly what completed
      // instead of presenting an unfinished turn as a final answer.
      const limitReached = providerResp.toolCalls.length > 0;
      let assistantText: string;
      if (limitReached) {
        const completed = toolsExecuted.filter((x) => x.ok).map((x) => x.tool);
        const failed = toolsExecuted.filter((x) => !x.ok).map((x) => `${x.tool} (${x.errorCode || 'failed'})`);
        assistantText = [
          `Tool-round limit reached (${maxRounds} rounds). The workflow stopped before the model finished; no final engineering conclusion is claimed.`,
          completed.length > 0 ? `Completed tool results: ${completed.join(', ')}.` : 'No tool completed successfully.',
          failed.length > 0 ? `Failed or rejected tool calls: ${failed.join(', ')}.` : '',
          activeCalculationResult
            ? 'A deterministic calculation result is attached above; review it before continuing.'
            : 'Send a follow-up message to continue from the completed steps.',
        ]
          .filter(Boolean)
          .join(' ');
      } else {
        assistantText =
          providerResp.assistantText ||
          'Engineering workflow step completed. Review the structured output above.';
      }

      // Deterministic prose verification: model text must not invent numbers.
      const proseVerification = verifyCopilotProse({
        text: assistantText,
        toolOutputs: activeCalculationResult ? [...executedToolOutputs, activeCalculationResult] : executedToolOutputs,
        toolInputs: executedToolInputs,
        userMessage: messageText,
      });
      if (proseVerification.replacementText) {
        assistantText = proseVerification.replacementText;
      } else if (proseVerification.appendedNote) {
        assistantText = `${assistantText}${proseVerification.appendedNote}`;
      }

      const activeDraft = activeRequirementDraftId ? getRequirementDraftById(activeRequirementDraftId) : null;

      const finalResult: OrchestratorTurnResult = {
        conversationId: convId,
        projectId,
        createdProject,
        workflowState: projectId ? workflowState : 'IDLE',
        assistantMessage: assistantText,
        toolsExecuted,
        activeRequirementDraft: activeDraft,
        activeCalculationResult,
        savedAnalysisRunId,
        generatedReport,
        generatedCadModel,
        usage: totalUsage,
        model: providerResp.model,
        proseVerification: {
          status: proseVerification.status,
          unverifiedNumbers: proseVerification.unverifiedNumbers,
          verifiedCount: proseVerification.verifiedCount,
        },
        limitReached,
        roundsUsed,
      };

      if (projectId && convId) {
        runInTransaction(getDb(), () => {
          this.saveConversationState({
            conversationId: convId,
            projectId: projectId!,
            userId: authUser.id,
            workflowState,
            activeRequirementDraftId,
            activeCalculationDraftId,
            providerHistory: history,
            lastError: null,
          });

          addMessage(convId, {
            id: `msg-${randomUUID().slice(0, 12)}`,
            role: 'assistant',
            content: assistantText,
            timestamp: new Date().toISOString(),
            type: activeCalculationResult ? 'calculation' : 'text',
            engineeringResult: activeCalculationResult || undefined,
            operationState: workflowState,
            toolExecutionLogs: toolsExecuted,
            proseVerification: {
              status: proseVerification.status,
              unverifiedCount: proseVerification.unverifiedNumbers.length,
              verifiedCount: proseVerification.verifiedCount,
            },
          });

          if (idempKey) {
            recordIdempotencyResult(
              {
                scope: 'mvp_chat_turn',
                workspaceId,
                userId: authUser.id,
                idempotencyKey: idempKey,
                entityId: projectId,
                response: finalResult,
              },
              getDb()
            );
          }
        });

        finishAgentExecution(agentExecutionId, 'completed', `State=${workflowState}, tools=${toolsExecuted.length}`);
      }

      return finalResult;
    } catch (err: any) {
      const classified =
        err instanceof LLMProviderError
          ? err
          : new LLMProviderError('UNKNOWN_ERROR', err?.message || 'Agent orchestration failed.', 'gemini', 500, false);

      if (projectId && convId) {
        this.saveConversationState({
          conversationId: convId,
          projectId,
          userId: authUser.id,
          workflowState: 'ERROR',
          activeRequirementDraftId,
          activeCalculationDraftId,
          providerHistory: prevState.providerHistory,
          lastError: `${classified.code}: ${classified.message}`,
        });
      }

      if (agentExecutionId) {
        finishAgentExecution(agentExecutionId, 'failed', `${classified.code}: ${classified.message}`);
      }
      throw classified;
    }
  }

  public confirmDraft(params: {
    authUser: AuthUser;
    projectId: string;
    draftId: string;
    fingerprint: string;
  }) {
    const access = checkProjectPermission(params.authUser, params.projectId, 'write');
    if (!access.allowed) {
      throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
    }

    return confirmRequirementDraft({
      draftId: params.draftId,
      fingerprint: params.fingerprint,
      projectId: params.projectId,
      userId: params.authUser.id,
    });
  }

  public async confirmDraftAsync(params: {
    authUser: AuthUser;
    projectId: string;
    draftId: string;
    fingerprint: string;
  }) {
    if (!isPostgresEnabled()) return this.confirmDraft(params);
    const access = await checkProjectPermissionPg(params.authUser, params.projectId, 'write');
    if (!access.allowed) {
      throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
    }
    return confirmRequirementDraftAsync({
      draftId: params.draftId,
      fingerprint: params.fingerprint,
      projectId: params.projectId,
      userId: params.authUser.id,
    });
  }

  public async getConversationStateAsync(conversationId: string, projectId: string, userId: string) {
    if (!isPostgresEnabled()) return this.getConversationState(conversationId, projectId, userId);
    const row = await getAgentConversationStateRowPg(conversationId);
    if (!row) {
      return {
        conversationId,
        projectId,
        userId,
        workflowState: 'IDLE' as AgentWorkflowState,
        activeRequirementDraft: null,
        activeCalculationDraftId: null,
        providerHistory: [] as any[],
        lastError: null as string | null,
      };
    }
    const activeRequirementDraft = row.active_requirement_draft_id
      ? await getRequirementDraftByIdAsync(row.active_requirement_draft_id)
      : null;
    let providerHistory: any[] = [];
    try {
      providerHistory = JSON.parse(row.provider_history_json || '[]');
    } catch {
      providerHistory = [];
    }
    return {
      conversationId: row.conversation_id as string,
      projectId: row.project_id as string,
      userId: row.user_id as string,
      workflowState: row.workflow_state as AgentWorkflowState,
      activeRequirementDraft,
      activeCalculationDraftId: (row.active_calculation_draft_id as string | null) || null,
      providerHistory,
      lastError: (row.last_error as string | null) || null,
    };
  }

  private async saveConversationStatePg(params: {
    conversationId: string;
    projectId: string;
    userId: string;
    workflowState: AgentWorkflowState;
    activeRequirementDraftId?: string | null;
    activeCalculationDraftId?: string | null;
    providerHistory?: any[];
    lastError?: string | null;
  }) {
    const boundedHistory = Array.isArray(params.providerHistory)
      ? params.providerHistory.slice(-MAX_HISTORY_STEPS)
      : [];
    await saveAgentConversationStatePg({
      conversationId: params.conversationId,
      projectId: params.projectId,
      userId: params.userId,
      workflowState: params.workflowState,
      activeRequirementDraftId: params.activeRequirementDraftId ?? null,
      activeCalculationDraftId: params.activeCalculationDraftId ?? null,
      providerHistoryJson: JSON.stringify(redactSecrets(boundedHistory)),
      lastError: params.lastError ?? null,
    });
  }

  private async recordToolAuditPg(
    agentExecutionId: string,
    toolName: string,
    args: Record<string, any>,
    outcome: { ok: boolean; data?: any; error?: { code: string; message: string } }
  ) {
    await recordToolAuditPg({
      agentExecutionId,
      toolName,
      category: 'mvp_shaft',
      permission: MVP_TOOL_PERMISSIONS[toolName] || 'QUERY',
      inputSummary: JSON.stringify(redactSecrets(args)).slice(0, 2000),
      outputSummary: JSON.stringify(redactSecrets(outcome)).slice(0, 4000),
      ok: outcome.ok,
    });
  }

  /**
   * Postgres turn path (Phase 5). Mirrors executeUserTurnInternal with
   * async PG persistence at every storage point; provider interaction,
   * tool-round handling, state machine transitions, and prose
   * verification are identical to the SQLite path.
   */
  private async handleUserTurnPg(
    params: {
      authUser: AuthUser;
      projectId?: string;
      conversationId?: string;
      idempotencyKey?: string;
      userMessage: string;
    },
    workspaceId: string,
    idempKey: string
  ): Promise<OrchestratorTurnResult> {
    const { authUser } = params;

    if (idempKey) {
      const existingTurn = await getIdempotencyRecordPg<OrchestratorTurnResult>('mvp_chat_turn', workspaceId, idempKey);
      if (existingTurn?.response && existingTurn.response.conversationId) {
        if (existingTurn.response.projectId) {
          const access = await checkProjectPermissionPg(authUser, existingTurn.response.projectId, 'read');
          if (!access.allowed) {
            throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
          }
        }
        return existingTurn.response;
      }
      const inFlightKey = `${authUser.id}:${idempKey}`;
      const existingPromise = this.inFlightTurns.get(inFlightKey);
      if (existingPromise) return existingPromise;
      const turnPromise = this.executeUserTurnInternalPg(params, workspaceId, idempKey).finally(() => {
        this.inFlightTurns.delete(inFlightKey);
      });
      this.inFlightTurns.set(inFlightKey, turnPromise);
      return turnPromise;
    }

    return this.executeUserTurnInternalPg(params, workspaceId, '');
  }

  private async executeUserTurnInternalPg(
    params: {
      authUser: AuthUser;
      projectId?: string;
      conversationId?: string;
      idempotencyKey?: string;
      userMessage: string;
    },
    workspaceId: string,
    idempKey: string
  ): Promise<OrchestratorTurnResult> {
    const { authUser } = params;
    const messageText = String(params.userMessage || '').trim();

    if (!messageText) {
      throw new LLMProviderError('MALFORMED_RESPONSE', 'User message cannot be empty.', 'gemini', 400, false);
    }
    if (messageText.length > MAX_MESSAGE_CHARS) {
      throw new LLMProviderError(
        'MALFORMED_RESPONSE',
        `User message exceeds maximum length (${MAX_MESSAGE_CHARS} characters).`,
        'gemini',
        400,
        false
      );
    }

    let projectId: string | null = params.projectId?.trim() || null;
    const requestedConvId = params.conversationId?.trim() || '';
    const existingConv = requestedConvId ? await getConversationByIdPg(requestedConvId) : null;

    if (projectId) {
      const access = await checkProjectPermissionPg(authUser, projectId, 'read');
      if (!access.allowed) {
        throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
      }
      if (existingConv && existingConv.projectId !== projectId) {
        throw new LLMProviderError('AUTH_ERROR', 'Conversation does not belong to target project.', 'gemini', 403, false);
      }
    } else if (existingConv) {
      const access = await checkProjectPermissionPg(authUser, existingConv.projectId, 'read');
      if (!access.allowed) {
        throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
      }
      projectId = existingConv.projectId;
    }

    let convId = projectId ? requestedConvId || `conv-${projectId}-${randomUUID().slice(0, 8)}` : requestedConvId;
    const userMsgId = `msg-${randomUUID().slice(0, 12)}`;
    const userMsgTs = new Date().toISOString();
    let userMsgPersisted = false;
    let agentExecutionId = '';

    const ensureProjectConversationBound = async (boundProjectId: string) => {
      if (!convId) {
        convId = `conv-${boundProjectId}-${randomUUID().slice(0, 8)}`;
      }
      const conv = await getConversationByIdPg(convId);
      if (conv && conv.projectId !== boundProjectId) {
        throw new LLMProviderError('AUTH_ERROR', 'Conversation does not belong to target project.', 'gemini', 403, false);
      }
      if (!conv) {
        await createConversationPg(convId, boundProjectId, 'Shaft Engineering Copilot', userMsgTs, authUser.id, {
          workspaceId,
        });
      }
      if (!userMsgPersisted) {
        await addMessagePg(convId, {
          id: userMsgId,
          role: 'user',
          content: messageText,
          timestamp: userMsgTs,
        });
        userMsgPersisted = true;
      }
      if (!agentExecutionId) {
        agentExecutionId =
          (await startAgentExecutionPg({
            conversationId: convId,
            projectId: boundProjectId,
            userId: authUser.id,
            operationName: 'mvp_shaft_copilot',
          })) || '';
      }
    };

    if (projectId) {
      await ensureProjectConversationBound(projectId);
    }

    const prevState =
      projectId && convId
        ? await this.getConversationStateAsync(convId, projectId, authUser.id)
        : {
            conversationId: convId,
            projectId: '',
            userId: authUser.id,
            workflowState: 'IDLE' as AgentWorkflowState,
            activeRequirementDraft: null,
            activeCalculationDraftId: null,
            providerHistory: [] as any[],
            lastError: null as string | null,
          };
    const userConfirmedReportRequest = /\b(report|pdf|json|export|generate report)\b/i.test(messageText);
    const userConfirmedCadRequest =
      /\b(cad|3d|step|model|geometry)\b/i.test(messageText) &&
      /\b(generate|create|build|make|confirm|yes|proceed|export|render)\b/i.test(messageText);

    const provider = this.providerFactory();
    const maxRounds = Math.max(1, Math.min(10, Number(env.GEMINI_MAX_TOOL_ROUNDS) || 6));

    let workflowState: AgentWorkflowState =
      prevState.workflowState === 'IDLE' ? 'COLLECTING_INPUTS' : prevState.workflowState;
    let activeRequirementDraftId = prevState.activeRequirementDraft?.id ?? null;
    let activeCalculationDraftId = prevState.activeCalculationDraftId;
    let activeCalculationResult: any = null;
    let savedAnalysisRunId: string | null = null;
    let generatedReport: any = null;
    let generatedCadModel: any = null;
    let createdProject: any = null;
    const toolsExecuted: OrchestratorTurnResult['toolsExecuted'] = [];
    const executedToolOutputs: any[] = [];
    const executedToolInputs: any[] = [];
    const seenToolSignatures = new Set<string>();
    const pendingToolAudits: Array<{ toolName: string; args: Record<string, any>; outcome: any }> = [];

    try {
      const contextualUserPrompt = `[ProjectID: ${projectId || 'NONE'}] [WorkflowState: ${workflowState}]${
        activeRequirementDraftId ? ` [ActiveDraftID: ${activeRequirementDraftId}]` : ''
      }\n${messageText}`;

      let providerResp = await provider.generateTurn({
        conversationId: convId || `pre-${randomUUID().slice(0, 8)}`,
        userMessage: contextualUserPrompt,
        history: prevState.providerHistory,
        systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
        tools: mvpShaftToolDeclarations,
      });

      let history = providerResp.updatedHistory;
      let totalUsage = providerResp.usage;
      let roundsUsed = 0;

      for (let round = 0; round < maxRounds && providerResp.toolCalls.length > 0; round++) {
        roundsUsed = round + 1;
        const toolResults: ProviderToolResult[] = [];

        for (const call of providerResp.toolCalls) {
          const sig = `${call.name}:${JSON.stringify(call.arguments)}`;
          if (seenToolSignatures.has(sig)) {
            const dupErr = {
              ok: false,
              tool: call.name,
              error: { code: 'DUPLICATE_TOOL_CALL', message: 'Identical tool call repeated in same turn.' },
            };
            if (agentExecutionId) {
              await this.recordToolAuditPg(agentExecutionId, call.name, call.arguments, dupErr);
            } else {
              pendingToolAudits.push({ toolName: call.name, args: call.arguments, outcome: dupErr });
            }
            toolsExecuted.push({ tool: call.name, ok: false, errorCode: 'DUPLICATE_TOOL_CALL' });
            toolResults.push({ callId: call.id, name: call.name, result: dupErr });
            continue;
          }
          seenToolSignatures.add(sig);

          const outcome = await executeMvpShaftToolAsync(call.name, call.arguments, {
            projectId,
            conversationId: convId || null,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            userConfirmedReportRequest,
            userConfirmedCadRequest,
            turnIdempotencyKey: idempKey || convId || undefined,
          });

          if (call.name === 'create_project' && outcome.ok && outcome.data?.projectId) {
            projectId = outcome.data.projectId;
            createdProject = outcome.data.project;
            await ensureProjectConversationBound(projectId!);
            for (const pending of pendingToolAudits.splice(0)) {
              await this.recordToolAuditPg(agentExecutionId, pending.toolName, pending.args, pending.outcome);
            }
          }

          if (agentExecutionId) {
            await this.recordToolAuditPg(agentExecutionId, call.name, call.arguments, outcome);
          } else {
            pendingToolAudits.push({ toolName: call.name, args: call.arguments, outcome });
          }

          toolsExecuted.push({
            tool: call.name,
            ok: outcome.ok,
            errorCode: outcome.error?.code,
            dataSummary: outcome.ok ? outcome.data : outcome.error,
          });
          if (outcome.ok) {
            executedToolOutputs.push(outcome.data);
            executedToolInputs.push(call.arguments);
          }

          if (call.name === 'validate_shaft_requirements' && outcome.ok) {
            activeRequirementDraftId = outcome.data.requirementDraftId;
            if (outcome.data.validationStatus === 'VALID') {
              workflowState = 'AWAITING_USER_CONFIRMATION';
            } else if (outcome.data.validationStatus === 'UNSUPPORTED') {
              workflowState = 'UNSUPPORTED';
            } else {
              workflowState = 'NEEDS_CLARIFICATION';
            }
          } else if ((call.name === 'size_solid_shaft' || call.name === 'verify_solid_shaft') && outcome.ok) {
            activeCalculationDraftId = outcome.data.calculationDraftId;
            activeCalculationResult = outcome.data.result;
            workflowState = 'ANALYSIS_COMPLETED';
          } else if (call.name === 'save_calculation_result' && outcome.ok) {
            savedAnalysisRunId = outcome.data.analysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if (call.name === 'generate_cad_model' && outcome.ok) {
            generatedCadModel = outcome.data;
          } else if (call.name === 'generate_engineering_report' && outcome.ok) {
            generatedReport = outcome.data;
            workflowState = 'COMPLETED';
          } else if (!outcome.ok && outcome.error?.code === 'UNSUPPORTED_MODEL') {
            workflowState = 'UNSUPPORTED';
          }

          toolResults.push({
            callId: call.id,
            name: call.name,
            result: outcome,
          });
        }

        providerResp = await provider.continueWithToolResults(
          {
            conversationId: convId,
            history,
            systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
            tools: mvpShaftToolDeclarations,
          },
          toolResults
        );
        history = providerResp.updatedHistory;
        if (providerResp.usage) totalUsage = providerResp.usage;
      }

      // Structured tool-round limit outcome: when the cap stops the loop
      // with tool calls still pending, report exactly what completed
      // instead of presenting an unfinished turn as a final answer.
      const limitReached = providerResp.toolCalls.length > 0;
      let assistantText: string;
      if (limitReached) {
        const completed = toolsExecuted.filter((x) => x.ok).map((x) => x.tool);
        const failed = toolsExecuted.filter((x) => !x.ok).map((x) => `${x.tool} (${x.errorCode || 'failed'})`);
        assistantText = [
          `Tool-round limit reached (${maxRounds} rounds). The workflow stopped before the model finished; no final engineering conclusion is claimed.`,
          completed.length > 0 ? `Completed tool results: ${completed.join(', ')}.` : 'No tool completed successfully.',
          failed.length > 0 ? `Failed or rejected tool calls: ${failed.join(', ')}.` : '',
          activeCalculationResult
            ? 'A deterministic calculation result is attached above; review it before continuing.'
            : 'Send a follow-up message to continue from the completed steps.',
        ]
          .filter(Boolean)
          .join(' ');
      } else {
        assistantText =
          providerResp.assistantText ||
          'Engineering workflow step completed. Review the structured output above.';
      }

      const proseVerification = verifyCopilotProse({
        text: assistantText,
        toolOutputs: activeCalculationResult ? [...executedToolOutputs, activeCalculationResult] : executedToolOutputs,
        toolInputs: executedToolInputs,
        userMessage: messageText,
      });
      if (proseVerification.replacementText) {
        assistantText = proseVerification.replacementText;
      } else if (proseVerification.appendedNote) {
        assistantText = `${assistantText}${proseVerification.appendedNote}`;
      }

      const activeDraft = activeRequirementDraftId ? await getRequirementDraftByIdAsync(activeRequirementDraftId) : null;

      const finalResult: OrchestratorTurnResult = {
        conversationId: convId,
        projectId,
        createdProject,
        workflowState: projectId ? workflowState : 'IDLE',
        assistantMessage: assistantText,
        toolsExecuted,
        activeRequirementDraft: activeDraft,
        activeCalculationResult,
        savedAnalysisRunId,
        generatedReport,
        generatedCadModel,
        usage: totalUsage,
        model: providerResp.model,
        proseVerification: {
          status: proseVerification.status,
          unverifiedNumbers: proseVerification.unverifiedNumbers,
          verifiedCount: proseVerification.verifiedCount,
        },
        limitReached,
        roundsUsed,
      };

      if (projectId && convId) {
        await this.saveConversationStatePg({
          conversationId: convId,
          projectId: projectId!,
          userId: authUser.id,
          workflowState,
          activeRequirementDraftId,
          activeCalculationDraftId,
          providerHistory: history,
          lastError: null,
        });

        await addMessagePg(convId, {
          id: `msg-${randomUUID().slice(0, 12)}`,
          role: 'assistant',
          content: assistantText,
          timestamp: new Date().toISOString(),
          type: activeCalculationResult ? 'calculation' : 'text',
          engineeringResult: activeCalculationResult || undefined,
          operationState: workflowState,
          toolExecutionLogs: toolsExecuted,
          // Persisted to the messages.prose_verification column (PG v6,
          // mirroring SQLite migration 032).
          proseVerification: {
            status: proseVerification.status,
            unverifiedCount: proseVerification.unverifiedNumbers.length,
            verifiedCount: proseVerification.verifiedCount,
          },
        });

        if (idempKey) {
          await recordIdempotencyResultPg({
            scope: 'mvp_chat_turn',
            workspaceId,
            userId: authUser.id,
            idempotencyKey: idempKey,
            entityId: projectId,
            response: finalResult,
          });
        }

        await finishAgentExecutionPg(agentExecutionId, 'completed', `State=${workflowState}, tools=${toolsExecuted.length}`);
      }

      return finalResult;
    } catch (err: any) {
      const classified =
        err instanceof LLMProviderError
          ? err
          : new LLMProviderError('UNKNOWN_ERROR', err?.message || 'Agent orchestration failed.', 'gemini', 500, false);

      if (projectId && convId) {
        await this.saveConversationStatePg({
          conversationId: convId,
          projectId,
          userId: authUser.id,
          workflowState: 'ERROR',
          activeRequirementDraftId,
          activeCalculationDraftId,
          providerHistory: prevState.providerHistory,
          lastError: `${classified.code}: ${classified.message}`,
        }).catch(() => undefined);
      }

      if (agentExecutionId) {
        await finishAgentExecutionPg(agentExecutionId, 'failed', `${classified.code}: ${classified.message}`);
      }
      throw classified;
    }
  }
}

export const mvpAgentOrchestrator = new AgentOrchestrator();
