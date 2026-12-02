import { randomUUID } from 'node:crypto';
import { getDb, runInTransaction } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { getProjectById } from '../projectService.js';
import { componentService } from '../componentService.js';
import { engineeringDependencyService } from '../engineeringDependencyService.js';
import { processPlanningService } from '../processPlanning/processPlanningService.js';
import {
  ResourceConflictError,
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

export type JobStatus =
  | 'DRAFT'
  | 'ENGINEERING_REVIEW'
  | 'READY_FOR_PLANNING'
  | 'PLANNED'
  | 'RELEASED'
  | 'IN_PROGRESS'
  | 'ON_HOLD'
  | 'PARTIALLY_COMPLETED'
  | 'QUALITY_REVIEW'
  | 'COMPLETED'
  | 'CANCELLED';

const VALID_JOB_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
  DRAFT: ['ENGINEERING_REVIEW', 'READY_FOR_PLANNING', 'CANCELLED'],
  ENGINEERING_REVIEW: ['READY_FOR_PLANNING', 'DRAFT', 'ON_HOLD', 'CANCELLED'],
  READY_FOR_PLANNING: ['PLANNED', 'ENGINEERING_REVIEW', 'ON_HOLD', 'CANCELLED'],
  PLANNED: ['RELEASED', 'READY_FOR_PLANNING', 'ON_HOLD', 'CANCELLED'],
  RELEASED: ['IN_PROGRESS', 'ON_HOLD', 'CANCELLED'],
  IN_PROGRESS: ['PARTIALLY_COMPLETED', 'QUALITY_REVIEW', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  ON_HOLD: ['ENGINEERING_REVIEW', 'READY_FOR_PLANNING', 'PLANNED', 'RELEASED', 'IN_PROGRESS', 'CANCELLED'],
  PARTIALLY_COMPLETED: ['IN_PROGRESS', 'QUALITY_REVIEW', 'ON_HOLD', 'COMPLETED', 'CANCELLED'],
  QUALITY_REVIEW: ['COMPLETED', 'IN_PROGRESS', 'PARTIALLY_COMPLETED', 'ON_HOLD', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

function assertEngineerOrOperator(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot create or modify production operations records.');
  }
}

function assertWorkspaceScope(workspaceId: string, actor: ResourceActor): void {
  if (actor.workspaceIds && !actor.workspaceIds.includes(workspaceId) && workspaceId !== 'ws-default') {
    throw new ResourceForbiddenError(`Access denied to workspace "${workspaceId}".`);
  }
}

export class ManufacturingJobService {
  // ── 1. Job Creation & Lifecycle ──────────────────────────────────────────────

  public createJob(
    input: {
      projectId: string;
      componentId?: string | null;
      componentRevision?: string | null;
      processPlanId?: string | null;
      cadFileId?: string | null;
      camFileId?: string | null;
      materialId?: string | null;
      routeType?: string | null;
      machineId?: string | null;
      costEstimateId?: string | null;
      batchQuantity: number;
      priority?: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
      plannedStartDate?: string | null;
      plannedCompletionDate?: string | null;
      responsibleUserId?: string | null;
      inspectionRequirements?: string[];
      acceptanceCriteria?: string[];
      notes?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    if (!Number.isFinite(input.batchQuantity) || input.batchQuantity <= 0) {
      throw new ResourceValidationError('batchQuantity must be a positive integer.');
    }
    const project = getProjectById(input.projectId);
    if (!project) throw new ResourceNotFoundError(`Project "${input.projectId}" not found.`);
    const wsId = project.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspaceScope(wsId, actor);

    const db = getDb();
    if (input.idempotencyKey) {
      const existing = db
        .prepare('SELECT * FROM manufacturing_jobs WHERE idempotency_key = ?;')
        .get(input.idempotencyKey) as any;
      if (existing) return this.getJobById(existing.id, actor.workspaceIds);
    }

    const comps = componentService.getComponentsByProject(project.id);
    const compId = input.componentId || comps[0]?.id || null;
    const compRev =
      input.componentRevision ||
      (compId ? componentService.listComponentRevisions(project.id, compId)[0]?.revisionCode || 'Rev A' : 'Rev A');

    const now = new Date().toISOString();
    const jobId = `job-${randomUUID().slice(0, 12)}`;
    const jobNumber = `JOB-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    let estCycleMin: number | null = null;
    let estCostTotal: number | null = null;
    if (input.processPlanId) {
      const plan = db.prepare('SELECT * FROM process_plans WHERE id = ?;').get(input.processPlanId) as any;
      if (plan?.time_summary_json) {
        const ts = JSON.parse(plan.time_summary_json);
        estCycleMin = ts.perPartTotalMin ?? null;
      }
    }
    if (input.costEstimateId) {
      const ce = db.prepare('SELECT * FROM cost_estimates WHERE id = ?;').get(input.costEstimateId) as any;
      if (ce?.breakdown_json) {
        const bj = JSON.parse(ce.breakdown_json);
        estCostTotal = bj.totals?.totalBatchCost ?? null;
      }
    }

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO manufacturing_jobs (
          id, workspace_id, job_number, revision, project_id, component_id, component_revision,
          process_plan_id, cad_file_id, cam_file_id, material_id, route_type, machine_id, cost_estimate_id,
          batch_quantity, priority, status, planned_start_date, planned_completion_date,
          responsible_user_id, estimated_cycle_time_min, estimated_cost_total,
          inspection_requirements_json, acceptance_criteria_json, attachments_json,
          optimistic_version, idempotency_key, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, '[]', 1, ?, ?, ?, ?, ?);`
      ).run(
        jobId,
        wsId,
        jobNumber,
        project.id,
        compId,
        compRev,
        input.processPlanId ?? null,
        input.cadFileId ?? null,
        input.camFileId ?? null,
        input.materialId ?? project.parameters?.materialId ?? null,
        input.routeType ?? null,
        input.machineId ?? null,
        input.costEstimateId ?? null,
        Math.round(input.batchQuantity),
        input.priority || 'NORMAL',
        input.plannedStartDate ?? null,
        input.plannedCompletionDate ?? null,
        input.responsibleUserId ?? actor.userId,
        estCycleMin,
        estCostTotal,
        JSON.stringify(input.inspectionRequirements || []),
        JSON.stringify(input.acceptanceCriteria || []),
        input.idempotencyKey ?? null,
        input.notes ?? null,
        actor.userId,
        now,
        now
      );

      db.prepare(
        `INSERT INTO manufacturing_job_history (id, job_id, previous_status, new_status, revision, change_summary, changed_by, created_at)
         VALUES (?, ?, NULL, 'DRAFT', 1, ?, ?, ?);`
      ).run(`mjh-${randomUUID().slice(0, 12)}`, jobId, 'Manufacturing job created in DRAFT status', actor.userId, now);

      recordAuditEvent({
        userId: actor.userId,
        projectId: project.id,
        actionType: 'MANUFACTURING_JOB_CREATED',
        entityType: 'manufacturing_job',
        entityId: jobId,
        actionSummary: `Created manufacturing job ${jobNumber} (Qty ${Math.round(input.batchQuantity)})`,
        metadata: { workspaceId: wsId, jobNumber, batchQuantity: Math.round(input.batchQuantity) },
      });
    });

    return this.getJobById(jobId, actor.workspaceIds);
  }

  public listJobs(filters?: { workspaceIds?: string[]; projectId?: string; status?: string }): any[] {
    const db = getDb();
    const clauses: string[] = ['1=1'];
    const params: any[] = [];
    if (filters?.workspaceIds && filters.workspaceIds.length > 0) {
      clauses.push(`workspace_id IN (${filters.workspaceIds.map(() => '?').join(', ')})`);
      params.push(...filters.workspaceIds);
    }
    if (filters?.projectId) {
      clauses.push('project_id = ?');
      params.push(filters.projectId);
    }
    if (filters?.status) {
      clauses.push('status = ?');
      params.push(filters.status);
    }
    return db
      .prepare(`SELECT * FROM manufacturing_jobs WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC;`)
      .all(...params);
  }

  public getJobById(jobId: string, workspaceIds?: string[]): any {
    const db = getDb();
    const job = db.prepare('SELECT * FROM manufacturing_jobs WHERE id = ?;').get(jobId) as any;
    if (!job) throw new ResourceNotFoundError(`Manufacturing job "${jobId}" not found.`);
    if (workspaceIds && !workspaceIds.includes(job.workspace_id) && job.workspace_id !== 'ws-default') {
      throw new ResourceForbiddenError('Cross-workspace job access denied.');
    }
    const history = db
      .prepare('SELECT * FROM manufacturing_job_history WHERE job_id = ? ORDER BY created_at ASC;')
      .all(jobId);
    const routings = db
      .prepare('SELECT * FROM production_routings WHERE job_id = ? ORDER BY revision DESC;')
      .all(jobId);
    const operations = db
      .prepare('SELECT * FROM production_operation_cards WHERE job_id = ? ORDER BY sequence_order ASC;')
      .all(jobId);
    const executions = db
      .prepare('SELECT * FROM production_execution_logs WHERE job_id = ? ORDER BY created_at ASC;')
      .all(jobId);
    const allocations = db
      .prepare(
        `SELECT a.*, b.supplier_name, b.grade_specification, b.heat_number, b.certificate_ref, b.inspection_status
         FROM material_batch_allocations a
         JOIN material_batches b ON b.id = a.batch_id
         WHERE a.job_id = ?;`
      )
      .all(jobId);

    return {
      ...job,
      inspectionRequirements: JSON.parse(job.inspection_requirements_json || '[]'),
      acceptanceCriteria: JSON.parse(job.acceptance_criteria_json || '[]'),
      attachments: JSON.parse(job.attachments_json || '[]'),
      history,
      routings,
      operations,
      executions,
      materialAllocations: allocations,
    };
  }

  public checkJobReleaseBlockers(jobId: string, workspaceIds?: string[]): {
    readyForRelease: boolean;
    blockers: string[];
    warnings: string[];
  } {
    const job = this.getJobById(jobId, workspaceIds);
    const blockers: string[] = [];
    const warnings: string[] = [];

    if (!job.material_id) blockers.push('Missing material_id on job.');
    if (!job.machine_id) blockers.push('Missing machine_id on job.');

    const chain = engineeringDependencyService.getEngineeringChainStatus(job.project_id, job.component_id);
    if (chain.staleDomains.length > 0) {
      blockers.push(`Stale engineering results detected: ${chain.staleDomains.join(', ')}`);
    }

    const activeRouting = job.routings[0];
    if (!activeRouting) {
      blockers.push('No production routing created for job.');
    } else {
      if (activeRouting.status !== 'APPROVED') {
        blockers.push(`Production routing "${activeRouting.routing_number}" is "${activeRouting.status}" (must be APPROVED).`);
      }
      if (activeRouting.stale_flag) {
        blockers.push(`Production routing is flagged STALE: ${activeRouting.stale_reason || 'upstream change'}`);
      }
    }

    if ((job.operations || []).filter((op: any) => !activeRouting || op.routing_id === activeRouting.id).some((op: any) => op.stale_flag)) {
      blockers.push('One or more operation cards on the active routing are flagged STALE.');
    }
    if ((job.materialAllocations || []).length === 0) {
      warnings.push('No material batch allocated to job yet.');
    }
    if (!job.cost_estimate_id) {
      warnings.push('No cost estimate linked to job.');
    }

    return { readyForRelease: blockers.length === 0, blockers, warnings };
  }

  public transitionJobStatus(
    jobId: string,
    input: {
      newStatus: JobStatus;
      reason?: string;
      expectedVersion?: number;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    const job = this.getJobById(jobId, actor.workspaceIds);
    const currentStatus = job.status as JobStatus;

    if (input.expectedVersion != null && Number(job.optimistic_version) !== input.expectedVersion) {
      throw new ResourceConflictError(
        `Concurrent update conflict on job ${job.job_number}: expected v${input.expectedVersion}, actual v${job.optimistic_version}.`
      );
    }

    const allowed = VALID_JOB_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(input.newStatus)) {
      throw new ResourceValidationError(
        `Invalid job status transition: ${currentStatus} -> ${input.newStatus}. Allowed: ${allowed.join(', ') || 'none'}.`
      );
    }

    // Human governance & blocker gates
    if (input.newStatus === 'RELEASED') {
      if (actor.userId === 'copilot-agent') {
        throw new ResourceForbiddenError('AI Copilot cannot approve or release a manufacturing job without human authorization.');
      }
      const readiness = this.checkJobReleaseBlockers(jobId, actor.workspaceIds);
      if (!readiness.readyForRelease) {
        throw new ResourceValidationError(`Cannot release job: ${readiness.blockers.join(' | ')}`);
      }
    }

    const db = getDb();
    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE manufacturing_jobs
         SET status = ?,
             approved_by = CASE WHEN ? = 'RELEASED' THEN ? ELSE approved_by END,
             approved_at = CASE WHEN ? = 'RELEASED' THEN ? ELSE approved_at END,
             actual_start_at = CASE WHEN ? = 'IN_PROGRESS' AND actual_start_at IS NULL THEN ? ELSE actual_start_at END,
             actual_completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE actual_completed_at END,
             optimistic_version = optimistic_version + 1,
             updated_at = ?
         WHERE id = ?;`
      ).run(
        input.newStatus,
        input.newStatus,
        actor.userId,
        input.newStatus,
        now,
        input.newStatus,
        now,
        input.newStatus,
        now,
        now,
        jobId
      );

      db.prepare(
        `INSERT INTO manufacturing_job_history (id, job_id, previous_status, new_status, revision, change_summary, changed_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        `mjh-${randomUUID().slice(0, 12)}`,
        jobId,
        currentStatus,
        input.newStatus,
        job.revision,
        input.reason || `Transitioned ${currentStatus} -> ${input.newStatus}`,
        actor.userId,
        now
      );

      recordAuditEvent({
        userId: actor.userId,
        projectId: job.project_id,
        actionType: `MANUFACTURING_JOB_${input.newStatus}`,
        entityType: 'manufacturing_job',
        entityId: jobId,
        actionSummary: `Job ${job.job_number}: ${currentStatus} -> ${input.newStatus}`,
        metadata: { workspaceId: job.workspace_id, reason: input.reason },
      });
    });

    return this.getJobById(jobId, actor.workspaceIds);
  }

  // ── 2. Production Routing & Operation Cards ──────────────────────────────────

  public createDraftRouting(
    jobId: string,
    input: {
      operations?: Array<{
        operationNumber?: string;
        operationType: string;
        title: string;
        machineId?: string | null;
        toolId?: string | null;
        holderId?: string | null;
        fixtureSpec?: string | null;
        setupInstructions?: string | null;
        workholdingInfo?: string | null;
        cuttingParams?: Record<string, any>;
        cuttingParamsProvenance?: string;
        expectedSetupTimeMin?: number | null;
        expectedCycleTimeMin?: number | null;
        inspectionCheckpoints?: string[];
        technicalNotes?: string | null;
      }>;
      notes?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    const job = this.getJobById(jobId, actor.workspaceIds);
    const db = getDb();
    const now = new Date().toISOString();

    const prevCount = (
      db.prepare('SELECT COUNT(*) as c FROM production_routings WHERE job_id = ?;').get(jobId) as { c: number }
    ).c;
    const rev = prevCount + 1;
    const routingId = `rtg-${randomUUID().slice(0, 12)}`;
    const routingNumber = `RTG-${job.job_number}-R${rev}`;

    // Build operations either from explicit input or from linked process_plan
    let opsInput = input.operations || [];
    if (opsInput.length === 0 && job.process_plan_id) {
      const plan = processPlanningService.getPlanById(job.process_plan_id);
      if (plan?.operations?.length) {
        opsInput = plan.operations.map((op: any, idx: number) => ({
          operationNumber: `OP${(idx + 1) * 10}`,
          operationType: op.operationType || op.category || 'machining',
          title: op.title || op.name || `Operation ${(idx + 1) * 10}`,
          machineId: op.machineId || job.machine_id || null,
          toolId: op.toolId || null,
          setupInstructions: op.notes || null,
          workholdingInfo: plan.workholdingRecommendation || null,
          cuttingParams: op.cuttingParameters || {},
          cuttingParamsProvenance: op.cuttingParameters?.sourceClassification || 'ESTIMATED',
          expectedSetupTimeMin: op.setupTimeMin ?? 15,
          expectedCycleTimeMin: op.cycleTimeMin ?? 5,
          inspectionCheckpoints: op.inspectionNotes ? [op.inspectionNotes] : [],
        }));
      }
    }

    if (opsInput.length === 0) {
      opsInput = [
        {
          operationNumber: 'OP10',
          operationType: job.route_type === '3_axis_milling' ? 'milling' : 'turning',
          title: 'Primary CNC Machining Setup',
          machineId: job.machine_id || null,
          cuttingParamsProvenance: 'UNVERIFIED',
          expectedSetupTimeMin: 30,
          expectedCycleTimeMin: job.estimated_cycle_time_min || 10,
          inspectionCheckpoints: ['First Article Dimensional Check'],
        },
      ];
    }

    const chain = engineeringDependencyService.getEngineeringChainStatus(job.project_id, job.component_id);
    const hasStale = chain.staleDomains.length > 0;

    runInTransaction(db, () => {
      db.prepare("UPDATE production_routings SET status = 'SUPERSEDED', updated_at = ? WHERE job_id = ? AND status != 'SUPERSEDED';").run(
        now,
        jobId
      );
      db.prepare(
        `INSERT INTO production_routings (
          id, workspace_id, job_id, routing_number, revision, status, stale_flag, stale_reason,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?);`
      ).run(
        routingId,
        job.workspace_id,
        jobId,
        routingNumber,
        rev,
        hasStale ? 1 : 0,
        hasStale ? `Upstream stale engineering results: ${chain.staleDomains.join(', ')}` : null,
        input.notes ?? null,
        actor.userId,
        now,
        now
      );

      const createdIds: string[] = [];
      for (let i = 0; i < opsInput.length; i++) {
        const op = opsInput[i];
        const opId = `op-${randomUUID().slice(0, 12)}`;
        createdIds.push(opId);
        const batchTime =
          op.expectedCycleTimeMin != null
            ? (op.expectedSetupTimeMin || 0) + op.expectedCycleTimeMin * job.batch_quantity
            : null;
        db.prepare(
          `INSERT INTO production_operation_cards (
            id, routing_id, job_id, operation_number, sequence_order, operation_type, title,
            machine_id, tool_id, holder_id, fixture_spec, material_id, setup_instructions, workholding_info,
            cutting_params_json, cutting_params_provenance, expected_setup_time_min, expected_cycle_time_min,
            expected_batch_time_min, predecessor_op_ids_json, successor_op_ids_json,
            inspection_checkpoints_json, technical_notes, revision, status, stale_flag, stale_reason,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 1, 'DRAFT', ?, ?, ?, ?);`
        ).run(
          opId,
          routingId,
          jobId,
          op.operationNumber || `OP${(i + 1) * 10}`,
          i + 1,
          op.operationType,
          op.title,
          op.machineId ?? job.machine_id ?? null,
          op.toolId ?? null,
          op.holderId ?? null,
          op.fixtureSpec ?? null,
          job.material_id ?? null,
          op.setupInstructions ?? null,
          op.workholdingInfo ?? null,
          JSON.stringify(op.cuttingParams || {}),
          op.cuttingParamsProvenance || 'UNVERIFIED',
          op.expectedSetupTimeMin ?? null,
          op.expectedCycleTimeMin ?? null,
          batchTime,
          JSON.stringify(i > 0 ? [createdIds[i - 1]] : []),
          JSON.stringify(op.inspectionCheckpoints || []),
          op.technicalNotes ?? null,
          hasStale ? 1 : 0,
          hasStale ? `Upstream stale domains: ${chain.staleDomains.join(', ')}` : null,
          now,
          now
        );
      }

      for (let i = 0; i < createdIds.length - 1; i++) {
        db.prepare('UPDATE production_operation_cards SET successor_op_ids_json = ? WHERE id = ?;').run(
          JSON.stringify([createdIds[i + 1]]),
          createdIds[i]
        );
      }
    });

    return this.getRoutingById(routingId);
  }

  public getRoutingById(routingId: string): any {
    const db = getDb();
    const r = db.prepare('SELECT * FROM production_routings WHERE id = ?;').get(routingId) as any;
    if (!r) throw new ResourceNotFoundError(`Production routing "${routingId}" not found.`);
    const operations = db
      .prepare('SELECT * FROM production_operation_cards WHERE routing_id = ? ORDER BY sequence_order ASC;')
      .all(routingId);
    return { ...r, operations };
  }

  public approveProductionRouting(routingId: string, actor: ResourceActor): any {
    assertEngineerOrOperator(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot self-approve a factory production routing.');
    }
    const routing = this.getRoutingById(routingId);
    if (routing.stale_flag) {
      throw new ResourceValidationError(`Cannot approve stale routing: ${routing.stale_reason || 'stale dependencies'}`);
    }
    const db = getDb();
    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        "UPDATE production_routings SET status = 'APPROVED', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?;"
      ).run(actor.userId, now, now, routingId);
      db.prepare("UPDATE production_operation_cards SET status = 'APPROVED', updated_at = ? WHERE routing_id = ?;").run(
        now,
        routingId
      );
    });
    return this.getRoutingById(routingId);
  }

  public flagRoutingsStaleForProject(projectId: string, reason: string): number {
    const db = getDb();
    const now = new Date().toISOString();
    const rRes = db
      .prepare(
        `UPDATE production_routings
         SET stale_flag = 1, stale_reason = ?, status = 'STALE', updated_at = ?
         WHERE job_id IN (SELECT id FROM manufacturing_jobs WHERE project_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED'));`
      )
      .run(reason, now, projectId);
    db.prepare(
      `UPDATE production_operation_cards
       SET stale_flag = 1, stale_reason = ?, status = 'STALE', updated_at = ?
       WHERE job_id IN (SELECT id FROM manufacturing_jobs WHERE project_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED'));`
    ).run(reason, now, projectId);
    return Number(rRes.changes || 0);
  }

  // ── 3. Production Execution Records & Corrections ────────────────────────────

  public recordExecutionLog(
    input: {
      jobId: string;
      operationCardId: string;
      machineId?: string | null;
      operatorUserId?: string;
      supervisorUserId?: string | null;
      shiftCode?: string | null;
      status: 'STARTED' | 'IN_PROGRESS' | 'PAUSED' | 'PARTIAL' | 'COMPLETED';
      actualStartAt: string;
      actualFinishAt?: string | null;
      qtyStarted: number;
      qtyCompleted: number;
      qtyRejected?: number;
      qtyReworked?: number;
      recordedSetupTimeMin?: number;
      recordedCycleTimeMin?: number;
      downtimeMin?: number;
      downtimeReason?: string | null;
      toolChangesCount?: number;
      reportedToolWear?: string | null;
      materialBatchId?: string | null;
      heatNumber?: string | null;
      parameterDeviations?: string[];
      notes?: string | null;
      idempotencyKey?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    if (actor.userId === 'copilot-agent' && !input.operatorUserId) {
      throw new ResourceValidationError('Operator identity must be explicitly supplied when recording production execution.');
    }

    const job = this.getJobById(input.jobId, actor.workspaceIds);
    if (['DRAFT', 'CANCELLED', 'COMPLETED'].includes(job.status)) {
      throw new ResourceValidationError(`Cannot record production execution while job status is "${job.status}".`);
    }

    const qtyStarted = Math.round(input.qtyStarted);
    const qtyCompleted = Math.round(input.qtyCompleted);
    const qtyRejected = Math.round(input.qtyRejected || 0);
    const qtyReworked = Math.round(input.qtyReworked || 0);

    if (qtyStarted < 0 || qtyCompleted < 0 || qtyRejected < 0 || qtyReworked < 0) {
      throw new ResourceValidationError('Production quantities cannot be negative.');
    }
    if (qtyCompleted + qtyRejected > job.batch_quantity) {
      throw new ResourceValidationError(
        `Completed (${qtyCompleted}) + Rejected (${qtyRejected}) exceeds job batch quantity (${job.batch_quantity}).`
      );
    }
    if (input.actualFinishAt && input.actualFinishAt < input.actualStartAt) {
      throw new ResourceValidationError('actualFinishAt cannot precede actualStartAt.');
    }
    if ((input.recordedSetupTimeMin ?? 0) < 0 || (input.recordedCycleTimeMin ?? 0) < 0 || (input.downtimeMin ?? 0) < 0) {
      throw new ResourceValidationError('Recorded setup, cycle, and downtime durations cannot be negative.');
    }

    const db = getDb();
    if (input.idempotencyKey) {
      const dup = db
        .prepare('SELECT * FROM production_execution_logs WHERE idempotency_key = ?;')
        .get(input.idempotencyKey);
      if (dup) return dup;
    }

    const op = db.prepare('SELECT * FROM production_operation_cards WHERE id = ? AND job_id = ?;').get(
      input.operationCardId,
      input.jobId
    ) as any;
    if (!op) throw new ResourceNotFoundError(`Operation card "${input.operationCardId}" not found on job.`);

    const now = new Date().toISOString();
    const logId = `exec-${randomUUID().slice(0, 12)}`;

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO production_execution_logs (
          id, workspace_id, job_id, operation_card_id, machine_id, operator_user_id, supervisor_user_id,
          shift_code, status, actual_start_at, actual_finish_at, qty_started, qty_completed,
          qty_rejected, qty_reworked, recorded_setup_time_min, recorded_cycle_time_min,
          downtime_min, downtime_reason, tool_changes_count, reported_tool_wear,
          material_batch_id, heat_number, parameter_deviations_json, notes, idempotency_key,
          created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(
        logId,
        job.workspace_id,
        input.jobId,
        input.operationCardId,
        input.machineId ?? op.machine_id ?? job.machine_id ?? null,
        input.operatorUserId || actor.userId,
        input.supervisorUserId ?? null,
        input.shiftCode ?? null,
        input.status,
        input.actualStartAt,
        input.actualFinishAt ?? null,
        qtyStarted,
        qtyCompleted,
        qtyRejected,
        qtyReworked,
        input.recordedSetupTimeMin ?? 0,
        input.recordedCycleTimeMin ?? 0,
        input.downtimeMin ?? 0,
        input.downtimeReason ?? null,
        input.toolChangesCount ?? 0,
        input.reportedToolWear ?? null,
        input.materialBatchId ?? null,
        input.heatNumber ?? null,
        JSON.stringify(input.parameterDeviations || []),
        input.notes ?? null,
        input.idempotencyKey ?? null,
        actor.userId,
        now
      );

      const newOpStatus = input.status === 'COMPLETED' ? 'COMPLETED' : input.status === 'PARTIAL' ? 'PARTIAL' : 'IN_PROGRESS';
      db.prepare('UPDATE production_operation_cards SET status = ?, updated_at = ? WHERE id = ?;').run(
        newOpStatus,
        now,
        input.operationCardId
      );

      if (job.status === 'RELEASED') {
        db.prepare(
          "UPDATE manufacturing_jobs SET status = 'IN_PROGRESS', actual_start_at = COALESCE(actual_start_at, ?), updated_at = ? WHERE id = ?;"
        ).run(input.actualStartAt, now, input.jobId);
      } else if (input.status === 'PARTIAL' && job.status === 'IN_PROGRESS') {
        db.prepare("UPDATE manufacturing_jobs SET status = 'PARTIALLY_COMPLETED', updated_at = ? WHERE id = ?;").run(
          now,
          input.jobId
        );
      }

      recordAuditEvent({
        userId: actor.userId,
        projectId: job.project_id,
        actionType: 'PRODUCTION_EXECUTION_LOGGED',
        entityType: 'production_execution_log',
        entityId: logId,
        actionSummary: `Logged ${input.status} on ${op.operation_number} (Completed: ${qtyCompleted}, Rejected: ${qtyRejected})`,
        metadata: { workspaceId: job.workspace_id, jobId: input.jobId, operationCardId: input.operationCardId },
      });
    });

    return db.prepare('SELECT * FROM production_execution_logs WHERE id = ?;').get(logId);
  }

  public correctExecutionLog(
    executionLogId: string,
    input: { fieldName: string; newValue: string | number; reason: string },
    actor: ResourceActor
  ): { correction: any; updatedLog: any } {
    assertEngineerOrOperator(actor);
    if (!input.reason?.trim()) {
      throw new ResourceValidationError('A correction reason is required.');
    }
    const db = getDb();
    const existing = db.prepare('SELECT * FROM production_execution_logs WHERE id = ?;').get(executionLogId) as any;
    if (!existing) throw new ResourceNotFoundError(`Execution log "${executionLogId}" not found.`);
    assertWorkspaceScope(existing.workspace_id, actor);

    const fieldMap: Record<string, string> = {
      qtyCompleted: 'qty_completed',
      qtyRejected: 'qty_rejected',
      qtyReworked: 'qty_reworked',
      recordedSetupTimeMin: 'recorded_setup_time_min',
      recordedCycleTimeMin: 'recorded_cycle_time_min',
      downtimeMin: 'downtime_min',
      notes: 'notes',
    };
    const col = fieldMap[input.fieldName];
    if (!col) {
      throw new ResourceValidationError(`Field "${input.fieldName}" is not eligible for audited correction.`);
    }

    const prevVal = existing[col];
    const now = new Date().toISOString();
    const corrId = `corr-${randomUUID().slice(0, 12)}`;

    runInTransaction(db, () => {
      db.prepare(
        `INSERT INTO production_execution_corrections (id, execution_log_id, field_name, previous_value, new_value, reason, corrected_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?);`
      ).run(corrId, executionLogId, input.fieldName, String(prevVal ?? ''), String(input.newValue), input.reason.trim(), actor.userId, now);

      db.prepare(`UPDATE production_execution_logs SET ${col} = ? WHERE id = ?;`).run(input.newValue, executionLogId);
    });

    return {
      correction: db.prepare('SELECT * FROM production_execution_corrections WHERE id = ?;').get(corrId),
      updatedLog: db.prepare('SELECT * FROM production_execution_logs WHERE id = ?;').get(executionLogId),
    };
  }

  // ── 4. Material Batch & Component Traceability ───────────────────────────────

  public receiveMaterialBatch(
    input: {
      workspaceId?: string;
      materialId: string;
      supplierName: string;
      gradeSpecification: string;
      heatNumber: string;
      certificateRef?: string | null;
      receivedQty: number;
      unit?: string;
      inspectionStatus?: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'QUARANTINED';
      storageLocation?: string | null;
      provenanceStatus?: string;
    },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    if (!input.supplierName?.trim() || !input.heatNumber?.trim() || input.receivedQty <= 0) {
      throw new ResourceValidationError('supplierName, heatNumber, and positive receivedQty are required.');
    }
    const wsId = input.workspaceId || actor.workspaceId || 'ws-default';
    assertWorkspaceScope(wsId, actor);

    const db = getDb();
    const now = new Date().toISOString();
    const batchId = `mb-${randomUUID().slice(0, 12)}`;
    db.prepare(
      `INSERT INTO material_batches (
        id, workspace_id, material_id, supplier_name, grade_specification, heat_number, certificate_ref,
        received_qty, unit, remaining_qty, consumed_qty, scrapped_qty, inspection_status,
        storage_location, provenance_status, received_by, received_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      batchId,
      wsId,
      input.materialId,
      input.supplierName.trim(),
      input.gradeSpecification.trim(),
      input.heatNumber.trim(),
      input.certificateRef ?? null,
      input.receivedQty,
      input.unit || 'kg',
      input.receivedQty,
      input.inspectionStatus || 'ACCEPTED',
      input.storageLocation ?? null,
      input.provenanceStatus || 'USER_PROVIDED',
      actor.userId,
      now,
      now,
      now
    );

    return db.prepare('SELECT * FROM material_batches WHERE id = ?;').get(batchId);
  }

  public allocateBatchToJob(
    input: { batchId: string; jobId: string; issuedQty: number; notes?: string | null },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    if (input.issuedQty <= 0) throw new ResourceValidationError('issuedQty must be positive.');
    const db = getDb();
    const batch = db.prepare('SELECT * FROM material_batches WHERE id = ?;').get(input.batchId) as any;
    if (!batch) throw new ResourceNotFoundError(`Material batch "${input.batchId}" not found.`);
    assertWorkspaceScope(batch.workspace_id, actor);
    if (batch.inspection_status !== 'ACCEPTED') {
      throw new ResourceValidationError(`Material batch ${batch.heat_number} status is "${batch.inspection_status}" (must be ACCEPTED).`);
    }
    if (input.issuedQty > batch.remaining_qty) {
      throw new ResourceValidationError(`Requested qty ${input.issuedQty} exceeds remaining batch qty ${batch.remaining_qty}.`);
    }

    const job = this.getJobById(input.jobId, actor.workspaceIds);
    const now = new Date().toISOString();
    const allocId = `mba-${randomUUID().slice(0, 12)}`;

    runInTransaction(db, () => {
      db.prepare('UPDATE material_batches SET remaining_qty = remaining_qty - ?, updated_at = ? WHERE id = ?;').run(
        input.issuedQty,
        now,
        input.batchId
      );
      db.prepare(
        `INSERT INTO material_batch_allocations (
          id, workspace_id, batch_id, job_id, component_id, component_revision,
          issued_qty, consumed_qty, scrapped_qty, unit, issued_by, issued_at, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?);`
      ).run(
        allocId,
        job.workspace_id,
        input.batchId,
        job.id,
        job.component_id ?? null,
        job.component_revision ?? null,
        input.issuedQty,
        batch.unit,
        actor.userId,
        now,
        input.notes ?? null
      );
    });

    return db.prepare('SELECT * FROM material_batch_allocations WHERE id = ?;').get(allocId);
  }

  public recordMaterialConsumption(
    allocationId: string,
    input: { consumedQty: number; scrappedQty?: number },
    actor: ResourceActor
  ): any {
    assertEngineerOrOperator(actor);
    const db = getDb();
    const alloc = db.prepare('SELECT * FROM material_batch_allocations WHERE id = ?;').get(allocationId) as any;
    if (!alloc) throw new ResourceNotFoundError(`Material allocation "${allocationId}" not found.`);
    assertWorkspaceScope(alloc.workspace_id, actor);

    const scrapped = input.scrappedQty || 0;
    if (input.consumedQty < 0 || scrapped < 0) {
      throw new ResourceValidationError('Consumed and scrapped quantities cannot be negative.');
    }
    if (alloc.consumed_qty + alloc.scrapped_qty + input.consumedQty + scrapped > alloc.issued_qty) {
      throw new ResourceValidationError('Total consumed + scrapped exceeds issued quantity.');
    }
    const now = new Date().toISOString();
    runInTransaction(db, () => {
      db.prepare(
        'UPDATE material_batch_allocations SET consumed_qty = consumed_qty + ?, scrapped_qty = scrapped_qty + ? WHERE id = ?;'
      ).run(input.consumedQty, scrapped, allocationId);
      db.prepare(
        'UPDATE material_batches SET consumed_qty = consumed_qty + ?, scrapped_qty = scrapped_qty + ?, updated_at = ? WHERE id = ?;'
      ).run(input.consumedQty, scrapped, now, alloc.batch_id);
    });
    return db.prepare('SELECT * FROM material_batch_allocations WHERE id = ?;').get(allocationId);
  }

  public traceJobLineage(jobId: string, workspaceIds?: string[]): any {
    const job = this.getJobById(jobId, workspaceIds);
    const db = getDb();
    const inspections = db.prepare('SELECT * FROM quality_inspection_records WHERE job_id = ?;').all(jobId);
    const ncrs = db.prepare('SELECT * FROM nonconformance_reports WHERE job_id = ?;').all(jobId);
    const toolUsage = db.prepare('SELECT * FROM tool_usage_records WHERE job_id = ?;').all(jobId);
    return {
      jobNumber: job.job_number,
      status: job.status,
      projectId: job.project_id,
      componentId: job.component_id,
      componentRevision: job.component_revision,
      materialBatches: job.materialAllocations,
      routings: job.routings,
      operations: job.operations,
      executionLogs: job.executions,
      toolUsage,
      inspections,
      nonconformances: ncrs,
    };
  }
}

export const manufacturingJobService = new ManufacturingJobService();
