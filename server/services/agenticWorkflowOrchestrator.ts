import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectById } from './projectService.js';
import { EngineeringToolRegistry } from './agenticToolRegistry.js';
import {
  agentPlannerService,
  type AgentWorkflowTemplateKey,
  type AgentExecutionPlan,
} from './agentPlannerService.js';
import { projectMemoryService } from './projectMemoryService.js';

export type WorkflowType = AgentWorkflowTemplateKey;

export type WorkflowStatus =
  | 'QUEUED'
  | 'PLANNING'
  | 'WAITING_FOR_INPUT'
  | 'RUNNING'
  | 'WAITING_FOR_APPROVAL'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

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

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class AgenticWorkflowOrchestrator {
  private activeRunIds: Set<string> = new Set();

  private get db() {
    return getDb();
  }

  private emitEvent(workflowId: string, projectId: string, eventType: string, stepKey?: string | null, payload: any = {}): void {
    try {
      this.db
        .prepare(
          `INSERT INTO agentic_workflow_events (workflow_id, project_id, event_type, step_key, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?);`
        )
        .run(
          workflowId,
          projectId,
          eventType,
          stepKey || null,
          JSON.stringify(redactSecrets(payload)),
          new Date().toISOString()
        );
    } catch {
      // Non-fatal telemetry logging
    }
  }

  public listEvents(workflowId: string, afterId = 0): Array<{
    id: number;
    workflowId: string;
    eventType: string;
    stepKey: string | null;
    payload: any;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(
        `SELECT id, workflow_id, event_type, step_key, payload_json, created_at
         FROM agentic_workflow_events
         WHERE workflow_id = ? AND id > ?
         ORDER BY id ASC LIMIT 200;`
      )
      .all(workflowId, afterId) as any[];
    return rows.map((r) => ({
      id: r.id,
      workflowId: r.workflow_id,
      eventType: r.event_type,
      stepKey: r.step_key || null,
      payload: safeParseJson(r.payload_json, {}),
      createdAt: r.created_at,
    }));
  }

  /**
   * Startup recovery helper: converts any lingering RUNNING workflows orphaned by a
   * server shutdown cleanly to PARTIALLY_COMPLETED while preserving all step checkpoints.
   */
  public recoverInterruptedWorkflows(): number {
    try {
      const orphaned = this.db
        .prepare(`SELECT id, project_id FROM agentic_workflows WHERE status = 'RUNNING';`)
        .all() as Array<{ id: string; project_id: string }>;
      if (orphaned.length === 0) return 0;

      const now = new Date().toISOString();
      for (const wf of orphaned) {
        this.db
          .prepare(
            `UPDATE agentic_workflow_steps
             SET status = 'PENDING', error_message = COALESCE(error_message, 'Interrupted during shutdown; ready to resume')
             WHERE workflow_id = ? AND status = 'RUNNING';`
          )
          .run(wf.id);
        this.db
          .prepare(
            `UPDATE agentic_workflows
             SET status = 'PARTIALLY_COMPLETED', interrupted_at = ?, updated_at = ?
             WHERE id = ?;`
          )
          .run(now, now, wf.id);
        this.emitEvent(wf.id, wf.project_id, 'workflow_interrupted_recoverable', null, { interruptedAt: now });
      }
      return orphaned.length;
    } catch {
      return 0;
    }
  }

  public createWorkflow(input: {
    projectId: string;
    userId: string;
    workflowType: WorkflowType;
    title?: string;
    objective?: string;
    componentId?: string | null;
    componentRevision?: string | null;
    conversationId?: string | null;
    idempotencyKey?: string;
    inputParameters?: Record<string, any>;
  }): any {
    if (input.idempotencyKey) {
      const existing = this.db
        .prepare(
          `SELECT id FROM agentic_workflows
           WHERE project_id = ? AND idempotency_key = ? AND status != 'CANCELLED'
           ORDER BY created_at DESC LIMIT 1;`
        )
        .get(input.projectId, input.idempotencyKey) as { id: string } | undefined;
      if (existing) {
        return this.getWorkflowById(existing.id);
      }
    }

    const plan: AgentExecutionPlan = agentPlannerService.createStructuredPlan({
      projectId: input.projectId,
      workflowType: input.workflowType,
      objective: input.objective || input.title,
      title: input.title,
      componentId: input.componentId,
      componentRevision: input.componentRevision,
      inputParameters: input.inputParameters,
    });

    const id = `wf-${randomUUID()}`;
    const params = { ...(input.inputParameters || {}) };
    if (plan.allowSyntheticDemo && params._allowSyntheticDemo === undefined) {
      params._allowSyntheticDemo = true;
    }

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO agentic_workflows (
            id, project_id, user_id, workflow_type, workflow_template, agent_objective,
            component_id, component_revision, conversation_id, title, status,
            current_step_index, total_steps, input_parameters_json, plan_graph_json, idempotency_key
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', 0, ?, ?, ?, ?);`
        )
        .run(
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
          input.idempotencyKey || null
        );

      plan.nodes.forEach((stepDef, idx) => {
        this.db
          .prepare(
            `INSERT INTO agentic_workflow_steps (
              id, workflow_id, step_order, step_key, name, description, tool_name,
              status, dependencies_json, parallel_group, requires_approval, max_retries, timeout_ms
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?);`
          )
          .run(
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
            stepDef.timeoutMs ?? 30000
          );
      });
    });

    this.emitEvent(id, input.projectId, 'workflow_planned', null, {
      workflowType: plan.workflowType,
      totalSteps: plan.nodes.length,
      missingInputs: plan.missingInputs,
    });

    return this.getWorkflowById(id);
  }

  public getWorkflowById(workflowId: string): any | null {
    const wf = this.db.prepare('SELECT * FROM agentic_workflows WHERE id = ? LIMIT 1;').get(workflowId) as any;
    if (!wf) return null;

    const steps = this.db
      .prepare('SELECT * FROM agentic_workflow_steps WHERE workflow_id = ? ORDER BY step_order ASC;')
      .all(workflowId) as any[];

    const approvals = this.db
      .prepare('SELECT * FROM agentic_approvals WHERE workflow_id = ? ORDER BY created_at ASC;')
      .all(workflowId) as any[];

    const events = this.listEvents(workflowId, 0);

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
      inputParameters: safeParseJson(wf.input_parameters_json, {}),
      planGraph: safeParseJson(wf.plan_graph_json, null),
      verificationSummary: safeParseJson(wf.verification_summary_json, null),
      finalResult: wf.final_result_json ? safeParseJson(wf.final_result_json, null) : null,
      reportMarkdown: wf.report_markdown,
      errorMessage: wf.error_message,
      cancellationReason: wf.cancellation_reason || null,
      interruptedAt: wf.interrupted_at || null,
      startedAt: wf.started_at,
      completedAt: wf.completed_at,
      createdAt: wf.created_at,
      updatedAt: wf.updated_at,
      steps: steps.map((s) => ({
        id: s.id,
        stepOrder: s.step_order,
        stepKey: s.step_key,
        name: s.name,
        description: s.description,
        toolName: s.tool_name,
        status: s.status,
        dependencies: safeParseJson<string[]>(s.dependencies_json, []),
        parallelGroup: s.parallel_group || null,
        requiresApproval: Boolean(s.requires_approval),
        retryCount: s.retry_count ?? 0,
        maxRetries: s.max_retries ?? 1,
        timeoutMs: s.timeout_ms ?? 30000,
        verificationStatus: s.verification_status || null,
        verificationNotes: safeParseJson(s.verification_notes_json, null),
        inputData: safeParseJson(s.input_data_json, {}),
        outputData: s.output_data_json ? safeParseJson(s.output_data_json, null) : null,
        errorMessage: s.error_message,
        durationMs: s.duration_ms,
        startedAt: s.started_at,
        completedAt: s.completed_at,
      })),
      approvals: approvals.map((a) => ({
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

  public listWorkflowsByProject(projectId: string): any[] {
    const rows = this.db
      .prepare('SELECT id FROM agentic_workflows WHERE project_id = ? ORDER BY created_at DESC;')
      .all(projectId) as any[];
    return rows.map((r) => this.getWorkflowById(r.id));
  }

  private isCancelled(workflowId: string): boolean {
    const row = this.db.prepare('SELECT status FROM agentic_workflows WHERE id = ?;').get(workflowId) as { status: string } | undefined;
    return row?.status === 'CANCELLED';
  }

  private recordToolExecutionLog(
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
  ): void {
    try {
      this.db
        .prepare(
          `INSERT INTO agentic_tool_executions (
            id, workflow_id, step_id, project_id, user_id, tool_name, tool_category,
            input_payload_json, output_payload_json, is_success, execution_duration_ms,
            error_code, error_message, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
        )
        .run(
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
          new Date().toISOString()
        );
    } catch {}
  }

  public async executeWorkflow(workflowId: string, actorUserId: string, workspaceIds?: string[]): Promise<any> {
    if (this.activeRunIds.has(workflowId)) {
      throw new Error('Workflow is already executing');
    }
    const initialWf = this.getWorkflowById(workflowId);
    if (!initialWf) throw new Error(`Workflow ${workflowId} not found`);
    if (initialWf.status === 'RUNNING') throw new Error('Workflow is already executing');
    if (initialWf.status === 'COMPLETED') return initialWf;
    if (initialWf.status === 'CANCELLED') return initialWf;

    const plan: AgentExecutionPlan | null = initialWf.planGraph;
    if (initialWf.inputParameters?.stopOnMissingInputs === true && plan?.missingInputs && plan.missingInputs.length > 0) {
      this.db
        .prepare(
          `UPDATE agentic_workflows
           SET status = 'WAITING_FOR_INPUT', verification_summary_json = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?;`
        )
        .run(JSON.stringify({ overallVerificationStatus: 'INPUT_INCOMPLETE', missingInputs: plan.missingInputs }), workflowId);
      this.emitEvent(workflowId, initialWf.projectId, 'waiting_for_input', null, { missingInputs: plan.missingInputs });
      return this.getWorkflowById(workflowId);
    }

    this.activeRunIds.add(workflowId);
    const startedAt = initialWf.startedAt || new Date().toISOString();

    this.db
      .prepare(`UPDATE agentic_workflows SET status = 'RUNNING', started_at = ?, interrupted_at = NULL WHERE id = ?;`)
      .run(startedAt, workflowId);
    this.emitEvent(workflowId, initialWf.projectId, 'workflow_started', null, { startedAt });

    try {
      const stepOutputs: Record<string, any> = {};
      for (const s of initialWf.steps) {
        if ((s.status === 'COMPLETED' || s.status === 'INPUT_INCOMPLETE' || s.status === 'INSUFFICIENT_DATA') && s.outputData) {
          stepOutputs[s.stepKey] = s.outputData;
        }
      }

      // Reset any FAILED step on resume to PENDING so it can be retried cleanly
      if (initialWf.status === 'PARTIALLY_COMPLETED' || initialWf.status === 'FAILED') {
        this.db
          .prepare(`UPDATE agentic_workflow_steps SET status = 'PENDING', error_message = NULL WHERE workflow_id = ? AND status = 'FAILED';`)
          .run(workflowId);
      }

      while (true) {
        if (this.isCancelled(workflowId)) {
          return this.getWorkflowById(workflowId);
        }

        const current = this.getWorkflowById(workflowId)!;
        const completedKeys = new Set(
          current.steps
            .filter((s: any) => s.status === 'COMPLETED' || s.status === 'SKIPPED' || s.status === 'INPUT_INCOMPLETE' || s.status === 'INSUFFICIENT_DATA')
            .map((s: any) => s.stepKey)
        );
        const pendingSteps = current.steps.filter((s: any) => s.status === 'PENDING');

        if (pendingSteps.length === 0) {
          break;
        }

        // Select DAG-ready steps (all dependencies satisfied)
        const readySteps = pendingSteps.filter((s: any) =>
          (s.dependencies || []).every((dep: string) => completedKeys.has(dep))
        );

        if (readySteps.length === 0) {
          // Deadlock or failed upstream dependency
          const anyFailed = current.steps.some((s: any) => s.status === 'FAILED');
          const status = completedKeys.size > 0 ? 'PARTIALLY_COMPLETED' : 'FAILED';
          this.db
            .prepare(`UPDATE agentic_workflows SET status = ?, error_message = ?, completed_at = ? WHERE id = ?;`)
            .run(
              status,
              anyFailed ? 'Workflow halted due to upstream step failure.' : 'Workflow dependencies cannot be satisfied.',
              new Date().toISOString(),
              workflowId
            );
          return this.getWorkflowById(workflowId);
        }

        // Enforce bounded concurrency
        const wave = readySteps.slice(0, MAX_CONCURRENT_STEPS);

        // Check approval gate on any HIGH_IMPACT step in the wave before executing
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
            this.db
              .prepare(
                `INSERT INTO agentic_approvals (
                  id, workflow_id, step_id, project_id, action_type, description,
                  previous_state_json, proposed_state_json, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING');`
              )
              .run(
                `appr-${randomUUID().slice(0, 12)}`,
                workflowId,
                gatedStep.id,
                current.projectId,
                gatedStep.toolName,
                `Human approval required before executing ${gatedStep.name} (${gatedStep.toolName})`,
                JSON.stringify({ currentStepIndex: completedKeys.size }),
                JSON.stringify(redactSecrets({ ...current.inputParameters, stepKey: gatedStep.stepKey }))
              );
          }

          this.db
            .prepare(`UPDATE agentic_workflow_steps SET status = 'WAITING_FOR_APPROVAL' WHERE id = ?;`)
            .run(gatedStep.id);
          this.db
            .prepare(`UPDATE agentic_workflows SET status = 'WAITING_FOR_APPROVAL', current_step_index = ? WHERE id = ?;`)
            .run(completedKeys.size, workflowId);

          this.emitEvent(workflowId, current.projectId, 'waiting_for_approval', gatedStep.stepKey, {
            stepName: gatedStep.name,
            toolName: gatedStep.toolName,
          });
          return this.getWorkflowById(workflowId);
        }

        // Execute parallel DAG wave with retries + timeouts + verifier
        const waveResults = await Promise.all(
          wave.map(async (step: any) => {
            const stepStart = Date.now();
            this.db
              .prepare(`UPDATE agentic_workflow_steps SET status = 'RUNNING', started_at = ? WHERE id = ?;`)
              .run(new Date().toISOString(), step.id);
            this.emitEvent(workflowId, current.projectId, 'step_started', step.stepKey, {
              toolName: step.toolName,
              parallelGroup: step.parallelGroup,
            });

            // Wire context outputs cleanly into tool parameters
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

            // Inherit stored project baseline parameters cleanly when explicit inputs omitted
            const activeProj = getProjectById(current.projectId);
            // Derive downstream mechanics inputs deterministically from the
            // completed shaft analysis instead of relying on tool defaults.
            // Rotating bending gives the alternating stress; steady torsion
            // gives a von Mises mean equivalent of sqrt(3)*tau. The fatigue
            // stress-concentration factor kf is intentionally NOT derived:
            // no notch geometry (fillet radius, keyway form) is present in
            // workflow inputs, so the fatigue step reports INPUT_INCOMPLETE
            // rather than assuming a smooth shaft.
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
            let execRes: { success: boolean; data?: any; error?: string; verification?: any } = {
              success: false,
              error: 'Not executed',
            };

            while (attempts < maxAttempts) {
              attempts++;
              execRes = await EngineeringToolRegistry.executeTool(step.toolName, toolInput, {
                projectId: current.projectId,
                userId: actorUserId,
                workspaceIds,
                timeoutMs: step.timeoutMs ?? 30000,
              });
              if (execRes.success) break;
              const isRetryable = /timeout|busy|locked|econn|network/i.test(execRes.error || '');
              if (!isRetryable || attempts >= maxAttempts) break;
            }

            const durationMs = Date.now() - stepStart;
            const completedAt = new Date().toISOString();
            const toolDef = EngineeringToolRegistry.get(step.toolName);
            this.recordToolExecutionLog(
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

            // Honest missing-input outcomes are terminal workflow results,
            // not execution failures: the step ran, refused to fabricate
            // inputs, and downstream steps proceed with that limitation
            // recorded (planner completion conditions allow steps to be
            // "explicitly marked with honest missing-input statuses").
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
              // agentic_workflow_steps.status has a CHECK constraint without
              // INPUT_INCOMPLETE, so the step is recorded COMPLETED with
              // verification_status INPUT_INCOMPLETE and the missing-input
              // payload preserved in output_data_json.
              this.db
                .prepare(
                  `UPDATE agentic_workflow_steps
                   SET status = 'COMPLETED', output_data_json = ?, error_message = ?, retry_count = ?, verification_status = ?,
                       verification_notes_json = ?, duration_ms = ?, completed_at = ?
                   WHERE id = ?;`
                )
                .run(
                  JSON.stringify(redactSecrets(incompleteOutput)),
                  execRes.error || incompleteOutput.error || incompleteOutput.reason || 'Required inputs are missing.',
                  attempts - 1,
                  'INPUT_INCOMPLETE',
                  JSON.stringify(execRes.verification || {}),
                  durationMs,
                  completedAt,
                  step.id
                );
              this.emitEvent(workflowId, current.projectId, 'step_input_incomplete', step.stepKey, {
                durationMs,
                verificationStatus: 'INPUT_INCOMPLETE',
                missingInputs: execRes.verification?.missingInputs || incompleteOutput.missingInputs || [],
              });
              return { step, ok: true, incomplete: true };
            }

            if (!execRes.success) {
              const errStr = execRes.error || 'Step failed verification';
              this.db
                .prepare(
                  `UPDATE agentic_workflow_steps
                   SET status = 'FAILED', error_message = ?, retry_count = ?, verification_status = ?,
                       verification_notes_json = ?, duration_ms = ?, completed_at = ?
                   WHERE id = ?;`
                )
                .run(
                  errStr,
                  attempts - 1,
                  execRes.verification?.verificationStatus || 'EXECUTION_FAILED',
                  JSON.stringify(execRes.verification || {}),
                  durationMs,
                  completedAt,
                  step.id
                );
              this.emitEvent(workflowId, current.projectId, 'step_failed', step.stepKey, {
                error: errStr,
                verificationStatus: execRes.verification?.verificationStatus || 'EXECUTION_FAILED',
              });
              return { step, ok: false, error: errStr };
            }

            stepOutputs[step.stepKey] = execRes.data;
            this.db
              .prepare(
                `UPDATE agentic_workflow_steps
                 SET status = 'COMPLETED', output_data_json = ?, retry_count = ?, verification_status = ?,
                     verification_notes_json = ?, duration_ms = ?, completed_at = ?
                 WHERE id = ?;`
              )
              .run(
                JSON.stringify(redactSecrets(execRes.data)),
                attempts - 1,
                execRes.verification?.verificationStatus || 'EXECUTION_SUCCESS',
                JSON.stringify(execRes.verification || {}),
                durationMs,
                completedAt,
                step.id
              );

            this.emitEvent(workflowId, current.projectId, 'step_completed', step.stepKey, {
              durationMs,
              verificationStatus: execRes.verification?.verificationStatus || 'EXECUTION_SUCCESS',
            });
            return { step, ok: true };
          })
        );

        const completedCountNow = completedKeys.size + waveResults.filter((r) => r.ok).length;
        this.db
          .prepare(`UPDATE agentic_workflows SET current_step_index = ? WHERE id = ?;`)
          .run(completedCountNow, workflowId);

        const failedInWave = waveResults.find((r) => !r.ok);
        if (failedInWave) {
          const partialStatus = completedCountNow > 0 ? 'PARTIALLY_COMPLETED' : 'FAILED';
          this.db
            .prepare(
              `UPDATE agentic_workflows
               SET status = ?, error_message = ?, final_result_json = ?, completed_at = ?
               WHERE id = ?;`
            )
            .run(
              partialStatus,
              `Step ${failedInWave.step.name} failed: ${failedInWave.error}`,
              JSON.stringify(redactSecrets(stepOutputs)),
              new Date().toISOString(),
              workflowId
            );
          this.emitEvent(workflowId, current.projectId, 'workflow_partial_or_failed', failedInWave.step.stepKey, {
            status: partialStatus,
            error: failedInWave.error,
          });
          return this.getWorkflowById(workflowId);
        }
      }

      if (this.isCancelled(workflowId)) {
        return this.getWorkflowById(workflowId);
      }

      const finalWf = this.getWorkflowById(workflowId)!;
      const verificationSummary = this.computeVerificationSummary(finalWf.steps);
      const completedAt = new Date().toISOString();
      const reportMd = this.generateUnifiedReportMarkdown(finalWf, stepOutputs, verificationSummary);

      this.db
        .prepare(
          `UPDATE agentic_workflows
           SET status = 'COMPLETED', current_step_index = ?, final_result_json = ?,
               verification_summary_json = ?, report_markdown = ?, completed_at = ?
           WHERE id = ?;`
        )
        .run(
          finalWf.totalSteps,
          JSON.stringify(redactSecrets(stepOutputs)),
          JSON.stringify(verificationSummary),
          reportMd,
          completedAt,
          workflowId
        );

      try {
        if (finalWf.workflowType === 'change_impact_analysis') {
          projectMemoryService.recordEngineeringCorrection(finalWf.projectId, {
            text: `Executed change impact workflow (${finalWf.id}) covering ${finalWf.totalSteps} verification steps.`,
            componentId: finalWf.componentId,
            componentRevision: finalWf.componentRevision,
            recordedBy: actorUserId,
          });
        }
      } catch {}

      this.emitEvent(workflowId, finalWf.projectId, 'workflow_completed', null, {
        verificationSummary,
      });

      return this.getWorkflowById(workflowId);
    } catch (err: any) {
      this.db
        .prepare(
          `UPDATE agentic_workflows
           SET status = 'FAILED', error_message = ?, completed_at = ?
           WHERE id = ?;`
        )
        .run(err.message, new Date().toISOString(), workflowId);
      throw err;
    } finally {
      this.activeRunIds.delete(workflowId);
    }
  }

  public async resumeWorkflow(workflowId: string, actorUserId: string, workspaceIds?: string[]): Promise<any> {
    const wf = this.getWorkflowById(workflowId);
    if (!wf) throw new Error(`Workflow ${workflowId} not found`);
    if (wf.status === 'CANCELLED') throw new Error('Cannot resume a cancelled workflow.');
    if (wf.status === 'COMPLETED') return wf;
    if (wf.status === 'WAITING_FOR_APPROVAL') {
      const pending = (wf.approvals || []).find((a: any) => a.status === 'PENDING');
      if (pending) {
        throw new Error(`Workflow is awaiting engineer approval (${pending.actionType}) before resuming.`);
      }
    }
    return this.executeWorkflow(workflowId, actorUserId, workspaceIds);
  }

  public async decideApproval(input: {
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

    const wf = this.getWorkflowById(input.workflowId);
    if (!wf) throw new Error(`Workflow ${input.workflowId} not found`);
    const appr = this.db
      .prepare('SELECT * FROM agentic_approvals WHERE id = ? AND workflow_id = ? LIMIT 1;')
      .get(input.approvalId, input.workflowId) as any;
    if (!appr) throw new Error('Approval request not found.');
    if (appr.status !== 'PENDING') {
      throw new Error(`Approval ${input.approvalId} has already been ${appr.status}.`);
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE agentic_approvals
         SET status = ?, approved_by = ?, approver_role = ?, decision_notes = ?, decided_at = ?
         WHERE id = ?;`
      )
      .run(input.decision, input.actorUserId, input.actorRole, input.notes || '', now, input.approvalId);

    this.emitEvent(input.workflowId, wf.projectId, 'approval_decided', null, {
      approvalId: input.approvalId,
      decision: input.decision,
      actorUserId: input.actorUserId,
    });

    if (input.decision === 'REJECTED') {
      this.db
        .prepare(`UPDATE agentic_workflow_steps SET status = 'FAILED', error_message = ? WHERE id = ?;`)
        .run(`Rejected by ${input.actorRole}: ${input.notes || 'No notes'}`, appr.step_id);
      this.db
        .prepare(`UPDATE agentic_workflows SET status = 'CANCELLED', cancellation_reason = ?, completed_at = ? WHERE id = ?;`)
        .run(`Approval rejected by ${input.actorUserId}`, now, input.workflowId);
      return this.getWorkflowById(input.workflowId);
    }

    // Re-queue gated step as PENDING and resume workflow
    this.db.prepare(`UPDATE agentic_workflow_steps SET status = 'PENDING' WHERE id = ?;`).run(appr.step_id);
    return this.executeWorkflow(input.workflowId, input.actorUserId, input.workspaceIds);
  }

  public cancelWorkflow(workflowId: string, reason = 'Cancelled by user'): any {
    this.db
      .prepare(
        `UPDATE agentic_workflows
         SET status = 'CANCELLED', cancellation_reason = ?, completed_at = CURRENT_TIMESTAMP
         WHERE id = ?;`
      )
      .run(reason, workflowId);
    const wf = this.getWorkflowById(workflowId);
    if (wf) {
      this.emitEvent(workflowId, wf.projectId, 'workflow_cancelled', null, { reason });
    }
    return wf;
  }

  private computeVerificationSummary(steps: any[]): Record<string, any> {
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
      if (s.verificationNotes?.missingInputs?.length) {
        missingInputs.push(...s.verificationNotes.missingInputs);
      }
      if (s.verificationNotes?.warnings?.length) {
        warnings.push(...s.verificationNotes.warnings);
      }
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

  private generateUnifiedReportMarkdown(wf: any, outputs: Record<string, any>, verificationSummary: Record<string, any>): string {
    const isLegacyTemplate =
      wf.workflowType === 'cad_to_manufacturing_plan' ||
      wf.workflowType === 'complete_manufacturing_simulation' ||
      wf.workflowType === 'cost_and_process_optimization';

    const usedSynthetic = Object.values(outputs).some((o: any) => o?.isSyntheticFallback === true);

    if (isLegacyTemplate && !wf.inputParameters?.strictVerification) {
      const cad = outputs.cad_geometry?.summary;
      const dfm = outputs.dfm_inspection;
      const mat = outputs.material_selection?.selectedMaterial;
      const mach = outputs.machine_selection?.selectedMachine;
      const plan = outputs.process_planning;
      const cam = outputs.gcode_parsing;
      const sim = outputs.simulation_run;
      const stab = outputs.stability_analysis;

      return [
        `# Quantum MechAI Unified Manufacturing Engineering Report`,
        `**Workflow ID:** \`${wf.id}\` | **Workflow Type:** \`${wf.workflowType}\``,
        `**Project ID:** \`${wf.projectId}\` | **Triggered By:** \`${wf.userId}\``,
        `**Execution Status:** \`COMPLETED\` | **Verification Status:** \`${verificationSummary.overallVerificationStatus}\` | **Steps Executed:** ${wf.totalSteps}/${wf.totalSteps}`,
        `**Timestamp:** ${new Date().toISOString()}`,
        ``,
        `---`,
        ``,
        `## 1. Executive Summary`,
        usedSynthetic
          ? `Workflow executed with **nominal placeholder inputs** where CAD/NC files were not attached. Verification status: \`${verificationSummary.overallVerificationStatus}\`. Upload a STEP/IGES CAD file for physical B-Rep verification.`
          : `Quantum MechAI Autonomous Copilot orchestrated deterministic CAD geometry, DFM, resource selection, process planning, and simulation across ${wf.totalSteps} verified steps.`,
        ``,
        `## 2. Part Geometry & Topology Verification`,
        `- **Basis:** ${outputs.cad_geometry?.measurementBasis || 'UNSPECIFIED'}`,
        `- **B-Rep Solid Validity:** ${outputs.cad_geometry?.isValidBrep ? 'VALID' : 'NOT_VERIFIED'}`,
        `- **Volume:** ${cad?.volumeMm3 ?? 'NOT_AVAILABLE'} mm³`,
        `- **Surface Area:** ${cad?.surfaceAreaMm2 ?? 'NOT_AVAILABLE'} mm²`,
        `- **Bounding Box Dimensions:** ${cad?.boundingBox?.dimensions ? cad.boundingBox.dimensions.join(' × ') + ' mm' : 'NOT_AVAILABLE'}`,
        ``,
        `## 3. Manufacturing Feasibility (DFM) Findings`,
        `- **Overall Feasibility:** \`${dfm?.overallOutcome || 'NOT_EVALUATED'}\``,
        `- **Evaluated DFM Rules:** ${dfm?.dfmFindingsCount ?? dfm?.findings?.length ?? 0}`,
        `- **Identified Issues:** ${dfm?.issueCount ?? 0}`,
        ``,
        `## 4. Material Selection & Machinability Parameters`,
        `- **Material Name:** ${mat?.name || 'NOT_SPECIFIED'}`,
        `- **ISO Group:** ${mat?.isoMaterialGroup || 'NOT_SPECIFIED'}`,
        `- **Hardness:** ${mat?.hardnessHB ?? 'NOT_SPECIFIED'} HB`,
        ``,
        `## 5. CNC Machine Selection & Capability Envelope`,
        `- **Selected Machine:** ${mach?.name || 'NOT_SPECIFIED'}`,
        `- **Category:** ${mach?.machineCategory || 'NOT_SPECIFIED'}`,
        ``,
        `## 10. G-code / NC Toolpath Inspection`,
        `- **Status:** \`${cam?.status || cam?.overallStatus || 'NOT_EXECUTED'}\``,
        `- **Rapid Plunge Violations:** ${cam?.rapidPlungeCount ?? 'N/A'}`,
        ``,
        `## 11. High-Fidelity Kinematic CNC Simulation`,
        `- **Simulation Verdict:** \`${sim?.overallVerdict || 'NOT_EXECUTED'}\``,
        `- **Collisions Detected:** ${sim?.collisions?.length ?? 'N/A'}`,
        ``,
        `## 15. Dynamic Machining Stability & Chatter Lobes`,
        `- **Status:** \`${stab?.status || 'INSUFFICIENT_DATA'}\``,
        ``,
        `## 16. Production Time & Cycle-Time Estimates`,
        `- **Single Part Cycle Time:** ${plan?.totalCycleTimeMinutes != null ? plan.totalCycleTimeMinutes.toFixed(1) + ' min' : 'NOT_AVAILABLE'}`,
        ``,
        `## 17. Batch Economics & Manufacturing Cost Analysis`,
        `- **Cost Status:** ${plan?.totalEstimatedCostUsd != null ? `$${Number(plan.totalEstimatedCostUsd).toFixed(2)} USD (configured/estimated)` : 'MISSING_PRICING_CONFIGURATION (no shop-rate fabricated)'}`,
        ``,
        `## 20. Data Provenance & Confidence Accounting`,
        `- **Overall Verification Status:** \`${verificationSummary.overallVerificationStatus}\``,
        `- **Missing Inputs:** ${verificationSummary.missingInputs.length ? verificationSummary.missingInputs.join('; ') : 'None flagged'}`,
        `- **Warnings:** ${verificationSummary.warnings.length ? verificationSummary.warnings.join('; ') : 'None'}`,
        ``,
        `## 22. Engineering Sign-Off & Release Authorization`,
        `**Prepared By:** Quantum MechAI Engineering Copilot`,
        `**Approval Required Before Physical Machining:** YES`,
      ].join('\n');
    }

    // Strictly factual Prompt 14 Engineering & Manufacturing Execution Report
    const stepRows = wf.steps.map(
      (s: any) =>
        `| ${s.stepOrder} | ${s.name} | \`${s.toolName}\` | \`${s.status}\` | \`${s.verificationStatus || 'UNVERIFIED'}\` | ${s.durationMs ?? '-'} ms |`
    );

    return [
      `# Quantum MechAI Engineering Copilot Execution Report`,
      `**Objective:** ${wf.objective}`,
      `**Workflow ID:** \`${wf.id}\` | **Template:** \`${wf.workflowType}\``,
      `**Project ID:** \`${wf.projectId}\`${wf.componentId ? ` | **Component:** \`${wf.componentId}\` (${wf.componentRevision || 'Rev A'})` : ''}`,
      `**Overall Verification Status:** \`${verificationSummary.overallVerificationStatus}\``,
      ``,
      `## 1. Execution & Verification Summary`,
      `| # | Step | Tool | Execution | Engineering Verification | Duration |`,
      `| :--- | :--- | :--- | :--- | :--- | :--- |`,
      ...stepRows,
      ``,
      `## 2. Missing Inputs & Unverified Gaps`,
      verificationSummary.missingInputs.length > 0
        ? verificationSummary.missingInputs.map((m: string) => `- **MISSING:** ${m}`).join('\n')
        : `- No missing required inputs reported for executed tools.`,
      ``,
      `## 3. Warnings & Limitations`,
      verificationSummary.warnings.length > 0
        ? verificationSummary.warnings.map((w: string) => `- ${w}`).join('\n')
        : `- No additional engineering warnings triggered.`,
      ``,
      `## 4. Verified Output Snapshots`,
      `\`\`\`json`,
      JSON.stringify(redactSecrets(outputs), null, 2).slice(0, 6000),
      `\`\`\``,
    ].join('\n');
  }
}

