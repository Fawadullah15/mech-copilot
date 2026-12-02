import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { fileStorageService } from '../services/fileStorageService.js';
import { checkProjectPermission } from '../services/authService.js';
import { CAD_FORMAT_REGISTRY } from '../services/cadFormatRegistry.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { geometryIntelligenceService } from '../services/geometryIntelligenceService.js';
import { manufacturabilityInspectionService } from '../services/manufacturabilityInspectionService.js';
import { camInspectionService } from '../services/cam/camInspectionService.js';
import { assemblyKinematicsService, AssemblyKinematicsError } from '../services/assemblyKinematicsService.js';

export const filesRouter = Router();

const startGeometryAnalysisSchema = z.object({
  timeoutMs: z.number().int().min(1000).max(120000).optional(),
  wait: z.boolean().optional(),
});

const dfmInspectSchema = z.object({
  analysisId: z.string().min(1).optional(),
  materialId: z.string().min(1).nullable().optional(),
  machineId: z.string().min(1).nullable().optional(),
  targetProcess: z.enum(['auto', '2_axis_turning', '3_axis_milling', 'turning_and_milling']).optional(),
});

const camInspectSchema = z.object({
  machineId: z.string().min(1).nullable().optional(),
  materialId: z.string().min(1).nullable().optional(),
  cadFileId: z.string().min(1).nullable().optional(),
  operationType: z.enum(['auto', '3_axis_milling', '2_axis_turning', 'drilling']).optional(),
  toolDiameterMm: z.number().positive().max(500).nullable().optional(),
  fluteCount: z.number().int().min(1).max(24).nullable().optional(),
  axialDepthMm: z.number().positive().max(500).nullable().optional(),
  radialWidthMm: z.number().positive().max(500).nullable().optional(),
  stockBoxMm: z
    .object({
      min: z.tuple([z.number(), z.number(), z.number()]),
      max: z.tuple([z.number(), z.number(), z.number()]),
    })
    .nullable()
    .optional(),
  wcsOffsetMm: z.tuple([z.number(), z.number(), z.number()]).nullable().optional(),
});

function formatCamMarkdownReport(inspection: any): string {
  const r = inspection.report || {};
  const ps = r.programSummary || {};
  const ts = r.toolpathSummary || {};
  const ct = r.cycleTimeSummary || {};
  const mc = r.machineCompatibility || {};
  const lines: string[] = [
    `# CNC Program & CAM Toolpath Inspection Report`,
    ``,
    `- **Inspection ID:** \`${inspection.id}\``,
    `- **File:** \`${r.fileName || inspection.fileId}\` (SHA: \`${inspection.sourceFileChecksum?.slice(0, 12) || 'n/a'}\`)`,
    `- **Parser Version:** \`${inspection.parserVersion}\``,
    `- **Detected Dialect:** ${inspection.dialect}`,
    `- **Overall Status:** **${inspection.overallStatus}**`,
    `- **Created At:** ${inspection.createdAt}`,
    ``,
    `## Program & Tool Summary`,
    `- **Source Lines:** ${ps.totalSourceLines ?? 0} (Program blocks: ${ps.nonEmptyProgramLines ?? 0})`,
    `- **Units:** ${ps.units || 'mm'}${ps.unitsAssumed ? ' (assumed)' : ''}`,
    `- **WCS:** ${(ps.wcsUsed || []).join(', ') || 'G54'}`,
    `- **Tools:** ${(ps.toolsDetected || []).join(', ') || 'None'}`,
    ``,
    `## Toolpath Geometry & Cycle Time`,
    `- **Total Distance:** ${ts.totalDistanceMm ?? 0} mm (Cut: ${ts.cuttingDistanceMm ?? 0} mm · Rapid: ${ts.rapidDistanceMm ?? 0} mm · Arc: ${ts.arcDistanceMm ?? 0} mm)`,
    `- **Estimated Cycle Time:** ${ct.estimatedCycleTimeSec ?? 0} s (Cut: ${ct.cuttingTimeSec ?? 0} s · Non-Cut: ${ct.nonCuttingTimeSec ?? 0} s)`,
    ``,
    `## Machine Compatibility (${mc.machineName || 'Not selected'})`,
    `- **Travel:** ${mc.travelStatus || 'INSUFFICIENT_DATA'} · **Spindle:** ${mc.spindleStatus || 'INSUFFICIENT_DATA'} · **Feed:** ${mc.feedStatus || 'INSUFFICIENT_DATA'} · **Tooling:** ${mc.toolingStatus || 'INSUFFICIENT_DATA'}`,
    `- **Collision Status:** ${r.collisionStatus || 'Incomplete'}`,
    ``,
    `## Inspection Findings (${(inspection.findings || []).length})`,
  ];
  for (const f of inspection.findings || []) {
    const loc = f.lineNumber != null ? ` (Line ${f.lineNumber})` : '';
    lines.push(`### [${f.severity}] ${f.title}${loc}`);
    lines.push(`- **Category:** ${f.category} · **Method:** ${f.calculationMethod} · **Source:** ${f.limitSource}`);
    lines.push(`- **Explanation:** ${f.explanation}`);
    if (f.recommendation) lines.push(`- **Recommendation:** ${f.recommendation}`);
    lines.push(``);
  }
  return lines.join('\n');
}

