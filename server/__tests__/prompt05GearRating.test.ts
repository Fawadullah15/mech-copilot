import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { reportService } from '../services/reportService.ts';
import { executeGuardedTool } from '../services/toolExecutionService.ts';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 05: ISO 6336 Gear Rating Persistence, Snapshot Reporting & Copilot Tool', () => {
  let server: Server;
  let token = '';
  let ownerUserId = '';
  const PORT = 3035;
  const BASE_URL = `http://localhost:${PORT}`;

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    token = session.token;
    ownerUserId = session.user.id;
  });

  function validGearPayload() {
    return {
      pinion: {
        id: 'pinion',
        type: 'spur',
        teeth: 20,
        normalModule: 3,
        normalPressureAngleDeg: 20,
        helixAngleDeg: 0,
        helixHand: 'none',
        faceWidth: 45,
        profileShiftCoefficient: 0,
      },
      wheel: {
        id: 'wheel',
        type: 'spur',
        teeth: 50,
        normalModule: 3,
        normalPressureAngleDeg: 20,
        helixAngleDeg: 0,
        helixHand: 'none',
        faceWidth: 40,
        profileShiftCoefficient: 0,
      },
      pinionSpeedRpm: 1500,
      transmittedPowerKw: 15,
      efficiency: 0.98,
      pinionMaterial: { materialId: 'gear-18crnimo7-6-case' },
      wheelMaterial: { materialId: 'gear-18crnimo7-6-case' },
      loadFactors: {
        applicationFactorKA: 1.25,
        isoAccuracyGrade: 7,
        faceLoadFactorKHbeta: 1.15,
      },
      serviceConditions: {
        requiredLifeHours: 15000,
        minBendingSafetyFactorSFmin: 1.4,
        minPittingSafetyFactorSHmin: 1.1,
        loadSpectrumMode: 'constant',
      },
    };
  }

  function createProjectBody(id: string, name: string) {
    const nowIso = new Date().toISOString();
    return JSON.stringify({
      id,
      name,
      description: 'Prompt 05 ISO 6336 Gear Rating Test',
      type: 'Gear Design',
      status: 'Active',
      progress: 50,
      lastModified: nowIso,
      created: nowIso,
      tags: ['prompt05'],
      parameters: {
        torque: 100,
        force: 500,
        diameter: 30,
        length: 250,
        rpm: 1500,
        materialId: 'aisi-4140',
        safetyFactor: 2.0,
      },
    });
  }

  it('persists gear_rating analysis via POST /api/projects/:id/analyses and compiles snapshot-backed report', async () => {
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: createProjectBody('proj-p5-gear-1', 'ISO 6336 Gearbox Drive'),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();

    // 1. Execute and persist ISO 6336 gear rating
    const runRes = await fetch(`${BASE_URL}/api/projects/${project.id}/analyses`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'gear_rating',
        parameters: validGearPayload(),
      }),
    });
    assert.equal(runRes.status, 201);
    const runBody = await runRes.json();
    assert.ok(runBody.id);
    assert.equal(runBody.analysisType, 'gear_rating');
    assert.equal(runBody.status, 'pass');
    assert.ok(runBody.resultsSnapshot?.bending?.pinion?.safetyFactorSF >= 1.4);
    assert.ok(runBody.resultsSnapshot?.contact?.pinion?.safetyFactorSH >= 1.1);

    // 2. Compile authoritative report strictly from saved snapshot
    const report = reportService.compileProjectReport(project.id, {
      analysisRunId: runBody.id,
    });
    assert.equal(report.traceability.analysisRunId, runBody.id);
    assert.equal(report.partName, 'External Cylindrical Gear Pair (ISO 6336)');
    assert.equal(report.verification.overallStatus, 'Passed');
    assert.equal(report.verification.checks.length, 4);
    assert.ok(report.conclusion.limitations.some((l) => l.includes('ISO 6336-6')));
  });

  it('rejects incomplete gear_rating input with HTTP 400 INPUT_INCOMPLETE', async () => {
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: createProjectBody('proj-p5-gear-2', 'Incomplete Gear Test'),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();

    const incomplete = validGearPayload();
    delete (incomplete.loadFactors as any).applicationFactorKA;

    const runRes = await fetch(`${BASE_URL}/api/projects/${project.id}/analyses`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'gear_rating',
        parameters: incomplete,
      }),
    });
    assert.equal(runRes.status, 400);
    const errBody = await runRes.json();
    assert.equal(errBody.code, 'INPUT_INCOMPLETE');
  });

  it('executes canonical Copilot tool rate_cylindrical_gear_pair via executeGuardedTool', async () => {
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: createProjectBody('proj-p5-gear-3', 'Copilot Gear Rating Project'),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();

    const toolRes = executeGuardedTool(
      'rate_cylindrical_gear_pair',
      {
        projectId: project.id,
        ...validGearPayload(),
      },
      { projectId: project.id, provider: 'offline', userId: ownerUserId, userRole: 'owner' }
    );
    assert.equal(toolRes.executed, true, `Expected executed=true, got error=${toolRes.error}, raw=${toolRes.rawResult}`);
    assert.equal(toolRes.parsedResult?.success, true);
    assert.ok(toolRes.parsedResult?.analysisRunId);
    assert.equal(toolRes.parsedResult?.rating?.status, 'PASS');
  });
});
