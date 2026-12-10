import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { ResourceError, type ResourceActor } from '../services/manufacturingResourceService.js';
import { manufacturingJobService } from '../services/production/manufacturingJobService.js';
import { qualityAndNcrService } from '../services/production/qualityAndNcrService.js';
import { actualPerformanceCostService } from '../services/production/actualPerformanceCostService.js';
import { maintenanceAndToolingService } from '../services/production/maintenanceAndToolingService.js';
import { productionDocumentService } from '../services/production/productionDocumentService.js';
import { manufacturingHandoffPacketService } from '../services/production/manufacturingHandoffPacketService.js';

export const productionRouter = Router();

function getActor(req: Request): ResourceActor {
  const user = req.authUser!;
  return {
    userId: user.id,
    role: user.role,
    workspaceId: user.workspaceIds?.[0] || 'ws-default',
    workspaceIds: user.workspaceIds || ['ws-default'],
  };
}

function handleProdError(res: Response, err: unknown): void {
  if (err instanceof ResourceError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Internal server error';
  res.status(500).json({ error: msg });
}

function wrap(fn: (req: Request, res: Response) => void | Promise<void>) {
  return (req: Request, res: Response): void => {
    try {
      const r = fn(req, res);
      if (r && typeof r.catch === 'function') r.catch((e) => handleProdError(res, e));
    } catch (e) {
      handleProdError(res, e);
    }
  };
}

const requireEngineerPlus = requireRole(['owner', 'administrator', 'engineer']);

// ── Jobs & Lifecycle ─────────────────────────────────────────────────────────
productionRouter.get('/jobs', wrap((req, res) => {
  const actor = getActor(req);
  const jobs = manufacturingJobService.listJobs({
    workspaceIds: actor.workspaceIds,
    projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
    status: typeof req.query.status === 'string' ? req.query.status : undefined,
  });
  res.json({ count: jobs.length, jobs });
}));

productionRouter.post('/jobs', requireEngineerPlus, wrap((req, res) => {
  const job = manufacturingJobService.createJob(req.body || {}, getActor(req));
  res.status(201).json(job);
}));

productionRouter.get('/jobs/:jobId', wrap((req, res) => {
  res.json(manufacturingJobService.getJobById(String(req.params.jobId), getActor(req).workspaceIds));
}));

productionRouter.get('/jobs/:jobId/release-check', wrap((req, res) => {
  res.json(manufacturingJobService.checkJobReleaseBlockers(String(req.params.jobId), getActor(req).workspaceIds));
}));

productionRouter.post('/jobs/:jobId/transition', requireEngineerPlus, wrap((req, res) => {
  res.json(manufacturingJobService.transitionJobStatus(String(req.params.jobId), req.body || {}, getActor(req)));
}));

productionRouter.get('/jobs/:jobId/traceability', wrap((req, res) => {
  res.json(manufacturingJobService.traceJobLineage(String(req.params.jobId), getActor(req).workspaceIds));
}));

// ── Routings & Operation Cards ───────────────────────────────────────────────
productionRouter.post('/jobs/:jobId/routings', requireEngineerPlus, wrap((req, res) => {
  const routing = manufacturingJobService.createDraftRouting(String(req.params.jobId), req.body || {}, getActor(req));
  res.status(201).json(routing);
}));

productionRouter.post('/routings/:routingId/approve', requireEngineerPlus, wrap((req, res) => {
  res.json(manufacturingJobService.approveProductionRouting(String(req.params.routingId), getActor(req)));
}));

// ── Production Execution & Corrections ───────────────────────────────────────
productionRouter.post('/executions', requireEngineerPlus, wrap((req, res) => {
  const log = manufacturingJobService.recordExecutionLog(req.body || {}, getActor(req));
  res.status(201).json(log);
}));

productionRouter.post('/executions/:executionLogId/correct', requireEngineerPlus, wrap((req, res) => {
  res.json(manufacturingJobService.correctExecutionLog(String(req.params.executionLogId), req.body || {}, getActor(req)));
}));

// ── Material Batch Traceability ──────────────────────────────────────────────
productionRouter.post('/material-batches', requireEngineerPlus, wrap((req, res) => {
  const batch = manufacturingJobService.receiveMaterialBatch(req.body || {}, getActor(req));
  res.status(201).json(batch);
}));

productionRouter.post('/material-batches/allocate', requireEngineerPlus, wrap((req, res) => {
  const alloc = manufacturingJobService.allocateBatchToJob(req.body || {}, getActor(req));
  res.status(201).json(alloc);
}));

productionRouter.post('/material-allocations/:allocationId/consume', requireEngineerPlus, wrap((req, res) => {
  res.json(manufacturingJobService.recordMaterialConsumption(String(req.params.allocationId), req.body || {}, getActor(req)));
}));

// ── Quality Inspection & NCRs ────────────────────────────────────────────────
productionRouter.post('/quality/plans', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(qualityAndNcrService.createInspectionPlan(req.body || {}, getActor(req)));
}));

