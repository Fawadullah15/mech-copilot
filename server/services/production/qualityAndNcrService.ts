import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/client.js';
import { recordAuditEvent } from '../auditService.js';
import { manufacturingJobService } from './manufacturingJobService.js';
import {
  ResourceForbiddenError,
  ResourceNotFoundError,
  ResourceValidationError,
  type ResourceActor,
} from '../manufacturingResourceService.js';

function assertInspectorOrEngineer(actor: ResourceActor): void {
  const role = String(actor.role || 'engineer').toLowerCase();
  if (!['owner', 'administrator', 'engineer'].includes(role)) {
    throw new ResourceForbiddenError('Viewer role cannot create or modify inspection or NCR records.');
  }
}

export class QualityAndNcrService {
  public createInspectionPlan(
    input: {
      jobId: string;
      inspectionType: 'FAI' | 'IN_PROCESS' | 'FINAL' | 'SAMPLING';
      samplingPlan?: string | null;
      characteristics: Array<{
        characteristicName: string;
        gdtSymbol?: string | null;
        nominalValue?: number | null;
        tolerancePlus?: number | null;
        toleranceMinus?: number | null;
        unit?: string;
        measurementMethod?: string | null;
      }>;
    },
    actor: ResourceActor
  ): any {
    assertInspectorOrEngineer(actor);
    const job = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
    const db = getDb();
    const now = new Date().toISOString();
    const planId = `ip-${randomUUID().slice(0, 12)}`;

    db.prepare(
      `INSERT INTO quality_inspection_plans (
        id, workspace_id, project_id, component_id, component_revision, job_id,
        inspection_type, sampling_plan, characteristics_json, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?);`
    ).run(
      planId,
      job.workspace_id,
      job.project_id,
      job.component_id ?? null,
      job.component_revision ?? null,
      job.id,
      input.inspectionType,
      input.samplingPlan ?? null,
      JSON.stringify(input.characteristics || []),
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM quality_inspection_plans WHERE id = ?;').get(planId);
  }

  public recordInspectionMeasurement(
    input: {
      planId?: string | null;
      jobId: string;
      operationCardId?: string | null;
      inspectionType: 'FAI' | 'IN_PROCESS' | 'FINAL' | 'SAMPLING';
      characteristicName: string;
      gdtSymbol?: string | null;
      nominalValue?: number | null;
      tolerancePlus?: number | null;
      toleranceMinus?: number | null;
      measuredValue?: number | null;
      unit?: string;
      measurementUncertainty?: number | null;
      measurementMethod?: string | null;
      instrumentId?: string | null;
      instrumentCalibrationStatus?: 'VALID' | 'EXPIRED' | 'UNKNOWN';
      inspectorUserId?: string;
      certificates?: string[];
      attachments?: string[];
      notes?: string | null;
    },
    actor: ResourceActor
  ): any {
    assertInspectorOrEngineer(actor);
    if (actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('AI Copilot cannot fabricate or directly submit measured inspection results.');
    }
    const job = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
    const db = getDb();
    const now = new Date().toISOString();
    const recId = `qir-${randomUUID().slice(0, 12)}`;

    let resultStatus: 'PASS' | 'FAIL' | 'PENDING_REVIEW' | 'MISSING_EVIDENCE' = 'MISSING_EVIDENCE';
    if (input.measuredValue != null) {
      if (input.nominalValue != null && input.tolerancePlus != null && input.toleranceMinus != null) {
        const upper = input.nominalValue + Math.abs(input.tolerancePlus);
        const lower = input.nominalValue - Math.abs(input.toleranceMinus);
        resultStatus = input.measuredValue >= lower && input.measuredValue <= upper ? 'PASS' : 'FAIL';
      } else {
        resultStatus = 'PENDING_REVIEW';
      }
    }

    db.prepare(
      `INSERT INTO quality_inspection_records (
        id, workspace_id, plan_id, job_id, operation_card_id, component_id, component_revision,
        inspection_type, characteristic_name, gdt_symbol, nominal_value, tolerance_plus, tolerance_minus,
        measured_value, unit, measurement_uncertainty, measurement_method, instrument_id,
        instrument_calibration_status, result_status, inspector_user_id, inspected_at,
        certificates_json, attachments_json, notes, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
    ).run(
      recId,
      job.workspace_id,
      input.planId ?? null,
      job.id,
      input.operationCardId ?? null,
      job.component_id ?? null,
      job.component_revision ?? null,
      input.inspectionType,
      input.characteristicName,
      input.gdtSymbol ?? null,
      input.nominalValue ?? null,
      input.tolerancePlus ?? null,
      input.toleranceMinus ?? null,
      input.measuredValue ?? null,
      input.unit || 'mm',
      input.measurementUncertainty ?? null,
      input.measurementMethod ?? null,
      input.instrumentId ?? null,
      input.instrumentCalibrationStatus || 'UNKNOWN',
      resultStatus,
      input.inspectorUserId || actor.userId,
      now,
      JSON.stringify(input.certificates || []),
      JSON.stringify(input.attachments || []),
      input.notes ?? null,
      now
    );

    recordAuditEvent({
      userId: actor.userId,
      projectId: job.project_id,
      actionType: `QUALITY_INSPECTION_${resultStatus}`,
      entityType: 'quality_inspection_record',
      entityId: recId,
      actionSummary: `${input.inspectionType} inspection "${input.characteristicName}" -> ${resultStatus}`,
      metadata: { jobId: job.id, measuredValue: input.measuredValue ?? null },
    });

    return db.prepare('SELECT * FROM quality_inspection_records WHERE id = ?;').get(recId);
  }

  public createNonconformanceReport(
    input: {
      jobId: string;
      inspectionRecordId?: string | null;
      materialBatchId?: string | null;
      failedCharacteristic: string;
      severity: 'MINOR' | 'MAJOR' | 'CRITICAL';
      riskSummary?: string | null;
      containmentAction?: string | null;
      rootCause?: string | null;
      correctiveAction?: string | null;
      preventiveAction?: string | null;
      benchmarkCorrectiveActionId?: string | null;
      responsibleUserId?: string | null;
      disposition?: 'PENDING' | 'REWORK' | 'REPAIR' | 'SCRAP' | 'CONCESSION';
    },
    actor: ResourceActor
  ): any {
    assertInspectorOrEngineer(actor);
    const job = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
    const db = getDb();
    const now = new Date().toISOString();
    const ncrId = `ncr-${randomUUID().slice(0, 12)}`;
    const ncrNumber = `NCR-${now.slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;

    db.prepare(
      `INSERT INTO nonconformance_reports (
        id, workspace_id, ncr_number, job_id, component_id, component_revision,
        inspection_record_id, material_batch_id, failed_characteristic, severity,
        risk_summary, containment_action, root_cause, corrective_action, preventive_action,
        benchmark_corrective_action_id, responsible_user_id, disposition, status,
        created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?);`
    ).run(
      ncrId,
      job.workspace_id,
      ncrNumber,
      job.id,
      job.component_id ?? null,
      job.component_revision ?? null,
      input.inspectionRecordId ?? null,
      input.materialBatchId ?? null,
      input.failedCharacteristic,
      input.severity,
      input.riskSummary ?? null,
      input.containmentAction ?? null,
      input.rootCause ?? null,
      input.correctiveAction ?? null,
      input.preventiveAction ?? null,
      input.benchmarkCorrectiveActionId ?? null,
      input.responsibleUserId ?? actor.userId,
      input.disposition || 'PENDING',
      actor.userId,
      now,
      now
    );

    return db.prepare('SELECT * FROM nonconformance_reports WHERE id = ?;').get(ncrId);
  }

  public updateNcrAndClose(
    ncrId: string,
    input: {
      disposition?: 'PENDING' | 'REWORK' | 'REPAIR' | 'SCRAP' | 'CONCESSION';
      rootCause?: string;
      correctiveAction?: string;
      preventiveAction?: string;
      status?: 'OPEN' | 'CONTAINED' | 'CAPA_IN_PROGRESS' | 'VERIFICATION_PENDING' | 'CLOSED';
    },
    actor: ResourceActor
  ): any {
    assertInspectorOrEngineer(actor);
    const db = getDb();
    const existing = db.prepare('SELECT * FROM nonconformance_reports WHERE id = ?;').get(ncrId) as any;
    if (!existing) throw new ResourceNotFoundError(`NCR "${ncrId}" not found.`);
    if (actor.workspaceIds && !actor.workspaceIds.includes(existing.workspace_id) && existing.workspace_id !== 'ws-default') {
      throw new ResourceForbiddenError('Cross-workspace NCR access denied.');
    }

    if (input.status === 'CLOSED') {
      if (actor.userId === 'copilot-agent') {
        throw new ResourceForbiddenError('AI Copilot cannot close or verify a nonconformance report.');
      }
      const disp = input.disposition || existing.disposition;
      if (disp === 'PENDING') {
        throw new ResourceValidationError('Cannot close NCR while disposition is PENDING.');
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE nonconformance_reports
       SET disposition = COALESCE(?, disposition),
           root_cause = COALESCE(?, root_cause),
           corrective_action = COALESCE(?, corrective_action),
           preventive_action = COALESCE(?, preventive_action),
           status = COALESCE(?, status),
           verified_by = CASE WHEN ? = 'CLOSED' THEN ? ELSE verified_by END,
           closed_at = CASE WHEN ? = 'CLOSED' THEN ? ELSE closed_at END,
           updated_at = ?
       WHERE id = ?;`
    ).run(
      input.disposition ?? null,
      input.rootCause ?? null,
      input.correctiveAction ?? null,
      input.preventiveAction ?? null,
      input.status ?? null,
      input.status ?? null,
      actor.userId,
      input.status ?? null,
      now,
      now,
      ncrId
    );

    return db.prepare('SELECT * FROM nonconformance_reports WHERE id = ?;').get(ncrId);
  }

  public getJobQualitySummary(jobId: string, workspaceIds?: string[]): any {
    manufacturingJobService.getJobById(jobId, workspaceIds);
    const db = getDb();
    const plans = db.prepare('SELECT * FROM quality_inspection_plans WHERE job_id = ?;').all(jobId);
    const records = db.prepare('SELECT * FROM quality_inspection_records WHERE job_id = ?;').all(jobId) as any[];
    const ncrs = db.prepare('SELECT * FROM nonconformance_reports WHERE job_id = ?;').all(jobId) as any[];

    const counts = {
      totalCharacteristics: records.length,
      passed: records.filter((r) => r.result_status === 'PASS').length,
      failed: records.filter((r) => r.result_status === 'FAIL').length,
      missingEvidence: records.filter((r) => r.result_status === 'MISSING_EVIDENCE').length,
      pendingReview: records.filter((r) => r.result_status === 'PENDING_REVIEW').length,
      openNcrs: ncrs.filter((n) => n.status !== 'CLOSED').length,
    };

    const overallStatus =
      counts.failed > 0 || counts.openNcrs > 0
        ? 'FAIL_OR_OPEN_NCR'
        : counts.totalCharacteristics === 0 || counts.missingEvidence > 0
        ? 'MISSING_EVIDENCE'
        : counts.pendingReview > 0
        ? 'PENDING_REVIEW'
        : 'PASS';

    return { jobId, overallStatus, counts, plans, records, ncrs };
  }
}

export const qualityAndNcrService = new QualityAndNcrService();
