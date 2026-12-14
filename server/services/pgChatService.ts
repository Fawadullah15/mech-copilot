import { randomUUID } from 'node:crypto';
import { pgExecute, pgQuery, pgQueryOne, pgWithTransaction } from '../db/pgClient.js';
import { materials as systemMaterials } from '../../src/data/materials.ts';

/**
 * Postgres-backed copilot persistence (Phase 5).
 *
 * Async equivalents of conversationService + the draft/state/idempotency/
 * execution/approval persistence used by the MVP shaft copilot. Row shapes
 * deliberately mirror the SQLite services so route/orchestrator code sees
 * identical objects in both modes. Postgres folds unquoted camel-case
 * column names to lowercase, so mapping reads both spellings.
 */

function parseJsonSafe<T>(raw: any, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapConversationRow(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.projectid ?? row.projectId,
    title: row.title,
    createdAt: row.createdat ?? row.createdAt,
    user_id: row.user_id ?? null,
    updated_at: row.updated_at ?? null,
    deleted_at: row.deleted_at ?? null,
    workspace_id: row.workspace_id ?? null,
    active_component_id: row.active_component_id ?? null,
    component_revision: row.component_revision ?? null,
    last_agent_execution_id: row.last_agent_execution_id ?? null,
    context_summary: row.context_summary ?? null,
  };
}

function mapMessageRow(row: any) {
  const structuredData = parseJsonSafe(row.structureddata ?? row.structuredData, undefined);
  const actions = parseJsonSafe(row.actions, undefined);
  const reasoningChain = parseJsonSafe(row.reasoningchain ?? row.reasoningChain, undefined);
  const engineeringResult = parseJsonSafe(row.engineeringresult ?? row.engineeringResult, undefined);
  const toolExecutionLogs = parseJsonSafe(row.tool_execution_logs, undefined);
  const requirements = parseJsonSafe(row.requirements, undefined);
  const proposedChange = parseJsonSafe(row.proposed_change, undefined);
  const proseVerification =
    parseJsonSafe(row.prose_verification, undefined) ??
    (structuredData && typeof structuredData === 'object' ? (structuredData as any).proseVerification : undefined);
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    timestamp: row.timestamp,
    ...(row.type ? { type: row.type } : {}),
    ...(structuredData !== undefined ? { structuredData } : {}),
    ...(actions !== undefined ? { actions } : {}),
    ...(reasoningChain !== undefined ? { reasoningChain } : {}),
    ...(row.saved ? { saved: true } : {}),
    ...(engineeringResult !== undefined ? { engineeringResult } : {}),
    ...(row.operation_state ? { operationState: row.operation_state } : {}),
    ...(toolExecutionLogs !== undefined ? { toolExecutionLogs } : {}),
    ...(requirements !== undefined ? { requirements } : {}),
    ...(proposedChange !== undefined ? { proposedChange } : {}),
    ...(proseVerification !== undefined ? { proseVerification } : {}),
  };
}

export async function getConversationsByProjectIdPg(projectId: string) {
  const rows = await pgQuery(
    'SELECT * FROM conversations WHERE projectId = $1 AND deleted_at IS NULL ORDER BY COALESCE(updated_at, createdAt) ASC;',
    [projectId]
  );
  return rows.map(mapConversationRow);
}

export async function getConversationByIdPg(id: string) {
  const row = await pgQueryOne('SELECT * FROM conversations WHERE id = $1 AND deleted_at IS NULL LIMIT 1;', [id]);
  return mapConversationRow(row);
}

export async function createConversationPg(
  id: string,
  projectId: string,
  title: string,
  createdAt: string,
  userId = 'user-default-owner',
  options?: { workspaceId?: string; activeComponentId?: string | null; componentRevision?: string | null }
) {
  let workspaceId = options?.workspaceId;
  if (!workspaceId) {
    const proj = await pgQueryOne('SELECT workspace_id FROM projects WHERE id = $1 LIMIT 1;', [projectId]);
    workspaceId = proj?.workspace_id || 'ws-default';
  }
  await pgExecute(
    `INSERT INTO conversations (
      id, projectId, title, createdAt, user_id, updated_at, workspace_id, active_component_id, component_revision
    ) VALUES ($1, $2, $3, $4, $5, $4, $6, $7, $8);`,
    [id, projectId, title, createdAt, userId, workspaceId, options?.activeComponentId || null, options?.componentRevision || null]
  );
  return {
    id,
    projectId,
    title,
    createdAt,
    userId,
    workspaceId,
    activeComponentId: options?.activeComponentId || null,
    componentRevision: options?.componentRevision || null,
  };
}