function formatDfmMarkdownReport(inspection: any): string {
  const r = inspection.report || {};
  const fileRecord = fileStorageService.getFileById(inspection.fileId);
  const fileName = r.fileName || r.filename || fileRecord?.originalFilename || inspection.fileId;
  const geomSum = r.geometrySummary || {};
  const wtSum = r.wallThicknessSummary || {};
  const lines: string[] = [
    `# DFM & Manufacturability Inspection Report`,
    ``,
    `- **Inspection ID:** \`${inspection.id}\``,
    `- **File:** \`${fileName}\` (${r.formatCode || fileRecord?.fileType || 'unknown'})`,
    `- **Geometry Basis:** \`${r.measurementBasis || 'unknown'}\``,
    `- **Target Process:** \`${inspection.targetProcess}\``,
    `- **Overall Outcome:** **${inspection.overallOutcome}**`,
    `- **Created At:** ${inspection.createdAt}`,
    ``,
    `## Resource Context`,
    `- **Material:** ${inspection.resourceVersions?.materialName || 'Not specified'}`,
    `- **CNC Machine:** ${inspection.resourceVersions?.machineName || 'Not specified'}`,
    ``,
    `## Geometry & Feature Summary`,
    `- **Part Volume:** ${geomSum.volumeMm3 != null ? `${geomSum.volumeMm3} mm³` : r.volumeMm3 != null ? `${r.volumeMm3} mm³` : 'Not available'}`,
    `- **Surface Area:** ${geomSum.surfaceAreaMm2 != null ? `${geomSum.surfaceAreaMm2} mm²` : r.surfaceAreaMm2 != null ? `${r.surfaceAreaMm2} mm²` : 'Not available'}`,
    `- **Min Wall Thickness:** ${wtSum.minMm != null ? `${wtSum.minMm} mm` : r.minWallThicknessMm != null ? `${r.minWallThicknessMm} mm` : 'Not available'}`,
    `- **Recognized Features:** ${r.recognizedFeaturesCount ?? 0}`,
    ``,
    `## Inspection Findings (${(inspection.findings || []).length})`,
  ];
  for (const f of inspection.findings || []) {
    const val = f.measuredValue != null ? ` (${f.measuredValue}${f.unit ? ` ${f.unit}` : ''})` : '';
    lines.push(`### [${f.severity}] ${f.title}${val}`);
    lines.push(`- **Category:** ${f.category}`);
    lines.push(`- **Method:** ${f.calculationMethod}`);
    lines.push(`- **Source:** ${f.traceableSource}`);
    lines.push(`- **Explanation:** ${f.explanation}`);
    if (f.recommendation) {
      lines.push(`- **Recommendation:** ${f.recommendation}`);
    }
    lines.push(``);
  }
  return lines.join('\n');
}

filesRouter.get('/formats', (_req: Request, res: Response) => {
  res.json({ count: CAD_FORMAT_REGISTRY.length, formats: CAD_FORMAT_REGISTRY });
});