productionRouter.post('/quality/inspections', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(qualityAndNcrService.recordInspectionMeasurement(req.body || {}, getActor(req)));
}));

productionRouter.get('/quality/jobs/:jobId', wrap((req, res) => {
  res.json(qualityAndNcrService.getJobQualitySummary(String(req.params.jobId), getActor(req).workspaceIds));
}));

productionRouter.post('/ncrs', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(qualityAndNcrService.createNonconformanceReport(req.body || {}, getActor(req)));
}));

productionRouter.patch('/ncrs/:ncrId', requireEngineerPlus, wrap((req, res) => {
  res.json(qualityAndNcrService.updateNcrAndClose(String(req.params.ncrId), req.body || {}, getActor(req)));
}));

// ── Actual Cost & Performance ────────────────────────────────────────────────
productionRouter.get('/jobs/:jobId/performance', wrap((req, res) => {
  const country = typeof req.query.countryCode === 'string' ? req.query.countryCode : 'US';
  res.json(actualPerformanceCostService.evaluateJobPerformanceAndActualCost(String(req.params.jobId), country, getActor(req).workspaceIds));
}));

// ── Machine Maintenance & Tool Life ──────────────────────────────────────────
productionRouter.post('/maintenance', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(maintenanceAndToolingService.recordMachineMaintenance(req.body || {}, getActor(req)));
}));

productionRouter.get('/maintenance/machines/:machineId', wrap((req, res) => {
  res.json(maintenanceAndToolingService.getMachineMaintenanceHistory(String(req.params.machineId), getActor(req).workspaceIds));
}));

productionRouter.post('/tool-usage', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(maintenanceAndToolingService.recordToolUsage(req.body || {}, getActor(req)));
}));

productionRouter.get('/tool-usage/tools/:toolId', wrap((req, res) => {
  res.json(maintenanceAndToolingService.getToolLifeSummary(String(req.params.toolId), getActor(req).workspaceIds));
}));

// ── Production Documents & Reports ───────────────────────────────────────────
productionRouter.post('/documents', requireEngineerPlus, wrap((req, res) => {
  res.status(201).json(productionDocumentService.generateDocument(req.body || {}, getActor(req)));
}));

productionRouter.post('/documents/:documentId/approve', requireEngineerPlus, wrap((req, res) => {
  const status = (req.body?.status === 'FINAL' ? 'FINAL' : 'APPROVED') as 'APPROVED' | 'FINAL';
  res.json(productionDocumentService.approveDocument(String(req.params.documentId), status, getActor(req)));
}));

// ── Manufacturing Handoff Packets (Prompt 23) ────────────────────────────────
productionRouter.get('/handoff-packets', wrap((req, res) => {
  const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : '';
  if (!projectId) {
    res.status(400).json({ error: 'projectId query parameter is required' });
    return;
  }
  const packets = manufacturingHandoffPacketService.listPacketsForProject(projectId, getActor(req));
  res.json({ success: true, packets });
}));

productionRouter.get('/handoff-packets/:packetId', wrap((req, res) => {
  const packet = manufacturingHandoffPacketService.getPacketById(String(req.params.packetId), getActor(req));
  if (!packet) {
    res.status(404).json({ error: 'Manufacturing handoff packet not found' });
    return;
  }
  res.json({ success: true, packet });
}));

productionRouter.post('/handoff-packets', requireEngineerPlus, wrap((req, res) => {
  const { projectId } = req.body || {};
  if (!projectId) {
    res.status(400).json({ error: 'projectId is required' });
    return;
  }
  const packet = manufacturingHandoffPacketService.createHandoffPacket(req.body, getActor(req));
  res.status(201).json({ success: true, packet });
}));

productionRouter.post('/handoff-packets/:packetId/approve', requireEngineerPlus, wrap((req, res) => {
  const packet = manufacturingHandoffPacketService.approvePacket(
    String(req.params.packetId),
    getActor(req),
    req.body?.notes
  );
  res.json({ success: true, packet });
}));

productionRouter.post('/handoff-packets/:packetId/report', wrap((req, res) => {
  const packet = manufacturingHandoffPacketService.generatePacketReport(String(req.params.packetId), getActor(req));
  res.json({ success: true, packet });
}));

productionRouter.post('/handoff-packets/project/:projectId/invalidate', requireEngineerPlus, wrap((req, res) => {
  const updatedCount = manufacturingHandoffPacketService.invalidatePacketsForProjectChange(
    String(req.params.projectId),
    req.body?.reason || 'Engineering requirement or CAD revision changed.',
    getActor(req)
  );
  res.json({ success: true, updatedCount });
}));