export async function updateConversationContextPg(
  conversationId: string,
  patch: {
    activeComponentId?: string | null;
    componentRevision?: string | null;
    lastAgentExecutionId?: string | null;
    contextSummary?: string | null;
  }
) {
  await pgExecute(
    `UPDATE conversations SET
       active_component_id = COALESCE($1, active_component_id),
       component_revision = COALESCE($2, component_revision),
       last_agent_execution_id = COALESCE($3, last_agent_execution_id),
       context_summary = COALESCE($4, context_summary),
       updated_at = $5
     WHERE id = $6;`,
    [
      patch.activeComponentId ?? null,
      patch.componentRevision ?? null,
      patch.lastAgentExecutionId ?? null,
      patch.contextSummary ?? null,
      new Date().toISOString(),
      conversationId,
    ]
  );
}

export async function getMessagesByConversationIdPg(conversationId: string) {
  const rows = await pgQuery('SELECT * FROM messages WHERE conversationId = $1 ORDER BY timestamp ASC;', [conversationId]);
  return rows.map(mapMessageRow);
}

export async function addMessagePg(conversationId: string, message: any) {
  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO messages (
        id, conversationId, role, content, timestamp, type, structuredData, actions,
        reasoningChain, saved, engineeringResult, operation_state, tool_execution_logs, requirements, proposed_change, prose_verification
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16);`,
      [
        message.id,
        conversationId,
        message.role,
        message.content,
        message.timestamp,
        message.type || null,
        message.structuredData ? JSON.stringify(message.structuredData) : null,
        message.actions ? JSON.stringify(message.actions) : null,
        message.reasoningChain ? JSON.stringify(message.reasoningChain) : null,
        message.saved ? 1 : 0,
        message.engineeringResult ? JSON.stringify(message.engineeringResult) : null,
        message.operationState || null,
        message.toolExecutionLogs ? JSON.stringify(message.toolExecutionLogs) : null,
        message.requirements ? JSON.stringify(message.requirements) : null,
        message.proposedChange ? JSON.stringify(message.proposedChange) : null,
        message.proseVerification ? JSON.stringify(message.proseVerification) : null,
      ]
    );
    await client.query('UPDATE conversations SET updated_at = $1 WHERE id = $2;', [new Date().toISOString(), conversationId]);
  });
  return message;
}

// ---------------------------------------------------------------------------
// Agent conversation state
// ---------------------------------------------------------------------------

export async function getAgentConversationStateRowPg(conversationId: string) {
  return pgQueryOne('SELECT * FROM agent_conversation_state WHERE conversation_id = $1 LIMIT 1;', [conversationId]);
}

export async function saveAgentConversationStatePg(params: {
  conversationId: string;
  projectId: string;
  userId: string;
  workflowState: string;
  activeRequirementDraftId?: string | null;
  activeCalculationDraftId?: string | null;
  providerHistoryJson: string;
  lastError?: string | null;
  requirementsJson?: string;
}) {
  await pgExecute(
    `INSERT INTO agent_conversation_state (
      conversation_id, project_id, user_id, workflow_state,
      active_requirement_draft_id, active_calculation_draft_id,
      provider_history_json, last_error, updated_at, requirements_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT(conversation_id) DO UPDATE SET
      workflow_state = EXCLUDED.workflow_state,
      active_requirement_draft_id = COALESCE(EXCLUDED.active_requirement_draft_id, agent_conversation_state.active_requirement_draft_id),
      active_calculation_draft_id = COALESCE(EXCLUDED.active_calculation_draft_id, agent_conversation_state.active_calculation_draft_id),
      provider_history_json = EXCLUDED.provider_history_json,
      last_error = EXCLUDED.last_error,
      updated_at = EXCLUDED.updated_at,
      requirements_json = COALESCE(EXCLUDED.requirements_json, agent_conversation_state.requirements_json);`,
    [
      params.conversationId,
      params.projectId,
      params.userId,
      params.workflowState,
      params.activeRequirementDraftId ?? null,
      params.activeCalculationDraftId ?? null,
      params.providerHistoryJson,
      params.lastError ?? null,
      new Date().toISOString(),
      params.requirementsJson ?? null,
    ]
  );
}

// ---------------------------------------------------------------------------
// Shaft requirement / calculation drafts
// ---------------------------------------------------------------------------

export function mapRequirementDraftRow(row: any) {
  if (!row) return null;
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    conversationId: row.conversation_id as string,
    userId: row.user_id as string,
    operation: row.operation as 'size' | 'verify' | 'size_and_verify',
    payload: parseJsonSafe(row.payload_json, {}),
    normalized: parseJsonSafe(row.normalized_json, {}),
    materialProvenance: parseJsonSafe(row.material_provenance_json, {}),
    missing: parseJsonSafe(row.missing_json, []),
    invalid: parseJsonSafe(row.invalid_json, []),
    unsupported: parseJsonSafe(row.unsupported_json, []),
    validationStatus: row.validation_status as 'VALID' | 'NEEDS_INPUT' | 'INVALID' | 'UNSUPPORTED',
    fingerprint: row.fingerprint as string,
    confirmedAt: (row.confirmed_at as string | null) || null,
    confirmedBy: (row.confirmed_by as string | null) || null,
    expiresAt: row.expires_at as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export async function getRequirementDraftByIdPg(draftId: string) {
  const row = await pgQueryOne('SELECT * FROM shaft_requirement_drafts WHERE id = $1 LIMIT 1;', [draftId]);
  return mapRequirementDraftRow(row);
}

export async function findReusableRequirementDraftPg(params: {
  conversationId: string;
  projectId: string;
  fingerprint: string;
  validationStatus: string;
}): Promise<string | null> {
  const row = await pgQueryOne(
    `SELECT id FROM shaft_requirement_drafts
     WHERE conversation_id = $1 AND project_id = $2 AND fingerprint = $3
       AND validation_status = $4 AND confirmed_at IS NULL AND expires_at > $5
     ORDER BY created_at DESC LIMIT 1;`,
    [params.conversationId, params.projectId, params.fingerprint, params.validationStatus, new Date().toISOString()]
  );
  return row?.id ?? null;
}

export async function insertRequirementDraftPg(draft: {
  id: string;
  projectId: string;
  conversationId: string;
  userId: string;
  operation: string;
  payload: unknown;
  normalized: unknown;
  materialProvenance: unknown;
  missing: unknown;
  invalid: unknown;
  unsupported: unknown;
  validationStatus: string;
  fingerprint: string;
  expiresAt: string;
}) {
  const now = new Date().toISOString();
  await pgExecute(
    `INSERT INTO shaft_requirement_drafts (
      id, project_id, conversation_id, user_id, operation, payload_json,
      normalized_json, material_provenance_json, missing_json, invalid_json,
      unsupported_json, validation_status, fingerprint, expires_at, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15);`,
    [
      draft.id,
      draft.projectId,
      draft.conversationId,
      draft.userId,
      draft.operation,
      JSON.stringify(draft.payload),
      JSON.stringify(draft.normalized ?? {}),
      JSON.stringify(draft.materialProvenance ?? {}),
      JSON.stringify(draft.missing ?? []),
      JSON.stringify(draft.invalid ?? []),
      JSON.stringify(draft.unsupported ?? []),
      draft.validationStatus,
      draft.fingerprint,
      draft.expiresAt,
      now,
    ]
  );
}

export async function confirmRequirementDraftPg(params: {
  draftId: string;
  fingerprint: string;
  projectId: string;
  userId: string;
}) {
  const draft = await getRequirementDraftByIdPg(params.draftId);
  if (!draft) throw new Error('DRAFT_NOT_FOUND');
  if (draft.projectId !== params.projectId || draft.userId !== params.userId) throw new Error('FORBIDDEN_DRAFT_ACCESS');
  if (new Date(draft.expiresAt).getTime() < Date.now()) throw new Error('DRAFT_EXPIRED');
  if (draft.validationStatus !== 'VALID') throw new Error('DRAFT_NOT_VALID');
  if (draft.fingerprint !== params.fingerprint) throw new Error('DRAFT_FINGERPRINT_MISMATCH');

  const now = new Date().toISOString();
  await pgWithTransaction(async (client) => {
    await client.query(
      'UPDATE shaft_requirement_drafts SET confirmed_at = $1, confirmed_by = $2, updated_at = $1 WHERE id = $3;',
      [now, params.userId, draft.id]
    );
    await client.query(
      `UPDATE agent_conversation_state SET workflow_state = 'CONFIRMED', updated_at = $1 WHERE conversation_id = $2;`,
      [now, draft.conversationId]
    );
  });
  return (await getRequirementDraftByIdPg(draft.id))!;
}

export async function insertCalculationDraftPg(draft: {
  id: string;
  requirementDraftId: string;
  projectId: string;
  conversationId: string;
  userId: string;
  solverName: string;
  solverVersion: string;
  result: unknown;
  expiresAt: string;
}) {
  await pgExecute(
    `INSERT INTO shaft_calculation_drafts (
      id, requirement_draft_id, project_id, conversation_id, user_id,
      solver_name, solver_version, result_json, expires_at, created_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);`,
    [
      draft.id,
      draft.requirementDraftId,
      draft.projectId,
      draft.conversationId,
      draft.userId,
      draft.solverName,
      draft.solverVersion,
      JSON.stringify(draft.result),
      draft.expiresAt,
      new Date().toISOString(),
    ]
  );
}

export async function getCalculationDraftPg(draftId: string) {
  return pgQueryOne('SELECT * FROM shaft_calculation_drafts WHERE id = $1 LIMIT 1;', [draftId]);
}

export async function markCalculationDraftCommittedPg(draftId: string, analysisRunId: string) {
  await pgExecute('UPDATE shaft_calculation_drafts SET committed_analysis_id = $1 WHERE id = $2;', [analysisRunId, draftId]);
}

// ---------------------------------------------------------------------------
// Idempotency (PG idempotency_keys; scope encodes workspace to preserve the
// SQLite (scope, workspace_id, key) uniqueness semantics)
// ---------------------------------------------------------------------------

export async function getIdempotencyRecordPg<T = any>(scope: string, workspaceId: string, idempotencyKey: string) {
  if (!idempotencyKey?.trim()) return null;
  const row = await pgQueryOne(
    'SELECT * FROM idempotency_keys WHERE scope = $1 AND COALESCE(workspace_id, $2) = $2 AND idempotency_key = $3 LIMIT 1;',
    [scope, workspaceId || 'ws-default', idempotencyKey.trim()]
  ).catch(() => null);
  if (!row) return null;
  return {
    id: row.id,
    scope: row.scope,
    workspaceId: row.workspace_id || workspaceId || 'ws-default',
    idempotencyKey: row.idempotency_key,
    entityId: row.entity_id || null,
    response: parseJsonSafe<T>(row.response_json, {} as T),
    createdAt: row.created_at,
  };
}

export async function recordIdempotencyResultPg(input: {
  scope: string;
  workspaceId: string;
  userId: string;
  idempotencyKey: string;
  requestHash?: string;
  entityId?: string | null;
  response: unknown;
}) {
  const key = input.idempotencyKey?.trim();
  if (!key) return;
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await pgExecute(
    `INSERT INTO idempotency_keys (
      id, scope, idempotency_key, request_hash, response_status, response_json,
      created_at, expires_at, workspace_id, user_id, entity_id
    ) VALUES ($1, $2, $3, $4, 200, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (scope, idempotency_key) DO NOTHING;`,
    [
      `idem-${randomUUID().slice(0, 12)}`,
      input.scope,
      key,
      input.requestHash || '',
      JSON.stringify(input.response ?? {}),
      now,
      expires,
      input.workspaceId || 'ws-default',
      input.userId || 'user-default-owner',
      input.entityId || null,
    ]
  ).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Agent executions / tool audit / audit log
// ---------------------------------------------------------------------------

export async function startAgentExecutionPg(params: {
  conversationId: string;
  projectId: string;
  userId: string;
  operationName: string;
}): Promise<string> {
  const id = `aexec-${randomUUID().slice(0, 12)}`;
  await pgExecute(
    `INSERT INTO agent_executions (id, conversation_id, project_id, user_id, operation_name, execution_status, started_at)
     VALUES ($1, $2, $3, $4, $5, 'attempted', $6);`,
    [id, params.conversationId, params.projectId, params.userId, params.operationName, new Date().toISOString()]
  ).catch(() => undefined);
  return id;
}

export async function finishAgentExecutionPg(id: string, status: 'completed' | 'failed', summary?: string) {
  if (!id) return;
  await pgExecute(
    'UPDATE agent_executions SET execution_status = $1, completed_at = $2, execution_summary = $3 WHERE id = $4;',
    [status, new Date().toISOString(), summary || null, id]
  ).catch(() => undefined);
}

export async function recordToolAuditPg(params: {
  agentExecutionId: string;
  toolName: string;
  category: string;
  permission: string;
  inputSummary: string;
  outputSummary: string;
  ok: boolean;
}) {
  const now = new Date().toISOString();
  await pgExecute(
    `INSERT INTO tool_executions (
      id, agent_execution_id, tool_name, category, permission,
      input_summary, output_summary, execution_status, started_at, completed_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9);`,
    [
      `texec-${randomUUID().slice(0, 12)}`,
      params.agentExecutionId,
      params.toolName,
      params.category,
      params.permission,
      params.inputSummary,
      params.outputSummary,
      params.ok ? 'success' : 'failed',
      now,
    ]
  ).catch(() => undefined);
}

export async function recordAuditEventPg(input: {
  userId?: string | null;
  projectId?: string | null;
  actionType: string;
  entityType: string;
  entityId?: string | null;
  actionSummary: string;
  metadata?: Record<string, any>;
  source?: string;
}) {
  await pgExecute(
    `INSERT INTO audit_logs (id, user_id, project_id, action_type, entity_type, entity_id, action_summary, metadata_json, timestamp, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);`,
    [
      `audit-${randomUUID().slice(0, 12)}`,
      input.userId || null,
      input.projectId || null,
      input.actionType,
      input.entityType,
      input.entityId || null,
      input.actionSummary,
      JSON.stringify(input.metadata || {}),
      new Date().toISOString(),
      input.source || 'api',
    ]
  ).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Tool approval requests (PG-backed records; execution boundary documented
// in chat route — registry tool execution remains SQLite-bound)
// ---------------------------------------------------------------------------

export function mapApprovalRow(row: any) {
  if (!row) return null;
  return {
    id: row.id,
    agentExecutionId: row.agent_execution_id || null,
    toolExecutionId: row.tool_execution_id || null,
    projectId: row.project_id || null,
    conversationId: row.conversation_id || null,
    provider: row.provider,
    requestedBy: row.requested_by,
    toolName: row.tool_name,
    category: row.category || null,
    permission: row.permission,
    arguments: parseJsonSafe(row.arguments_json, {}),
    status: row.status,
    proposedChange: parseJsonSafe(row.proposed_change_json, null),
    decisionBy: row.decision_by || null,
    decisionReason: row.decision_reason || null,
    decidedAt: row.decided_at || null,
    executionResult: parseJsonSafe(row.execution_result_json, null),
    executedAt: row.executed_at || null,
    createdAt: row.created_at,
  };
}

export async function listApprovalRequestsPg(projectId?: string) {
  const rows = projectId
    ? await pgQuery('SELECT * FROM tool_approval_requests WHERE project_id = $1 ORDER BY created_at DESC LIMIT 50;', [projectId])
    : await pgQuery('SELECT * FROM tool_approval_requests ORDER BY created_at DESC LIMIT 50;');
  return rows.map(mapApprovalRow);
}

export async function getApprovalRequestByIdPg(id: string) {
  const row = await pgQueryOne('SELECT * FROM tool_approval_requests WHERE id = $1 LIMIT 1;', [id]);
  return mapApprovalRow(row);
}

export async function decideApprovalRequestPg(
  id: string,
  decision: 'approved' | 'rejected',
  actor: { userId: string; reason?: string },
  executionResult?: unknown
) {
  const now = new Date().toISOString();
  await pgExecute(
    `UPDATE tool_approval_requests
     SET status = $1, decision_by = $2, decision_reason = $3, decided_at = $4,
         execution_result_json = $5, executed_at = $6
     WHERE id = $7;`,
    [
      decision,
      actor.userId,
      actor.reason || null,
      now,
      executionResult !== undefined ? JSON.stringify(executionResult) : null,
      executionResult !== undefined ? now : null,
      id,
    ]
  );
  return getApprovalRequestByIdPg(id);
}

// ---------------------------------------------------------------------------
// Material lookup for copilot tools (PG catalog first, static catalog
// fallback — same sources pgCoreService uses for analysis resolution)
// ---------------------------------------------------------------------------

export async function getMaterialByIdPg(id: string): Promise<any | null> {
  const row = await pgQueryOne('SELECT * FROM materials_catalog WHERE id = $1 LIMIT 1;', [id]).catch(() => null);
  if (row) {
    const props = parseJsonSafe<Record<string, any>>(row.properties_json, {});
    const elasticRaw = Number(row.elastic_modulus);
    return {
      id: row.id,
      name: row.name,
      category: row.category,
      designation: row.designation || props.designation || null,
      condition: row.condition || props.condition || null,
      specification: row.specification || props.specification || null,
      yieldStrength: Number(row.yield_strength),
      tensileStrength: Number(row.tensile_strength),
      elasticModulus: elasticRaw > 1000 ? elasticRaw / 1000 : elasticRaw,
      density: Number(row.density),
      poissonsRatio: row.poissons_ratio !== null && row.poissons_ratio !== undefined ? Number(row.poissons_ratio) : props.poissonsRatio ?? null,
      shearModulus: props.shearModulus ?? null,
      verificationStatus: row.verification_status || props.verificationStatus || 'unverified',
      sourceCitation: props.sourceCitation || row.specification || null,
      sourceOrganization: props.sourceOrganization || null,
      sourceId: row.source_id || null,
    };
  }
  const m = (systemMaterials as any[]).find((x: any) => x.id === id);
  if (!m) return null;
  return {
    id: m.id,
    name: m.name,
    category: m.category,
    designation: m.designation,
    condition: m.condition,
    specification: m.specification,
    yieldStrength: m.yieldStrength,
    tensileStrength: m.tensileStrength,
    elasticModulus: m.elasticModulus,
    density: m.density,
    poissonsRatio: m.poissonsRatio,
    shearModulus: m.shearModulus ?? null,
    verificationStatus: m.verificationStatus || 'unverified',
    sourceCitation: m.sourceCitation || null,
    sourceOrganization: null,
    sourceId: null,
  };
}

export async function searchMaterialsPg(query?: string): Promise<any[]> {
  const rows = query
    ? await pgQuery(
        `SELECT * FROM materials_catalog
         WHERE lower(name) LIKE $1 OR lower(COALESCE(designation,'')) LIKE $1 OR lower(category) LIKE $1
         ORDER BY name ASC LIMIT 25;`,
        [`%${query.toLowerCase()}%`]
      ).catch(() => [])
    : await pgQuery('SELECT * FROM materials_catalog ORDER BY name ASC LIMIT 25;').catch(() => []);
  if (rows.length > 0) {
    const out: any[] = [];
    for (const r of rows) {
      const m = await getMaterialByIdPg(r.id);
      if (m) out.push(m);
    }
    return out;
  }
  const q = (query || '').toLowerCase();
  return (systemMaterials as any[])
    .filter((m: any) => !q || String(m.name).toLowerCase().includes(q) || String(m.designation || '').toLowerCase().includes(q) || String(m.category).toLowerCase().includes(q))
    .slice(0, 25)
    .map((m: any) => ({
      id: m.id,
      name: m.name,
      category: m.category,
      designation: m.designation,
      condition: m.condition,
      yieldStrength: m.yieldStrength,
      verificationStatus: m.verificationStatus || 'unverified',
      sourceCitation: m.sourceCitation || m.specification || null,
    }));
}
