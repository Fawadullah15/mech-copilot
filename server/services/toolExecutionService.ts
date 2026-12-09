import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { runMigrations } from '../db/migrations.js';
import { executeEngineeringTool, getToolMetadata, type ToolPermissionLevel } from '../tools/engineeringTools.ts';
import { getProjectById } from './projectService.js';
import { checkProjectPermission, getUserById, type AuthUser, type UserRole } from './authService.js';
import { recordAuditEvent } from './auditService.js';
import { redactSecrets } from '../utils/security.js';
import { resolveShaftAnalysisInputs } from './shaftAnalysisInputService.js';
import type { ProposedEngineeringChange } from './providers/types.ts';

export type ProviderOrigin = 'gemini' | 'openai' | 'offline';
export type GateRole = UserRole | 'anonymous';

export interface ToolExecutionContext {
  projectId?: string;
  conversationId?: string;
  provider: ProviderOrigin;
  userId?: string;
  userRole?: GateRole;
  workspaceId?: string;
  workspaceIds?: string[];
  approvalRequestId?: string;
  workflowExecutionId?: string;
  agentExecutionId?: string;
  parameters?: Record<string, any>;
}

export interface GuardedToolOutcome {
  executed: boolean;
  awaitingApproval: boolean;
  blocked: boolean;
  error?: string;
  approvalRequestId?: string;
  agentExecutionId: string;
  toolExecutionId: string;
  proposedChange?: ProposedEngineeringChange;
  parsedResult: any;
  rawResult: string;
}

export interface ToolApprovalRecord {
  id: string;
  agentExecutionId: string | null;
  toolExecutionId: string | null;
  projectId: string | null;
  conversationId: string | null;
  provider: string;
  requestedBy: string;
  toolName: string;
  category: string | null;
  permission: ToolPermissionLevel;
  arguments: Record<string, any>;
  status: 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired';
  proposedChange: ProposedEngineeringChange | null;
  decisionBy: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  executionResult: any;
  executedAt: string | null;
  createdAt: string;
}

const MUTATION_ROLES: ReadonlySet<string> = new Set(['owner', 'administrator', 'engineer']);
const HIGH_IMPACT_ROLES: ReadonlySet<string> = new Set(['owner', 'administrator']);
const activeWorkflowTokens = new Set<string>();

export function registerWorkflowExecutionToken(workflowId: string): void {
  activeWorkflowTokens.add(workflowId);
}

export function clearWorkflowExecutionToken(workflowId: string): void {
  activeWorkflowTokens.delete(workflowId);
}

function safeStringifyRedacted(val: unknown): string {
  try {
    return JSON.stringify(redactSecrets(val));
  } catch {
    return '{}';
  }
}

function buildProposedChangeForTool(
  toolName: string,
  args: Record<string, any>,
  permission: ToolPermissionLevel,
  projectId?: string
): ProposedEngineeringChange {
  const proj = projectId ? getProjectById(projectId) : null;
  const currentParams = proj?.parameters || {};
  const changes: Array<{ field: string; current: any; proposed: any; unit?: string }> = [];

  if (toolName === 'set_shaft_diameter' || toolName === 'update_shaft_dimensions' || toolName === 'update_project' || toolName === 'update_project_parameters') {
    const newD = args.diameterMm ?? args.diameter;
    if (newD !== undefined && newD !== currentParams.diameter) {
      changes.push({ field: 'diameter', current: currentParams.diameter ?? 'unset', proposed: newD, unit: 'mm' });
    }
    const newL = args.lengthMm ?? args.length;
    if (newL !== undefined && newL !== currentParams.length) {
      changes.push({ field: 'length', current: currentParams.length ?? 'unset', proposed: newL, unit: 'mm' });
    }
    const newT = args.torqueNm ?? args.torque;
    if (newT !== undefined && newT !== currentParams.torque) {
      changes.push({ field: 'torque', current: currentParams.torque ?? 'unset', proposed: newT, unit: 'N·m' });
    }
    const newF = args.radialForceN ?? args.force;
    if (newF !== undefined && newF !== currentParams.force) {
      changes.push({ field: 'force', current: currentParams.force ?? 'unset', proposed: newF, unit: 'N' });
    }
    const newRpm = args.rpm;
    if (newRpm !== undefined && newRpm !== currentParams.rpm) {
      changes.push({ field: 'rpm', current: currentParams.rpm ?? 'unset', proposed: newRpm, unit: 'RPM' });
    }
    const newFos = args.safetyFactor;
    if (newFos !== undefined && newFos !== currentParams.safetyFactor) {
      changes.push({ field: 'safetyFactor', current: currentParams.safetyFactor ?? 'unset', proposed: newFos, unit: 'x' });
    }
    const newMat = args.materialId;
    if (newMat !== undefined && newMat !== currentParams.materialId) {
      changes.push({ field: 'materialId', current: currentParams.materialId ?? 'unset', proposed: newMat });
    }
  } else if (toolName === 'select_material' || toolName === 'set_material' || toolName === 'update_material_selection') {
    changes.push({
      field: 'materialId',
      current: currentParams.materialId ?? 'unset',
      proposed: args.materialId,
    });
  } else {
    for (const [k, v] of Object.entries(args)) {
      if (k === 'projectId') continue;
      changes.push({ field: k, current: currentParams[k] ?? '—', proposed: v });
    }
  }

  return {
    type:
      permission === 'HIGH_IMPACT'
        ? 'high_impact_operation'
        : toolName.includes('material')
        ? 'proposed_material_change'
        : toolName.includes('diameter') || toolName.includes('dimension') || toolName.includes('geometry')
        ? 'proposed_dimension_change'
        : 'proposed_geometry_update',
    toolName,
    title: `Approve ${toolName.replace(/_/g, ' ')}`,
    description: `Execution of "${toolName}" requires engineering confirmation before modifying workspace/database state.`,
    permission,
    requiresApproval: true,
    parameter: changes[0]?.field,
    currentValue: changes[0]?.current,
    proposedValue: changes[0]?.proposed,
    unit: changes[0]?.unit,
    changes,
    payload: redactSecrets(args),
  };
}

