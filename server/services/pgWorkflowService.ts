import { randomUUID } from 'crypto';
import { pgQuery, pgQueryOne, pgExecute, pgWithTransaction } from '../db/pgClient.js';
import { agentPlannerService, type AgentWorkflowTemplateKey, type AgentExecutionPlan } from './agentPlannerService.js';
import { EngineeringToolRegistry } from './agenticToolRegistry.js';
import { getProjectByIdPg, getProjectComponentsPg } from './projectPgService.js';
import { getProjectHistoryPg, executeAndSaveAnalysisPg, generateReportPg } from './pgCoreService.js';
import { listPgFilesByProject } from './pgArtifactStorage.js';
import { getMaterialByIdPg } from './pgChatService.js';
import { getOrCreateMemoryPg, markDependentArtifactsStalePg, recordRequirementPg, recordEngineeringCorrectionPg } from './pgMemoryService.js';
import { solveMinimumShaftDiameterCombined } from '../../src/engineering/calculations/shaft.ts';
import { calculateRequiredTorsionDiameter } from '../../src/engineering/calculations/torsion.ts';

/**
 * Postgres agentic-workflow service (Phase 5 Slice B).
 *
 * Mirrors agenticWorkflowOrchestrator's persistence and lifecycle
 * semantics against the Postgres tables from migration v4 (which mirror
 * SQLite migrations 014 + 018 column for column): QUEUED creation with
 * idempotency, DAG waves with bounded concurrency, approval gating
 * before HIGH_IMPACT steps, honest INPUT_INCOMPLETE step outcomes,
 * failed-wave PARTIALLY_COMPLETED/FAILED finalization, verification
 * summary, report markdown, cancel/resume/decide/recover behaviour.
 *
 * Tool-execution boundary (documented honestly): tools with a genuine
 * Postgres execution path execute for real — project reads, material
 * lookup, deterministic input validation, shaft-design analysis and
 * required-diameter sizing (deterministic engine + PG persistence),
 * design-result validation verdicts, project-memory writes, project
 * history, components, files, PG report generation, and workflow
 * planning/status. Registry tools whose implementations still read
 * SQLite-bound services (fatigue/bearing catalogs, CAD generation
 * orchestration, DFM/process planning, pricing, CAM/G-code parsing,
 * component revision creation, ...) record a structured
 * NOT_AVAILABLE_IN_PG_MODE step failure — never a crash and never a
 * fabricated success. The workflow then ends PARTIALLY_COMPLETED or
 * FAILED under the same rules as the SQLite orchestrator.
 */

const MAX_CONCURRENT_STEPS = 4;
const SENSITIVE_KEY_RE = /(apiKey|token|password|secret|authorization|cookie|privateKey)/i;

