import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-copilot-p7c-'));
process.env.TEST_DATABASE_URL = path.join(TMP_DIR, 'p7c.db');
process.env.TEST_DATA_DIR = TMP_DIR;
process.env.NODE_ENV = 'test';

const { default: app } = await import('../app.js');
const { runMigrations } = await import('../db/migrations.js');
const { analysisService } = await import('../services/analysisService.js');
const { cadGenerationService } = await import('../services/cadGenerationService.js');
const { AgentOrchestrator } = await import('../services/agent/agentOrchestrator.js');
const { executeMvpShaftTool } = await import('../services/agent/mvpShaftTools.js');
const { ensureTestOwnerSession, authHeaders } = await import('./testAuthHelper.js');
const { ocpDescribeOptions } = await import('./ocpTestHelper.js');

runMigrations();

function makeMockProvider(handler: (req: any, toolResults?: any[]) => any): any {
  return {
    name: 'gemini' as const,
    getStatus: async () => ({ configured: true, available: true, model: 'gemini-3.5-flash-lite' }),
    generateTurn: async (req: any) => handler(req),
    continueWithToolResults: async (req: any, results: any[]) => handler(req, results),
  };
}

function binaryStlMetrics(buffer: Buffer): { triangleCount: number; volumeMm3: number; dimensions: [number, number, number] } | null {
  if (buffer.length < 84) return null;
  const triangleCount = buffer.readUInt32LE(80);
  if (triangleCount === 0 || buffer.length < 84 + triangleCount * 50) return null;
  let volume6 = 0;
  const mins = [Infinity, Infinity, Infinity];
  const maxs = [-Infinity, -Infinity, -Infinity];
  let offset = 84;
  for (let i = 0; i < triangleCount; i++) {
    const vertices: number[][] = [];
    for (let v = 0; v < 3; v++) {
      const vertex = [
        buffer.readFloatLE(offset + 12 + v * 12),
        buffer.readFloatLE(offset + 16 + v * 12),
        buffer.readFloatLE(offset + 20 + v * 12),
      ];
      vertices.push(vertex);
      for (let axis = 0; axis < 3; axis++) {
        mins[axis] = Math.min(mins[axis], vertex[axis]);
        maxs[axis] = Math.max(maxs[axis], vertex[axis]);
      }
    }
    const [v0, v1, v2] = vertices;
    const cross = [
      v1[1] * v2[2] - v1[2] * v2[1],
      v1[2] * v2[0] - v1[0] * v2[2],
      v1[0] * v2[1] - v1[1] * v2[0],
    ];
    volume6 += v0[0] * cross[0] + v0[1] * cross[1] + v0[2] * cross[2];
    offset += 50;
  }
  return {
    triangleCount,
    volumeMm3: Math.abs(volume6) / 6,
    dimensions: [maxs[0] - mins[0], maxs[1] - mins[1], maxs[2] - mins[2]],
  };
}

