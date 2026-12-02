import { Router, Request, Response } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { checkProjectPermission } from '../services/authService.js';
import { cncSimulationService } from '../services/simulation/cncSimulationService.js';
import { STANDARD_FIXTURE_PRESETS, resolveToolAssemblyGeometry } from '../services/simulation/simulationGeometry.js';
import { CuttingStabilityEngine } from '../services/simulation/cuttingStabilityEngine.js';
import { getDb } from '../db/client.js';

export const simulationRouter = Router();

simulationRouter.use(requireAuth);

simulationRouter.get('/fixtures/presets', (_req: Request, res: Response) => {
  res.json({ success: true, presets: STANDARD_FIXTURE_PRESETS });
});

simulationRouter.post('/configurations', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const body = req.body;
    if (!body.projectId || !body.machineId || !body.stockDimensions) {
      return res.status(400).json({ error: 'Missing required fields: projectId, machineId, stockDimensions' });
    }

    const access = checkProjectPermission(actor, String(body.projectId), 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }

    const config = cncSimulationService.createConfiguration({
      projectId: body.projectId,
      name: body.name || 'CNC Setup Simulation',
      cadFileId: body.cadFileId || null,
      gcodeFileId: body.gcodeFileId || null,
      processPlanId: body.processPlanId || null,
      machineId: body.machineId,
      wcsName: body.wcsName || 'G54',
      wcsOrigin: body.wcsOrigin,
      stockType: body.stockType || 'box',
      stockDimensions: body.stockDimensions,
      stockOrigin: body.stockOrigin,
      cadRegistrationOffset: body.cadRegistrationOffset,
      fixtures: body.fixtures,
      safetyClearanceMm: body.safetyClearanceMm,
      resolutionMode: body.resolutionMode,
      createdBy: actor.id,
    });

    res.status(201).json({ success: true, configuration: config });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

simulationRouter.get('/configurations/project/:projectId', (req: Request, res: Response) => {
  try {
    const projectId = String(req.params.projectId);
    const access = checkProjectPermission(req.authUser!, projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const configs = cncSimulationService.listConfigurationsByProject(projectId);
    res.json({ success: true, configurations: configs });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

simulationRouter.get('/configurations/:configId', (req: Request, res: Response) => {
  try {
    const configId = String(req.params.configId);
    const config = cncSimulationService.getConfigurationById(configId);
    if (!config) return res.status(404).json({ error: 'Configuration not found' });
    const access = checkProjectPermission(req.authUser!, config.projectId, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    res.json({ success: true, configuration: config });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

simulationRouter.post('/configurations/:configId/run', (req: Request, res: Response) => {
  try {
    const actor = req.authUser!;
    const configId = String(req.params.configId);
    const config = cncSimulationService.getConfigurationById(configId);
    if (!config) return res.status(404).json({ error: 'Configuration not found' });
    const access = checkProjectPermission(actor, config.projectId, 'write');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }
    const result = cncSimulationService.runSimulation(configId, actor.id);
    res.json({ success: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

simulationRouter.get('/jobs/:jobId', (req: Request, res: Response) => {
  try {
    const jobId = String(req.params.jobId);
    const db = getDb();
    const job = db.prepare('SELECT * FROM simulation_jobs WHERE id = ? LIMIT 1;').get(jobId) as any;
    if (!job) return res.status(404).json({ error: 'Simulation job not found' });

    const access = checkProjectPermission(req.authUser!, job.project_id, 'read');
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.reason });
    }

    const collisions = db.prepare('SELECT * FROM simulation_collisions WHERE job_id = ?;').all(job.id);
    const materialRemoval = db.prepare('SELECT * FROM simulation_material_removals WHERE job_id = ? LIMIT 1;').get(job.id) as any;
    const cadDeviation = db.prepare('SELECT * FROM simulation_cad_deviations WHERE job_id = ? LIMIT 1;').get(job.id) as any;
    const report = db.prepare('SELECT * FROM simulation_reports WHERE job_id = ? LIMIT 1;').get(job.id) as any;

    res.json({
      success: true,
      job,
      collisions,
      materialRemoval: materialRemoval ? {
        ...materialRemoval,
        per_operation_metrics: JSON.parse(materialRemoval.per_operation_metrics_json || '[]'),
        accuracy_metadata: JSON.parse(materialRemoval.accuracy_metadata_json || '{}'),
      } : null,
      cadDeviation: cadDeviation ? {
        ...cadDeviation,
        deviation_distribution: JSON.parse(cadDeviation.deviation_distribution_json || '[]'),
        regions_of_concern: JSON.parse(cadDeviation.regions_of_concern_json || '[]'),
      } : null,
      report,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

simulationRouter.post('/stability/evaluate', (req: Request, res: Response) => {
  try {
    const { toolId, materialId, spindleSpeedRpm, axialDepthCutMm, naturalFrequencyHz, modalStiffnessNm, dampingRatio } = req.body;
    if (!toolId || !materialId || !spindleSpeedRpm || !axialDepthCutMm) {
      return res.status(400).json({ error: 'Missing required parameters: toolId, materialId, spindleSpeedRpm, axialDepthCutMm' });
    }

    const tool = resolveToolAssemblyGeometry(toolId);
    const result = CuttingStabilityEngine.evaluateStability({
      tool,
      materialId,
      spindleSpeedRpm: Number(spindleSpeedRpm),
      axialDepthCutMm: Number(axialDepthCutMm),
      naturalFrequencyHz: naturalFrequencyHz ? Number(naturalFrequencyHz) : undefined,
      modalStiffnessNm: modalStiffnessNm ? Number(modalStiffnessNm) : undefined,
      dampingRatio: dampingRatio ? Number(dampingRatio) : undefined,
      provenance: naturalFrequencyHz ? 'engineer_entered' : undefined,
    });

    res.json({ success: true, result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