function ensureExecutionTables(database: DatabaseSync): void {
  const row = database
    .prepare("SELECT 1 as ok FROM sqlite_master WHERE type='table' AND name='agent_executions' LIMIT 1;")
    .get() as { ok: number } | undefined;
  if (!row) {
    runMigrations(database);
  }
}

export function startAgentExecution(
  opts: {
    conversationId?: string;
    projectId?: string;
    userId: string;
    operationName: string;
  },
  database: DatabaseSync = getDb()
): string {
  if (!opts.userId || !opts.userId.trim()) {
    throw new Error('Authenticated user ID is required to start an agent execution.');
  }
  ensureExecutionTables(database);
  const id = `agx-${randomUUID().slice(0, 12)}`;
  const now = new Date().toISOString();
  // Validate FK references before inserting so transient test projects/conversations never throw FK violations
  const safeProjId = opts.projectId && getProjectById(opts.projectId, true, database) ? opts.projectId : null;
  const safeConvId =
    opts.conversationId &&
    database.prepare('SELECT id FROM conversations WHERE id = ? LIMIT 1;').get(opts.conversationId)
      ? opts.conversationId
      : null;

  database
    .prepare(
      `INSERT INTO agent_executions (id, conversation_id, project_id, user_id, operation_name, execution_status, started_at)
       VALUES (?, ?, ?, ?, ?, 'attempted', ?);`
    )
    .run(id, safeConvId, safeProjId, opts.userId, opts.operationName, now);

  return id;
}

export function finishAgentExecution(
  agentExecutionId: string,
  status: 'attempted' | 'completed' | 'awaiting_approval' | 'approved' | 'rejected' | 'executed' | 'failed' | 'interrupted',
  summary: string,
  database: DatabaseSync = getDb()
): void {
  const now = new Date().toISOString();
  database
    .prepare(
      `UPDATE agent_executions
       SET execution_status = ?, completed_at = ?, execution_summary = ?
       WHERE id = ?;`
    )
    .run(status, now, redactSecrets(summary), agentExecutionId);
}

/**
 * Centralized, non-bypassable execution & permission gate for ALL AI tools
 * across Gemini, OpenAI, Offline, and EngineeringAgent paths.
 */