export const agenticWorkflowOrchestrator = new AgenticWorkflowOrchestrator();

// Expose workflow planning/execution/status directly in the unified EngineeringToolRegistry
EngineeringToolRegistry.register({
  name: 'plan_engineering_workflow',
  category: 'REPORTING',
  description: 'Builds a structured DAG execution plan and identifies missing inputs for Workflows A-G.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const plan = agentPlannerService.createStructuredPlan({
      projectId: input.projectId || ctx.projectId,
      workflowType: input.workflowType,
      objective: input.objective,
      componentId: input.componentId,
      componentRevision: input.componentRevision,
      inputParameters: input.inputParameters,
    });
    return { success: true, plan };
  },
});

EngineeringToolRegistry.register({
  name: 'execute_engineering_workflow',
  category: 'REPORTING',
  description: 'Creates and executes an autonomous DAG workflow (Workflows A-G) with checkpointing, verification, and approval gating.',
  governanceTier: 'REVERSIBLE',
  requiresApproval: false,
  execute: async (input, ctx) => {
    const wf = agenticWorkflowOrchestrator.createWorkflow({
      projectId: input.projectId || ctx.projectId,
      userId: ctx.userId,
      workflowType: input.workflowType || agentPlannerService.inferTemplateFromPrompt(input.objective || ''),
      objective: input.objective,
      componentId: input.componentId,
      componentRevision: input.componentRevision,
      conversationId: input.conversationId,
      idempotencyKey: input.idempotencyKey,
      inputParameters: input.inputParameters || input,
    });
    return agenticWorkflowOrchestrator.executeWorkflow(wf.id, ctx.userId, ctx.workspaceIds);
  },
});

EngineeringToolRegistry.register({
  name: 'get_workflow_status',
  category: 'REPORTING',
  description: 'Retrieves persisted workflow status, step DAG checkpoints, verification statuses, and pending approvals.',
  governanceTier: 'READ_ONLY',
  requiresApproval: false,
  execute: async (input) => {
    const wf = agenticWorkflowOrchestrator.getWorkflowById(String(input.workflowId));
    if (!wf) return { error: `Workflow ${input.workflowId} not found.` };
    return wf;
  },
});