function redactSecrets(value: any, depth = 0): any {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => redactSecrets(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

function parseJson(value: unknown, fallback: any): any {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return fallback;
  }
}

const activeRunIds = new Set<string>();

async function emitEventPg(workflowId: string, projectId: string, eventType: string, stepKey: string | null, payload: any = {}): Promise<void> {
  try {
    await pgExecute(
      `INSERT INTO agentic_workflow_events (workflow_id, project_id, event_type, step_key, payload_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6);`,
      [workflowId, projectId, eventType, stepKey, JSON.stringify(redactSecrets(payload)), new Date().toISOString()]
    );
  } catch {
    // Non-fatal telemetry logging (mirrors SQLite orchestrator).
  }
}

export async function listWorkflowEventsPg(workflowId: string, afterId = 0) {
  const rows = await pgQuery(
    `SELECT id, workflow_id, event_type, step_key, payload_json, created_at
     FROM agentic_workflow_events WHERE workflow_id = $1 AND id > $2 ORDER BY id ASC LIMIT 200;`,
    [workflowId, afterId]
  );
  return rows.map((r: any) => ({
    id: Number(r.id),
    workflowId: r.workflow_id,
    eventType: r.event_type,
    stepKey: r.step_key || null,
    payload: parseJson(r.payload_json, {}),
    createdAt: r.created_at,
  }));
}

export async function getWorkflowByIdPg(workflowId: string): Promise<any | null> {
  const wf = await pgQueryOne('SELECT * FROM agentic_workflows WHERE id = $1 LIMIT 1;', [workflowId]);
  if (!wf) return null;

  const steps = await pgQuery(
    'SELECT * FROM agentic_workflow_steps WHERE workflow_id = $1 ORDER BY step_order ASC;',
    [workflowId]
  );
  const approvals = await pgQuery(
    'SELECT * FROM agentic_approvals WHERE workflow_id = $1 ORDER BY created_at ASC;',
    [workflowId]
  );
  const events = await listWorkflowEventsPg(workflowId, 0);

  return {
    id: wf.id,
    projectId: wf.project_id,
    userId: wf.user_id,
    workflowType: wf.workflow_template || wf.workflow_type,
    sqlWorkflowType: wf.workflow_type,
    objective: wf.agent_objective || wf.title,
    componentId: wf.component_id || null,
    componentRevision: wf.component_revision || null,
    conversationId: wf.conversation_id || null,
    title: wf.title,
    status: wf.status,
    partialAlias: wf.status === 'PARTIALLY_COMPLETED' ? 'PARTIAL' : wf.status,
    currentStepIndex: wf.current_step_index,
    totalSteps: wf.total_steps,
    inputParameters: parseJson(wf.input_parameters_json, {}),
    planGraph: parseJson(wf.plan_graph_json, null),
    verificationSummary: parseJson(wf.verification_summary_json, null),
    finalResult: wf.final_result_json ? parseJson(wf.final_result_json, null) : null,
    reportMarkdown: wf.report_markdown,
    errorMessage: wf.error_message,
    cancellationReason: wf.cancellation_reason || null,
    interruptedAt: wf.interrupted_at || null,
    startedAt: wf.started_at,
    completedAt: wf.completed_at,
    createdAt: wf.created_at,
    updatedAt: wf.updated_at,
    steps: steps.map((s: any) => ({
      id: s.id,
      stepOrder: s.step_order,
      stepKey: s.step_key,
      name: s.name,
      description: s.description,
      toolName: s.tool_name,
      status: s.status,
      dependencies: parseJson(s.dependencies_json, []),
      parallelGroup: s.parallel_group || null,
      requiresApproval: Boolean(s.requires_approval),
      retryCount: s.retry_count ?? 0,
      maxRetries: s.max_retries ?? 1,
      timeoutMs: s.timeout_ms ?? 30000,
      verificationStatus: s.verification_status || null,
      verificationNotes: parseJson(s.verification_notes_json, null),
      inputData: parseJson(s.input_data_json, {}),
      outputData: s.output_data_json ? parseJson(s.output_data_json, null) : null,
      errorMessage: s.error_message,
      durationMs: s.duration_ms,
      startedAt: s.started_at,
      completedAt: s.completed_at,
    })),
    approvals: approvals.map((a: any) => ({
      id: a.id,
      stepId: a.step_id,
      actionType: a.action_type,
      description: a.description,
      status: a.status,
      approvedBy: a.approved_by || null,
      approverRole: a.approver_role || null,
      decisionNotes: a.decision_notes || null,
      decidedAt: a.decided_at || null,
    })),
    events,
  };
}

export async function listWorkflowsByProjectPg(projectId: string): Promise<any[]> {
  const rows = await pgQuery(
    'SELECT id FROM agentic_workflows WHERE project_id = $1 ORDER BY created_at DESC;',
    [projectId]
  );
  const out: any[] = [];
  for (const r of rows) out.push(await getWorkflowByIdPg(r.id));
  return out;
}

export async function loadPgPlannerContext(projectId: string) {
  const project = await getProjectByIdPg(projectId);
  const components = project ? await getProjectComponentsPg(projectId) : [];
  const files = project ? await listPgFilesByProject(projectId) : [];
  return { project, components, files };
}

export async function createWorkflowPg(input: {
  projectId: string;
  userId: string;
  workflowType: AgentWorkflowTemplateKey;
  title?: string;
  objective?: string;
  componentId?: string | null;
  componentRevision?: string | null;
  conversationId?: string | null;
  idempotencyKey?: string;
  inputParameters?: Record<string, any>;
}): Promise<any> {
  if (input.idempotencyKey) {
    const existing = await pgQueryOne(
      `SELECT id FROM agentic_workflows
       WHERE project_id = $1 AND idempotency_key = $2 AND status != 'CANCELLED'
       ORDER BY created_at DESC LIMIT 1;`,
      [input.projectId, input.idempotencyKey]
    );
    if (existing) return getWorkflowByIdPg(existing.id);
  }

  const preloadedContext = await loadPgPlannerContext(input.projectId);
  const plan: AgentExecutionPlan = agentPlannerService.createStructuredPlan({
    projectId: input.projectId,
    workflowType: input.workflowType,
    objective: input.objective || input.title,
    title: input.title,
    componentId: input.componentId,
    componentRevision: input.componentRevision,
    inputParameters: input.inputParameters,
    preloadedContext,
  });

  const id = `wf-${randomUUID()}`;
  const params = { ...(input.inputParameters || {}) };
  if (plan.allowSyntheticDemo && params._allowSyntheticDemo === undefined) {
    params._allowSyntheticDemo = true;
  }
  const now = new Date().toISOString();

  await pgWithTransaction(async (client) => {
    await client.query(
      `INSERT INTO agentic_workflows (
         id, project_id, user_id, workflow_type, workflow_template, agent_objective,
         component_id, component_revision, conversation_id, title, status,
         current_step_index, total_steps, input_parameters_json, plan_graph_json, idempotency_key,
         created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'QUEUED',0,$11,$12,$13,$14,$15,$15);`,
      [
        id,
        input.projectId,
        input.userId,
        plan.sqlWorkflowType,
        plan.workflowType,
        plan.objective,
        plan.componentId,
        plan.componentRevision,
        input.conversationId || null,
        plan.title,
        plan.nodes.length,
        JSON.stringify(redactSecrets(params)),
        JSON.stringify(plan),
        input.idempotencyKey || null,
        now,
      ]
    );

    for (let idx = 0; idx < plan.nodes.length; idx++) {
      const stepDef = plan.nodes[idx];
      await client.query(
        `INSERT INTO agentic_workflow_steps (
           id, workflow_id, step_order, step_key, name, description, tool_name,
           status, dependencies_json, parallel_group, requires_approval, max_retries, timeout_ms, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8,$9,$10,$11,$12,$13);`,
        [
          `step-${randomUUID()}`,
          id,
          idx + 1,
          stepDef.stepKey,
          stepDef.name,
          stepDef.description,
          stepDef.toolName,
          JSON.stringify(stepDef.dependencies || []),
          stepDef.parallelGroup || null,
          stepDef.requiresApproval ? 1 : 0,
          stepDef.maxRetries ?? 1,
          stepDef.timeoutMs ?? 30000,
          now,
        ]
      );
    }
  });

  await emitEventPg(id, input.projectId, 'workflow_planned', null, {
    workflowType: plan.workflowType,
    totalSteps: plan.nodes.length,
    missingInputs: plan.missingInputs,
  });

  return getWorkflowByIdPg(id);
}

async function isCancelledPg(workflowId: string): Promise<boolean> {
  const row = await pgQueryOne<{ status: string }>('SELECT status FROM agentic_workflows WHERE id = $1;', [workflowId]);
  return row?.status === 'CANCELLED';
}

async function recordToolExecutionLogPg(
  workflowId: string,
  stepId: string,
  projectId: string,
  userId: string,
  toolName: string,
  toolCategory: string,
  input: any,
  output: any,
  isSuccess: boolean,
  durationMs: number,
  errorCode?: string,
  errorMessage?: string
): Promise<void> {
  try {
    await pgExecute(
      `INSERT INTO agentic_tool_executions (
         id, workflow_id, step_id, project_id, user_id, tool_name, tool_category,
         input_payload_json, output_payload_json, is_success, execution_duration_ms,
         error_code, error_message, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14);`,
      [
        `texec-${randomUUID()}`,
        workflowId,
        stepId,
        projectId,
        userId,
        toolName,
        toolCategory,
        JSON.stringify(redactSecrets(input)).slice(0, 8000),
        output ? JSON.stringify(redactSecrets(output)).slice(0, 16000) : null,
        isSuccess ? 1 : 0,
        durationMs,
        errorCode || null,
        errorMessage || null,
        new Date().toISOString(),
      ]
    );
  } catch {}
}

function num(v: any): number | undefined {
  const n = typeof v === 'number' ? v : v != null ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

interface PgToolOutcome {
  success: boolean;
  data?: any;
  error?: string;
  verification?: { verificationStatus: string; missingInputs?: string[]; warnings?: string[] };
}

/**
 * Executes one workflow step's tool against Postgres-backed services.
 * Tools without a PG execution path return a NOT_AVAILABLE_IN_PG_MODE
 * failure outcome (see module header for the boundary).
 */
async function executePgWorkflowTool(
  toolName: string,
  toolInput: Record<string, any>,
  ctx: { workflow: any; userId: string; stepOutputs: Record<string, any> }
): Promise<PgToolOutcome> {
  const projectId = ctx.workflow.projectId as string;
  const notAvailable = (): PgToolOutcome => ({
    success: false,
    error: `NOT_AVAILABLE_IN_PG_MODE: tool "${toolName}" executes against SQLite-bound services and has no Postgres execution path yet. The step outcome was recorded without fabricated results.`,
    verification: { verificationStatus: 'NOT_AVAILABLE_IN_PG_MODE' },
  });
  const incomplete = (missingInputs: string[], message: string): PgToolOutcome => ({
    success: false,
    data: { status: 'INPUT_INCOMPLETE', missingInputs, message },
    error: message,
    verification: { verificationStatus: 'INPUT_INCOMPLETE', missingInputs },
  });

  try {
    switch (toolName) {
      case 'get_project': {
        const project = await getProjectByIdPg(projectId);
        if (!project) return { success: false, error: 'Project not found in Postgres.', verification: { verificationStatus: 'EXECUTION_FAILED' } };
        const components = await getProjectComponentsPg(projectId);
        return {
          success: true,
          data: { id: project.id, name: project.name, parameters: project.parameters, components, componentCount: components.length },
          verification: { verificationStatus: 'EXECUTION_SUCCESS' },
        };
      }
      case 'get_material_details': {
        const materialId = toolInput.materialId;
        if (!materialId) return incomplete(['materialId'], 'Material ID is required.');
        const material = await getMaterialByIdPg(String(materialId));
        if (!material) return { success: false, error: `Material "${materialId}" not found.`, verification: { verificationStatus: 'EXECUTION_FAILED' } };
        return {
          success: true,
          data: material,
          verification: { verificationStatus: material.verificationStatus === 'verified' ? 'EXECUTION_SUCCESS' : 'RESULT_UNVERIFIED' },
        };
      }
      case 'validate_engineering_inputs': {
        const missing: string[] = [];
        if (num(toolInput.torque ?? toolInput.torqueNm) === undefined && num(toolInput.powerKw ?? toolInput.power) === undefined) missing.push('torque');
        if (num(toolInput.rpm ?? toolInput.speedRpm) === undefined) missing.push('rpm');
        if (!toolInput.materialId) missing.push('materialId');
        if (num(toolInput.safetyFactor ?? toolInput.targetSafetyFactor) === undefined) missing.push('safetyFactor');
        if (missing.length > 0) return incomplete(missing, `Missing required engineering inputs: ${missing.join(', ')}`);
        return { success: true, data: { status: 'VALID', checkedInputs: ['torque', 'rpm', 'materialId', 'safetyFactor'] }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'run_complete_shaft_analysis': {
        // Mirrors the SQLite registry tool: deterministic
        // calculateFullShaftAnalysis inputs, persisted as a
        // shaft_structural analysis run (PG persistence via
        // executeAndSaveAnalysisPg, which computes through the same
        // pure analysisService.computeAnalysisRun).
        const d = num(toolInput.diameter ?? toolInput.diameterMm);
        const L = num(toolInput.length ?? toolInput.lengthMm);
        const T = num(toolInput.torque ?? toolInput.torqueNm);
        const F = num(toolInput.force ?? toolInput.radialForceN ?? toolInput.transverseForceN);
        const rpm = num(toolInput.rpm ?? toolInput.speedRpm);
        const matId = toolInput.materialId ? String(toolInput.materialId) : undefined;
        const mat = matId ? await getMaterialByIdPg(matId) : null;
        const Sy = num(toolInput.yieldStrengthMPa) ?? (mat ? Number(mat.yieldStrength) : undefined);
        const Sut = num(toolInput.tensileStrengthMPa) ?? (mat ? Number(mat.tensileStrength) : undefined);
        const E = num(toolInput.elasticModulusGPa) ?? (mat ? Number(mat.elasticModulus) : undefined);
        const targetFoS = num(toolInput.safetyFactor ?? toolInput.targetSafetyFactor);
        const criterion = String(toolInput.criterion || 'Von Mises');

        const missingComplete: string[] = [];
        if (d === undefined) missingComplete.push('diameterMm');
        if (L === undefined) missingComplete.push('lengthMm');
        if (T === undefined) missingComplete.push('torqueNm');
        if (F === undefined) missingComplete.push('radialForceN');
        if (rpm === undefined) missingComplete.push('rpm');
        if (matId && !mat) missingComplete.push('materialId (unknown material)');
        if (Sy === undefined) missingComplete.push('yieldStrengthMPa or materialId');
        if (Sut === undefined) missingComplete.push('tensileStrengthMPa or materialId');
        if (E === undefined) missingComplete.push('elasticModulusGPa or materialId');
        if (targetFoS === undefined) missingComplete.push('targetSafetyFactor');
        if (missingComplete.length > 0) {
          return incomplete(
            missingComplete,
            'Complete shaft analysis requires full inputs from the tool call or the active project. No baseline shaft case, material, or safety factor was substituted.'
          );
        }

        const components = await getProjectComponentsPg(projectId);
        const activeComp = components.find((c: any) => c.componentType === 'shaft') || components[0];
        const run = await executeAndSaveAnalysisPg({
          projectId,
          componentId: activeComp?.id || null,
          componentRevision: activeComp?.activeRevision || 'Rev A',
          analysisType: 'shaft_structural',
          calculationMethod: `Deterministic Solid Mechanics (${criterion})`,
          source: 'copilot_tool',
          parameters: {
            diameter: d,
            length: L,
            torque: T,
            force: F,
            rpm,
            materialId: mat?.id ?? matId,
            safetyFactor: targetFoS,
            temperature: num(toolInput.temperature) ?? 20,
            criterion,
          },
          requestedBy: ctx.userId,
        });
        const analysis = run.resultsSnapshot as any;
        const fos = analysis?.safetyFactor?.result?.factorOfSafety ?? null;
        const target = analysis?.safetyFactor?.result?.targetFactorOfSafety ?? targetFoS;
        return {
          success: true,
          data: {
            id: run.id,
            analysisRunId: run.id,
            status: String(analysis?.overallStatus || '').toUpperCase(),
            validationStatus: analysis?.validationStatus,
            angleOfTwistDeg: analysis?.angleOfTwistDeg,
            summary: analysis?.summary,
            torsionalShearMPa: analysis?.torsion?.result?.shearStressMPa ?? null,
            bendingStressMPa: analysis?.bending?.result?.bendingStressMPa ?? null,
            equivalentStressMPa: analysis?.combinedStress?.result?.equivalentStressMPa ?? null,
            maxDeflectionMm: analysis?.deflection?.result?.maxDeflectionMm ?? null,
            allowableDeflectionMm: analysis?.deflection?.result?.allowableDeflectionMm ?? null,
            transmittedPowerKw: analysis?.power?.result?.powerKW ?? null,
            safetyFactor: fos,
            factorOfSafety: fos,
            isCompliant: fos !== null && target !== undefined && fos >= target,
            governingConstraint: analysis?.governingConstraint || 'combined_stress',
          },
          verification: { verificationStatus: 'EXECUTION_SUCCESS' },
        };
      }
      case 'calculate_required_diameter':
      case 'calculate_required_shaft_diameter': {
        // Mirrors the SQLite registry tool: combined-loading bisection
        // sizing when radial force + length are present, torsion-only
        // sizing otherwise. Material properties resolve from Postgres.
        const torqueNm = num(toolInput.torque ?? toolInput.torqueNm);
        const radialForceN = num(toolInput.force ?? toolInput.radialForceN ?? toolInput.transverseForceN);
        const lengthMm = num(toolInput.length ?? toolInput.lengthMm);
        const bendingMomentNm = num(toolInput.bendingMoment ?? toolInput.bendingMomentNm);
        const matId = toolInput.materialId ? String(toolInput.materialId) : undefined;
        const mat = matId ? await getMaterialByIdPg(matId) : null;

        if (radialForceN && lengthMm) {
          const yieldStrength = num(toolInput.yieldStrengthMPa) ?? (mat ? Number(mat.yieldStrength) : undefined);
          const elasticModulusGPa = num(toolInput.elasticModulusGPa) ?? (mat ? Number(mat.elasticModulus) : undefined);
          const safetyFactor = num(toolInput.safetyFactor ?? toolInput.targetSafetyFactor);
          const missingSizing: string[] = [];
          if (!yieldStrength) missingSizing.push('yieldStrengthMPa (or an assigned project material)');
          if (!elasticModulusGPa) missingSizing.push('elasticModulusGPa (or an assigned project material)');
          if (safetyFactor === undefined) missingSizing.push('safetyFactor');
          if (torqueNm === undefined) missingSizing.push('torqueNm');
          if (missingSizing.length > 0) {
            return incomplete(missingSizing, 'Combined shaft sizing requires yield strength, elastic modulus, and an explicit target safety factor. No defaults were substituted.');
          }
          const criterion = String(toolInput.criterion || 'Von Mises');
          const sizingResult = solveMinimumShaftDiameterCombined({
            torqueNm: torqueNm!,
            radialForceN,
            lengthMm,
            bendingMomentNm,
            yieldStrengthMPa: yieldStrength!,
            targetSafetyFactor: safetyFactor!,
            criterion: criterion as any,
            elasticModulusGPa: elasticModulusGPa!,
            deflectionLimitRatio: num(toolInput.deflectionLimitRatio) || 1000,
          });
          const roundedDia = Math.round(sizingResult.requiredDiameterMm * 10) / 10;
          return {
            success: true,
            data: {
              requiredDiameterMm: roundedDia,
              minimumRequiredDiameterMm: roundedDia,
              torsionOnlyDiameterMm: sizingResult.torsionOnlyDiameterMm,
              combinedStressDiameterMm: sizingResult.combinedStressDiameterMm,
              deflectionGovernedDiameterMm: sizingResult.deflectionGovernedDiameterMm,
              governingConstraint: sizingResult.governingConstraint,
              appliedTorqueNm: torqueNm,
              radialForceN,
              safetyFactor,
              criterion,
              sizingMethod: `Bounded Bisection Sizing under Combined Loading (${criterion})`,
              overallStatus: 'PASS',
            },
            verification: { verificationStatus: 'EXECUTION_SUCCESS' },
          };
        }

        const allowableShearStressMPa = num(toolInput.allowableShearStressMPa);
        const yieldStrengthMPa = num(toolInput.yieldStrengthMPa) ?? (mat ? Number(mat.yieldStrength) : undefined);
        const safetyFactor = num(toolInput.safetyFactor ?? toolInput.targetSafetyFactor);
        if (allowableShearStressMPa === undefined && yieldStrengthMPa === undefined) {
          return incomplete(['allowableShearStressMPa or yieldStrengthMPa'], 'Torsion sizing requires an explicit allowable shear stress or a material yield strength. No default allowable stress was substituted.');
        }
        if (allowableShearStressMPa === undefined && safetyFactor === undefined) {
          return incomplete(['safetyFactor'], 'Torsion sizing from yield strength requires an explicit target safety factor.');
        }
        if (torqueNm === undefined) return incomplete(['torqueNm'], 'Torsion sizing requires an explicit torque.');
        const result = calculateRequiredTorsionDiameter(
          torqueNm,
          'N·m',
          allowableShearStressMPa,
          yieldStrengthMPa,
          safetyFactor ?? 2.0
        );
        return { success: true, data: { ...result }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'validate_design_results': {
        // Mirrors the SQLite registry tool's input requirements:
        // yield strength, equivalent stress, deflection, length, and
        // target safety factor must all be present; the verdict is
        // deterministic (FoS vs target + deflection vs L/1000 limit).
        const shaft = ctx.stepOutputs.run_shaft_analysis || ctx.stepOutputs.run_complete_shaft_analysis || ctx.stepOutputs.recalc_shaft;
        const matId = toolInput.materialId ? String(toolInput.materialId) : undefined;
        const mat = matId ? await getMaterialByIdPg(matId) : null;
        const Sy = num(toolInput.yieldStrengthMPa) ?? (mat ? Number(mat.yieldStrength) : undefined);
        const targetFoS = num(toolInput.safetyFactor ?? toolInput.targetSafetyFactor);
        const sigmaEquiv = num(toolInput.equivalentStressMPa) ?? num(shaft?.equivalentStressMPa);
        const L = num(toolInput.length ?? toolInput.lengthMm);
        const maxDeflection = num(toolInput.maxDeflectionMm) ?? num(shaft?.maxDeflectionMm);

        const missingInputs: string[] = [];
        if (Sy === undefined || !(Sy > 0)) missingInputs.push('yieldStrengthMPa');
        if (sigmaEquiv === undefined || sigmaEquiv < 0) missingInputs.push('equivalentStressMPa');
        if (maxDeflection === undefined || maxDeflection < 0) missingInputs.push('maxDeflectionMm');
        if (L === undefined || !(L > 0)) missingInputs.push('lengthMm');
        if (targetFoS === undefined || !(targetFoS > 0)) missingInputs.push('targetSafetyFactor');
        if (missingInputs.length > 0) {
          return incomplete(missingInputs, 'Design validation requires yield strength, equivalent stress, deflection, length, and target safety factor. Missing values were not substituted.');
        }

        const actualFoS = sigmaEquiv! > 0 ? Sy! / sigmaEquiv! : Infinity;
        const deflectionLimitMm = L! / 1000;
        const fosOk = actualFoS >= targetFoS!;
        const deflectionOk = maxDeflection! <= deflectionLimitMm;
        const verdict = fosOk && deflectionOk ? 'PASS' : 'FAIL';
        return {
          success: true,
          data: {
            verdict,
            factorOfSafety: actualFoS,
            targetSafetyFactor: targetFoS,
            equivalentStressMPa: sigmaEquiv,
            maxDeflectionMm: maxDeflection,
            deflectionLimitMm,
            checks: [
              { name: 'factor_of_safety', passed: fosOk, value: actualFoS, limit: targetFoS },
              { name: 'deflection', passed: deflectionOk, value: maxDeflection, limit: deflectionLimitMm },
            ],
          },
          verification: {
            verificationStatus: verdict === 'PASS' ? 'EXECUTION_SUCCESS' : 'RESULT_WITH_WARNINGS',
            warnings: verdict === 'PASS' ? [] : ['Design does not satisfy all validation limits.'],
          },
        };
      }
      case 'record_project_requirement': {
        const text = String(toolInput.requirementText || toolInput.requirement || toolInput.objective || '').trim();
        if (!text) return incomplete(['requirementText'], 'Requirement text is required.');
        const memory = await recordRequirementPg(projectId, {
          text,
          key: toolInput.key ? String(toolInput.key) : undefined,
          value: toolInput.value,
          unit: toolInput.unit ? String(toolInput.unit) : undefined,
          componentId: ctx.workflow.componentId,
          componentRevision: ctx.workflow.componentRevision || undefined,
          recordedBy: ctx.userId,
        });
        const recorded = memory.requirements.find((r: any) => r.text === text);
        return { success: true, data: { requirementId: recorded?.id ?? null, requirementCount: memory.requirements.length }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'mark_dependent_artifacts_stale': {
        const reason = String(toolInput.reason || 'Workflow marked dependent artifacts stale');
        const artifactTypes = (Array.isArray(toolInput.artifactTypes) && toolInput.artifactTypes.length > 0
          ? toolInput.artifactTypes
          : ['analysis', 'report', 'drawing']) as Array<'analysis' | 'dfm' | 'process_plan' | 'cam' | 'simulation' | 'report' | 'drawing'>;
        const memory = await markDependentArtifactsStalePg(projectId, {
          reason,
          triggeredByChange: String(toolInput.triggeredByChange || 'agentic_workflow'),
          artifactTypes,
          componentId: ctx.workflow.componentId,
          componentRevision: ctx.workflow.componentRevision || undefined,
          updatedBy: ctx.userId,
        });
        return { success: true, data: { staleArtifacts: memory.staleArtifacts }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'retrieve_project_history': {
        const history = await getProjectHistoryPg(projectId);
        return { success: true, data: { history, count: Array.isArray(history) ? history.length : undefined }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'list_project_components': {
        const components = await getProjectComponentsPg(projectId);
        return { success: true, data: { components, count: components.length }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'list_project_files': {
        const files = await listPgFilesByProject(projectId);
        return { success: true, data: { files, count: files.length }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'inspect_file_metadata': {
        const fileId = toolInput.fileId ? String(toolInput.fileId) : null;
        if (!fileId) return incomplete(['fileId'], 'File ID is required.');
        const files = await listPgFilesByProject(projectId);
        const file = files.find((f: any) => f.id === fileId);
        if (!file) return { success: false, error: `File "${fileId}" not found for this project.`, verification: { verificationStatus: 'EXECUTION_FAILED' } };
        return { success: true, data: file, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      case 'generate_complete_engineering_and_manufacturing_report': {
        const analysisRunId =
          toolInput.analysisRunId ||
          ctx.stepOutputs.run_shaft_analysis?.analysisRunId ||
          ctx.stepOutputs.run_complete_shaft_analysis?.analysisRunId;
        if (!analysisRunId) return incomplete(['analysisRunId'], 'No saved analysis run is available for report generation.');
        const report = await generateReportPg(projectId, { analysisRunId: String(analysisRunId), generatedBy: ctx.userId });
        return {
          success: true,
          data: { reportId: report.reportId, pdfDownloadUrl: report.pdfDownloadUrl, reportDownloadUrl: report.reportDownloadUrl },
          verification: { verificationStatus: 'EXECUTION_SUCCESS' },
        };
      }
      case 'plan_engineering_workflow': {
        const preloadedContext = await loadPgPlannerContext(projectId);
        const plan = agentPlannerService.createStructuredPlan({
          projectId,
          objective: toolInput.objective ? String(toolInput.objective) : ctx.workflow.objective,
          workflowType: toolInput.workflowType,
          inputParameters: ctx.workflow.inputParameters,
          preloadedContext,
        });
        return {
          success: true,
          data: { workflowType: plan.workflowType, stepCount: plan.nodes.length, missingInputs: plan.missingInputs },
          verification: { verificationStatus: 'EXECUTION_SUCCESS' },
        };
      }
      case 'get_workflow_status': {
        const workflow = await getWorkflowByIdPg(ctx.workflow.id);
        return { success: true, data: { status: workflow?.status, currentStepIndex: workflow?.currentStepIndex, totalSteps: workflow?.totalSteps }, verification: { verificationStatus: 'EXECUTION_SUCCESS' } };
      }
      default:
        return notAvailable();
    }
  } catch (err: any) {
    return { success: false, error: err?.message || 'Postgres tool execution failed.', verification: { verificationStatus: 'EXECUTION_FAILED' } };
  }
}

function computeVerificationSummaryPg(steps: any[]): Record<string, any> {
  const counts: Record<string, number> = {
    EXECUTION_SUCCESS: 0,
    EXECUTION_FAILED: 0,
    INPUT_INCOMPLETE: 0,
    RESULT_WITH_WARNINGS: 0,
    RESULT_UNVERIFIED: 0,
    ENGINEER_REVIEW_REQUIRED: 0,
    ENGINEER_APPROVED: 0,
  };
  const missingInputs: string[] = [];
  const warnings: string[] = [];

  for (const s of steps) {
    const vs = s.verificationStatus || 'EXECUTION_SUCCESS';
    counts[vs] = (counts[vs] || 0) + 1;
    if (s.verificationNotes?.missingInputs?.length) missingInputs.push(...s.verificationNotes.missingInputs);
    if (s.verificationNotes?.warnings?.length) warnings.push(...s.verificationNotes.warnings);
  }

  let overallVerificationStatus = 'EXECUTION_SUCCESS';
  if (counts.EXECUTION_FAILED > 0) overallVerificationStatus = 'EXECUTION_FAILED';
  else if (counts.INPUT_INCOMPLETE > 0) overallVerificationStatus = 'INPUT_INCOMPLETE';
  else if (counts.RESULT_UNVERIFIED > 0) overallVerificationStatus = 'RESULT_UNVERIFIED';
  else if (counts.ENGINEER_REVIEW_REQUIRED > 0) overallVerificationStatus = 'ENGINEER_REVIEW_REQUIRED';
  else if (counts.RESULT_WITH_WARNINGS > 0) overallVerificationStatus = 'RESULT_WITH_WARNINGS';

  return {
    overallVerificationStatus,
    counts,
    missingInputs: [...new Set(missingInputs)],
    warnings: [...new Set(warnings)],
  };
}

/**
 * Factual workflow report for Postgres mode. The SQLite orchestrator's
 * legacy manufacturing report sections summarize outputs of tools that
 * have no PG execution path yet, so the PG report states step outcomes
 * and verification exactly as recorded, including NOT_AVAILABLE_IN_PG_MODE
 * steps, instead of rendering sections for results that do not exist.
 */
function generatePgReportMarkdown(wf: any, outputs: Record<string, any>, verificationSummary: Record<string, any>): string {
  const lines: string[] = [
    `# Quantum MechAI Agentic Workflow Report (Postgres mode)`,
    `**Workflow ID:** \`${wf.id}\` | **Workflow Type:** \`${wf.workflowType}\``,
    `**Project ID:** \`${wf.projectId}\` | **Triggered By:** \`${wf.userId}\``,
    `**Execution Status:** \`${wf.status}\` | **Verification Status:** \`${verificationSummary.overallVerificationStatus}\``,
    `**Timestamp:** ${new Date().toISOString()}`,
    ``,
    `---`,
    ``,
    `## Steps`,
  ];
  for (const s of wf.steps) {
    lines.push(`- ${s.stepOrder}. ${s.name} (\`${s.toolName}\`) — ${s.status}${s.verificationStatus ? ` [${s.verificationStatus}]` : ''}`);
    if (s.errorMessage) lines.push(`  - ${s.errorMessage}`);
  }
  lines.push(``, `## Verification summary`, '```json', JSON.stringify(verificationSummary, null, 2), '```');
  const shaft = outputs.run_shaft_analysis || outputs.run_complete_shaft_analysis;
  if (shaft && shaft.status !== 'INPUT_INCOMPLETE') {
    lines.push(
      ``,
      `## Shaft analysis (deterministic engine, saved run \`${shaft.analysisRunId}\`)`,
      `- Status: ${shaft.status}`,
      `- Equivalent stress: ${shaft.equivalentStressMPa ?? 'NOT_AVAILABLE'} MPa`,
      `- Factor of safety: ${shaft.safetyFactor ?? shaft.factorOfSafety ?? 'NOT_AVAILABLE'}`,
      `- Max deflection: ${shaft.maxDeflectionMm ?? 'NOT_AVAILABLE'} mm`
    );
  }
  lines.push(
    ``,
    `## Postgres tool-execution boundary`,
    `Steps whose tools execute against SQLite-bound services record NOT_AVAILABLE_IN_PG_MODE outcomes in Postgres mode; no results are fabricated for them.`
  );
  return lines.join('\n');
}

export async function executeWorkflowPg(workflowId: string, actorUserId: string, workspaceIds?: string[]): Promise<any> {
  if (activeRunIds.has(workflowId)) throw new Error('Workflow is already executing');
  const initialWf = await getWorkflowByIdPg(workflowId);
  if (!initialWf) throw new Error(`Workflow ${workflowId} not found`);
  if (initialWf.status === 'RUNNING') throw new Error('Workflow is already executing');
  if (initialWf.status === 'COMPLETED') return initialWf;
  if (initialWf.status === 'CANCELLED') return initialWf;

  const plan: AgentExecutionPlan | null = initialWf.planGraph;
  if (initialWf.inputParameters?.stopOnMissingInputs === true && plan?.missingInputs && plan.missingInputs.length > 0) {
    await pgExecute(
      `UPDATE agentic_workflows SET status = 'WAITING_FOR_INPUT', verification_summary_json = $1, updated_at = $2 WHERE id = $3;`,
      [JSON.stringify({ overallVerificationStatus: 'INPUT_INCOMPLETE', missingInputs: plan.missingInputs }), new Date().toISOString(), workflowId]
    );
    await emitEventPg(workflowId, initialWf.projectId, 'waiting_for_input', null, { missingInputs: plan.missingInputs });
    return getWorkflowByIdPg(workflowId);
  }

  activeRunIds.add(workflowId);
  const startedAt = initialWf.startedAt || new Date().toISOString();
  await pgExecute(`UPDATE agentic_workflows SET status = 'RUNNING', started_at = $1, interrupted_at = NULL WHERE id = $2;`, [startedAt, workflowId]);
  await emitEventPg(workflowId, initialWf.projectId, 'workflow_started', null, { startedAt });

  try {
    const stepOutputs: Record<string, any> = {};
    for (const s of initialWf.steps) {
      if ((s.status === 'COMPLETED' || s.status === 'INPUT_INCOMPLETE' || s.status === 'INSUFFICIENT_DATA') && s.outputData) {
        stepOutputs[s.stepKey] = s.outputData;
      }
    }

    if (initialWf.status === 'PARTIALLY_COMPLETED' || initialWf.status === 'FAILED') {
      await pgExecute(
        `UPDATE agentic_workflow_steps SET status = 'PENDING', error_message = NULL WHERE workflow_id = $1 AND status = 'FAILED';`,
        [workflowId]
      );
    }

    while (true) {
      if (await isCancelledPg(workflowId)) return getWorkflowByIdPg(workflowId);

      const current = (await getWorkflowByIdPg(workflowId))!;
      const completedKeys = new Set(
        current.steps
          .filter((s: any) => s.status === 'COMPLETED' || s.status === 'SKIPPED' || s.status === 'INPUT_INCOMPLETE' || s.status === 'INSUFFICIENT_DATA')
          .map((s: any) => s.stepKey)
      );
      const pendingSteps = current.steps.filter((s: any) => s.status === 'PENDING');
      if (pendingSteps.length === 0) break;

      const readySteps = pendingSteps.filter((s: any) => (s.dependencies || []).every((dep: string) => completedKeys.has(dep)));

      if (readySteps.length === 0) {
        const anyFailed = current.steps.some((s: any) => s.status === 'FAILED');
        const status = completedKeys.size > 0 ? 'PARTIALLY_COMPLETED' : 'FAILED';
        await pgExecute(
          `UPDATE agentic_workflows SET status = $1, error_message = $2, completed_at = $3 WHERE id = $4;`,
          [status, anyFailed ? 'Workflow halted due to upstream step failure.' : 'Workflow dependencies cannot be satisfied.', new Date().toISOString(), workflowId]
        );
        return getWorkflowByIdPg(workflowId);
      }

      const wave = readySteps.slice(0, MAX_CONCURRENT_STEPS);

      const gatedStep = wave.find((s: any) => {
        const toolDef = EngineeringToolRegistry.get(s.toolName);
        const needsGate = s.requiresApproval || toolDef?.requiresApproval || toolDef?.governanceTier === 'HIGH_IMPACT';
        if (!needsGate) return false;
        const approved = current.approvals.some((a: any) => a.stepId === s.id && a.status === 'APPROVED');
        return !approved;
      });

      if (gatedStep) {
        const existingPending = current.approvals.find((a: any) => a.stepId === gatedStep.id && a.status === 'PENDING');
        if (!existingPending) {
          await pgExecute(
            `INSERT INTO agentic_approvals (
               id, workflow_id, step_id, project_id, action_type, description,
               previous_state_json, proposed_state_json, status, created_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9);`,
            [
              `appr-${randomUUID().slice(0, 12)}`,
              workflowId,
              gatedStep.id,
              current.projectId,
              gatedStep.toolName,
              `Human approval required before executing ${gatedStep.name} (${gatedStep.toolName})`,
              JSON.stringify({ currentStepIndex: completedKeys.size }),
              JSON.stringify(redactSecrets({ ...current.inputParameters, stepKey: gatedStep.stepKey })),
              new Date().toISOString(),
            ]
          );
        }
        await pgExecute(`UPDATE agentic_workflow_steps SET status = 'WAITING_FOR_APPROVAL' WHERE id = $1;`, [gatedStep.id]);
        await pgExecute(`UPDATE agentic_workflows SET status = 'WAITING_FOR_APPROVAL', current_step_index = $1 WHERE id = $2;`, [completedKeys.size, workflowId]);
        await emitEventPg(workflowId, current.projectId, 'waiting_for_approval', gatedStep.stepKey, {
          stepName: gatedStep.name,
          toolName: gatedStep.toolName,
        });
        return getWorkflowByIdPg(workflowId);
      }

      const waveResults = await Promise.all(
        wave.map(async (step: any) => {
          const stepStart = Date.now();
          await pgExecute(`UPDATE agentic_workflow_steps SET status = 'RUNNING', started_at = $1 WHERE id = $2;`, [new Date().toISOString(), step.id]);
          await emitEventPg(workflowId, current.projectId, 'step_started', step.stepKey, {
            toolName: step.toolName,
            parallelGroup: step.parallelGroup,
          });

          const preferredCategory =
            step.stepKey === 'inspect_cam_file' ? 'cam_gcode' : step.stepKey === 'inspect_cad_file' ? 'cad_part' : undefined;
          const resolvedPlanId =
            stepOutputs.process_planning?.id || stepOutputs.process_planning?.plan?.id || current.inputParameters?.planId;
          const resolvedFileId =
            current.inputParameters?.fileId ||
            current.inputParameters?.cadFileId ||
            (step.toolName === 'inspect_gcode_program'
              ? stepOutputs.inspect_cam_file?.id
              : stepOutputs.inspect_cad_file?.id || stepOutputs.cad_geometry?.fileId);

          const activeProj = await getProjectByIdPg(current.projectId);
          const shaftOut: any = stepOutputs.run_shaft_analysis || stepOutputs.recalc_shaft || null;
          const derivedToolInput: Record<string, any> = {};
          if (shaftOut) {
            if (shaftOut.equivalentStressMPa !== undefined) derivedToolInput.equivalentStressMPa = shaftOut.equivalentStressMPa;
            if (shaftOut.maxDeflectionMm !== undefined) derivedToolInput.maxDeflectionMm = shaftOut.maxDeflectionMm;
            if (shaftOut.bendingStressMPa !== undefined) derivedToolInput.bendingStressMPa = shaftOut.bendingStressMPa;
            if (shaftOut.torsionalShearMPa !== undefined) derivedToolInput.torsionalShearMPa = shaftOut.torsionalShearMPa;
            if (step.toolName === 'calculate_fatigue_and_stress_concentration') {
              if (shaftOut.bendingStressMPa !== undefined) {
                derivedToolInput.alternatingStressMpa = Number(shaftOut.bendingStressMPa);
                derivedToolInput.alternatingStressMPa = Number(shaftOut.bendingStressMPa);
                derivedToolInput.alternatingStressSource =
                  'CALCULATED_RESULT: rotating-bending stress from run_complete_shaft_analysis';
              }
              if (shaftOut.torsionalShearMPa !== undefined) {
                const meanEq = Math.sqrt(3) * Number(shaftOut.torsionalShearMPa);
                derivedToolInput.meanStressMpa = meanEq;
                derivedToolInput.meanStressMPa = meanEq;
                derivedToolInput.meanStressSource =
                  'CALCULATED_RESULT: von Mises mean equivalent of steady torsional shear (sqrt(3)*tau)';
              }
            }
          }
          const toolInput: Record<string, any> = {
            ...(activeProj?.parameters || {}),
            ...current.inputParameters,
            ...stepOutputs,
            ...derivedToolInput,
            ...(preferredCategory ? { preferredCategory } : {}),
            ...(resolvedPlanId ? { planId: resolvedPlanId } : {}),
            ...(resolvedFileId ? { fileId: resolvedFileId } : {}),
          };

          let attempts = 0;
          const maxAttempts = 1 + Math.max(0, step.maxRetries ?? 1);
          let execRes: PgToolOutcome = { success: false, error: 'Not executed' };

          while (attempts < maxAttempts) {
            attempts++;
            execRes = await executePgWorkflowTool(step.toolName, toolInput, {
              workflow: current,
              userId: actorUserId,
              stepOutputs,
            });
            if (execRes.success) break;
            const isRetryable = /timeout|busy|locked|econn|network/i.test(execRes.error || '');
            if (!isRetryable || attempts >= maxAttempts) break;
          }

          const durationMs = Date.now() - stepStart;
          const completedAt = new Date().toISOString();
          const toolDef = EngineeringToolRegistry.get(step.toolName);
          await recordToolExecutionLogPg(
            workflowId,
            step.id,
            current.projectId,
            actorUserId,
            step.toolName,
            toolDef?.category || 'SIMULATION',
            toolInput,
            execRes.data,
            execRes.success,
            durationMs,
            execRes.verification?.verificationStatus,
            execRes.error
          );

          const honestIncomplete =
            execRes.verification?.verificationStatus === 'INPUT_INCOMPLETE' ||
            String(execRes.data?.status || execRes.data?.code || '').toUpperCase() === 'INPUT_INCOMPLETE' ||
            String(execRes.data?.status || '').toUpperCase() === 'INSUFFICIENT_DATA';
          if (honestIncomplete) {
            const incompleteStatus =
              String(execRes.data?.status || '').toUpperCase() === 'INSUFFICIENT_DATA' ? 'INSUFFICIENT_DATA' : 'INPUT_INCOMPLETE';
            const incompleteOutput = execRes.data || {
              status: incompleteStatus,
              missingInputs: execRes.verification?.missingInputs || [],
            };
            stepOutputs[step.stepKey] = incompleteOutput;
            await pgExecute(
              `UPDATE agentic_workflow_steps
               SET status = 'COMPLETED', output_data_json = $1, error_message = $2, retry_count = $3, verification_status = 'INPUT_INCOMPLETE',
                   verification_notes_json = $4, duration_ms = $5, completed_at = $6
               WHERE id = $7;`,
              [
                JSON.stringify(redactSecrets(incompleteOutput)),
                execRes.error || incompleteOutput.error || incompleteOutput.reason || 'Required inputs are missing.',
                attempts - 1,
                JSON.stringify(execRes.verification || {}),
                durationMs,
                completedAt,
                step.id,
              ]
            );
            await emitEventPg(workflowId, current.projectId, 'step_input_incomplete', step.stepKey, {
              durationMs,
              verificationStatus: 'INPUT_INCOMPLETE',
              missingInputs: execRes.verification?.missingInputs || incompleteOutput.missingInputs || [],
            });
            return { step, ok: true, incomplete: true };
          }

          if (!execRes.success) {
            const errStr = execRes.error || 'Step failed verification';
            await pgExecute(
              `UPDATE agentic_workflow_steps
               SET status = 'FAILED', error_message = $1, retry_count = $2, verification_status = $3,
                   verification_notes_json = $4, duration_ms = $5, completed_at = $6
               WHERE id = $7;`,
              [
                errStr,
                attempts - 1,
                execRes.verification?.verificationStatus || 'EXECUTION_FAILED',
                JSON.stringify(execRes.verification || {}),
                durationMs,
                completedAt,
                step.id,
              ]
            );
            await emitEventPg(workflowId, current.projectId, 'step_failed', step.stepKey, {
              error: errStr,
              verificationStatus: execRes.verification?.verificationStatus || 'EXECUTION_FAILED',
            });
            return { step, ok: false, error: errStr };
          }

          stepOutputs[step.stepKey] = execRes.data;
          await pgExecute(
            `UPDATE agentic_workflow_steps
             SET status = 'COMPLETED', output_data_json = $1, retry_count = $2, verification_status = $3,
                 verification_notes_json = $4, duration_ms = $5, completed_at = $6
             WHERE id = $7;`,
            [
              JSON.stringify(redactSecrets(execRes.data)),
              attempts - 1,
              execRes.verification?.verificationStatus || 'EXECUTION_SUCCESS',
              JSON.stringify(execRes.verification || {}),
              durationMs,
              completedAt,
              step.id,
            ]
          );

          await emitEventPg(workflowId, current.projectId, 'step_completed', step.stepKey, {
            durationMs,
            verificationStatus: execRes.verification?.verificationStatus || 'EXECUTION_SUCCESS',
          });
          return { step, ok: true };
        })
      );

      const completedCountNow = completedKeys.size + waveResults.filter((r) => r.ok).length;
      await pgExecute(`UPDATE agentic_workflows SET current_step_index = $1 WHERE id = $2;`, [completedCountNow, workflowId]);

      const failedInWave = waveResults.find((r) => !r.ok);
      if (failedInWave) {
        const partialStatus = completedCountNow > 0 ? 'PARTIALLY_COMPLETED' : 'FAILED';
        await pgExecute(
          `UPDATE agentic_workflows
           SET status = $1, error_message = $2, final_result_json = $3, completed_at = $4
           WHERE id = $5;`,
          [
            partialStatus,
            `Step ${failedInWave.step.name} failed: ${failedInWave.error}`,
            JSON.stringify(redactSecrets(stepOutputs)),
            new Date().toISOString(),
            workflowId,
          ]
        );
        await emitEventPg(workflowId, current.projectId, 'workflow_partial_or_failed', failedInWave.step.stepKey, {
          status: partialStatus,
          error: failedInWave.error,
        });
        return getWorkflowByIdPg(workflowId);
      }
    }

    if (await isCancelledPg(workflowId)) return getWorkflowByIdPg(workflowId);

    const finalWf = (await getWorkflowByIdPg(workflowId))!;
    const verificationSummary = computeVerificationSummaryPg(finalWf.steps);
    const completedAt = new Date().toISOString();
    const reportMd = generatePgReportMarkdown(finalWf, stepOutputs, verificationSummary);

    await pgExecute(
      `UPDATE agentic_workflows
       SET status = 'COMPLETED', current_step_index = $1, final_result_json = $2,
           verification_summary_json = $3, report_markdown = $4, completed_at = $5
       WHERE id = $6;`,
      [
        finalWf.totalSteps,
        JSON.stringify(redactSecrets(stepOutputs)),
        JSON.stringify(verificationSummary),
        reportMd,
        completedAt,
        workflowId,
      ]
    );

    try {
      if (finalWf.workflowType === 'change_impact_analysis') {
        await recordEngineeringCorrectionPg(finalWf.projectId, {
          text: `Executed change impact workflow (${finalWf.id}) covering ${finalWf.totalSteps} verification steps.`,
          componentId: finalWf.componentId,
          componentRevision: finalWf.componentRevision || undefined,
          recordedBy: actorUserId,
        });
      }
    } catch {}

    await emitEventPg(workflowId, finalWf.projectId, 'workflow_completed', null, { verificationSummary });

    return getWorkflowByIdPg(workflowId);
  } catch (err: any) {
    await pgExecute(
      `UPDATE agentic_workflows SET status = 'FAILED', error_message = $1, completed_at = $2 WHERE id = $3;`,
      [err.message, new Date().toISOString(), workflowId]
    );
    throw err;
  } finally {
    activeRunIds.delete(workflowId);
  }
}

export async function resumeWorkflowPg(workflowId: string, actorUserId: string, workspaceIds?: string[]): Promise<any> {
  const wf = await getWorkflowByIdPg(workflowId);
  if (!wf) throw new Error(`Workflow ${workflowId} not found`);
  if (wf.status === 'CANCELLED') throw new Error('Cannot resume a cancelled workflow.');
  if (wf.status === 'COMPLETED') return wf;
  if (wf.status === 'WAITING_FOR_APPROVAL') {
    const pending = (wf.approvals || []).find((a: any) => a.status === 'PENDING');
    if (pending) {
      throw new Error(`Workflow is awaiting engineer approval (${pending.actionType}) before resuming.`);
    }
  }
  return executeWorkflowPg(workflowId, actorUserId, workspaceIds);
}

export async function decideApprovalPg(input: {
  workflowId: string;
  approvalId: string;
  actorUserId: string;
  actorRole: string;
  decision: 'APPROVED' | 'REJECTED';
  notes?: string;
  workspaceIds?: string[];
}): Promise<any> {
  if (input.actorRole === 'viewer') {
    throw new Error('Forbidden: viewer role cannot approve engineering actions.');
  }
  if (input.actorUserId === 'copilot-agent') {
    throw new Error('Forbidden: AI Copilot cannot self-approve high-impact engineering operations.');
  }

  const wf = await getWorkflowByIdPg(input.workflowId);
  if (!wf) throw new Error(`Workflow ${input.workflowId} not found`);
  const appr = await pgQueryOne('SELECT * FROM agentic_approvals WHERE id = $1 AND workflow_id = $2 LIMIT 1;', [
    input.approvalId,
    input.workflowId,
  ]);
  if (!appr) throw new Error('Approval request not found.');
  if (appr.status !== 'PENDING') {
    throw new Error(`Approval ${input.approvalId} has already been ${appr.status}.`);
  }

  const now = new Date().toISOString();
  await pgExecute(
    `UPDATE agentic_approvals
     SET status = $1, approved_by = $2, approver_role = $3, decision_notes = $4, decided_at = $5
     WHERE id = $6;`,
    [input.decision, input.actorUserId, input.actorRole, input.notes || '', now, input.approvalId]
  );

  await emitEventPg(input.workflowId, wf.projectId, 'approval_decided', null, {
    approvalId: input.approvalId,
    decision: input.decision,
    actorUserId: input.actorUserId,
  });

  if (input.decision === 'REJECTED') {
    await pgExecute(`UPDATE agentic_workflow_steps SET status = 'FAILED', error_message = $1 WHERE id = $2;`, [
      `Rejected by ${input.actorRole}: ${input.notes || 'No notes'}`,
      appr.step_id,
    ]);
    await pgExecute(
      `UPDATE agentic_workflows SET status = 'CANCELLED', cancellation_reason = $1, completed_at = $2 WHERE id = $3;`,
      [`Approval rejected by ${input.actorUserId}`, now, input.workflowId]
    );
    return getWorkflowByIdPg(input.workflowId);
  }

  await pgExecute(`UPDATE agentic_workflow_steps SET status = 'PENDING' WHERE id = $1;`, [appr.step_id]);
  return executeWorkflowPg(input.workflowId, input.actorUserId, input.workspaceIds);
}

export async function cancelWorkflowPg(workflowId: string, reason = 'Cancelled by user'): Promise<any> {
  await pgExecute(
    `UPDATE agentic_workflows SET status = 'CANCELLED', cancellation_reason = $1, completed_at = $2 WHERE id = $3;`,
    [reason, new Date().toISOString(), workflowId]
  );
  const wf = await getWorkflowByIdPg(workflowId);
  if (wf) {
    await emitEventPg(workflowId, wf.projectId, 'workflow_cancelled', null, { reason });
  }
  return wf;
}

export async function recoverInterruptedWorkflowsPg(): Promise<number> {
  try {
    const orphaned = await pgQuery(`SELECT id, project_id FROM agentic_workflows WHERE status = 'RUNNING';`);
    if (orphaned.length === 0) return 0;
    const now = new Date().toISOString();
    for (const wf of orphaned) {
      await pgExecute(
        `UPDATE agentic_workflow_steps
         SET status = 'PENDING', error_message = COALESCE(error_message, 'Interrupted during shutdown; ready to resume')
         WHERE workflow_id = $1 AND status = 'RUNNING';`,
        [wf.id]
      );
      await pgExecute(
        `UPDATE agentic_workflows SET status = 'PARTIALLY_COMPLETED', interrupted_at = $1, updated_at = $1 WHERE id = $2;`,
        [now, wf.id]
      );
      await emitEventPg(wf.id, wf.project_id, 'workflow_interrupted_recoverable', null, { interruptedAt: now });
    }
    return orphaned.length;
  } catch {
    return 0;
  }
}
