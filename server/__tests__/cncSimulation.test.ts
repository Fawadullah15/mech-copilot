import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.js';
import { getDb } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import {
  resolveToolAssemblyGeometry,
  STANDARD_FIXTURE_PRESETS,
  StockGeometry,
} from '../services/simulation/simulationGeometry.js';
import { CollisionDetectionEngine } from '../services/simulation/collisionEngine.js';
import { MaterialRemovalAndDeviationEngine } from '../services/simulation/materialRemovalAndDeviationEngine.js';
import { CuttingStabilityEngine } from '../services/simulation/cuttingStabilityEngine.js';
import { cncSimulationService } from '../services/simulation/cncSimulationService.js';

function createTestMotion(
  lineNumber: number,
  kind: 'rapid' | 'linear_cut',
  startPos: [number, number, number],
  endPos: [number, number, number]
) {
  return {
    lineNumber,
    kind,
    startPos,
    endPos,
    arcCenter: null,
    arcRadius: null,
    arcAngleRad: null,
    arcError: null,
    dwellSeconds: null,
    cannedCycleCode: null,
    stateAfter: {} as any,
  };
}

describe('Phase 6: High-Fidelity CNC Simulation, Collision Detection & Stability Tests', () => {
  let server: Server;
  let baseUrl: string;
  let ownerToken: string;
  let ownerId: string;
  let projectId: string;

  before(async () => {
    const session = await ensureTestOwnerSession();
    ownerToken = session.token;
    ownerId = session.user.id;

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `proj-sim-test-${Date.now()}`,
        name: 'Simulation Test Project',
        description: 'CNC high fidelity simulation tests',
        type: 'Assembly',
        status: 'Active',
        progress: 50,
        lastModified: '2026-11-29T12:00:00Z',
        created: '2026-11-29T12:00:00Z',
        parameters: { diameter: 40, length: 160, torque: 450, force: 5000, rpm: 1450 },
        tags: ['simulation'],
      }),
    });
    assert.equal(projRes.status, 201);
    const projData = await projRes.json();
    projectId = projData.project?.id || projData.id;
  });

  after(async () => {
    const db = getDb();
    try {
      db.prepare('DELETE FROM projects WHERE id = ?;').run(projectId);
    } catch {
      // ignore
    }
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Tool and Holder Geometry Assembly from Catalog', () => {
    const toolGeom = resolveToolAssemblyGeometry('tool-em-flat-12-4fl', 'holder-iso40-er32');
    assert.equal(toolGeom.cuttingDiameterMm, 12);
    assert.equal(toolGeom.fluteCount, 4);
    assert.equal(toolGeom.toolType, 'square_end_mill');
    assert.equal(toolGeom.holderGaugeLengthMm, 70);
    assert.equal(toolGeom.isSimplifiedEnvelope, false);
    assert.equal(toolGeom.provenance, 'verified_catalog');
  });

  it('Collision Detection: Rapid Traverse penetrating unmachined stock (CRITICAL)', () => {
    const toolGeom = resolveToolAssemblyGeometry('tool-em-flat-12-4fl');
    const stock: StockGeometry = {
      stockType: 'box',
      dimensions: { lengthX: 100, widthY: 100, heightZ: 30 },
      origin: { x: 0, y: 0, z: 0 },
      materialId: 'mat-aisi-4140',
      volumeMm3: 300000,
    };

    const movements = [
      createTestMotion(15, 'rapid', [-20, 0, 40], [20, 0, 10]),
    ];

    const evalResult = CollisionDetectionEngine.evaluateToolpathCollisions({
      movements,
      toolAssembly: toolGeom,
      stock,
      fixtures: [],
    });

    assert.equal(evalResult.overallStatus, 'COLLISION');
    assert.ok(evalResult.findings.some((f) => f.category === 'tool_stock_rapid'));
    const rapidFinding = evalResult.findings.find((f) => f.category === 'tool_stock_rapid');
    assert.equal(rapidFinding?.severity, 'CRITICAL');
    assert.equal(rapidFinding?.gcodeLineNumber, 15);
  });

  it('Collision Detection: Tool tip penetrates machine vise fixture (CRITICAL)', () => {
    const toolGeom = resolveToolAssemblyGeometry('tool-em-flat-12-4fl');
    const stock: StockGeometry = {
      stockType: 'box',
      dimensions: { lengthX: 100, widthY: 100, heightZ: 30 },
      origin: { x: 0, y: 0, z: 0 },
      materialId: 'mat-aisi-4140',
      volumeMm3: 300000,
    };

    const vise = STANDARD_FIXTURE_PRESETS[0];

    const movements = [
      createTestMotion(55, 'linear_cut', [0, 0, 10], [0, 0, -15]),
    ];

    const evalResult = CollisionDetectionEngine.evaluateToolpathCollisions({
      movements,
      toolAssembly: toolGeom,
      stock,
      fixtures: [vise],
    });

    assert.equal(evalResult.overallStatus, 'COLLISION');
    assert.ok(evalResult.findings.some((f) => f.category === 'tool_fixture'));
  });

  it('Material Removal: Swept-volume volumetric stock subtraction', () => {
    const stock: StockGeometry = {
      stockType: 'box',
      dimensions: { lengthX: 100, widthY: 100, heightZ: 30 },
      origin: { x: 0, y: 0, z: 0 },
      materialId: 'mat-aisi-4140',
      volumeMm3: 300000,
    };

    const tool = resolveToolAssemblyGeometry('tool-em-flat-12-4fl');
    const toolsMap = new Map([[tool.toolId, tool]]);

    const movements = [
      createTestMotion(20, 'linear_cut', [-40, 0, 25], [40, 0, 25]),
    ];

    const remResult = MaterialRemovalAndDeviationEngine.simulateMaterialRemoval({
      movements,
      stock,
      tools: toolsMap,
      activeToolId: tool.toolId,
      resolutionMode: 'balanced',
    });

    assert.ok(remResult.removedVolumeMm3 > 0);
    assert.ok(remResult.finalStockVolumeMm3 < stock.volumeMm3);
    assert.ok(remResult.volumeRemovalPct > 0 && remResult.volumeRemovalPct < 100);
    assert.equal(remResult.accuracyMetadata.isExactBrep, false);
  });

  it('Target CAD Geometric Deviation Analysis', () => {
    const stock: StockGeometry = {
      stockType: 'box',
      dimensions: { lengthX: 100, widthY: 100, heightZ: 30 },
      origin: { x: 0, y: 0, z: 0 },
      materialId: 'mat-aisi-4140',
      volumeMm3: 300000,
    };
    const tool = resolveToolAssemblyGeometry('tool-em-flat-12-4fl');
    const toolsMap = new Map([[tool.toolId, tool]]);

    const remResult = MaterialRemovalAndDeviationEngine.simulateMaterialRemoval({
      movements: [],
      stock,
      tools: toolsMap,
    });

    const devResult = MaterialRemovalAndDeviationEngine.compareSimulatedStockToTargetCad({
      stockRemoval: remResult,
      targetTolerancePlusMm: 0.05,
      targetToleranceMinusMm: 0.05,
    });

    assert.ok(devResult.inTolerancePct >= 90.0);
    assert.ok(devResult.maxUndercutMm >= 0);
    assert.equal(devResult.comparisonMethod, 'point_cloud_signed_distance');
  });

  it('Cutting Stability: Validated Chatter Lobe Calculation vs INSUFFICIENT_DATA', () => {
    const tool = resolveToolAssemblyGeometry('tool-em-flat-12-4fl');

    const unconfiguredResult = CuttingStabilityEngine.evaluateStability({
      tool,
      materialId: 'mat-aisi-4140',
      spindleSpeedRpm: 3200,
      axialDepthCutMm: 3.5,
    });
    assert.equal(unconfiguredResult.status, 'INSUFFICIENT_DATA');
    assert.ok(unconfiguredResult.missingInputs.length > 0);

    const configuredResult = CuttingStabilityEngine.evaluateStability({
      tool,
      materialId: 'mat-aisi-4140',
      spindleSpeedRpm: 3200,
      axialDepthCutMm: 0.05,
      naturalFrequencyHz: 1150,
      modalStiffnessNm: 8.5e6,
      dampingRatio: 0.035,
    });
    assert.equal(configuredResult.status, 'STABLE');
    assert.equal(configuredResult.chatterPredicted, false);
    assert.ok(configuredResult.stabilityLobes.length > 0);
  });

  it('End-to-End HTTP Simulation API Flow', async () => {
    // 1. List Fixture Presets
    const fixRes = await fetch(`${baseUrl}/api/simulations/fixtures/presets`, {
      headers: authHeaders(ownerToken),
    });
    assert.equal(fixRes.status, 200);
    const fixData = await fixRes.json();
    assert.ok(fixData.presets.length > 0);

    // 2. Create Configuration
    const cfgRes = await fetch(`${baseUrl}/api/simulations/configurations`, {
      method: 'POST',
      headers: { ...authHeaders(ownerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId,
        name: 'Automated Test Simulation',
        machineId: 'mach-haas-vf2',
        stockDimensions: { lengthX: 120, widthY: 80, heightZ: 30 },
        fixtures: [STANDARD_FIXTURE_PRESETS[0]],
      }),
    });
    assert.equal(cfgRes.status, 201);
    const cfgData = await cfgRes.json();
    const configId = cfgData.configuration.id;

    // 3. Run Simulation
    const runRes = await fetch(`${baseUrl}/api/simulations/configurations/${configId}/run`, {
      method: 'POST',
      headers: authHeaders(ownerToken),
    });
    assert.equal(runRes.status, 200);
    const runData = await runRes.json();
    assert.ok(runData.result.jobId);
    assert.ok(runData.result.reportMarkdown.includes('High-Fidelity CNC Simulation Audit Report'));

    // 4. Retrieve Job Result
    const jobRes = await fetch(`${baseUrl}/api/simulations/jobs/${runData.result.jobId}`, {
      headers: authHeaders(ownerToken),
    });
    assert.equal(jobRes.status, 200);
    const jobData = await jobRes.json();
    assert.equal(jobData.job.status, 'completed');
    assert.ok(jobData.materialRemoval);
    assert.ok(jobData.cadDeviation);
  });
});