describe('Phase 7C: Real OpenCASCADE CAD Pipeline, Revisions, Staleness & Copilot Tool', () => {
  let server: http.Server;
  let BASE_URL = '';
  let userA: any;
  let tokenA = '';
  let tokenB = '';
  let projectId = '';
  let analysisRunId = '';
  let rev1ModelId = '';

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        BASE_URL = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    const a = ensureTestOwnerSession('p7c-a@test.local', 'StrongPass123!', 'P7C Engineer A');
    userA = a.user;
    tokenA = a.token;
    const b = ensureTestOwnerSession('p7c-b@test.local', 'StrongPass123!', 'P7C Engineer B');
    tokenB = b.token;

    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: { ...authHeaders(tokenA), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'proj-p7c-test-1',
        name: 'Phase 7C Shaft CAD Project',
        description: 'Real OpenCASCADE shaft verification',
        type: 'Shaft Design',
        status: 'Active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {
          diameter: 40,
          length: 300,
          torque: 500,
          rpm: 1450,
          safetyFactor: 2.0,
        },
        tags: ['shaft', 'cad'],
      }),
    });
    assert.equal(createRes.status, 201);
    const createdProj = (await createRes.json()) as any;
    projectId = createdProj.id;

    const savedRun = analysisService.executeAndSaveAnalysis({
      projectId,
      analysisType: 'shaft_static_design',
      parameters: {
        projectId,
        geometryType: 'solid_circular',
        loadingType: 'static',
        torque: 500,
        torqueUnit: 'Nm',
        bendingMoment: 200,
        bendingMomentUnit: 'Nm',
        selectedDiameter: 40,
        diameterUnit: 'mm',
        requiredSafetyFactor: 2.0,
        material: {
          yieldStrength: 415,
          yieldStrengthUnit: 'MPa',
          grade: 'AISI 1045',
          condition: 'Cold Drawn',
          sourceType: 'user_provided',
          sourceReference: 'Test Reference',
        },
      },
      requestedBy: userA.id,
      source: 'deterministic_engine',
    });
    analysisRunId = savedRun.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('Test A: Generates real OpenCASCADE B-Rep solid shaft, verifies analytical volume & STEP/STL downloads', ocpDescribeOptions, async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: { ...authHeaders(tokenA), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        analysisRunId,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [
            {
              sectionId: 'sec-1',
              diameterMm: 40,
              lengthMm: 300,
              provenance: 'USER_PROVIDED',
            },
          ],
        },
      }),
    });
    assert.equal(res.status, 201);
    const model = (await res.json()) as any;
    rev1ModelId = model.id;

    assert.equal(model.projectId, projectId);
    assert.equal(model.analysisRunId, analysisRunId);
    assert.equal(model.revisionCode, 'CAD-REV-1');
    assert.equal(model.validationStatus, 'VALIDATED');
    assert.ok(model.validationReport?.isValidBrep === true);
    assert.equal(model.validationReport?.solidCount, 1);

    const expectedVol = Math.PI * 20 * 20 * 300;
    assert.ok(
      Math.abs(model.volumeMm3 - expectedVol) / expectedVol < 0.005,
      `Expected volume ~${expectedVol.toFixed(1)}, got ${model.volumeMm3}`
    );
    assert.ok(Array.isArray(model.tessellationPayload?.positions));
    assert.ok(model.tessellationPayload.positions.length > 0);

    // Download STEP file and verify ISO-10303-21 header
    const stepRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${rev1ModelId}/step`, {
      headers: authHeaders(tokenA),
    });
    assert.equal(stepRes.status, 200);
    const stepText = await stepRes.text();
    assert.ok(stepText.includes('ISO-10303-21;'), 'STEP file must contain ISO-10303-21 header');
    assert.ok(stepText.includes('END-ISO-10303-21;'), 'STEP file must contain END-ISO-10303-21 footer');

    // Download STL and verify binary structure, checksum, volume, and bounds
    assert.ok(model.stlDownloadUrl?.endsWith('/stl'));
    assert.strictEqual(model.validationReport?.stlExport?.roundTripVerified, true);
    const stlRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${rev1ModelId}/stl`, {
      headers: authHeaders(tokenA),
    });
    assert.equal(stlRes.status, 200);
    assert.equal(stlRes.headers.get('content-type'), 'model/stl');
    assert.equal(stlRes.headers.get('x-content-checksum'), model.stlChecksum);
    const stlBuffer = Buffer.from(await stlRes.arrayBuffer());
    const stlMetrics = binaryStlMetrics(stlBuffer);
    assert.ok(stlMetrics, 'STL must be a valid binary STL');
    assert.equal(stlMetrics.triangleCount, model.validationReport.stlExport.triangleCount);
    assert.equal(stlBuffer.length, 84 + 50 * stlMetrics.triangleCount);
    assert.ok(
      Math.abs(stlMetrics.volumeMm3 - expectedVol) / expectedVol < 0.02,
      `Expected STL volume ~${expectedVol.toFixed(1)}, got ${stlMetrics.volumeMm3}`
    );
    assert.ok(Math.abs(stlMetrics.dimensions[0] - 300) < 0.15);
    assert.ok(Math.abs(stlMetrics.dimensions[1] - 40) < 0.15);
    assert.ok(Math.abs(stlMetrics.dimensions[2] - 40) < 0.15);
  });

  it('Test B: Enforces confirmation gate & rejects missing/invalid dimensions without inventing defaults', () => {
    const missingRes = executeMvpShaftTool(
      'generate_cad_model',
      { diameterMm: 40 },
      {
        projectId,
        conversationId: 'conv-p7c-1',
        userId: userA.id,
        userRole: userA.role,
        workspaceIds: ['ws-default'],
        userConfirmedCadRequest: true,
      }
    );
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.error?.code, 'INPUT_INCOMPLETE');

    const unconfirmedRes = executeMvpShaftTool(
      'generate_cad_model',
      { diameterMm: 45, lengthMm: 350 },
      {
        projectId,
        conversationId: 'conv-p7c-2',
        userId: userA.id,
        userRole: userA.role,
        workspaceIds: ['ws-default'],
        userConfirmedCadRequest: false,
      }
    );
    assert.equal(unconfirmedRes.ok, false);
    assert.equal(unconfirmedRes.error?.code, 'CAD_GENERATION_NOT_CONFIRMED');
  });

  it('Test C: Copilot generate_cad_model creates immutable CAD-REV-2 idempotently and marks prior analysis stale', ocpDescribeOptions, async () => {
    // Ensure timestamp separation from earlier analysisRunId
    await new Promise((r) => setTimeout(r, 15));

    let round = 0;
    const provider = makeMockProvider((_req, toolResults) => {
      round++;
      if (round === 1 && !toolResults) {
        return {
          assistantText: '',
          toolCalls: [
            {
              id: 'tc-cad-1',
              name: 'generate_cad_model',
              arguments: {
                diameterMm: 45,
                lengthMm: 350,
                provenance: 'USER_PROVIDED',
              },
            },
          ],
          updatedHistory: [],
        };
      }
      const res = toolResults?.[0]?.result;
      return {
        assistantText: `Generated ${res?.data?.revisionCode} via OpenCASCADE.`,
        toolCalls: [],
        updatedHistory: [],
      };
    });

    const orchestrator = new AgentOrchestrator(() => provider);
    const turn = await orchestrator.handleUserTurn({
      projectId,
      conversationId: 'conv-p7c-orch',
      userMessage: 'Yes, generate the 3D CAD STEP model for 45 mm diameter and 350 mm length.',
      authUser: { ...userA, workspaceIds: ['ws-default'] },
      idempotencyKey: 'p7c-cad-idem-1',
    });

    assert.ok(turn.generatedCadModel, 'Expected generatedCadModel in orchestrator turn result');
    assert.equal(turn.generatedCadModel.revisionCode, 'CAD-REV-2');
    assert.equal(turn.generatedCadModel.validationStatus, 'VALIDATED');
    assert.ok(
      turn.generatedCadModel.warnings.some((w: string) => /NOT mechanically verified/i.test(w)),
      'Standalone CAD without analysisRunId must warn that it is not mechanically verified'
    );

    // Retry with same idempotencyKey must NOT create CAD-REV-3
    const retryRes = executeMvpShaftTool(
      'generate_cad_model',
      { diameterMm: 45, lengthMm: 350, provenance: 'USER_PROVIDED' },
      {
        projectId,
        conversationId: 'conv-p7c-orch',
        userId: userA.id,
        userRole: userA.role,
        workspaceIds: ['ws-default'],
        userConfirmedCadRequest: true,
        turnIdempotencyKey: 'p7c-cad-idem-1',
      }
    );
    assert.equal(retryRes.ok, true);
    assert.equal(retryRes.data.alreadyGenerated, true);
    assert.equal(retryRes.data.revisionCode, 'CAD-REV-2');

    const allModels = cadGenerationService.listCadModelsByProject(projectId);
    assert.equal(allModels.length, 2, 'Expected exactly 2 immutable CAD revisions (CAD-REV-1, CAD-REV-2)');

    // Prior analysisRunId (diameter 40 mm) must now be marked stale with CAD_MODEL_CHANGED while preserving historical snapshot
    const priorRun = analysisService.getAnalysisRunById(analysisRunId);
    assert.ok(priorRun);
    assert.equal(priorRun.isStale, true);
    assert.ok(priorRun.staleReasons?.includes('CAD_MODEL_CHANGED'));
    assert.equal(priorRun.inputsSnapshot.selectedDiameter, 40, 'Historical input snapshot must remain immutable');
  });

  it('Test D: Rejects cross-user access to CAD models and STEP downloads', async () => {
    const listRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models`, {
      headers: authHeaders(tokenB),
    });
    assert.ok(listRes.status === 403 || listRes.status === 404);

    const stepRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${rev1ModelId}/step`, {
      headers: authHeaders(tokenB),
    });
    assert.ok(stepRes.status === 403 || stepRes.status === 404);
  });
});
