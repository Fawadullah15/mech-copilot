import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { industrialPilotService } from '../services/industrialPilotService.js';
import { benchmarkService } from '../services/benchmark/benchmarkService.js';
import { benchmarkReportGenerator } from '../services/benchmark/benchmarkReportGenerator.js';

export const benchmarkRouter = Router();

benchmarkRouter.use(requireAuth);

function denyViewerWrite(req: Request, res: Response): boolean {
  if (req.authUser!.role === 'viewer') {
    res.status(403).json({ error: 'Viewers have read-only access and cannot mutate benchmark campaigns or validation data.' });
    return true;
  }
  return false;
}

function assertWorkspace(req: Request, res: Response, workspaceId: string): boolean {
  if (!req.authUser!.workspaceIds.includes(workspaceId)) {
    res.status(403).json({ error: 'Forbidden: resource belongs to another company workspace.' });
    return false;
  }
  return true;
}

function getAuthorizedCampaign(req: Request, res: Response, campaignId: string) {
  const camp = benchmarkService.getCampaignById(campaignId);
  if (!camp) {
    res.status(404).json({ error: 'Benchmark campaign not found' });
    return null;
  }
  if (!assertWorkspace(req, res, camp.workspaceId)) return null;
  return camp;
}

function getAuthorizedComponent(req: Request, res: Response, componentId: string) {
  const comp = benchmarkService.getComponentById(componentId);
  if (!comp) {
    res.status(404).json({ error: 'Benchmark component not found' });
    return null;
  }
  if (!assertWorkspace(req, res, comp.workspaceId)) return null;
  return comp;
}

// ── 1. Campaigns ───────────────────────────────────────────────────────────────

benchmarkRouter.post('/campaigns', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const { organizationId, campaignCode, title, description, targetComponentCount, acceptanceThresholds } = req.body;
    if (!organizationId || !campaignCode || !title) {
      return res.status(400).json({ error: 'Missing required fields: organizationId, campaignCode, title' });
    }
    const org = industrialPilotService.getOrganizationById(organizationId);
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    if (!assertWorkspace(req, res, org.workspaceId)) return;

    const campaign = benchmarkService.createCampaign({
      organizationId,
      workspaceId: org.workspaceId,
      campaignCode,
      title,
      description,
      targetComponentCount: targetComponentCount !== undefined ? Number(targetComponentCount) : 5,
      acceptanceThresholds,
      thresholdApprovedBy: actor.id,
      createdBy: actor.id,
    });
    res.status(201).json({ success: true, campaign });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const organizationId = req.query.organizationId ? String(req.query.organizationId) : undefined;
    const campaigns = benchmarkService.listCampaigns(actor.workspaceIds, organizationId);
    res.json({ success: true, campaigns });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns/:id', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    res.json({ success: true, campaign: camp });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.patch('/campaigns/:id/thresholds', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    if (!['owner', 'administrator', 'engineer'].includes(actor.role)) {
      return res.status(403).json({ error: 'Unauthorized role for modifying acceptance thresholds.' });
    }
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;

    const updated = benchmarkService.updateAcceptanceThresholds({
      campaignId: camp.id,
      thresholds: req.body.acceptanceThresholds || req.body,
      approvedBy: actor.id,
      isCopilotAutonomous: Boolean(req.body.isCopilotAutonomous),
    });
    res.json({ success: true, campaign: updated });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── 2. Campaign Backup & Recovery ──────────────────────────────────────────────

