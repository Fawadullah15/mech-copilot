import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { env } from '../../config/env.js';
import { checkProjectPermission, type AuthUser } from '../authService.js';
import { createConversation, getConversationById, addMessage } from '../conversationService.js';
import { finishAgentExecution, startAgentExecution } from '../toolExecutionService.js';
import { redactSecrets } from '../../utils/security.js';
import { createLLMProvider } from '../providers/providerFactory.js';
import { LLMProviderError, type LLMProvider, type ProviderToolResult } from '../providers/types.js';
import { SHAFT_AGENT_SYSTEM_INSTRUCTION_V1 } from './systemInstruction.js';
import {
  confirmRequirementDraft,
  executeMvpShaftTool,
  getRequirementDraftById,
  MVP_TOOL_PERMISSIONS,
  mvpShaftToolDeclarations,
} from './mvpShaftTools.js';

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
  projectId: string;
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
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  model: string;
}

const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_STEPS = 40;

export class AgentOrchestrator {
  private readonly providerFactory: () => LLMProvider;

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
    projectId: string;
    conversationId?: string;
    userMessage: string;
  }): Promise<OrchestratorTurnResult> {
    const { authUser, projectId } = params;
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

    // 1. Verify project ownership / access
    const access = checkProjectPermission(authUser, projectId, 'read');
    if (!access.allowed) {
      throw new LLMProviderError('AUTH_ERROR', access.reason || 'Access denied', 'gemini', access.status, false);
    }

    // 2. Ensure conversation belongs to this project
    const convId = params.conversationId?.trim() || `conv-${projectId}-${randomUUID().slice(0, 8)}`;
    const existingConv = getConversationById(convId);
    if (existingConv && existingConv.projectId !== projectId) {
      throw new LLMProviderError('AUTH_ERROR', 'Conversation does not belong to target project.', 'gemini', 403, false);
    }
    if (!existingConv) {
      createConversation(convId, projectId, 'Shaft Engineering Copilot', new Date().toISOString(), authUser.id, {
        workspaceId: authUser.workspaceIds[0] || 'ws-default',
      });
    }

    // 3. Persist visible user message
    const userMsgId = `msg-${randomUUID().slice(0, 12)}`;
    addMessage(convId, {
      id: userMsgId,
      role: 'user',
      content: messageText,
      timestamp: new Date().toISOString(),
    });

    const prevState = this.getConversationState(convId, projectId, authUser.id);
    const userConfirmedReportRequest = /\b(report|pdf|json|export|generate report)\b/i.test(messageText);

    const agentExecutionId =
      startAgentExecution({
        conversationId: convId,
        projectId,
        userId: authUser.id,
        operationName: 'mvp_shaft_copilot',
      }) || '';

    const provider = this.providerFactory();
    const maxRounds = Math.max(1, Math.min(10, Number(env.GEMINI_MAX_TOOL_ROUNDS) || 6));

    let workflowState: AgentWorkflowState =
      prevState.workflowState === 'IDLE' ? 'COLLECTING_INPUTS' : prevState.workflowState;
    let activeRequirementDraftId = prevState.activeRequirementDraft?.id ?? null;
    let activeCalculationDraftId = prevState.activeCalculationDraftId;
    let activeCalculationResult: any = null;
    let savedAnalysisRunId: string | null = null;
    let generatedReport: any = null;
    const toolsExecuted: OrchestratorTurnResult['toolsExecuted'] = [];
    const seenToolSignatures = new Set<string>();

    try {
      const contextualUserPrompt = `[ProjectID: ${projectId}] [WorkflowState: ${workflowState}]${
        activeRequirementDraftId ? ` [ActiveDraftID: ${activeRequirementDraftId}]` : ''
      }\n${messageText}`;

      let providerResp = await provider.generateTurn({
        conversationId: convId,
        userMessage: contextualUserPrompt,
        history: prevState.providerHistory,
        systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
        tools: mvpShaftToolDeclarations,
      });

      let history = providerResp.updatedHistory;
      let totalUsage = providerResp.usage;

      for (let round = 0; round < maxRounds && providerResp.toolCalls.length > 0; round++) {
        const toolResults: ProviderToolResult[] = [];

        for (const call of providerResp.toolCalls) {
          const sig = `${call.name}:${JSON.stringify(call.arguments)}`;
          if (seenToolSignatures.has(sig)) {
            const dupErr = {
              ok: false,
              tool: call.name,
              error: { code: 'DUPLICATE_TOOL_CALL', message: 'Identical tool call repeated in same turn.' },
            };
            this.recordToolAudit(agentExecutionId, call.name, call.arguments, dupErr);
            toolsExecuted.push({ tool: call.name, ok: false, errorCode: 'DUPLICATE_TOOL_CALL' });
            toolResults.push({ callId: call.id, name: call.name, result: dupErr });
            continue;
          }
          seenToolSignatures.add(sig);

          const outcome = executeMvpShaftTool(call.name, call.arguments, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            userConfirmedReportRequest,
          });

          this.recordToolAudit(agentExecutionId, call.name, call.arguments, outcome);
          toolsExecuted.push({
            tool: call.name,
            ok: outcome.ok,
            errorCode: outcome.error?.code,
            dataSummary: outcome.ok ? outcome.data : outcome.error,
          });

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

      const assistantText =
        providerResp.assistantText ||
        'Engineering workflow step completed. Review the structured output above.';

      const activeDraft = activeRequirementDraftId ? getRequirementDraftById(activeRequirementDraftId) : null;

      runInTransaction(getDb(), () => {
        this.saveConversationState({
          conversationId: convId,
          projectId,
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
        });
      });

      finishAgentExecution(agentExecutionId, 'completed', `State=${workflowState}, tools=${toolsExecuted.length}`);

      return {
        conversationId: convId,
        projectId,
        workflowState,
        assistantMessage: assistantText,
        toolsExecuted,
        activeRequirementDraft: activeDraft,
        activeCalculationResult,
        savedAnalysisRunId,
        generatedReport,
        usage: totalUsage,
        model: providerResp.model,
      };
    } catch (err: any) {
      const classified =
        err instanceof LLMProviderError
          ? err
          : new LLMProviderError('UNKNOWN_ERROR', err?.message || 'Agent orchestration failed.', 'gemini', 500, false);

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

      finishAgentExecution(agentExecutionId, 'failed', `${classified.code}: ${classified.message}`);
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
}

export const mvpAgentOrchestrator = new AgentOrchestrator();