filesRouter.get('/geometry-analysis/:analysisId', (req: Request, res: Response) => {
  const analysis = geometryIntelligenceService.getAnalysisById(String(req.params.analysisId));
  if (!analysis) {
    return res.status(404).json({ error: 'Geometry analysis not found' });
  }
  const access = checkProjectPermission(req.authUser!, analysis.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json({ analysis });
});

filesRouter.post('/geometry-analysis/:analysisId/cancel', (req: Request, res: Response) => {
  const existing = geometryIntelligenceService.getAnalysisById(String(req.params.analysisId));
  if (!existing) {
    return res.status(404).json({ error: 'Geometry analysis not found' });
  }
  const access = checkProjectPermission(req.authUser!, existing.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const analysis = geometryIntelligenceService.cancelAnalysis(existing.id);
  res.json({ analysis });
});

filesRouter.get('/dfm-inspections/compare', (req: Request, res: Response) => {
  const baseId = typeof req.query.baseId === 'string' ? req.query.baseId : '';
  const compareId = typeof req.query.compareId === 'string' ? req.query.compareId : '';
  if (!baseId || !compareId) {
    return res.status(400).json({ error: 'Both baseId and compareId query parameters are required' });
  }
  const base = manufacturabilityInspectionService.getInspectionById(baseId);
  const comp = manufacturabilityInspectionService.getInspectionById(compareId);
  if (!base || !comp) {
    return res.status(404).json({ error: 'One or both DFM inspections were not found' });
  }
  const accessBase = checkProjectPermission(req.authUser!, base.projectId, 'read');
  const accessComp = checkProjectPermission(req.authUser!, comp.projectId, 'read');
  if (!accessBase.allowed) {
    return res.status(accessBase.status).json({ error: accessBase.reason });
  }
  if (!accessComp.allowed) {
    return res.status(accessComp.status).json({ error: accessComp.reason });
  }
  res.json(manufacturabilityInspectionService.compareInspections(baseId, compareId));
});

filesRouter.get('/dfm-inspections/:inspectionId', (req: Request, res: Response) => {
  const inspection = manufacturabilityInspectionService.getInspectionById(String(req.params.inspectionId));
  if (!inspection) {
    return res.status(404).json({ error: 'DFM inspection not found' });
  }
  const access = checkProjectPermission(req.authUser!, inspection.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json({ inspection });
});

filesRouter.get('/dfm-inspections/:inspectionId/export', (req: Request, res: Response) => {
  const inspection = manufacturabilityInspectionService.getInspectionById(String(req.params.inspectionId));
  if (!inspection) {
    return res.status(404).json({ error: 'DFM inspection not found' });
  }
  const access = checkProjectPermission(req.authUser!, inspection.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const format = req.query.format === 'md' ? 'md' : 'json';
  if (format === 'md') {
    const md = formatDfmMarkdownReport(inspection);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="dfm-report-${inspection.id}.md"`);
    return res.send(md);
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="dfm-report-${inspection.id}.json"`);
  return res.send(JSON.stringify(inspection, null, 2));
});

filesRouter.get('/cam-inspections/:inspectionId', (req: Request, res: Response) => {
  const inspection = camInspectionService.getInspectionById(String(req.params.inspectionId));
  if (!inspection) {
    return res.status(404).json({ error: 'CAM inspection not found' });
  }
  const access = checkProjectPermission(req.authUser!, inspection.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json({ inspection });
});

filesRouter.get('/cam-inspections/:inspectionId/export', (req: Request, res: Response) => {
  const inspection = camInspectionService.getInspectionById(String(req.params.inspectionId));
  if (!inspection) {
    return res.status(404).json({ error: 'CAM inspection not found' });
  }
  const access = checkProjectPermission(req.authUser!, inspection.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const format = req.query.format === 'md' ? 'md' : 'json';
  if (format === 'md') {
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="cam-report-${inspection.id}.md"`);
    return res.send(formatCamMarkdownReport(inspection));
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="cam-report-${inspection.id}.json"`);
  return res.send(JSON.stringify(inspection, null, 2));
});

filesRouter.get('/:id', (req: Request, res: Response) => {
  const details = cadIngestionService.getFileProcessingDetails(String(req.params.id));
  if (!details) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, details.file.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json(details);
});

filesRouter.get('/:id/status', (req: Request, res: Response) => {
  const details = cadIngestionService.getFileProcessingDetails(String(req.params.id));
  if (!details) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, details.file.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json({
    fileId: details.file.id,
    processingStatus: details.file.processingStatus,
    conversionGuidance: details.file.conversionGuidance,
    latestJob: details.jobs[0] || null,
    jobs: details.jobs,
  });
});

filesRouter.get('/:id/geometry', (req: Request, res: Response) => {
  const details = cadIngestionService.getFileProcessingDetails(String(req.params.id));
  if (!details) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, details.file.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  if (!details.result) {
    return res.status(404).json({ error: 'Geometry metadata not yet available for this file' });
  }
  res.json({
    fileId: details.file.id,
    formatCode: details.result.formatCode,
    supportStatus: details.result.supportStatus,
    measurementBasis: details.result.measurementBasis,
    units: details.result.units,
    unitsAssumed: details.result.unitsAssumed,
    boundingBox: details.result.boundingBox,
    extractedMetadata: details.result.extractedMetadata,
    geometryMetadata: details.result.geometryMetadata,
    assemblyHierarchy: details.result.assemblyHierarchy,
    warnings: details.result.warnings,
    provenance: details.result.provenance,
  });
});

filesRouter.get('/:id/viewer', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const payload = cadIngestionService.getViewerGeometryPayload(fileRecord.id);
  if (!payload) {
    return res.status(404).json({ error: 'No viewer geometry available for this file' });
  }
  res.json({ fileId: fileRecord.id, originalFilename: fileRecord.originalFilename, payload });
});

filesRouter.post('/:id/retry', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  try {
    const job = cadIngestionService.retryJob(fileRecord.id, req.authUser!.id);
    res.json({ job });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Retry failed' });
  }
});

filesRouter.post('/jobs/:jobId/cancel', (req: Request, res: Response) => {
  const existing = cadIngestionService.getJobById(String(req.params.jobId));
  if (!existing) {
    return res.status(404).json({ error: 'Processing job not found' });
  }
  const access = checkProjectPermission(req.authUser!, existing.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const job = cadIngestionService.cancelJob(existing.id);
  res.json({ job });
});

filesRouter.delete('/:id', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  cadIngestionService.deleteProjectFile(fileRecord.id, req.authUser!.id);
  res.json({ deleted: true, id: fileRecord.id });
});

filesRouter.get('/:id/download', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }

  try {
    const { file, buffer } = fileStorageService.readVerifiedFile(fileRecord.id);
    res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    res.status(404).json({ error: err.message || 'Failed to read verified file' });
  }
});

filesRouter.post('/:id/geometry-analysis', async (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const parsed = startGeometryAnalysisSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid geometry analysis options', details: parsed.error.flatten() });
  }

  try {
    const initial = geometryIntelligenceService.startGeometryAnalysis(fileRecord.id, req.authUser!.id, {
      timeoutMs: parsed.data.timeoutMs,
    });
    if (parsed.data.wait === false) {
      return res.status(202).json({ analysis: initial });
    }
    const completed = await geometryIntelligenceService.waitForAnalysis(
      initial.id,
      Math.min(parsed.data.timeoutMs || 25000, 30000)
    );
    const statusCode = completed?.status === 'queued' || completed?.status === 'running' ? 202 : 201;
    res.status(statusCode).json({ analysis: completed });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to start geometry analysis' });
  }
});

filesRouter.get('/:id/geometry-analysis', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const analyses = geometryIntelligenceService.listAnalysesForFile(fileRecord.id);
  res.json({
    fileId: fileRecord.id,
    latestAnalysis: analyses[0] || null,
    analyses,
  });
});