export function executeGuardedTool(
  toolName: string,
  rawArgs: string | Record<string, any>,
  ctx: ToolExecutionContext,
  database: DatabaseSync = getDb()
): GuardedToolOutcome {
  if (!ctx.userId || !ctx.userId.trim()) {
    const error = 'Authenticated user context is required before any engineering tool can execute.';
    const rawResult = JSON.stringify({ error });
    return {
      executed: false,
      awaitingApproval: false,
      blocked: true,
      error,
      agentExecutionId: ctx.agentExecutionId || '',
      toolExecutionId: '',
      parsedResult: { error },
      rawResult,
    };
  }
  ensureExecutionTables(database);
  const meta = getToolMetadata(toolName);
  const now = new Date().toISOString();
  const effectiveUserId = ctx.userId;
  const effectiveRole: GateRole = ctx.userRole || 'viewer';

  let parsedArgs: Record<string, any>;
  if (typeof rawArgs === 'string') {
    try {
      parsedArgs = JSON.parse(rawArgs || '{}');
    } catch {
      const agentExecutionId = ctx.agentExecutionId || startAgentExecution({
        conversationId: ctx.conversationId,
        projectId: ctx.projectId,
        userId: effectiveUserId,
        operationName: `${ctx.provider}:${toolName}`,
      }, database);
      const errOut = { error: `Error executing tool ${toolName}: Invalid JSON arguments` };
      const toolExecutionId = `tex-${randomUUID().slice(0, 12)}`;
      database
        .prepare(
          `INSERT INTO tool_executions (id, agent_execution_id, tool_name, category, permission, input_summary, output_summary, execution_status, started_at, completed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'failed', ?, ?);`
        )
        .run(toolExecutionId, agentExecutionId, toolName, meta.category, meta.permission, safeStringifyRedacted(rawArgs), JSON.stringify(errOut), now, now);
      return {
        executed: false,
        awaitingApproval: false,
        blocked: true,
        error: errOut.error,
        agentExecutionId,
        toolExecutionId,
        parsedResult: errOut,
        rawResult: JSON.stringify(errOut),
      };
    }
  } else {
    parsedArgs = rawArgs || {};
  }

  const targetProjectId = parsedArgs.projectId || ctx.projectId || ctx.parameters?.id || ctx.parameters?.projectId;
  const agentExecutionId = ctx.agentExecutionId || startAgentExecution({
    conversationId: ctx.conversationId,
    projectId: targetProjectId,
    userId: effectiveUserId,
    operationName: `${ctx.provider}:${toolName}`,
  }, database);

  const toolExecutionId = `tex-${randomUUID().slice(0, 12)}`;
  const redactedInputJson = safeStringifyRedacted(parsedArgs);

  database
    .prepare(
      `INSERT INTO tool_executions (
        id, agent_execution_id, tool_name, category, permission, approval_request_id,
        input_summary, output_summary, execution_status, started_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 'attempted', ?);`
    )
    .run(
      toolExecutionId,
      agentExecutionId,
      toolName,
      meta.category,
      meta.permission,
      ctx.approvalRequestId || null,
      redactedInputJson,
      now
    );

  // 1. Strict Role Authorization Gate (applies equally to Gemini, OpenAI, Offline)
  if (meta.permission !== 'READ_ONLY' && !MUTATION_ROLES.has(effectiveRole)) {
    const errMsg = `Permission denied: role '${effectiveRole}' cannot execute '${toolName}' (${meta.permission}).`;
    const errPayload = { success: false, blocked: true, error: errMsg, tool: toolName };
    const finishedAt = new Date().toISOString();
    database
      .prepare('UPDATE tool_executions SET execution_status = ?, output_summary = ?, completed_at = ? WHERE id = ?;')
      .run('rejected', JSON.stringify(errPayload), finishedAt, toolExecutionId);
    recordAuditEvent(
      {
        userId: effectiveUserId,
        projectId: targetProjectId,
        actionType: 'tool_permission_denied',
        entityType: 'tool_execution',
        entityId: toolExecutionId,
        actionSummary: errMsg,
        metadata: { toolName, provider: ctx.provider, role: effectiveRole },
      },
      database
    );
    return {
      executed: false,
      awaitingApproval: false,
      blocked: true,
      error: errMsg,
      agentExecutionId,
      toolExecutionId,
      parsedResult: errPayload,
      rawResult: JSON.stringify(errPayload),
    };
  }

  if (meta.permission === 'HIGH_IMPACT' && !HIGH_IMPACT_ROLES.has(effectiveRole)) {
    const errMsg = `Permission denied: HIGH_IMPACT tool '${toolName}' requires administrator or owner privileges.`;
    const errPayload = { success: false, blocked: true, error: errMsg, tool: toolName };
    database
      .prepare('UPDATE tool_executions SET execution_status = ?, output_summary = ?, completed_at = ? WHERE id = ?;')
      .run('rejected', JSON.stringify(errPayload), new Date().toISOString(), toolExecutionId);
    return {
      executed: false,
      awaitingApproval: false,
      blocked: true,
      error: errMsg,
      agentExecutionId,
      toolExecutionId,
      parsedResult: errPayload,
      rawResult: JSON.stringify(errPayload),
    };
  }

  // Enforce workspace / ownership project authorization when targeting an existing project
  if (targetProjectId && targetProjectId !== 'default' && getProjectById(targetProjectId, false, database)) {
    const permUser = resolvePermissionUser({ userId: effectiveUserId, userRole: effectiveRole }, database);
    const access = checkProjectPermission(
      permUser,
      targetProjectId,
      meta.permission === 'READ_ONLY' ? 'read' : 'write',
      database
    );
    if (!access.allowed) {
      const errMsg = access.reason || `Access denied to project '${targetProjectId}'.`;
      const errPayload = { success: false, blocked: true, error: errMsg, tool: toolName };
      database
        .prepare('UPDATE tool_executions SET execution_status = ?, output_summary = ?, completed_at = ? WHERE id = ?;')
        .run('rejected', JSON.stringify(errPayload), new Date().toISOString(), toolExecutionId);
      return {
        executed: false,
        awaitingApproval: false,
        blocked: true,
        error: errMsg,
        agentExecutionId,
        toolExecutionId,
        parsedResult: errPayload,
        rawResult: JSON.stringify(errPayload),
      };
    }
  }

  // 2. Approval Gate for state-mutating / approval-required tools
  if (meta.requiresApproval) {
    let authorizedToExecute = false;

    if (ctx.approvalRequestId) {
      const appr = database
        .prepare('SELECT id, tool_name, status FROM tool_approval_requests WHERE id = ? LIMIT 1;')
        .get(ctx.approvalRequestId) as { id: string; tool_name: string; status: string } | undefined;
      if (appr && appr.tool_name === toolName && appr.status === 'approved') {
        authorizedToExecute = true;
      }
    } else if (
      ctx.provider === 'offline' &&
      meta.permission === 'REVERSIBLE' &&
      ctx.workflowExecutionId &&
      MUTATION_ROLES.has(effectiveRole)
    ) {
      if (activeWorkflowTokens.has(ctx.workflowExecutionId)) {
        authorizedToExecute = true;
      } else {
        const wf = database
          .prepare('SELECT id FROM engineering_workflows WHERE id = ? LIMIT 1;')
          .get(ctx.workflowExecutionId);
        if (wf) {
          authorizedToExecute = true;
        }
      }
    }

    if (!authorizedToExecute) {
      const proposedChange = buildProposedChangeForTool(toolName, parsedArgs, meta.permission, targetProjectId);
      const created = createPendingApprovalProposal(
        {
          toolName,
          args: parsedArgs,
          proposedChange,
          ctx: { ...ctx, agentExecutionId, projectId: targetProjectId },
          existingToolExecutionId: toolExecutionId,
        },
        database
      );
      return {
        executed: false,
        awaitingApproval: true,
        blocked: true,
        approvalRequestId: created.approvalRequestId,
        agentExecutionId,
        toolExecutionId,
        proposedChange: created.proposedChange,
        parsedResult: {
          success: false,
          awaitingApproval: true,
          approvalRequestId: created.approvalRequestId,
          tool: toolName,
          permission: meta.permission,
          message: `Action '${toolName}' paused for explicit human approval (${created.approvalRequestId}).`,
          proposedChange: created.proposedChange,
        },
        rawResult: JSON.stringify({
          awaitingApproval: true,
          approvalRequestId: created.approvalRequestId,
          tool: toolName,
          permission: meta.permission,
          message: `Action '${toolName}' requires user approval before execution. Explain the proposed change and ask the user to approve or reject request ${created.approvalRequestId}.`,
        }),
      };
    }
  }

  // Central shaft-analysis guard: every provider (Gemini, OpenAI, Offline and
  // EngineeringAgent) must use recorded inputs and verified material properties.
  // LLM arguments may request a run, but cannot introduce or override engineering data.
  if (toolName === 'run_full_shaft_analysis' || toolName === 'run_complete_shaft_analysis') {
    const failShaftGuard = (message: string): GuardedToolOutcome => {
      const payload = { success: false, blocked: true, error: message, tool: toolName };
      const finishedAt = new Date().toISOString();
      database
        .prepare('UPDATE tool_executions SET execution_status = ?, output_summary = ?, completed_at = ? WHERE id = ?;')
        .run('failed', JSON.stringify(payload), finishedAt, toolExecutionId);
      recordAuditEvent({
        userId: effectiveUserId,
        projectId: targetProjectId,
        actionType: 'shaft_analysis_blocked',
        entityType: 'tool_execution',
        entityId: toolExecutionId,
        actionSummary: message,
        metadata: { toolName, provider: ctx.provider },
      }, database);
      return {
        executed: false,
        awaitingApproval: false,
        blocked: true,
        error: message,
        agentExecutionId,
        toolExecutionId,
        parsedResult: payload,
        rawResult: JSON.stringify(payload),
      };
    };

    const trustedProjectId = ctx.projectId || ctx.parameters?.id || ctx.parameters?.projectId;
    const hasTrustedParameterContext = Object.keys(ctx.parameters || {}).some(
      (key) => key !== 'id' && key !== 'projectId'
    );
    if (!trustedProjectId && !hasTrustedParameterContext) {
      return failShaftGuard('Shaft analysis blocked: select an active project or provide server-recorded engineering inputs before running the solver.');
    }
    if (parsedArgs.projectId && (!trustedProjectId || parsedArgs.projectId !== trustedProjectId)) {
      return failShaftGuard('Shaft analysis blocked: the model cannot select or switch projects. Use the authenticated active project context.');
    }

    const project = trustedProjectId && trustedProjectId !== 'default'
      ? getProjectById(trustedProjectId, false, database)
      : null;
    if (trustedProjectId && trustedProjectId !== 'default' && !project) {
      return failShaftGuard('Shaft analysis blocked: the authenticated active project could not be loaded.');
    }

    // Persisted project inputs are authoritative. If no saved project exists,
    // only server-supplied context parameters may be used, never LLM tool values.
    const recorded = {
      ...(ctx.parameters || {}),
      ...(project?.parameters || {}),
    };
    const suppliedToRecorded: Array<[string, string]> = [
      ['diameterMm', 'diameter'],
      ['lengthMm', 'length'],
      ['torqueNm', 'torque'],
      ['radialForceN', 'force'],
      ['rpm', 'rpm'],
      ['materialId', 'materialId'],
      ['targetSafetyFactor', 'safetyFactor'],
      ['operatingTempC', 'temperature'],
      ['bendingLoadCase', 'bendingLoadCase'],
      ['criterion', 'criterion'],
      ['deflectionLimitRatio', 'deflectionLimitRatio'],
    ];
    const conflicts = suppliedToRecorded
      .filter(([toolKey, projectKey]) => {
        const supplied = parsedArgs[toolKey];
        if (supplied === undefined) return false;
        const saved = recorded[projectKey];
        if (saved === undefined || saved === null) return true;
        if (typeof supplied === 'number' && typeof saved === 'number') {
          return Math.abs(supplied - saved) > Math.max(1e-9, Math.abs(saved) * 1e-9);
        }
        return supplied !== saved;
      })
      .map(([toolKey, projectKey]) => `${toolKey} does not match recorded project input ${projectKey}`);

    try {
      const resolved = resolveShaftAnalysisInputs(recorded);
      for (const [toolKey, materialKey] of [
        ['yieldStrengthMPa', 'yieldStrength'],
        ['tensileStrengthMPa', 'tensileStrength'],
        ['elasticModulusGPa', 'elasticModulus'],
      ] as Array<[string, 'yieldStrength' | 'tensileStrength' | 'elasticModulus']>) {
        const supplied = parsedArgs[toolKey];
        const catalogValue = resolved.material[materialKey];
        if (supplied !== undefined &&
            (typeof supplied !== 'number' || !Number.isFinite(supplied) ||
             Math.abs(supplied - catalogValue) > Math.max(1e-9, Math.abs(catalogValue) * 1e-9))) {
          conflicts.push(`${toolKey} conflicts with the verified selected material record`);
        }
      }
      if (conflicts.length > 0) {
        return failShaftGuard(`Shaft analysis blocked. Update and save project inputs before recalculation: ${conflicts.join('; ')}.`);
      }

      parsedArgs = {
        ...parsedArgs,
        projectId: trustedProjectId,
        diameterMm: resolved.inputs.diameterMm,
        lengthMm: resolved.inputs.lengthMm,
        torqueNm: resolved.inputs.torqueNm,
        radialForceN: resolved.inputs.radialForceN,
        rpm: resolved.inputs.rpm,
        yieldStrengthMPa: resolved.material.yieldStrength,
        tensileStrengthMPa: resolved.material.tensileStrength,
        elasticModulusGPa: resolved.material.elasticModulus,
        targetSafetyFactor: resolved.inputs.targetSafetyFactor,
        operatingTempC: resolved.inputs.operatingTempC,
        bendingLoadCase: resolved.inputs.bendingLoadCase,
        criterion: resolved.inputs.criterion,
        deflectionLimitRatio: resolved.inputs.deflectionLimitRatio,
        materialId: resolved.material.id,
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return failShaftGuard(`Shaft analysis blocked. ${detail}`);
    }
  }

  // 3. Authorized Deterministic Execution
  const rawResult = executeEngineeringTool(toolName, JSON.stringify(parsedArgs), {
    projectId: targetProjectId || ctx.parameters?.id || ctx.parameters?.projectId,
    conversationId: ctx.conversationId,
    userId: effectiveUserId,
    workspaceId: ctx.workspaceId,
    workspaceIds: ctx.workspaceIds,
    parameters: ctx.parameters,
  });

  let parsedResult: any;
  try {
    parsedResult = JSON.parse(rawResult);
  } catch {
    parsedResult = { result: rawResult };
  }

  const isFailed = Boolean(parsedResult?.error) || parsedResult?.success === false;
  const completedAt = new Date().toISOString();
  database
    .prepare(
      `UPDATE tool_executions
       SET execution_status = ?, output_summary = ?, completed_at = ?
       WHERE id = ?;`
    )
    .run(isFailed ? 'failed' : 'executed', safeStringifyRedacted(parsedResult), completedAt, toolExecutionId);

  if (!isFailed && meta.permission !== 'READ_ONLY') {
    recordAuditEvent(
      {
        userId: effectiveUserId,
        projectId: targetProjectId,
        actionType: 'tool_executed',
        entityType: 'tool_execution',
        entityId: toolExecutionId,
        actionSummary: `Executed ${toolName} (${meta.permission}) via ${ctx.provider}`,
        metadata: { toolName, approvalRequestId: ctx.approvalRequestId || null },
      },
      database
    );
  }

  return {
    executed: !isFailed,
    awaitingApproval: false,
    blocked: false,
    error: isFailed ? parsedResult?.error || parsedResult?.message : undefined,
    agentExecutionId,
    toolExecutionId,
    parsedResult,
    rawResult,
  };
}

export function createPendingApprovalProposal(
  input: {
    toolName: string;
    args: Record<string, any>;
    proposedChange: ProposedEngineeringChange;
    ctx: ToolExecutionContext;
    existingToolExecutionId?: string;
  },
  database: DatabaseSync = getDb()
): { approvalRequestId: string; proposedChange: ProposedEngineeringChange; toolExecutionId: string; agentExecutionId: string } {
  const requestedBy = input.ctx.userId;
  if (!requestedBy || !requestedBy.trim()) {
    throw new Error('Authenticated user ID is required to request tool approval.');
  }
  const meta = getToolMetadata(input.toolName);
  const now = new Date().toISOString();
  const approvalId = `appr-${randomUUID().slice(0, 12)}`;
  const projectId = input.args.projectId || input.ctx.projectId || null;
  const safeProjId = projectId && getProjectById(projectId, true, database) ? projectId : null;
  const safeConvId =
    input.ctx.conversationId &&
    database.prepare('SELECT id FROM conversations WHERE id = ? LIMIT 1;').get(input.ctx.conversationId)
      ? input.ctx.conversationId
      : null;

  const agentExecutionId = input.ctx.agentExecutionId || startAgentExecution({
    conversationId: safeConvId || undefined,
    projectId: safeProjId || undefined,
    userId: requestedBy,
    operationName: `${input.ctx.provider}:propose:${input.toolName}`,
  }, database);

  const enrichedProposal: ProposedEngineeringChange = {
    ...input.proposedChange,
    approvalRequestId: approvalId,
    toolName: input.toolName,
    status: 'pending',
    payload: redactSecrets(input.args),
  };

  let toolExecutionId = input.existingToolExecutionId;
  runInTransaction(database, () => {
    if (toolExecutionId) {
      database
        .prepare(
          `UPDATE tool_executions
           SET execution_status = 'awaiting_approval', approval_request_id = ?, output_summary = ?, completed_at = ?
           WHERE id = ?;`
        )
        .run(approvalId, safeStringifyRedacted({ approvalRequestId: approvalId, status: 'awaiting_approval' }), now, toolExecutionId);
    } else {
      toolExecutionId = `tex-${randomUUID().slice(0, 12)}`;
      database
        .prepare(
          `INSERT INTO tool_executions (
            id, agent_execution_id, tool_name, category, permission, approval_request_id,
            input_summary, output_summary, execution_status, started_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?);`
        )
        .run(
          toolExecutionId,
          agentExecutionId,
          input.toolName,
          meta.category,
          meta.permission,
          approvalId,
          safeStringifyRedacted(input.args),
          safeStringifyRedacted({ approvalRequestId: approvalId, status: 'awaiting_approval' }),
          now,
          now
        );
    }

    database
      .prepare(
        `INSERT INTO tool_approval_requests (
          id, agent_execution_id, tool_execution_id, project_id, conversation_id, provider,
          requested_by, tool_name, category, permission, arguments_json, status, proposed_change_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?);`
      )
      .run(
        approvalId,
        agentExecutionId,
        toolExecutionId,
        safeProjId,
        safeConvId,
        input.ctx.provider,
        requestedBy,
        input.toolName,
        meta.category,
        meta.permission,
        safeStringifyRedacted(input.args),
        safeStringifyRedacted(enrichedProposal),
        now
      );

    database
      .prepare('UPDATE agent_executions SET execution_status = ? WHERE id = ?;')
      .run('awaiting_approval', agentExecutionId);
  });

  return {
    approvalRequestId: approvalId,
    proposedChange: enrichedProposal,
    toolExecutionId: toolExecutionId!,
    agentExecutionId,
  };
}

function mapApprovalRow(row: any): ToolApprovalRecord {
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
    permission: row.permission as ToolPermissionLevel,
    arguments: row.arguments_json ? JSON.parse(row.arguments_json) : {},
    status: row.status,
    proposedChange: row.proposed_change_json ? JSON.parse(row.proposed_change_json) : null,
    decisionBy: row.decision_by || null,
    decisionReason: row.decision_reason || null,
    decidedAt: row.decided_at || null,
    executionResult: row.execution_result_json ? JSON.parse(row.execution_result_json) : null,
    executedAt: row.executed_at || null,
    createdAt: row.created_at,
  };
}