benchmarkRouter.post('/campaigns/:id/backup', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const backup = benchmarkService.exportCampaignBackup(camp.id);
    res.json({ success: true, backup });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.post('/campaigns/recover', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const backup = req.body.backup || req.body;
    const campWs = backup?.payload?.campaign?.workspaceId;
    if (campWs && !assertWorkspace(req, res, campWs)) return;
    const recovered = benchmarkService.recoverCampaignFromBackup(backup, actor.id);
    res.status(201).json({ success: true, campaign: recovered });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── 3. Five-Component Registration & Artifacts ─────────────────────────────────

benchmarkRouter.post('/campaigns/:id/components', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;

    const {
      projectId,
      componentCode,
      componentCategory,
      name,
      partNumber,
      revision,
      cadFileId,
      drawingFileId,
      camFileId,
      materialId,
      materialSpec,
      stockDimensions,
      manufacturingRequirements,
      applicableProcess,
      pilotMachineId,
      pilotToolingIds,
      pilotWorkholdingId,
      pilotQuotationId,
      assignedReviewerId,
      evidenceSources,
    } = req.body;

    if (!componentCode || !componentCategory || !name || !partNumber) {
      return res.status(400).json({ error: 'Missing required fields: componentCode, componentCategory, name, partNumber' });
    }

    const component = benchmarkService.registerComponent({
      campaignId: camp.id,
      projectId,
      componentCode,
      componentCategory,
      name,
      partNumber,
      revision,
      cadFileId,
      drawingFileId,
      camFileId,
      materialId,
      materialSpec,
      stockDimensions,
      manufacturingRequirements,
      applicableProcess,
      pilotMachineId,
      pilotToolingIds,
      pilotWorkholdingId,
      pilotQuotationId,
      assignedReviewerId,
      evidenceSources,
      createdBy: actor.id,
    });
    res.status(201).json({ success: true, component });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns/:id/components', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const components = benchmarkService.listComponentsByCampaign(camp.id);
    res.json({ success: true, components });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    res.json({ success: true, component: comp });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.patch('/components/:id', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const updated = benchmarkService.updateComponentArtifacts(comp.id, req.body, actor.id);
    res.json({ success: true, component: updated });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── 4. Independent Reference Baseline & Immutable Evidence ─────────────────────

benchmarkRouter.post('/components/:id/reference-datasets', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;

    const { referenceSource, referenceMethod, responsibleReviewer, referenceDate, sourceDocument, notes } = req.body;
    if (!referenceSource || !referenceMethod || !responsibleReviewer || !referenceDate) {
      return res.status(400).json({
        error: 'Missing required fields: referenceSource, referenceMethod, responsibleReviewer, referenceDate',
      });
    }
    const dataset = benchmarkService.createReferenceDataset({
      componentId: comp.id,
      referenceSource,
      referenceMethod,
      responsibleReviewer,
      referenceDate,
      sourceDocument,
      notes,
      createdBy: actor.id,
    });
    res.status(201).json({ success: true, referenceDataset: dataset });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.post('/components/:id/reference-evidence', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;

    const {
      referenceDatasetId,
      domain,
      metricKey,
      metricLabel,
      referenceValue,
      referenceText,
      referenceJson,
      unit,
      uncertainty,
      uncertaintyUnit,
      acceptanceToleranceAbs,
      acceptanceTolerancePct,
      sourceType,
      sourceDetail,
      measurementMethod,
      responsibleReviewer,
      measurementDate,
      evidenceFileId,
      supersedesId,
    } = req.body;

    if (!domain || !metricKey || !metricLabel || !unit || !sourceType || !sourceDetail || !measurementMethod || !responsibleReviewer || !measurementDate) {
      return res.status(400).json({
        error: 'Missing required reference evidence fields: domain, metricKey, metricLabel, unit, sourceType, sourceDetail, measurementMethod, responsibleReviewer, measurementDate',
      });
    }

    const evidence = benchmarkService.addReferenceEvidence({
      referenceDatasetId,
      componentId: comp.id,
      domain,
      metricKey,
      metricLabel,
      referenceValue: referenceValue !== undefined && referenceValue !== null ? Number(referenceValue) : null,
      referenceText,
      referenceJson,
      unit,
      uncertainty: uncertainty !== undefined && uncertainty !== null ? Number(uncertainty) : null,
      uncertaintyUnit,
      acceptanceToleranceAbs: acceptanceToleranceAbs !== undefined && acceptanceToleranceAbs !== null ? Number(acceptanceToleranceAbs) : null,
      acceptanceTolerancePct: acceptanceTolerancePct !== undefined && acceptanceTolerancePct !== null ? Number(acceptanceTolerancePct) : null,
      sourceType,
      sourceDetail,
      measurementMethod,
      responsibleReviewer,
      measurementDate,
      evidenceFileId,
      supersedesId,
      createdBy: actor.id,
    });

    res.status(201).json({ success: true, evidence });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/reference-evidence', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const latestOnly = req.query.latestOnly === 'true';
    const evidence = benchmarkService.listReferenceEvidence(comp.id, latestOnly);
    res.json({ success: true, evidence });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Immutable history guards: block in-place modification or deletion of reference evidence
benchmarkRouter.all('/reference-evidence/:evidenceId', (req: Request, res: Response) => {
  if (['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return res.status(403).json({
      error: 'Immutable independent reference evidence cannot be modified or deleted. Append a new revision with supersedesId.',
    });
  }
  const ev = benchmarkService.getReferenceEvidenceById(String(req.params.evidenceId));
  if (!ev) return res.status(404).json({ error: 'Reference evidence not found' });
  if (!assertWorkspace(req, res, ev.workspaceId)) return;
  res.json({ success: true, evidence: ev });
});

// ── 5. Analysis, Comparison & Numerical Error Metrics ──────────────────────────

benchmarkRouter.post('/components/:id/run-analysis', async (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const result = await benchmarkService.runComponentAnalysis(comp.id, actor.id, actor.workspaceIds);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.post('/components/:id/compare', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const result = benchmarkService.compareComponentAgainstReference({
      componentId: comp.id,
      actorUserId: actor.id,
      explicitPredictions: req.body?.explicitPredictions,
    });
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/comparisons', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const latestOnly = req.query.latestOnly !== 'false';
    const comparisons = benchmarkService.listComparisonsByComponent(comp.id, latestOnly);
    res.json({ success: true, comparisons });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/error-metrics', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const metrics = benchmarkService.listNumericalErrorMetrics(comp.campaignId, comp.id);
    res.json({ success: true, errorMetrics: metrics });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/scorecard', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const scorecard = benchmarkService.getComponentPilotScorecard(comp.id);
    res.json({ success: true, scorecard });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns/:id/error-metrics', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const metrics = benchmarkService.listNumericalErrorMetrics(camp.id);
    res.json({ success: true, errorMetrics: metrics });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── 6. Authorized Engineer Assessments ─────────────────────────────────────────

benchmarkRouter.post('/components/:id/assessments', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;

    const { domain, reviewerName, reviewerRole, decision, acceptedFindings, rejectedFindings, disputedFindings, comments, supportingEvidenceRefs } = req.body;
    if (!reviewerName || !reviewerRole || !decision || !comments) {
      return res.status(400).json({ error: 'Missing required fields: reviewerName, reviewerRole, decision, comments' });
    }

    const assessment = benchmarkService.recordEngineerAssessment({
      componentId: comp.id,
      domain,
      reviewerId: actor.id,
      reviewerName,
      reviewerRole,
      decision,
      acceptedFindings,
      rejectedFindings,
      disputedFindings,
      comments,
      supportingEvidenceRefs,
    });
    res.status(201).json({ success: true, assessment });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/assessments', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const assessments = benchmarkService.listAssessmentsByComponent(comp.id);
    res.json({ success: true, assessments });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ── 7. Automated Corrective Actions ────────────────────────────────────────────

benchmarkRouter.post('/components/:id/corrective-actions', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;

    const { comparisonResultId, affectedSubsystem, issueCategory, severity, title, description, linkedCodeModule, assignedTo } = req.body;
    if (!affectedSubsystem || !issueCategory || !title || !description) {
      return res.status(400).json({ error: 'Missing required fields: affectedSubsystem, issueCategory, title, description' });
    }

    const correctiveAction = benchmarkService.createCorrectiveAction({
      componentId: comp.id,
      comparisonResultId,
      affectedSubsystem,
      issueCategory,
      severity,
      title,
      description,
      linkedCodeModule,
      assignedTo,
      createdBy: actor.id,
    });
    res.status(201).json({ success: true, correctiveAction });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns/:id/corrective-actions', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const componentId = req.query.componentId ? String(req.query.componentId) : undefined;
    const correctiveActions = benchmarkService.listCorrectiveActions(camp.id, componentId);
    res.json({ success: true, correctiveActions });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.patch('/corrective-actions/:actionId', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const existing = benchmarkService.getCorrectiveActionById(String(req.params.actionId));
    if (!existing) return res.status(404).json({ error: 'Corrective action not found' });
    if (!assertWorkspace(req, res, existing.workspaceId)) return;

    const updated = benchmarkService.updateCorrectiveAction(existing.id, req.body, actor.id);
    res.json({ success: true, correctiveAction: updated });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

benchmarkRouter.post('/corrective-actions/:actionId/revalidate', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const existing = benchmarkService.getCorrectiveActionById(String(req.params.actionId));
    if (!existing) return res.status(404).json({ error: 'Corrective action not found' });
    if (!assertWorkspace(req, res, existing.workspaceId)) return;

    const result = benchmarkService.revalidateCorrectiveAction(existing.id, actor.id, req.body?.explicitPredictions);
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── 8. Component & Five-Component Campaign Reports ─────────────────────────────

benchmarkRouter.post('/components/:id/reports/generate', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const report = benchmarkReportGenerator.generateComponentReport(comp.id, actor.id);
    res.status(201).json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/components/:id/reports/latest', (req: Request, res: Response) => {
  try {
    const comp = getAuthorizedComponent(req, res, String(req.params.id));
    if (!comp) return;
    const report = benchmarkReportGenerator.getLatestReport(comp.campaignId, comp.id);
    if (!report) return res.status(404).json({ error: 'No component report generated yet' });
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.post('/campaigns/:id/reports/generate', (req: Request, res: Response) => {
  try {
    if (denyViewerWrite(req, res)) return;
    const actor = req.authUser!;
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const report = benchmarkReportGenerator.generateCampaignReport(camp.id, actor.id);
    res.status(201).json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

benchmarkRouter.get('/campaigns/:id/reports/latest', (req: Request, res: Response) => {
  try {
    const camp = getAuthorizedCampaign(req, res, String(req.params.id));
    if (!camp) return;
    const report = benchmarkReportGenerator.getLatestReport(camp.id, null);
    if (!report) return res.status(404).json({ error: 'No campaign report generated yet' });
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