filesRouter.post('/:id/dfm-inspect', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const parsed = dfmInspectSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid DFM inspection request', details: parsed.error.flatten() });
  }

  try {
    const inspection = manufacturabilityInspectionService.runInspection({
      fileId: fileRecord.id,
      analysisId: parsed.data.analysisId,
      materialId: parsed.data.materialId ?? null,
      machineId: parsed.data.machineId ?? null,
      targetProcess: parsed.data.targetProcess ?? 'auto',
      workspaceIds: req.authUser!.workspaceIds,
      actorUserId: req.authUser!.id,
    });
    res.status(201).json({ inspection });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'DFM inspection failed' });
  }
});

filesRouter.get('/:id/dfm-inspections', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const inspections = manufacturabilityInspectionService.listInspectionsForFile(fileRecord.id);
  res.json({
    fileId: fileRecord.id,
    latestInspection: inspections[0] || null,
    inspections,
  });
});

filesRouter.get('/:id/gcode/parsed', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  try {
    const data = camInspectionService.getParsedProgramAndToolpath(fileRecord.id);
    res.json({ fileId: fileRecord.id, originalFilename: fileRecord.originalFilename, ...data });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'Failed to parse G-code program' });
  }
});

filesRouter.post('/:id/cam-inspect', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const parsed = camInspectSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid CAM inspection options', details: parsed.error.flatten() });
  }
  try {
    const inspection = camInspectionService.runInspection({
      fileId: fileRecord.id,
      machineId: parsed.data.machineId ?? null,
      materialId: parsed.data.materialId ?? null,
      cadFileId: parsed.data.cadFileId ?? null,
      operationType: parsed.data.operationType ?? 'auto',
      toolDiameterMm: parsed.data.toolDiameterMm ?? null,
      fluteCount: parsed.data.fluteCount ?? null,
      axialDepthMm: parsed.data.axialDepthMm ?? null,
      radialWidthMm: parsed.data.radialWidthMm ?? null,
      stockBoxMm: parsed.data.stockBoxMm ?? null,
      wcsOffsetMm: parsed.data.wcsOffsetMm ?? null,
      workspaceIds: req.authUser!.workspaceIds,
      actorUserId: req.authUser!.id,
    });
    res.status(201).json({ inspection });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || 'CAM inspection failed' });
  }
});