export function getApprovalRequestById(id: string, database: DatabaseSync = getDb()): ToolApprovalRecord | null {
  const row = database.prepare('SELECT * FROM tool_approval_requests WHERE id = ? LIMIT 1;').get(id) as any;
  return row ? mapApprovalRow(row) : null;
}

export function listApprovalRequests(projectId?: string, database: DatabaseSync = getDb()): ToolApprovalRecord[] {
  const rows = projectId
    ? (database
        .prepare('SELECT * FROM tool_approval_requests WHERE project_id = ? ORDER BY created_at DESC LIMIT 50;')
        .all(projectId) as any[])
    : (database.prepare('SELECT * FROM tool_approval_requests ORDER BY created_at DESC LIMIT 50;').all() as any[]);
  return rows.map(mapApprovalRow);
}

export class ToolApprovalError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.name = 'ToolApprovalError';
  }
}

function resolvePermissionUser(
  actor: { userId: string; userRole: GateRole; authUser?: AuthUser },
  database: DatabaseSync
): AuthUser {
  if (actor.authUser) return actor.authUser;
  const dbUser = getUserById(actor.userId, database);
  if (dbUser) return dbUser;
  return {
    id: actor.userId,
    name: actor.userId,
    email: `${actor.userId}@local`,
    role: (actor.userRole === 'anonymous' ? 'viewer' : actor.userRole) as UserRole,
    status: 'active',
    jobTitle: 'Engineer',
    avatarInitials: 'EN',
    workspaceIds: ['ws-default'],
  };
}

