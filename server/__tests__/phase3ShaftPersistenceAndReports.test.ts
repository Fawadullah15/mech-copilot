import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase, getDb } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Phase 3: Persistence, Material Provenance, Staleness & PDF/JSON Reports', () => {
  let server: Server;
  const PORT = 3093;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let projectId = '';
  let customMatId = '';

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
        id: 'proj-phase3-mvp',
        name: 'Phase 3 Shaft Persistence Project',
        description: 'End-to-end shaft design persistence and reporting',
        type: 'shaft',
        status: 'active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: ['phase3', 'shaft'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    projectId = (await createRes.json()).id;
  });

  after(() => {
    server.close();
  });

  it('rejects client-supplied verificationStatus=verified without a server sourceId', async () => {
    const res = await fetch(`${BASE_URL}/api/resources/materials`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Client Claimed Steel',
        category: 'Carbon Steel',
        yieldStrength: 350,
        tensileStrength: 500,
        elasticModulus: 205,
        density: 7850,
        verificationStatus: 'verified',
      }),
    });
    assert.strictEqual(res.status, 201);
    const created = await res.json();
    customMatId = created.id ?? created.material?.id;
    assert.strictEqual(created.verificationStatus ?? created.material?.verificationStatus, 'unverified');
  });

  it('persists shaft_static_design run, preserves snapshot across material edit, and tracks staleness accurately', async () => {
    // 1. Run analysis with verified catalog material aisi-4140
    const runRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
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
    assert.strictEqual(runRes.status, 201);
    const run = await runRes.json();
    assert.strictEqual(run.isStale, false);
    assert.strictEqual(run.resultsSnapshot.status, 'UNVERIFIED');
    const originalYield = run.materialSnapshot.yieldStrength;
    const originalFoS = run.resultsSnapshot.safetyFactor.actualSafetyFactor;

    // 2. Non-engineering metadata update (name/description) must NOT mark analysis stale
    const metaRes = await fetch(`${BASE_URL}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Renamed Shaft Project', description: 'Updated description only' }),
    });
    assert.strictEqual(metaRes.status, 200);

    const afterMeta = await (
      await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${run.id}`, {
        headers: authHeaders(authToken),
      })
    ).json();
    assert.strictEqual(afterMeta.isStale, false);

    // 3. Mutate catalog material yield strength -> run becomes stale with MATERIAL_PROPERTIES_CHANGED, snapshot untouched
    getDb()
      .prepare('UPDATE materials_catalog SET yield_strength = 999 WHERE id = ?;')
      .run('aisi-4140');

    const afterMatChange = await (
      await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${run.id}`, {
        headers: authHeaders(authToken),
      })
    ).json();
    assert.strictEqual(afterMatChange.isStale, true);
    assert.ok(afterMatChange.staleReasons.includes('MATERIAL_PROPERTIES_CHANGED'));
    assert.strictEqual(afterMatChange.materialSnapshot.yieldStrength, originalYield);
    assert.strictEqual(afterMatChange.resultsSnapshot.safetyFactor.actualSafetyFactor, originalFoS);

    // Restore aisi-4140 yield strength for clean subsequent checks
    getDb()
      .prepare('UPDATE materials_catalog SET yield_strength = ? WHERE id = ?;')
      .run(originalYield, 'aisi-4140');

    // 4. Update engineering parameters -> run becomes stale with PROJECT_INPUTS_UPDATED
    const paramRes = await fetch(`${BASE_URL}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ parameters: { torque: 750 } }),
    });
    assert.strictEqual(paramRes.status, 200);

    const afterParamChange = await (
      await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${run.id}`, {
        headers: authHeaders(authToken),
      })
    ).json();
    assert.strictEqual(afterParamChange.isStale, true);
    assert.ok(afterParamChange.staleReasons.includes('PROJECT_INPUTS_UPDATED'));

    // 5. Generate PDF + JSON report from the persisted run and verify both downloads match stored values
    const reportRes = await fetch(`${BASE_URL}/api/projects/${projectId}/reports`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: run.id }),
    });
    assert.strictEqual(reportRes.status, 201);
    const reportBody = await reportRes.json();
    assert.strictEqual(reportBody.analysisRunId, run.id);
    assert.ok(reportBody.fileId);
    assert.ok(reportBody.jsonFileId);

    const pdfDownload = await fetch(`${BASE_URL}${reportBody.downloadUrl}`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(pdfDownload.status, 200);
    assert.strictEqual(pdfDownload.headers.get('content-type'), 'application/pdf');
    const pdfBuf = Buffer.from(await pdfDownload.arrayBuffer());
    assert.ok(pdfBuf.subarray(0, 5).toString('ascii') === '%PDF-');

    const jsonDownload = await fetch(`${BASE_URL}${reportBody.jsonDownloadUrl}`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(jsonDownload.status, 200);
    assert.ok(jsonDownload.headers.get('content-type')?.includes('application/json'));
    const jsonReport = await jsonDownload.json();
    assert.strictEqual(jsonReport.shaftStaticPayload.calculationId, run.resultsSnapshot.calculationId);
    assert.strictEqual(jsonReport.shaftStaticPayload.status, 'UNVERIFIED');
    assert.strictEqual(
      jsonReport.shaftStaticPayload.results.vonMisesStressMPa,
      run.resultsSnapshot.stresses.vonMisesStressMPa
    );
  });

  it('marks unverified material analysis as UNVERIFIED and report never upgrades it to Passed', async () => {
    const runRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters: {
          mode: 'size_and_verify',
          torque: { value: 500, unit: 'N·m' },
          bendingMoment: { value: 300, unit: 'N·m' },
          diameter: { value: 50, unit: 'mm' },
          requiredSafetyFactor: 2.0,
          materialId: customMatId,
        },
      }),
    });
    assert.strictEqual(runRes.status, 201);
    const run = await runRes.json();
    assert.strictEqual(run.resultsSnapshot.status, 'UNVERIFIED');

    const rptRes = await fetch(`${BASE_URL}/api/projects/${projectId}/reports`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: run.id }),
    });
    assert.strictEqual(rptRes.status, 201);
    const rpt = await rptRes.json();
    assert.notStrictEqual(rpt.reportData.verification.overallStatus, 'Passed');
    assert.strictEqual(rpt.reportData.conclusion.isApprovedForManufacture, false);
  });
});
