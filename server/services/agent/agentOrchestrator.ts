import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { env } from '../../config/env.js';
import { checkProjectPermission, type AuthUser } from '../authService.js';
import { createConversation, getConversationById, addMessage } from '../conversationService.js';
import { getIdempotencyRecord, recordIdempotencyResult } from '../idempotencyService.js';
import { finishAgentExecution, startAgentExecution } from '../toolExecutionService.js';
import { redactSecrets } from '../../utils/security.js';
import { createLLMProvider } from '../providers/providerFactory.js';
import { LLMProviderError, type LLMProvider, type ProviderResponse, type ProviderToolResult } from '../providers/types.js';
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
import { isPostgresEnabled, pgExecute, pgQuery } from '../../db/pgClient.js';
import {
  applyCorrection,
  emptyRequirements,
  extractRequirements,
  finalizeRequirements,
  mergeProjectParameters,
  mergeRequirements,
  summarizeRequirements,
  type MaterialRequirementValue,
  type RequirementField,
  type StructuredRequirements,
} from '../requirementsEngine.js';
import { resourceService } from '../resourceService.js';
import { analysisService } from '../analysisService.js';
import { getAnalysisRunByIdPg } from '../pgCoreService.js';
import { getProjectById } from '../projectService.js';
import { getProjectByIdPg } from '../projectPgService.js';
import { checkProjectPermissionPg } from '../authPgService.js';
import {
  addMessagePg,
  createConversationPg,
  finishAgentExecutionPg,
  getAgentConversationStateRowPg,
  getConversationByIdPg,
  getIdempotencyRecordPg,
  getRequirementDraftByIdPg,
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
  /**
   * Deterministic structured requirements state after this turn
   * (requirementsEngine): fields with provenance, missing inputs,
   * focused questions, conflicts, fields changed by this message, and
   * analysis runs invalidated by those changes.
   */
  requirements?: {
    fields: StructuredRequirements['fields'];
    sections?: StructuredRequirements['sections'];
    operation: StructuredRequirements['operation'];
    missing: RequirementField[];
    questions: string[];
    conflicts: string[];
    limitations: string[];
    changedFields: RequirementField[];
    staleAnalysisRunIds: string[];
    summary: string;
  };
}

const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_STEPS = 40;

function parseRequirementsJson(raw: unknown): StructuredRequirements | null {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || !parsed.fields) return null;
    const req: StructuredRequirements = {
      fields: parsed.fields || {},
      sections: parsed.sections,
      operation: parsed.operation || 'unknown',
      missing: [],
      conflicts: [],
      questions: [],
      limitations: [],
      lastSavedAnalysisRunId: parsed.lastSavedAnalysisRunId ?? null,
    } as StructuredRequirements;
    return finalizeRequirements(req);
  } catch {
    return null;
  }
}

function enrichMaterialVerification(req: StructuredRequirements): StructuredRequirements {
  const matField = req.fields.material;
  if (!matField) return req;
  const mat = matField.value as MaterialRequirementValue;
  if (!mat.materialId) return req;
  try {
    const dbMat: any = resourceService.getMaterialById(mat.materialId);
    if (dbMat) {
      const hasSource = Boolean(dbMat.sourceCitation || dbMat.specification || dbMat.sourceId);
      mat.verified =
        dbMat.verificationStatus === 'verified' && hasSource && Boolean(dbMat.designation) && Boolean(dbMat.condition);
      if (!mat.name) mat.name = dbMat.name;
    }
  } catch {
    // Catalog lookup failure leaves verification unknown; never guessed.
  }
  return finalizeRequirements(req);
}

interface RequirementsTurnOutcome {
  requirements: StructuredRequirements;
  changedFields: RequirementField[];
}

function processRequirementsMessage(
  messageText: string,
  previous: StructuredRequirements | null,
  projectParameters: Record<string, any> | null
): RequirementsTurnOutcome {
  const extracted = extractRequirements(messageText);
  const { merged, changedFields } = mergeRequirements(previous, extracted);
  let requirements = merged;
  const correction = applyCorrection(messageText, merged);
  if (correction) {
    requirements = correction.updated;
    if (!changedFields.includes(correction.changedField)) changedFields.push(correction.changedField);
  }
  requirements = mergeProjectParameters(requirements, projectParameters);
  requirements = enrichMaterialVerification(requirements);
  if (previous?.lastSavedAnalysisRunId) {
    requirements.lastSavedAnalysisRunId = previous.lastSavedAnalysisRunId;
  }
  return { requirements, changedFields };
}