filesRouter.get('/:id/cam-inspections', (req: Request, res: Response) => {
  const fileRecord = fileStorageService.getFileById(String(req.params.id));
  if (!fileRecord || fileRecord.deletedAt) {
    return res.status(404).json({ error: 'File not found' });
  }
  const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  const inspections = camInspectionService.listInspectionsForFile(fileRecord.id);
  res.json({
    fileId: fileRecord.id,
    latestInspection: inspections[0] || null,
    inspections,
  });
});

// ---------------------------------------------------------------------------
// Prompt 22: CAD Assembly Kinematics Configurations
// ---------------------------------------------------------------------------

filesRouter.get('/:id/kinematics', (req: Request, res: Response) => {
  try {
    const fileRecord = fileStorageService.getFileById(String(req.params.id));
    if (!fileRecord || fileRecord.deletedAt) {
      return res.status(404).json({ error: 'File not found' });
    }
    const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const wsId = req.authUser!.workspaceIds?.[0] || 'ws-default';
    const currentHash = (fileRecord as any).sha256 || (fileRecord as any).checksumSha256 || null;
    const configs = assemblyKinematicsService.listConfigsForFile(fileRecord.id, wsId, currentHash);
    res.json({ success: true, fileId: fileRecord.id, configs });
  } catch (err) {
    if (err instanceof AssemblyKinematicsError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load kinematics configs' });
  }
});

filesRouter.post('/:id/kinematics', (req: Request, res: Response) => {
  try {
    const fileRecord = fileStorageService.getFileById(String(req.params.id));
    if (!fileRecord || fileRecord.deletedAt) {
      return res.status(404).json({ error: 'File not found' });
    }
    const access = checkProjectPermission(req.authUser!, fileRecord.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const wsId = req.authUser!.workspaceIds?.[0] || 'ws-default';
    const currentHash = (fileRecord as any).sha256 || (fileRecord as any).checksumSha256 || null;
    const { id, name, joints, drivers, notes } = req.body || {};
    if (!name || !Array.isArray(joints)) {
      return res.status(400).json({ error: 'name and joints array are required' });
    }
    const saved = assemblyKinematicsService.saveConfig({
      id,
      workspaceId: wsId,
      projectId: fileRecord.projectId,
      cadFileId: fileRecord.id,
      sourceRevisionHash: currentHash,
      name,
      joints,
      drivers: Array.isArray(drivers) ? drivers : [],
      notes,
      userId: req.authUser!.id,
      actorRole: req.authUser!.role,
    });
    res.status(201).json({ success: true, config: saved });
  } catch (err) {
    if (err instanceof AssemblyKinematicsError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save kinematics config' });
  }
});

filesRouter.delete('/kinematics/:configId', (req: Request, res: Response) => {
  try {
    const wsId = req.authUser!.workspaceIds?.[0] || 'ws-default';
    assemblyKinematicsService.deleteConfig(String(req.params.configId), wsId, req.authUser!.role);
    res.json({ success: true });
  } catch (err) {
    if (err instanceof AssemblyKinematicsError) {
      return res.status(err.statusCode).json({ error: err.message, code: err.code });
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete kinematics config' });
  }
});
