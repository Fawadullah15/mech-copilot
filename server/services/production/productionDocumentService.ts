import { randomUUID } from 'node:crypto';
import { getDb } from '../../db/client.js';
import { getProjectById } from '../projectService.js';
import { manufacturingJobService } from './manufacturingJobService.js';
import { qualityAndNcrService } from './qualityAndNcrService.js';
import { actualPerformanceCostService } from './actualPerformanceCostService.js';
import { ResourceForbiddenError, ResourceNotFoundError, type ResourceActor } from '../manufacturingResourceService.js';

export type ProductionDocumentType =
  | 'JOB_TRAVELER'
  | 'OPERATION_SHEET'
  | 'PRODUCTION_PROGRESS'
  | 'MATERIAL_TRACEABILITY'
  | 'FAI_REPORT'
  | 'FINAL_INSPECTION'
  | 'NCR_REPORT'
  | 'CAPA_REPORT'
  | 'ACTUAL_VS_ESTIMATED_COST'
  | 'PRODUCTION_COMPLETION';

export class ProductionDocumentService {
  public generateDocument(
    input: {
      jobId: string;
      documentType: ProductionDocumentType;
      countryCode?: string;
    },
    actor: ResourceActor
  ): any {
    const job = manufacturingJobService.getJobById(input.jobId, actor.workspaceIds);
    const project = getProjectById(job.project_id);
    const quality = qualityAndNcrService.getJobQualitySummary(job.id, actor.workspaceIds);
    const perf = actualPerformanceCostService.evaluateJobPerformanceAndActualCost(
      job.id,
      input.countryCode || 'US',
      actor.workspaceIds
    );
    const trace = manufacturingJobService.traceJobLineage(job.id, actor.workspaceIds);

    const missingEvidence: string[] = [];
    if (!job.approved_by) missingEvidence.push('Human job release approval');
    if (job.operations.length === 0) missingEvidence.push('Production operation cards');
    if (job.materialAllocations.length === 0) missingEvidence.push('Material batch allocation & heat number');
    if (job.executions.length === 0) missingEvidence.push('Operator production execution logs');
    if (quality.counts.totalCharacteristics === 0) missingEvidence.push('Quality inspection measurements');
    if (!perf.isComplete) missingEvidence.push(...perf.missingData);

    const db = getDb();
    const prevVerRow = db
      .prepare(
        'SELECT MAX(version) as maxVer FROM production_documents WHERE job_id = ? AND document_type = ?;'
      )
      .get(job.id, input.documentType) as { maxVer: number | null } | undefined;
    const version = (prevVerRow?.maxVer || 0) + 1;

    const lines = [
      `# Quantum MechAI Production Document — ${input.documentType} (v${version})`,
      `**Status:** DRAFT | **Job:** ${job.job_number} (${job.status}) | **Project:** ${project?.name || job.project_id}`,
      `**Component:** ${job.component_id || 'Default'} | **Revision:** ${job.component_revision || 'Rev A'} | **Batch Qty:** ${job.batch_quantity}`,
      `**Job Release Approval:** ${job.approved_by ? `Approved by ${job.approved_by} at ${job.approved_at}` : 'NOT YET APPROVED'}`,
      ``,
      `## Operations (${job.operations.length})`,
      ...job.operations.map(
        (op: any) =>
          `- **${op.operation_number} — ${op.title}** (${op.operation_type}) · Status: \`${op.status}\` · Params Provenance: \`${op.cutting_params_provenance}\` · Stale: ${op.stale_flag ? 'YES' : 'NO'}`
      ),
      ``,
      `## Material Batch Traceability (${trace.materialBatches.length})`,
      ...trace.materialBatches.map(
        (b: any) =>
          `- Supplier: **${b.supplier_name}** | Heat: \`${b.heat_number}\` | Cert: \`${b.certificate_ref || 'MISSING'}\` | Issued: ${b.issued_qty} ${b.unit} | Consumed: ${b.consumed_qty} | Scrapped: ${b.scrapped_qty}`
      ),
      ``,
      `## Production Execution (${job.executions.length} Logs)`,
      `- Completed Qty: ${perf.performanceMetrics.actualCompleted} / ${job.batch_quantity} (${perf.performanceMetrics.completionRatePct}%)`,
      `- Rejected Qty: ${perf.performanceMetrics.actualRejected} (${perf.performanceMetrics.scrapRatePct}%) | Reworked Qty: ${perf.performanceMetrics.actualReworked}`,
      `- Setup Time: ${perf.performanceMetrics.actualSetupMin} min | Machining Time: ${perf.performanceMetrics.actualMachiningMin} min | Downtime: ${perf.performanceMetrics.actualDowntimeMin} min`,
      ``,
      `## Quality & Nonconformance Summary`,
      `- Quality Overall: \`${quality.overallStatus}\` (Pass: ${quality.counts.passed}, Fail: ${quality.counts.failed}, Missing Evidence: ${quality.counts.missingEvidence})`,
      `- Open NCRs: ${quality.counts.openNcrs} / Total NCRs: ${quality.ncrs.length}`,
      ``,
      `## Cost & Performance (${perf.countryCode})`,
      `- Estimated Batch Cost: ${perf.estimated.totalBatchCost ?? 'NOT CONFIGURED'} | Actual Batch Cost: ${perf.actual?.totalBatchCost ?? 'INCOMPLETE'}`,
      ``,
      `## Missing Evidence & Open Advisories`,
      ...(missingEvidence.length > 0 ? missingEvidence.map((m) => `- ${m}`) : ['- None']),
    ];

    const docId = `pdoc-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const title = `${input.documentType} — ${job.job_number} (v${version})`;
    const payload = { job, quality, perf, trace };

    db.prepare(
      `INSERT INTO production_documents (
        id, workspace_id, job_id, document_type, title, version, status,
        content_markdown, payload_json, missing_evidence_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?);`
    ).run(
      docId,
      job.workspace_id,
      job.id,
      input.documentType,
      title,
      version,
      lines.join('\n'),
      JSON.stringify(payload),
      JSON.stringify(Array.from(new Set(missingEvidence))),
      actor.userId,
      now
    );

    return db.prepare('SELECT * FROM production_documents WHERE id = ?;').get(docId);
  }

  public approveDocument(documentId: string, status: 'APPROVED' | 'FINAL', actor: ResourceActor): any {
    const role = String(actor.role || 'engineer').toLowerCase();
    if (!['owner', 'administrator', 'engineer'].includes(role) || actor.userId === 'copilot-agent') {
      throw new ResourceForbiddenError('Only authorized human engineers/owners can approve production documents.');
    }
    const db = getDb();
    const doc = db.prepare('SELECT * FROM production_documents WHERE id = ?;').get(documentId) as any;
    if (!doc) throw new ResourceNotFoundError(`Production document "${documentId}" not found.`);
    const now = new Date().toISOString();
    db.prepare(
      'UPDATE production_documents SET status = ?, approved_by = ?, approved_at = ? WHERE id = ?;'
    ).run(status, actor.userId, now, documentId);
    return db.prepare('SELECT * FROM production_documents WHERE id = ?;').get(documentId);
  }
}

export const productionDocumentService = new ProductionDocumentService();
