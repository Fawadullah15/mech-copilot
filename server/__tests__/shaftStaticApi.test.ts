import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Phase 2: Solid Circular Shaft Static API Integration', () => {
  let server: Server;
  const PORT = 3092;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let projectId = '';

  before(async () => {
    resetDatabase();
    authToken = ensureTestOwnerSession().token;
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });

    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-shaft-static-mvp',
        name: 'Phase 2 Static Shaft Verification',
        description: 'MVP solid circular shaft static strength test project',
        type: 'shaft',
        status: 'active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: ['mvp', 'shaft'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    projectId = created.id;
  });

  after(() => {
    server.close();
  });

  it('POST /api/projects/:id/analyses executes shaft_static_design with catalog material and persists run', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters: {
          mode: 'size_and_verify',
          torque: { value: 500, unit: 'N·m' },
          bendingMoment: { value: 300, unit: 'N·m' },
          diameter: { value: 40, unit: 'mm' },
          rotationalSpeed: { value: 1450, unit: 'RPM' },
          requiredSafetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
      }),
    });

    assert.strictEqual(res.status, 201);
    const run = await res.json();
    assert.strictEqual(run.analysisType, 'shaft_static_design');
    assert.strictEqual(run.status, 'warning');
    assert.strictEqual(run.resultsSnapshot.status, 'UNVERIFIED');
    assert.strictEqual(run.materialSnapshot.id, 'aisi-4140');
    assert.strictEqual(run.materialSnapshot.provenance, 'DATABASE_UNVERIFIED');
    assert.ok(run.resultsSnapshot.theoreticalMinDiameterMm > 0);
    assert.ok(Math.abs(run.resultsSnapshot.powerRelationship.calculatedPowerKW - 75.92182) < 1e-4);

    // Verify persisted retrieval
    const getRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${run.id}`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(getRes.status, 200);
    const fetched = await getRes.json();
    assert.strictEqual(fetched.id, run.id);
    assert.strictEqual(fetched.resultsSnapshot.calculationId, run.resultsSnapshot.calculationId);
  });

  it('POST /api/projects/:id/analyses rejects missing inputs (400) and unsupported requests (422)', async () => {
    const missingRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters: {
          torque: { value: 500, unit: 'N·m' },
        },
      }),
    });
    assert.strictEqual(missingRes.status, 400);
    const missingBody = await missingRes.json();
    assert.strictEqual(missingBody.code, 'INPUT_INCOMPLETE');

    const unsupportedRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters: {
          geometryType: 'hollow_circular',
          torque: { value: 500, unit: 'N·m' },
          bendingMoment: { value: 300, unit: 'N·m' },
          requiredSafetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
      }),
    });
    assert.strictEqual(unsupportedRes.status, 422);
    const unsupportedBody = await unsupportedRes.json();
    assert.strictEqual(unsupportedBody.code, 'UNSUPPORTED_MODEL');
  });
});