function requirementsTurnBlock(outcome: RequirementsTurnOutcome, staleAnalysisRunIds: string[]) {
  const { requirements, changedFields } = outcome;
  return {
    fields: requirements.fields,
    sections: requirements.sections,
    operation: requirements.operation,
    missing: requirements.missing,
    questions: requirements.questions,
    conflicts: requirements.conflicts,
    limitations: requirements.limitations,
    changedFields,
    staleAnalysisRunIds,
    summary: summarizeRequirements(requirements),
  };
}

function requirementsAssistantNote(
  outcome: RequirementsTurnOutcome,
  staleAnalysisRunIds: string[]
): string {
  const notes: string[] = [];
  const { requirements, changedFields } = outcome;
  if (staleAnalysisRunIds.length > 0) {
    notes.push(
      `Inputs changed (${changedFields.join(', ')}), so previous analysis result(s) ${staleAnalysisRunIds.join(', ')} are now marked outdated and must not be used. Recalculation is required before any PASS claim or CAD generation from those results.`
    );
  }
  if (requirements.conflicts.length > 0) {
    notes.push(...requirements.conflicts);
  }
  if (requirements.missing.length > 0 && requirements.questions.length > 0) {
    notes.push(`To continue the ${requirements.operation === 'verify' ? 'verification' : 'design'}, I still need: ${requirements.questions.join(' ')}`);
  }
  return notes.length ? `\n\n${notes.join(' ')}` : '';
}

/**
 * Deterministic fallback turn used when the AI provider is unavailable
 * (not configured, auth, rate limit, timeout, network). The engineering
 * workflow must not dead-end: requirements are still collected, missing
 * inputs are asked for, and complete requirements are validated into a
 * confirmable draft through the same tool path the model would use.
 * No numbers are invented; every value comes from the requirements state.
 */
function isProviderUnavailable(err: unknown): boolean {
  if (!(err instanceof LLMProviderError)) return false;
  return ['AI_NOT_CONFIGURED', 'AUTH_ERROR', 'RATE_LIMIT', 'AI_QUOTA_EXCEEDED', 'TIMEOUT', 'NETWORK_ERROR', 'INVALID_MODEL'].includes(err.code);
}