export function approveToolExecution(
  approvalId: string,
  actor: { userId: string; userRole: GateRole; reason?: string; authUser?: AuthUser },
  database: DatabaseSync = getDb()
): {
  approval: ToolApprovalRecord;
  execution: GuardedToolOutcome;
  project: any | null;
} {
  const existing = getApprovalRequestById(approvalId, database);
  if (!existing) {
    throw new ToolApprovalError('Approval request not found', 404);
  }
  if (existing.status !== 'pending') {
    throw new ToolApprovalError(`Approval request is already '${existing.status}' and cannot be replayed.`, 409);
  }
  if (!MUTATION_ROLES.has(actor.userRole)) {
    throw new ToolApprovalError(`Role '${actor.userRole}' is forbidden from approving mutations.`, 403);
  }
  if (existing.permission === 'HIGH_IMPACT' && !HIGH_IMPACT_ROLES.has(actor.userRole)) {
    throw new ToolApprovalError('HIGH_IMPACT operations require administrator or owner approval.', 403);
  }
  if (existing.projectId) {
    const permUser = resolvePermissionUser(actor, database);
    const access = checkProjectPermission(permUser, existing.projectId, 'write', database);
    if (!access.allowed) {
      throw new ToolApprovalError(access.reason || 'Insufficient project permissions to approve change.', access.status || 403);
    }
  } else if (existing.requestedBy !== actor.userId && actor.userRole !== 'owner' && actor.userRole !== 'administrator') {
    throw new ToolApprovalError('Access denied: only the requesting engineer or workspace administrator can approve this proposal.', 403);
  }

  const now = new Date().toISOString();
  runInTransaction(database, () => {
    const upd = database
      .prepare(
        `UPDATE tool_approval_requests
         SET status = 'approved', decision_by = ?, decision_reason = ?, decided_at = ?
         WHERE id = ? AND status = 'pending';`
      )
      .run(actor.userId, actor.reason || null, now, approvalId);

    if (upd.changes === 0) {
      throw new ToolApprovalError('Concurrent approval detected; request no longer pending.', 409);
    }

    if (existing.toolExecutionId) {
      database
        .prepare(`UPDATE tool_executions SET execution_status = 'approved' WHERE id = ?;`)
        .run(existing.toolExecutionId);
    }
  });

  const resolvedActor = resolvePermissionUser(actor, database);
  const outcome = executeGuardedTool(
    existing.toolName,
    existing.arguments,
    {
      projectId: existing.projectId || undefined,
      conversationId: existing.conversationId || undefined,
      provider: (existing.provider as ProviderOrigin) || 'offline',
      userId: actor.userId,
      userRole: actor.userRole,
      workspaceId: resolvedActor.workspaceIds[0] || 'ws-default',
      workspaceIds: resolvedActor.workspaceIds,
      approvalRequestId: existing.id,
      agentExecutionId: existing.agentExecutionId || undefined,
    },
    database
  );

  const finalStatus = outcome.executed ? 'executed' : 'failed';
  const executedAt = new Date().toISOString();
  database
    .prepare(
      `UPDATE tool_approval_requests
       SET status = ?, execution_result_json = ?, executed_at = ?
       WHERE id = ?;`
    )
    .run(finalStatus, safeStringifyRedacted(outcome.parsedResult), executedAt, approvalId);

  if (existing.agentExecutionId) {
    finishAgentExecution(
      existing.agentExecutionId,
      outcome.executed ? 'executed' : 'failed',
      outcome.executed ? `Approved and executed ${existing.toolName}` : `Approved execution failed: ${outcome.error}`,
      database
    );
  }

  recordAuditEvent(
    {
      userId: actor.userId,
      projectId: existing.projectId || undefined,
      actionType: 'tool_approval_executed',
      entityType: 'tool_approval_request',
      entityId: approvalId,
      actionSummary: `Approved and executed ${existing.toolName} (${finalStatus})`,
    },
    database
  );

  const updatedApproval = getApprovalRequestById(approvalId, database)!;
  const refreshedProject = existing.projectId
    ? getProjectById(existing.projectId, false, database)
    : outcome.parsedResult?.project || null;
  return {
    approval: updatedApproval,
    execution: outcome,
    project: refreshedProject,
  };
}

