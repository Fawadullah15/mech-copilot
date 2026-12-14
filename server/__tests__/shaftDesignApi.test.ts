import assert from 'node:assert/strict';
import { describe, it, before, after, beforeEach } from 'node:test';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession, httpAuthSession } from './testAuthHelper.ts';

let server: Server;
let BASE_URL = '';

async function fetchJson(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

const manualMaterial = {
  manual: {
    name: 'Test alloy steel',
    grade: '4140',
    yieldStrength: { value: 655, unit: 'MPa' },
    ultimateTensileStrength: { value: 1020, unit: 'MPa' },
    elasticModulus: { value: 205, unit: 'GPa' },
  },
};

function designInput(diameterMm = 45) {
  return {
    operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
    loading: { bendingMoment: { value: 960, unit: 'Nm' } },
    geometry: { diameter: { value: diameterMm, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
    material: manualMaterial,
    requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
  };
}

async function createProject(token: string, name: string): Promise<string> {
  const { status, body } = await fetchJson('/api/projects', {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name }),
  });
  assert.strictEqual(status, 201);
  return body.id;
}

describe('Phase 3: Shaft design API', () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as any;
    BASE_URL = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('runs the 75 kW benchmark, saves it to the project, and retrieves it after re-fetch', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Shaft Design Benchmark');

    const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput() }),
    });
    assert.strictEqual(run.status, 201);
    assert.strictEqual(run.body.saved, true);
    assert.strictEqual(run.body.result.status, 'PASS');
    assert.ok(Math.abs(run.body.result.operatingPoint.torqueNm - (60 * 75000) / (2 * Math.PI * 1450)) < 1e-6);
    assert.ok(run.body.run?.id, 'saved run id returned');
    assert.strictEqual(run.body.run.analysisType, 'shaft_design');
    assert.strictEqual(run.body.result.material.provenance, 'USER_SUPPLIED');

    const list = await fetchJson(`/api/projects/${projectId}/analyses`, { headers: authHeaders(owner.token) });
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.analyses.some((a: any) => a.id === run.body.run.id && a.analysisType === 'shaft_design'));

    const fetched = await fetchJson(`/api/projects/${projectId}/analyses/${run.body.run.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(fetched.status, 200);
    assert.strictEqual(fetched.body.resultsSnapshot.status, 'PASS');
    assert.strictEqual(
      fetched.body.resultsSnapshot.stresses.equivalentStressMPa,
      run.body.result.stresses.equivalentStressMPa,
      'persisted result matches the returned calculation (refresh persistence)'
    );
  });

  it('preserves history across revisions and compares them', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Revision Compare');

    const first = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput(45) }),
    });
    const second = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput(50) }),
    });
    assert.strictEqual(first.status, 201);
    assert.strictEqual(second.status, 201);
    assert.notStrictEqual(first.body.run.id, second.body.run.id);

    const list = await fetchJson(`/api/projects/${projectId}/analyses`, { headers: authHeaders(owner.token) });
    const shaftRuns = list.body.analyses.filter((a: any) => a.analysisType === 'shaft_design');
    assert.strictEqual(shaftRuns.length, 2, 'both revisions preserved, none overwritten');

    const compare = await fetchJson(`/api/projects/${projectId}/shaft-design/compare`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leftRunId: first.body.run.id, rightRunId: second.body.run.id }),
    });
    assert.strictEqual(compare.status, 200);
    const fosRow = compare.body.rows.find((r: any) => r.field === 'factorOfSafety');
    assert.ok(fosRow && fosRow.delta > 0, 'larger diameter revision has higher FoS');
    assert.ok(String(compare.body.verdict).includes('higher factor of safety'));
  });

  it('INCOMPLETE and INVALID results are returned structured and not saved', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Incomplete Guard');

    const incomplete = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        input: {
          operating: { power: { value: 75, unit: 'kW' } },
          geometry: { diameter: { value: 45, unit: 'mm' } },
          material: manualMaterial,
          requirements: { targetSafetyFactor: 2.0 },
        },
      }),
    });
    assert.strictEqual(incomplete.status, 200);
    assert.strictEqual(incomplete.body.saved, false);
    assert.strictEqual(incomplete.body.result.status, 'INCOMPLETE');
    assert.ok(incomplete.body.result.missingInputs.length > 0);

    const conflict = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        input: {
          ...designInput(),
          operating: {
            power: { value: 10, unit: 'kW' },
            speed: { value: 1450, unit: 'RPM' },
            torque: { value: 500, unit: 'Nm' },
          },
        },
      }),
    });
    assert.strictEqual(conflict.status, 200);
    assert.strictEqual(conflict.body.result.status, 'INVALID');

    const list = await fetchJson(`/api/projects/${projectId}/analyses`, { headers: authHeaders(owner.token) });
    assert.strictEqual(list.body.analyses.filter((a: any) => a.analysisType === 'shaft_design').length, 0);
  });

  it('a FAIL design is saved as a failed record, not hidden', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Fail Record');
    const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput(20) }),
    });
    assert.strictEqual(run.status, 201);
    assert.strictEqual(run.body.result.status, 'FAIL');
    assert.strictEqual(run.body.run.status, 'fail');
    assert.ok(run.body.result.diameters.theoreticalMinimumMm > 20);
  });

  it('enforces project existence and ownership (no project = no saved analysis)', async () => {
    const owner = ensureTestOwnerSession();
    const missing = await fetchJson(`/api/projects/proj-missing/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput() }),
    });
    assert.ok([400, 404].includes(missing.status));

    const projectId = await createProject(owner.token, 'Owned Project');
    const other = await httpAuthSession(
      await fetch(`${BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Other Engineer',
          email: 'other-engineer@mech-copilot.local',
          password: 'OtherEngineerPass123!',
          role: 'engineer',
          createOwnWorkspace: true,
        }),
      })
    );
    const cross = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(other.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput() }),
    });
    assert.ok([403, 404].includes(cross.status), `cross-user run blocked, got ${cross.status}`);

    const unauth = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: designInput() }),
    });
    assert.strictEqual(unauth.status, 401);
  });

  it('saved shaft design run feeds PDF report generation from the stored record', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Report Integration');
    const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput() }),
    });
    assert.strictEqual(run.status, 201);

    const report = await fetchJson(`/api/projects/${projectId}/reports`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: run.body.run.id }),
    });
    assert.strictEqual(report.status, 201);
    assert.ok(report.body.downloadUrl, 'report download URL returned');
    assert.strictEqual(report.body.reportData?.analysisRunId ?? report.body.analysisRunId ?? run.body.run.id, run.body.run.id);

    const pdfRes = await fetch(`${BASE_URL}${report.body.downloadUrl}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(pdfRes.status, 200);
    const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
    assert.strictEqual(pdfBytes.subarray(0, 5).toString('utf8'), '%PDF-', 'real PDF generated from saved calculation');
  });

  it('isolates calculations between projects', async () => {
    const owner = ensureTestOwnerSession();
    const a = await createProject(owner.token, 'Project A');
    const b = await createProject(owner.token, 'Project B');
    const run = await fetchJson(`/api/projects/${a}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput() }),
    });
    assert.strictEqual(run.status, 201);
    const listB = await fetchJson(`/api/projects/${b}/analyses`, { headers: authHeaders(owner.token) });
    assert.strictEqual(listB.body.analyses.filter((x: any) => x.analysisType === 'shaft_design').length, 0);
    const crossFetch = await fetchJson(`/api/projects/${b}/analyses/${run.body.run.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(crossFetch.status, 404);
  });
});