function requirementsToValidateArgs(req: StructuredRequirements): Record<string, any> {
  const f = req.fields;
  const num = (field: RequirementField) => {
    const v = f[field]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const material = (f.material?.value || {}) as MaterialRequirementValue;
  const args: Record<string, any> = {
    operation: req.operation === 'unknown' ? (num('diameter') !== undefined ? 'size_and_verify' : 'size') : req.operation,
  };
  if (num('power') !== undefined) { args.powerValue = num('power'); args.powerUnit = f.power?.unit || 'kW'; }
  if (num('speed') !== undefined) { args.rotationalSpeedValue = num('speed'); args.rotationalSpeedUnit = f.speed?.unit || 'RPM'; }
  if (num('torque') !== undefined) { args.torqueValue = num('torque'); args.torqueUnit = f.torque?.unit || 'Nm'; }
  else if (num('power') !== undefined && num('speed') !== undefined) {
    // Derived torque (deterministic, T = 60P/2πN) — the draft validator
    // requires an explicit torque; provenance stays CALCULATED via the
    // requirements state, never USER_PROVIDED.
    const powerW = (f.power?.unit === 'W' ? num('power')! : num('power')! * 1000);
    const speedRpm = f.speed?.unit === 'rad/s' ? (num('speed')! * 60) / (2 * Math.PI) : num('speed')!;
    args.torqueValue = (60 * powerW) / (2 * Math.PI * speedRpm);
    args.torqueUnit = 'Nm';
  }
  if (num('bendingMoment') !== undefined) { args.bendingMomentValue = num('bendingMoment'); args.bendingMomentUnit = f.bendingMoment?.unit || 'Nm'; }
  else if (num('transverseForce') !== undefined && num('length') !== undefined) {
    // Simply-supported midspan model used by the engine: M = F·L/4.
    args.bendingMomentValue = (num('transverseForce')! * (num('length')! / 1000)) / 4;
    args.bendingMomentUnit = 'Nm';
  } else {
    // No bending load supplied: pure-torsion case (explicit 0). The
    // requirements limitations already state bending is not evaluated;
    // draft provenance records this as an assumption, not user input.
    args.bendingMomentValue = 0;
    args.bendingMomentUnit = 'Nm';
  }
  if (num('diameter') !== undefined) { args.diameterValue = num('diameter'); args.diameterUnit = 'mm'; }
  if (material.materialId) args.materialId = material.materialId;
  if (material.yieldStrengthMPa !== undefined) {
    args.explicitYieldStrengthMPa = material.yieldStrengthMPa;
    if (material.name) args.explicitMaterialName = material.name;
    args.explicitMaterialSource = 'user-confirmed in conversation';
  }
  if (num('targetSafetyFactor') !== undefined) args.requiredSafetyFactor = num('targetSafetyFactor');
  return args;
}

function requirementsToRunArgs(req: StructuredRequirements): Record<string, any> {
  const f = req.fields;
  const num = (field: RequirementField) => {
    const v = f[field]?.value;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };
  const material = (f.material?.value || {}) as MaterialRequirementValue;
  const args: Record<string, any> = {};
  if (num('power') !== undefined) args.powerKw = f.power?.unit === 'W' ? num('power')! / 1000 : f.power?.unit === 'hp' ? num('power')! * 0.7457 : num('power');
  if (num('speed') !== undefined) args.speedRpm = f.speed?.unit === 'rad/s' ? (num('speed')! * 60) / (2 * Math.PI) : num('speed');
  if (num('torque') !== undefined) args.torqueNm = num('torque');
  if (num('bendingMoment') !== undefined) args.bendingMomentNm = num('bendingMoment');
  if (num('transverseForce') !== undefined) { args.transverseForceN = num('transverseForce'); if (num('length') !== undefined) args.spanMm = num('length'); }
  if (num('axialForce') !== undefined) args.axialForceN = num('axialForce');
  if (num('diameter') !== undefined) args.diameterMm = num('diameter');
  if (num('length') !== undefined) args.lengthMm = num('length');
  if (req.sections?.length) args.sections = req.sections.map((s) => ({ diameterMm: s.diameterMm, lengthMm: s.lengthMm }));
  if (material.materialId) args.materialId = material.materialId;
  if (material.yieldStrengthMPa !== undefined) {
    args.manualYieldStrengthMPa = material.yieldStrengthMPa;
    if (material.name) args.manualMaterialName = material.name;
  }
  if (num('targetSafetyFactor') !== undefined) args.targetSafetyFactor = num('targetSafetyFactor');
  const criterion = f.criterion?.value;
  if (criterion === 'Tresca') args.criterion = 'tresca';
  else if (criterion === 'von Mises') args.criterion = 'von_mises';
  return args;
}

function deterministicFallbackText(req: StructuredRequirements, draftCreated: boolean, hasProject: boolean): string {
  const lines: string[] = [
    'The AI provider is currently unavailable, so I am continuing in deterministic mode: your inputs are collected and validated by the engineering tools directly, with no values invented.',
    `Collected so far: ${summarizeRequirements(req)}.`,
  ];
  if (!hasProject) {
    lines.push('Select or create a project to save an analysis or generate CAD. General engineering questions can still be answered once the provider is back.');
  } else if (draftCreated) {
    lines.push('Your requirements are complete and validated. Use "Run shaft analysis" to confirm and execute the deterministic calculation; results will be saved to this project.');
  } else if (req.missing.length > 0) {
    lines.push('Please provide the missing information listed below and I will validate the complete requirement set.');
  } else {
    lines.push('Send "run the analysis" once the provider is available, or use the Engineering workspace to run the calculation now.');
  }
  return lines.join(' ');
}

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
        requirements: null as StructuredRequirements | null,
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
      requirements: parseRequirementsJson(row.requirements_json),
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
    requirements?: StructuredRequirements | null;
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
        provider_history_json, last_error, updated_at, requirements_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        workflow_state = excluded.workflow_state,
        active_requirement_draft_id = COALESCE(excluded.active_requirement_draft_id, agent_conversation_state.active_requirement_draft_id),
        active_calculation_draft_id = COALESCE(excluded.active_calculation_draft_id, agent_conversation_state.active_calculation_draft_id),
        provider_history_json = excluded.provider_history_json,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at,
        requirements_json = COALESCE(excluded.requirements_json, agent_conversation_state.requirements_json);`
    ).run(
      params.conversationId,
      params.projectId,
      params.userId,
      params.workflowState,
      params.activeRequirementDraftId ?? null,
      params.activeCalculationDraftId ?? null,
      JSON.stringify(redactSecrets(boundedHistory)),
      params.lastError ?? null,
      now,
      params.requirements ? JSON.stringify(params.requirements) : null
    );
  }

  /**
   * Mark saved shaft analyses outdated after requirement inputs changed
   * (same is_outdated mechanism updateProject uses). Returns the run ids
   * that were invalidated; empty when nothing was stale.
   */
  private markStaleAnalyses(projectId: string): string[] {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id FROM analysis_runs
         WHERE project_id = ? AND is_outdated = 0
           AND analysis_type IN ('shaft_design', 'shaft_static_design');`
      )
      .all(projectId) as Array<{ id: string }>;
    if (rows.length === 0) return [];
    db.prepare(
      `UPDATE analysis_runs SET is_outdated = 1
       WHERE project_id = ? AND is_outdated = 0
         AND analysis_type IN ('shaft_design', 'shaft_static_design');`
    ).run(projectId);
    return rows.map((r) => r.id);
  }

  private async markStaleAnalysesPg(projectId: string): Promise<string[]> {
    const rows = (await pgQuery(
      `SELECT id FROM analysis_runs
       WHERE project_id = $1 AND is_outdated = 0
         AND analysis_type IN ('shaft_design', 'shaft_static_design');`,
      [projectId]
    )) as Array<{ id: string }>;
    if (rows.length === 0) return [];
    await pgExecute(
      `UPDATE analysis_runs SET is_outdated = 1
       WHERE project_id = $1 AND is_outdated = 0
         AND analysis_type IN ('shaft_design', 'shaft_static_design');`,
      [projectId]
    );
    return rows.map((r) => r.id);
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
            requirements: null as StructuredRequirements | null,
          };
    const userConfirmedReportRequest = /\b(report|pdf|json|export|generate report)\b/i.test(messageText);
    const userConfirmedCadRequest =
      /\b(cad|3d|step|model|geometry)\b/i.test(messageText) &&
      /\b(generate|create|build|make|confirm|yes|proceed|export|render)\b/i.test(messageText);
    // Phase 6: material assignment requires the user's own clear choice
    // (an assign/select/use verb with a material reference), mirroring the
    // CAD confirmation gate.
    const userConfirmedMaterialAssignment =
      /\b(assign|select|use|apply|choose|set)\b/i.test(messageText) &&
      /(material|steel|alloy|stainless|aluminum|aluminium|cast iron|4140|1045|1020|4340|304|316|6061|7075|titanium|inconel|bronze)/i.test(messageText);


    // Deterministic requirements collection (Phase 5): extraction,
    // corrections, project merge and stale-result invalidation happen in
    // code before the model sees the turn.
    const projectParameters = projectId ? (getProjectById(projectId)?.parameters as Record<string, any>) || null : null;
    const requirementsOutcome = processRequirementsMessage(messageText, prevState.requirements, projectParameters);
    let staleAnalysisRunIds: string[] = [];
    if (
      projectId &&
      requirementsOutcome.changedFields.length > 0 &&
      prevState.requirements?.lastSavedAnalysisRunId
    ) {
      staleAnalysisRunIds = this.markStaleAnalyses(projectId);
    }

    const provider = this.providerFactory();
    const maxRounds = Math.max(1, Math.min(10, Number(env.GEMINI_MAX_TOOL_ROUNDS) || 6));
    // Serverless turn deadline: stop starting new tool rounds past this
    // budget so the turn always responds inside the platform limit.
    const turnStartedAt = Date.now();
    const turnDeadlineMs = Math.max(10000, Number((env as any).AGENT_TURN_DEADLINE_MS) || 40000);

    let workflowState: AgentWorkflowState =
      prevState.workflowState === 'IDLE' ? 'COLLECTING_INPUTS' : prevState.workflowState;
    if (staleAnalysisRunIds.length > 0) workflowState = 'COLLECTING_INPUTS';
    else if (requirementsOutcome.requirements.missing.length > 0 && workflowState === 'COLLECTING_INPUTS') {
      workflowState = 'NEEDS_CLARIFICATION';
    }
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
      } [StructuredRequirements: ${summarizeRequirements(requirementsOutcome.requirements)}]${
        staleAnalysisRunIds.length ? ` [StaleAnalysisRunIds: ${staleAnalysisRunIds.join(',')}]` : ''
      }\nUse the structured requirements above as the source of truth for known inputs; ask only for fields listed as missing, never re-ask known values, and never invent values.\n${messageText}`;

      let providerResp: ProviderResponse;
      try {
        providerResp = await provider.generateTurn({
          conversationId: convId || `pre-${randomUUID().slice(0, 8)}`,
          userMessage: contextualUserPrompt,
          history: prevState.providerHistory,
          systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
          tools: mvpShaftToolDeclarations,
        });
      } catch (providerErr) {
        if (!isProviderUnavailable(providerErr)) throw providerErr;
        let draftCreated = false;
        if (projectId && convId && requirementsOutcome.requirements.missing.length === 0) {
          const validateArgs = requirementsToValidateArgs(requirementsOutcome.requirements);
          const outcome = executeMvpShaftTool('validate_shaft_requirements', validateArgs, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'validate_shaft_requirements', ok: outcome.ok, ...(outcome.ok ? {} : { errorCode: outcome.error?.code }) });
          executedToolOutputs.push(outcome);
          executedToolInputs.push({ tool: 'validate_shaft_requirements', arguments: validateArgs });
          if (outcome.ok && outcome.data?.requirementDraftId) {
            activeRequirementDraftId = outcome.data.requirementDraftId;
            draftCreated = outcome.data.validationStatus === 'VALID';
            workflowState = draftCreated ? 'AWAITING_USER_CONFIRMATION' : 'NEEDS_CLARIFICATION';
          }
        }
        // Explicit run intent (UI confirm auto-execute or "run the
        // analysis"): execute the deterministic calculation now.
        const runIntent = /\brun\b|calculate|compute|confirm|proceed|execute/i.test(messageText) || Boolean(prevState.activeRequirementDraft?.confirmedAt);
        if (draftCreated && runIntent && projectId && convId) {
          try {
            const draftNow = getRequirementDraftById(activeRequirementDraftId!);
            if (draftNow && !draftNow.confirmedAt) {
              confirmRequirementDraft({ draftId: draftNow.id, fingerprint: draftNow.fingerprint, projectId, userId: authUser.id });
            }
          } catch { /* already confirmed or confirmable state changed; run tool validates independently */ }
          const runArgs = requirementsToRunArgs(requirementsOutcome.requirements);
          const runOutcome = executeMvpShaftTool('run_shaft_design', runArgs, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'run_shaft_design', ok: runOutcome.ok, ...(runOutcome.ok ? {} : { errorCode: runOutcome.error?.code }) });
          executedToolOutputs.push(runOutcome);
          executedToolInputs.push({ tool: 'run_shaft_design', arguments: runArgs });
          if (runOutcome.ok) {
            savedAnalysisRunId = runOutcome.data.runId || runOutcome.data.analysisRunId || null;
            activeCalculationResult = runOutcome.data;
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          }
        }
        // Explicit CAD intent with a current saved run: generate through
        // the Phase 4 pipeline.
        const cadIntent = /generate.*(cad|3d|model)|create.*(cad|3d model)|3d model/i.test(messageText);
        const cadSourceRunId = savedAnalysisRunId || (staleAnalysisRunIds.length === 0 ? requirementsOutcome.requirements.lastSavedAnalysisRunId : null);
        if (cadIntent && cadSourceRunId && projectId && convId) {
          const cadOutcome = executeMvpShaftTool('generate_cad_from_analysis', { analysisRunId: cadSourceRunId, wait: true }, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            userConfirmedCadRequest: true,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'generate_cad_from_analysis', ok: cadOutcome.ok, ...(cadOutcome.ok ? {} : { errorCode: cadOutcome.error?.code }) });
          executedToolOutputs.push(cadOutcome);
          if (cadOutcome.ok) generatedCadModel = cadOutcome.data;
        }
        const fallbackText = savedAnalysisRunId
          ? `The AI provider is currently unavailable, so the deterministic calculation was executed directly. Status: ${activeCalculationResult?.status || 'completed'}. Saved as analysis ${savedAnalysisRunId} in this project. Review the structured result panel for stresses, factor of safety, diameters and limitations.${generatedCadModel ? ' CAD geometry generation was started from this saved analysis; see the CAD status panel.' : ''}`
          : deterministicFallbackText(requirementsOutcome.requirements, draftCreated, Boolean(projectId));
        providerResp = {
          assistantText: fallbackText,
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: prevState.providerHistory,
          model: 'deterministic-fallback',
        };
      }

      let history = providerResp.updatedHistory;
      let totalUsage = providerResp.usage;
      let roundsUsed = 0;

      for (let round = 0; round < maxRounds && providerResp.toolCalls.length > 0 && Date.now() - turnStartedAt < turnDeadlineMs; round++) {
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
            userConfirmedMaterialAssignment,
            turnIdempotencyKey: idempKey || convId || undefined,
            requirementsState: requirementsOutcome.requirements,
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
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if (call.name === 'run_shaft_design' && outcome.ok) {
            savedAnalysisRunId = outcome.data.runId || outcome.data.analysisRunId || null;
            activeCalculationResult = outcome.data;
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if ((call.name === 'generate_cad_model' || call.name === 'generate_cad_from_analysis') && outcome.ok) {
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
          `Tool-round limit reached (${maxRounds} rounds${Date.now() - turnStartedAt >= turnDeadlineMs ? ', turn time budget exhausted' : ''}). The workflow stopped before the model finished; no final engineering conclusion is claimed.`,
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

      if (staleAnalysisRunIds.length > 0 && !savedAnalysisRunId) {
        // No fresh calculation replaced the invalidated one this turn:
        // never present the stale result as current.
        activeCalculationResult = null;
        activeCalculationDraftId = null;
      }

      // Deterministic prose verification: model text must not invent
      // numbers. Explanation turns verify against the conversation's saved
      // deterministic results and the structured requirements as well.
      const savedRunSnapshot =
        requirementsOutcome.requirements.lastSavedAnalysisRunId && staleAnalysisRunIds.length === 0
          ? analysisService.getAnalysisRunById(requirementsOutcome.requirements.lastSavedAnalysisRunId)
              ?.resultsSnapshot
          : undefined;
      const proseVerification = verifyCopilotProse({
        text: assistantText,
        toolOutputs: [
          ...(activeCalculationResult ? [...executedToolOutputs, activeCalculationResult] : executedToolOutputs),
          ...(savedRunSnapshot ? [{ tool: 'saved_analysis_result', ok: true, data: savedRunSnapshot }] : []),
          { tool: 'structured_requirements', ok: true, data: { fields: requirementsOutcome.requirements.fields } },
        ],
        toolInputs: executedToolInputs,
        userMessage: messageText,
        projectParameters: projectParameters ?? undefined,
      });
      if (proseVerification.replacementText) {
        assistantText = proseVerification.replacementText;
      } else if (proseVerification.appendedNote) {
        assistantText = `${assistantText}${proseVerification.appendedNote}`;
      }

      // Deterministic requirements note: missing inputs, conflicts and
      // stale-result invalidation are stated by code, not left to the model.
      // Appended after prose verification: it is code-generated text and
      // must never be replaced by the verifier.
      assistantText += requirementsAssistantNote(requirementsOutcome, staleAnalysisRunIds);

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
        requirements: requirementsTurnBlock(requirementsOutcome, staleAnalysisRunIds),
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
            requirements: requirementsOutcome.requirements,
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
          requirements: requirementsOutcome.requirements,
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
        requirements: null as StructuredRequirements | null,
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
      requirements: parseRequirementsJson(row.requirements_json),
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
    requirements?: StructuredRequirements | null;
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
      requirementsJson: params.requirements ? JSON.stringify(params.requirements) : undefined,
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
            requirements: null as StructuredRequirements | null,
          };
    const userConfirmedReportRequest = /\b(report|pdf|json|export|generate report)\b/i.test(messageText);
    const userConfirmedCadRequest =
      /\b(cad|3d|step|model|geometry)\b/i.test(messageText) &&
      /\b(generate|create|build|make|confirm|yes|proceed|export|render)\b/i.test(messageText);
    // Phase 6: material assignment requires the user's own clear choice
    // (an assign/select/use verb with a material reference), mirroring the
    // CAD confirmation gate.
    const userConfirmedMaterialAssignment =
      /\b(assign|select|use|apply|choose|set)\b/i.test(messageText) &&
      /(material|steel|alloy|stainless|aluminum|aluminium|cast iron|4140|1045|1020|4340|304|316|6061|7075|titanium|inconel|bronze)/i.test(messageText);


    const projectParameters = projectId
      ? ((await getProjectByIdPg(projectId))?.parameters as Record<string, any>) || null
      : null;
    const requirementsOutcome = processRequirementsMessage(messageText, prevState.requirements, projectParameters);
    let staleAnalysisRunIds: string[] = [];
    if (
      projectId &&
      requirementsOutcome.changedFields.length > 0 &&
      prevState.requirements?.lastSavedAnalysisRunId
    ) {
      staleAnalysisRunIds = await this.markStaleAnalysesPg(projectId);
    }

    const provider = this.providerFactory();
    const maxRounds = Math.max(1, Math.min(10, Number(env.GEMINI_MAX_TOOL_ROUNDS) || 6));
    // Serverless turn deadline: stop starting new tool rounds past this
    // budget so the turn always responds inside the platform limit.
    const turnStartedAt = Date.now();
    const turnDeadlineMs = Math.max(10000, Number((env as any).AGENT_TURN_DEADLINE_MS) || 40000);

    let workflowState: AgentWorkflowState =
      prevState.workflowState === 'IDLE' ? 'COLLECTING_INPUTS' : prevState.workflowState;
    if (staleAnalysisRunIds.length > 0) workflowState = 'COLLECTING_INPUTS';
    else if (requirementsOutcome.requirements.missing.length > 0 && workflowState === 'COLLECTING_INPUTS') {
      workflowState = 'NEEDS_CLARIFICATION';
    }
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
      } [StructuredRequirements: ${summarizeRequirements(requirementsOutcome.requirements)}]${
        staleAnalysisRunIds.length ? ` [StaleAnalysisRunIds: ${staleAnalysisRunIds.join(',')}]` : ''
      }\nUse the structured requirements above as the source of truth for known inputs; ask only for fields listed as missing, never re-ask known values, and never invent values.\n${messageText}`;

      let providerResp: ProviderResponse;
      try {
        providerResp = await provider.generateTurn({
          conversationId: convId || `pre-${randomUUID().slice(0, 8)}`,
          userMessage: contextualUserPrompt,
          history: prevState.providerHistory,
          systemInstruction: SHAFT_AGENT_SYSTEM_INSTRUCTION_V1,
          tools: mvpShaftToolDeclarations,
        });
      } catch (providerErr) {
        if (!isProviderUnavailable(providerErr)) throw providerErr;
        let draftCreated = false;
        if (projectId && convId && requirementsOutcome.requirements.missing.length === 0) {
          const validateArgs = requirementsToValidateArgs(requirementsOutcome.requirements);
          const outcome = await executeMvpShaftToolAsync('validate_shaft_requirements', validateArgs, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'validate_shaft_requirements', ok: outcome.ok, ...(outcome.ok ? {} : { errorCode: outcome.error?.code }) });
          executedToolOutputs.push(outcome);
          executedToolInputs.push({ tool: 'validate_shaft_requirements', arguments: validateArgs });
          if (outcome.ok && outcome.data?.requirementDraftId) {
            activeRequirementDraftId = outcome.data.requirementDraftId;
            draftCreated = outcome.data.validationStatus === 'VALID';
            workflowState = draftCreated ? 'AWAITING_USER_CONFIRMATION' : 'NEEDS_CLARIFICATION';
          }
        }
        const runIntent = /\brun\b|calculate|compute|confirm|proceed|execute/i.test(messageText) || Boolean(prevState.activeRequirementDraft?.confirmedAt);
        if (draftCreated && runIntent && projectId && convId) {
          try {
            const draftNow = await getRequirementDraftByIdPg(activeRequirementDraftId!);
            if (draftNow && !draftNow.confirmedAt) {
              await confirmRequirementDraftAsync({ draftId: draftNow.id, fingerprint: draftNow.fingerprint, projectId, userId: authUser.id });
            }
          } catch { /* run tool validates independently */ }
          const runArgs = requirementsToRunArgs(requirementsOutcome.requirements);
          const runOutcome = await executeMvpShaftToolAsync('run_shaft_design', runArgs, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'run_shaft_design', ok: runOutcome.ok, ...(runOutcome.ok ? {} : { errorCode: runOutcome.error?.code }) });
          executedToolOutputs.push(runOutcome);
          executedToolInputs.push({ tool: 'run_shaft_design', arguments: runArgs });
          if (runOutcome.ok) {
            savedAnalysisRunId = runOutcome.data.runId || runOutcome.data.analysisRunId || null;
            activeCalculationResult = runOutcome.data;
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          }
        }
        const cadIntent = /generate.*(cad|3d|model)|create.*(cad|3d model)|3d model/i.test(messageText);
        const cadSourceRunId = savedAnalysisRunId || (staleAnalysisRunIds.length === 0 ? requirementsOutcome.requirements.lastSavedAnalysisRunId : null);
        if (cadIntent && cadSourceRunId && projectId && convId) {
          const cadOutcome = await executeMvpShaftToolAsync('generate_cad_from_analysis', { analysisRunId: cadSourceRunId, wait: true }, {
            projectId,
            conversationId: convId,
            userId: authUser.id,
            userRole: authUser.role,
            workspaceIds: authUser.workspaceIds,
            userConfirmedCadRequest: true,
            requirementsState: requirementsOutcome.requirements,
          });
          toolsExecuted.push({ tool: 'generate_cad_from_analysis', ok: cadOutcome.ok, ...(cadOutcome.ok ? {} : { errorCode: cadOutcome.error?.code }) });
          executedToolOutputs.push(cadOutcome);
          if (cadOutcome.ok) generatedCadModel = cadOutcome.data;
        }
        const fallbackText = savedAnalysisRunId
          ? `The AI provider is currently unavailable, so the deterministic calculation was executed directly. Status: ${activeCalculationResult?.status || 'completed'}. Saved as analysis ${savedAnalysisRunId} in this project. Review the structured result panel for stresses, factor of safety, diameters and limitations.${generatedCadModel ? ' CAD geometry generation was started from this saved analysis; see the CAD status panel.' : ''}`
          : deterministicFallbackText(requirementsOutcome.requirements, draftCreated, Boolean(projectId));
        providerResp = {
          assistantText: fallbackText,
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: prevState.providerHistory,
          model: 'deterministic-fallback',
        };
      }

      let history = providerResp.updatedHistory;
      let totalUsage = providerResp.usage;
      let roundsUsed = 0;

      for (let round = 0; round < maxRounds && providerResp.toolCalls.length > 0 && Date.now() - turnStartedAt < turnDeadlineMs; round++) {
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
            userConfirmedMaterialAssignment,
            turnIdempotencyKey: idempKey || convId || undefined,
            requirementsState: requirementsOutcome.requirements,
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
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if (call.name === 'run_shaft_design' && outcome.ok) {
            savedAnalysisRunId = outcome.data.runId || outcome.data.analysisRunId || null;
            activeCalculationResult = outcome.data;
            requirementsOutcome.requirements.lastSavedAnalysisRunId = savedAnalysisRunId;
            workflowState = 'RESULT_SAVED';
          } else if ((call.name === 'generate_cad_model' || call.name === 'generate_cad_from_analysis') && outcome.ok) {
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
          `Tool-round limit reached (${maxRounds} rounds${Date.now() - turnStartedAt >= turnDeadlineMs ? ', turn time budget exhausted' : ''}). The workflow stopped before the model finished; no final engineering conclusion is claimed.`,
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

      if (staleAnalysisRunIds.length > 0 && !savedAnalysisRunId) {
        activeCalculationResult = null;
        activeCalculationDraftId = null;
      }

      const savedRunSnapshotPg =
        requirementsOutcome.requirements.lastSavedAnalysisRunId && staleAnalysisRunIds.length === 0
          ? (await getAnalysisRunByIdPg(requirementsOutcome.requirements.lastSavedAnalysisRunId))?.resultsSnapshot
          : undefined;
      const proseVerification = verifyCopilotProse({
        text: assistantText,
        toolOutputs: [
          ...(activeCalculationResult ? [...executedToolOutputs, activeCalculationResult] : executedToolOutputs),
          ...(savedRunSnapshotPg ? [{ tool: 'saved_analysis_result', ok: true, data: savedRunSnapshotPg }] : []),
          { tool: 'structured_requirements', ok: true, data: { fields: requirementsOutcome.requirements.fields } },
        ],
        toolInputs: executedToolInputs,
        userMessage: messageText,
        projectParameters: projectParameters ?? undefined,
      });
      if (proseVerification.replacementText) {
        assistantText = proseVerification.replacementText;
      } else if (proseVerification.appendedNote) {
        assistantText = `${assistantText}${proseVerification.appendedNote}`;
      }
      // Deterministic requirements note (code-generated; after verification).
      assistantText += requirementsAssistantNote(requirementsOutcome, staleAnalysisRunIds);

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
        requirements: requirementsTurnBlock(requirementsOutcome, staleAnalysisRunIds),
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
          requirements: requirementsOutcome.requirements,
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
          requirements: requirementsOutcome.requirements,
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