export function rejectToolExecution(
  approvalId: string,
  actor: { userId: string; userRole: GateRole; reason?: string; authUser?: AuthUser },
  database: DatabaseSync = getDb()
): ToolApprovalRecord {
  const existing = getApprovalRequestById(approvalId, database);
  if (!existing) {
    throw new ToolApprovalError('Approval request not found', 404);
  }
  if (existing.status !== 'pending') {
    throw new ToolApprovalError(`Approval request is already '${existing.status}'.`, 409);
  }
  if (!MUTATION_ROLES.has(actor.userRole)) {
    throw new ToolApprovalError(`Role '${actor.userRole}' cannot decide approval requests.`, 403);
  }
  if (existing.projectId) {
    const permUser = resolvePermissionUser(actor, database);
    const access = checkProjectPermission(permUser, existing.projectId, 'write', database);
    if (!access.allowed) {
      throw new ToolApprovalError(access.reason || 'Insufficient project permissions.', access.status || 403);
    }
  } else if (existing.requestedBy !== actor.userId && actor.userRole !== 'owner' && actor.userRole !== 'administrator') {
    throw new ToolApprovalError('Access denied: only the requesting engineer or workspace administrator can reject this proposal.', 403);
  }

  const now = new Date().toISOString();
  runInTransaction(database, () => {
    const upd = database
      .prepare(
        `UPDATE tool_approval_requests
         SET status = 'rejected', decision_by = ?, decision_reason = ?, decided_at = ?
         WHERE id = ? AND status = 'pending';`
      )
      .run(actor.userId, actor.reason || 'Rejected by user', now, approvalId);

    if (upd.changes === 0) {
      throw new ToolApprovalError('Concurrent update detected; request no longer pending.', 409);
    }

    if (existing.toolExecutionId) {
      database
        .prepare(`UPDATE tool_executions SET execution_status = 'rejected', completed_at = ? WHERE id = ?;`)
        .run(now, existing.toolExecutionId);
    }
    if (existing.agentExecutionId) {
      finishAgentExecution(existing.agentExecutionId, 'rejected', `Rejected ${existing.toolName}`, database);
    }
  });

  recordAuditEvent(
    {
      userId: actor.userId,
      projectId: existing.projectId || undefined,
      actionType: 'tool_approval_rejected',
      entityType: 'tool_approval_request',
      entityId: approvalId,
      actionSummary: `Rejected tool request ${existing.toolName}`,
    },
    database
  );

  return getApprovalRequestById(approvalId, database)!;
}
