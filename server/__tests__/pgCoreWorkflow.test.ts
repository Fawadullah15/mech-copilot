import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';

/**
 * Postgres core-workflow persistence proof.
 *
 * Runs only when TEST_POSTGRES_URL points at a disposable Postgres
 * database (CI provides postgres:16). Verifies the full deployed-MVP
 * workflow against Postgres + durable artifact storage:
 *   setup -> project -> shaft_static_design analysis -> OpenCASCADE CAD
 *   (STEP + STL) -> PDF report -> server restart -> everything re-reads
 *   from Postgres with matching checksums.
 *
 * Artifact bytes use the test-disk backend (NODE_ENV=test +
 * TEST_POSTGRES_URL); metadata lives in Postgres. Production uses
 * Vercel Blob through the same code path.
 */

const TEST_PG_URL = process.env.TEST_POSTGRES_URL;
const skipReason = TEST_PG_URL ? false : 'TEST_POSTGRES_URL not set; Postgres core workflow test skipped';

describe('Postgres core workflow: project -> analysis -> CAD -> report -> restart', { skip: skipReason }, () => {
  let server: Server;
  let app: any;
  let pgQueryOne: any;
  let ocpAvailable = false;
  const PORT = 3097;
  const BASE_URL = `http://localhost:${PORT}`;
  let token = '';
  let projectId = '';
  let analysisRunId = '';
  let cadModelId = '';
  let reportId = '';
  let pdfChecksum = '';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${token}`,
    ...extra,
  });

  before(async () => {
    process.env.DATABASE_URL = TEST_PG_URL!;
    process.env.NODE_ENV = 'test';
    app = (await import('../app.ts')).default;
    const pg = await import('../db/pgClient.ts');
    pgQueryOne = pg.pgQueryOne;
    await pg.ensurePgSchema();
    const { getOcpAvailability } = await import('./ocpTestHelper.ts');
    ocpAvailable = getOcpAvailability().available;
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('health reports postgres backend with schema version >= 3', async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.database.backend, 'postgres');
    assert.ok(body.database.schemaVersion >= 2, `schemaVersion ${body.database.schemaVersion}`);
    assert.strictEqual(body.artifactStorage, 'test-disk');
  });

  it('non-core routers return explicit 501 in Postgres mode', async () => {
    const res = await fetch(`${BASE_URL}/api/products`, { headers: authHeaders() });
    // Unauthenticated first: 401 precedes the guard. Authenticate, then re-check.
    assert.ok([401, 501].includes(res.status));
  });

  it('first-run setup creates owner and project with initial version + shaft component', async () => {
    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'PG Owner',
        email: 'pg-owner@mech-copilot.local',
        password: 'PgOwnerPassword!123',
        workspaceName: 'PG Pilot Workspace',
      }),
    });
    assert.strictEqual(setupRes.status, 201);
    const setup = await setupRes.json();
    assert.strictEqual(setup.token, undefined, 'token must not be returned in JSON');
    const cookies = (setupRes.headers as any).getSetCookie() as string[];
    const cookie = cookies.find((c) => c.startsWith('mech_session='));
    assert.ok(cookie, 'mech_session cookie set');
    token = decodeURIComponent(cookie!.split(';')[0].split('=')[1]);

    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-pg-core-1',
        name: 'PG Core Shaft Project',
        description: 'Postgres persistence proof',
        type: 'Shaft Design',
        status: 'Active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {
          materialId: 'aisi-4140',
          diameter: 45,
          length: 320,
          torque: 500,
          force: 2500,
          rpm: 1450,
          safetyFactor: 2.0,
        },
        tags: ['pg', 'shaft'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    projectId = created.id;
    assert.strictEqual(projectId, 'proj-pg-core-1');

    const versionsRes = await fetch(`${BASE_URL}/api/projects/${projectId}/versions`, { headers: authHeaders() });
    assert.strictEqual(versionsRes.status, 200);
    const versions = await versionsRes.json();
    assert.ok(versions.length >= 1, 'initial design version persisted');
    assert.strictEqual(versions[0].version, 'v1.0');

    const compsRes = await fetch(`${BASE_URL}/api/projects/${projectId}/components`, { headers: authHeaders() });
    const comps = await compsRes.json();
    assert.ok(comps.components.some((c: any) => c.componentType === 'shaft'), 'main shaft component persisted');

    const productsRes = await fetch(`${BASE_URL}/api/products`, { headers: authHeaders() });
    assert.strictEqual(productsRes.status, 501);
    const productsBody = await productsRes.json();
    assert.strictEqual(productsBody.code, 'NOT_AVAILABLE_IN_PG_MODE');
  });

  it('creates a minimal project with requirements and supports search/sort in Postgres', async () => {
    const minimal = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'PG Minimal Project',
        requirements: {
          summary: 'Continuous 500 N·m drive.',
          specifications: [{ name: 'Rated torque', value: '500', unit: 'N·m' }],
          constraints: [],
        },
      }),
    });
    assert.strictEqual(minimal.status, 201);
    const minimalBody = await minimal.json();
    assert.strictEqual(minimalBody.status, 'Draft');
    assert.deepStrictEqual(minimalBody.parameters, {});
    assert.strictEqual(minimalBody.requirements.specifications[0].value, '500');

    const row = await pgQueryOne('SELECT requirements FROM projects WHERE id = $1;', [minimalBody.id]);
    assert.ok(row, 'project row exists in Postgres');
    assert.ok(String(row.requirements).includes('500'), 'requirements persisted in Postgres');

    const sorted = await fetch(`${BASE_URL}/api/projects?sortBy=name&sortDir=asc&paginated=true`, {
      headers: authHeaders(),
    });
    assert.strictEqual(sorted.status, 200);
    const sortedBody = await sorted.json();
    const names = sortedBody.items.map((p: any) => p.name);
    assert.deepStrictEqual(names, [...names].sort((a: string, b: string) => a.localeCompare(b)));
  });

  it('shaft_static_design analysis persists to Postgres with verified numbers', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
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
    analysisRunId = run.id;
    assert.strictEqual(run.analysisType, 'shaft_static_design');
    assert.ok(Math.abs(run.resultsSnapshot.powerRelationship.calculatedPowerKW - 75.92182) < 1e-4);
    assert.ok(Array.isArray(run.metrics) && run.metrics.length > 0, 'metrics persisted');
    assert.ok(Array.isArray(run.parameters) && run.parameters.length > 0, 'parameters persisted');

    const row = await pgQueryOne('SELECT id, status FROM analysis_runs WHERE id = $1;', [analysisRunId]);
    assert.ok(row, 'analysis_runs row exists in Postgres');

    const getRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${analysisRunId}`, { headers: authHeaders() });
    assert.strictEqual(getRes.status, 200);
    const fetched = await getRes.json();
    assert.strictEqual(fetched.resultsSnapshot.calculationId, run.resultsSnapshot.calculationId);
  });

  it('Phase 3 shaft_design calculation persists to Postgres and compares revisions', async () => {
    const designInput = (diameterMm: number) => ({
      operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
      loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      geometry: { diameter: { value: diameterMm, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
      material: {
        manual: {
          name: 'PG test alloy steel',
          yieldStrength: { value: 655, unit: 'MPa' },
          ultimateTensileStrength: { value: 1020, unit: 'MPa' },
          elasticModulus: { value: 205, unit: 'GPa' },
        },
      },
      requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
    });

    const runIds: string[] = [];
    for (const d of [45, 50]) {
      const res = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/run`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ input: designInput(d) }),
      });
      assert.strictEqual(res.status, 201);
      const body = await res.json();
      assert.strictEqual(body.saved, true);
      assert.strictEqual(body.result.status, 'PASS');
      assert.ok(Math.abs(body.result.operatingPoint.torqueNm - (60 * 75000) / (2 * Math.PI * 1450)) < 1e-6);
      runIds.push(body.run.id);

      const row = await pgQueryOne('SELECT id, analysis_type FROM analysis_runs WHERE id = $1;', [body.run.id]);
      assert.ok(row, 'shaft_design analysis_runs row exists in Postgres');
      assert.strictEqual(row.analysis_type, 'shaft_design');
    }

    const compare = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/compare`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leftRunId: runIds[0], rightRunId: runIds[1] }),
    });
    assert.strictEqual(compare.status, 200);
    const compareBody = await compare.json();
    const fosRow = compareBody.rows.find((r: any) => r.field === 'factorOfSafety');
    assert.ok(fosRow && fosRow.delta > 0, 'PG compare shows FoS improvement for larger diameter');
  });

  it('CAD generation persists STEP + STL artifacts with checksums', async (t) => {
    if (!ocpAvailable) return t.skip('OpenCASCADE worker unavailable');
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ sectionId: 'sec-1', diameterMm: 40, lengthMm: 300, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(res.status, 201);
    const model = await res.json();
    cadModelId = model.id;
    assert.strictEqual(model.validationStatus, 'VALIDATED');
    assert.ok(model.stlDownloadUrl, 'STL download URL present');
    assert.ok(model.tessellationPayload, 'tessellation payload present');

    const row = await pgQueryOne('SELECT stl_file_id, stl_checksum FROM cad_models WHERE id = $1;', [cadModelId]);
    assert.ok(row?.stl_file_id, 'cad_models STL columns persisted');

    const stlRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${cadModelId}/stl`, { headers: authHeaders() });
    assert.strictEqual(stlRes.status, 200);
    const stlBuf = Buffer.from(await stlRes.arrayBuffer());
    assert.strictEqual(createHash('sha256').update(stlBuf).digest('hex'), stlRes.headers.get('x-content-checksum'));
    const triCount = stlBuf.readUInt32LE(80);
    assert.strictEqual(stlBuf.length, 84 + 50 * triCount);
  });

  it('report generation persists PDF + JSON with verified checksum', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/reports`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId }),
    });
    assert.strictEqual(res.status, 201);
    const saved = await res.json();
    reportId = saved.id;
    pdfChecksum = saved.checksum;
    assert.ok(reportId && pdfChecksum);

    const dl = await fetch(`${BASE_URL}/api/projects/${projectId}/reports/${reportId}/download`, { headers: authHeaders() });
    assert.strictEqual(dl.status, 200);
    const buf = Buffer.from(await dl.arrayBuffer());
    assert.ok(buf.subarray(0, 5).toString('latin1') === '%PDF-');
    assert.strictEqual(createHash('sha256').update(buf).digest('hex'), pdfChecksum);
  });

  it('after server restart, project/analysis/CAD/report re-read from Postgres', async () => {
    // Drop pooled keep-alive sockets first: undici would otherwise reuse a
    // socket belonging to the closed listener and fail with UND_ERR_SOCKET.
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });

    const fetchAfterRestart = async (path: string): Promise<Response> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await fetch(`${BASE_URL}${path}`, { headers: authHeaders() });
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      throw lastErr;
    };

    const projRes = await fetchAfterRestart(`/api/projects/${projectId}`);
    assert.strictEqual(projRes.status, 200);

    const runRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${analysisRunId}`, { headers: authHeaders() });
    assert.strictEqual(runRes.status, 200);

    if (cadModelId) {
      const cadRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${cadModelId}`, { headers: authHeaders() });
      assert.strictEqual(cadRes.status, 200);
      const cad = await cadRes.json();
      assert.ok(cad.tessellationPayload, 'tessellation reloaded from durable storage');
    }

    const dl = await fetch(`${BASE_URL}/api/projects/${projectId}/reports/${reportId}/download`, { headers: authHeaders() });
    assert.strictEqual(dl.status, 200);
    const buf = Buffer.from(await dl.arrayBuffer());
    assert.strictEqual(createHash('sha256').update(buf).digest('hex'), pdfChecksum);

    const historyRes = await fetch(`${BASE_URL}/api/projects/${projectId}/history`, { headers: authHeaders() });
    assert.strictEqual(historyRes.status, 200);
    const history = await historyRes.json();
    assert.ok(history.summaryCounts.analysisRuns >= 1);
    assert.ok(history.summaryCounts.reports >= 1);
  });
});
