import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import { reportService } from '../services/reportService.ts';
import { validateEngineeringInputsForMethod } from '../../src/engineering/index.ts';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 02: P0 Engineering Input, Snapshot Report & Auth Hardening', () => {
  let server: Server;
  const PORT = 3029;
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
  });

  it('P0-A: validates method-specific required inputs, allows explicit zero loads, and rejects incomplete/unknown material inputs', () => {
    // 1. Pure torsion does not require force, length, or rpm
    const pureTorsion = validateEngineeringInputsForMethod('pure_torsion', {
      diameter: 40,
      torque: 300,
      safetyFactor: 2.0,
      materialId: 'aisi-4140',
    });
    assert.strictEqual(pureTorsion.valid, true);
    assert.strictEqual(pureTorsion.code, 'OK');

    // 2. Explicit zero force is valid for shaft_structural
    const zeroForce = validateEngineeringInputsForMethod('shaft_structural', {
      diameter: 45,
      length: 320,
      torque: 500,
      force: 0,
      rpm: 1450,
      safetyFactor: 2.0,
      materialId: 'aisi-4140',
    });
    assert.strictEqual(zeroForce.valid, true);
    assert.strictEqual(zeroForce.normalizedParameters.force, 0);
    assert.strictEqual(zeroForce.provenance.force, 'USER_PROVIDED');

    // 3. Missing torque & diameter -> INPUT_INCOMPLETE
    const missing = validateEngineeringInputsForMethod('shaft_structural', {
      length: 320,
      force: 1000,
      rpm: 1450,
      safetyFactor: 2.0,
      materialId: 'aisi-4140',
    });
    assert.strictEqual(missing.valid, false);
    assert.strictEqual(missing.code, 'INPUT_INCOMPLETE');
    const missingKeys = missing.missingParameters.map((m) => m.parameter);
    assert.ok(missingKeys.includes('diameter'));
    assert.ok(missingKeys.includes('torque'));
  });

  it('Cross-System E2E: Auth -> Incomplete Rejection -> Valid Analysis -> Immutable Snapshot Report -> Cross-Project Rejection -> Logout', async () => {
    // 1. Unauthenticated request is rejected with 401
    const unauthRes = await fetch(`${BASE_URL}/api/projects`);
    assert.strictEqual(unauthRes.status, 401);

    // 2. Authenticate real test user
    const owner = ensureTestOwnerSession();
    const nowIso = new Date().toISOString();

    // 3. Create project with intentionally incomplete parameters
    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-p0-e2e',
        name: 'P0 Hardening Test Shaft',
        description: 'End-to-end engineering integrity verification',
        type: 'Shaft Design',
        status: 'Active',
        progress: 20,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 48 }, // missing length, torque, force, rpm, safetyFactor, materialId
        tags: ['p0-test'],
      }),
    });
    assert.strictEqual(projRes.status, 201);

    // 4. Submit incomplete analysis -> must return 400 INPUT_INCOMPLETE and save NO analysis_runs row
    const incompleteAnlRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(incompleteAnlRes.status, 400);
    const incompleteBody = await incompleteAnlRes.json();
    assert.strictEqual(incompleteBody.code, 'INPUT_INCOMPLETE');
    assert.ok(Array.isArray(incompleteBody.missingParameters) && incompleteBody.missingParameters.length >= 5);

    const countBefore = db.prepare('SELECT COUNT(*) as cnt FROM analysis_runs WHERE project_id = ?;').get('proj-p0-e2e') as { cnt: number };
    assert.strictEqual(countBefore.cnt, 0, 'Incomplete calculation must not be persisted');

    // 5. Submit unknown materialId -> must return 400 INPUT_INCOMPLETE (no silent fallback)
    const badMatRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        parameters: {
          diameter: 48,
          length: 320,
          torque: 600,
          force: 2500,
          rpm: 1450,
          safetyFactor: 2.0,
          materialId: 'nonexistent-alloy-999',
        },
      }),
    });
    assert.strictEqual(badMatRes.status, 400);
    const badMatBody = await badMatRes.json();
    assert.strictEqual(badMatBody.code, 'INPUT_INCOMPLETE');

    // 6. Submit complete valid inputs with Tresca criterion
    const validAnlRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        parameters: {
          diameter: 48,
          length: 320,
          torque: 600,
          force: 2500,
          rpm: 1450,
          safetyFactor: 2.0,
          temperature: 45,
          criterion: 'Tresca',
          materialId: 'aisi-4140',
        },
        inputProvenance: {
          diameter: 'USER_PROVIDED',
          torque: 'USER_PROVIDED',
          criterion: 'CONFIRMED_ASSUMPTION',
        },
      }),
    });
    assert.strictEqual(validAnlRes.status, 201);
    const savedRun = await validAnlRes.json();
    assert.ok(savedRun.id.startsWith('anl-'));
    assert.strictEqual(savedRun.inputsSnapshot.criterion, 'Tresca');
    assert.strictEqual(savedRun.inputsSnapshot._inputProvenance.criterion, 'CONFIRMED_ASSUMPTION');

    // 7. Generate report referencing that exact analysisRunId
    const rptRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/reports`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: savedRun.id }),
    });
    assert.strictEqual(rptRes.status, 201);
    const savedReport = await rptRes.json();
    assert.strictEqual(savedReport.analysisRunId, savedRun.id);
    assert.strictEqual(savedReport.reportData.calculations.failureCriterion, 'Tresca');
    assert.strictEqual(savedReport.reportData.calculations.fatigueLife, 'NOT_COMPUTED');
    assert.strictEqual(savedReport.reportData.traceability.analysisRunId, savedRun.id);

    const originalEqStress = savedReport.reportData.calculations.equivalentStressMPa;

    // 8. Modify current project parameters dramatically
    const patchRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e`, {
      method: 'PATCH',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        parameters: {
          diameter: 20,
          length: 500,
          torque: 2000,
          force: 9000,
          rpm: 1450,
          safetyFactor: 2.0,
          criterion: 'Von Mises',
          materialId: 'al-6061-t6',
        },
      }),
    });
    assert.strictEqual(patchRes.status, 200);

    // 9. Re-compiling report from the original analysisRunId still reflects original snapshot
    const recompiledRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/report?analysisRunId=${savedRun.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(recompiledRes.status, 200);
    const recompiledData = await recompiledRes.json();
    assert.strictEqual(recompiledData.calculations.equivalentStressMPa, originalEqStress);
    assert.strictEqual(recompiledData.calculations.failureCriterion, 'Tresca');
    assert.strictEqual(recompiledData.material.id, 'aisi-4140');

    // 10. Nonexistent project -> 404 (never falls back to another project)
    const missingProjRes = await fetch(`${BASE_URL}/api/projects/proj-does-not-exist/report?analysisRunId=${savedRun.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(missingProjRes.status, 404);

    // 11. Nonexistent analysisRunId -> 404
    const missingRunRes = await fetch(`${BASE_URL}/api/projects/proj-p0-e2e/report?analysisRunId=anl-missing-999`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(missingRunRes.status, 404);

    // 12. Analysis run belonging to another project -> 404
    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-p0-other',
        name: 'Other Project',
        description: 'Cross-project isolation test',
        type: 'Shaft Design',
        status: 'Active',
        progress: 10,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: [],
      }),
    });
    const crossProjRes = await fetch(`${BASE_URL}/api/projects/proj-p0-other/report?analysisRunId=${savedRun.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(crossProjRes.status, 404);

    // 13. Logout revokes session
    const logoutRes = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(logoutRes.status, 200);
    const afterLogoutRes = await fetch(`${BASE_URL}/api/projects`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(afterLogoutRes.status, 401);
  });
});
