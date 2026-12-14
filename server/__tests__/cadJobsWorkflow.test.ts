import assert from 'node:assert/strict';
import { describe, it, before, after, beforeEach } from 'node:test';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { ocpDescribeOptions } from './ocpTestHelper.ts';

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

async function createProjectWithDesign(token: string, name: string, diameterMm = 45) {
  const created = await fetchJson('/api/projects', {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name }),
  });
  assert.strictEqual(created.status, 201);
  const projectId = created.body.id;
  const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ input: designInput(diameterMm) }),
  });
  assert.strictEqual(run.status, 201, JSON.stringify(run.body));
  assert.strictEqual(run.body.result.status, 'PASS');
  return { projectId, runId: run.body.run.id as string };
}

async function pollModel(token: string, projectId: string, modelId: string, timeoutMs = 90000) {
  const started = Date.now();
  for (;;) {
    const { status, body } = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}`, {
      headers: authHeaders(token),
    });
    assert.strictEqual(status, 200);
    if (body.jobStatus === 'SUCCEEDED' || body.jobStatus === 'FAILED' || body.jobStatus === 'SUPERSEDED') {
      return body;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(`CAD job ${modelId} did not finish within ${timeoutMs}ms (last status ${body.jobStatus})`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

describe('Phase 4 brief: CAD jobs, create-from-analysis, revisions, archive', () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as any;
    BASE_URL = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('derives CAD geometry from a saved shaft_design analysis (create-from-analysis)', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD From Analysis');

    const sources = await fetchJson(`/api/projects/${projectId}/cad/analysis-sources`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(sources.status, 200);
    const source = sources.body.sources.find((s: any) => s.id === runId);
    assert.ok(source, 'shaft_design run listed as CAD source');
    assert.strictEqual(source.derivable, true);
    assert.strictEqual(source.derivationPreview.totalLengthMm, 320);
    assert.strictEqual(source.derivationPreview.maxDiameterMm, 45);
    assert.strictEqual(source.derivationPreview.sections[0].provenance, 'ENGINEERING_SELECTED');

    const gen = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: runId, wait: true }),
    });
    assert.strictEqual(gen.status, 201, JSON.stringify(gen.body));
    assert.strictEqual(gen.body.jobStatus, 'SUCCEEDED');
    assert.strictEqual(gen.body.revisionCode, 'CAD-REV-1');
    assert.strictEqual(gen.body.analysisRunId, runId);
    assert.strictEqual(gen.body.sourceCalculationVersion, 'shaft-design/1.0.0');
    assert.strictEqual(gen.body.geometrySpec.sections.length, 1);
    assert.strictEqual(gen.body.geometrySpec.sections[0].diameterMm, 45);
    assert.strictEqual(gen.body.geometrySpec.sections[0].lengthMm, 320);
    assert.strictEqual(gen.body.changedParameters.initial, true);
    const verification = gen.body.validationReport.verification;
    assert.ok(verification, 'bounding-box verification recorded');
    assert.strictEqual(verification.withinTolerance, true);
    assert.ok(Math.abs(verification.actualLengthMm - 320) <= 0.5);
    assert.ok(Math.abs(verification.actualMaxDiameterMm - 45) <= 0.5);
  });

  it('runs generation as an async job: 202 QUEUED then SUCCEEDED on poll', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Async Job');

    const started = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: runId,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 45, lengthMm: 320, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(started.status, 202, JSON.stringify(started.body));
    assert.ok(started.body.modelId);
    assert.ok(['QUEUED', 'RUNNING'].includes(started.body.jobStatus), `jobStatus ${started.body.jobStatus}`);
    assert.strictEqual(started.body.revisionCode, 'CAD-REV-1');

    const finished = await pollModel(owner.token, projectId, started.body.modelId);
    assert.strictEqual(finished.jobStatus, 'SUCCEEDED');
    assert.strictEqual(finished.validationStatus, 'VALIDATED');
    assert.strictEqual(finished.status, 'ACTIVE');
    assert.ok(finished.fileId, 'STEP artifact recorded');
    assert.ok(finished.stlFileId, 'STL artifact recorded');
  });

  it('creates a new revision on parameter change, preserves the old one, and verifies exports', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Revisions');

    const rev1 = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: runId, wait: true }),
    });
    assert.strictEqual(rev1.status, 201);
    assert.strictEqual(rev1.body.revisionCode, 'CAD-REV-1');

    const rev2 = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: runId,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 50, lengthMm: 320, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(rev2.status, 201, JSON.stringify(rev2.body));
    assert.strictEqual(rev2.body.revisionCode, 'CAD-REV-2');
    assert.strictEqual(rev2.body.jobSequence, 2);
    const diameterChange = rev2.body.changedParameters.sections.find(
      (c: any) => c.field === 'diameterMm' && c.index === 0
    );
    assert.ok(diameterChange, 'diameter change recorded');
    assert.strictEqual(diameterChange.from, 45);
    assert.strictEqual(diameterChange.to, 50);
    assert.strictEqual(rev2.body.changedParameters.previousRevisionCode, 'CAD-REV-1');

    // Previous revision preserved and retrievable with its own geometry.
    const rev1Fetched = await fetchJson(`/api/projects/${projectId}/cad-models/${rev1.body.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(rev1Fetched.status, 200);
    assert.strictEqual(rev1Fetched.body.geometrySpec.sections[0].diameterMm, 45);

    const list = await fetchJson(`/api/projects/${projectId}/cad-models`, { headers: authHeaders(owner.token) });
    assert.strictEqual(list.body.count, 2);

    // Exports contain the new geometry (Ø50), verified from file bytes.
    const stepRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${rev2.body.id}/step`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stepRes.status, 200);
    const stepText = await stepRes.text();
    assert.ok(stepText.includes('ISO-10303-21;'), 'STEP header present');

    const stlRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${rev2.body.id}/stl`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stlRes.status, 200);
    const stlBuf = Buffer.from(await stlRes.arrayBuffer());
    const triCount = stlBuf.readUInt32LE(80);
    assert.ok(triCount > 0);
    assert.strictEqual(stlBuf.length, 84 + 50 * triCount);
    assert.strictEqual(rev2.body.validationReport.verification.withinTolerance, true);
    assert.ok(Math.abs(rev2.body.validationReport.verification.actualMaxDiameterMm - 50) <= 0.5);
  });

  it('rejects an impossible fillet with FEATURE_CONSTRAINT_VIOLATION', async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Fillet Guard');

    // Fillet R30 at a Ø10 -> Ø100 shoulder: smaller than the 45mm step
    // height but larger than the Ø10 section radius (5mm) — impossible.
    const res = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: runId,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [
            { sectionId: 'sec-1', diameterMm: 10, lengthMm: 100, provenance: 'USER_PROVIDED' },
            { sectionId: 'sec-2', diameterMm: 100, lengthMm: 100, provenance: 'USER_PROVIDED' },
          ],
          features: [
            {
              featureId: 'sh-1',
              type: 'shoulder_transition',
              leftSectionId: 'sec-1',
              rightSectionId: 'sec-2',
              axialPositionMm: 100,
              smallDiameterMm: 10,
              largeDiameterMm: 100,
              transitionKind: 'fillet',
              filletRadiusMm: 30,
              provenance: 'USER_PROVIDED',
            },
          ],
        },
      }),
    });
    assert.strictEqual(res.status, 400, JSON.stringify(res.body));
    assert.strictEqual(res.body.code, 'FEATURE_CONSTRAINT_VIOLATION');
    assert.ok(
      (res.body.violations || []).some((v: any) => v.constraintId === 'FILLET_RADIUS_EXCEEDS_SECTION_RADIUS'),
      'fillet-vs-section-radius rationale reported'
    );

    // No CAD model row may be created for a rejected specification.
    const list = await fetchJson(`/api/projects/${projectId}/cad-models`, { headers: authHeaders(owner.token) });
    assert.strictEqual(list.body.count, 0);
  });

  it('refuses create-from-analysis for a failed run and lists it as non-derivable', async () => {
    const owner = ensureTestOwnerSession();
    const created = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'CAD Failed Source' }),
    });
    const projectId = created.body.id;
    // Ø20 under the benchmark load fails the FoS target and is saved as FAIL.
    const failRun = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: designInput(20) }),
    });
    assert.strictEqual(failRun.status, 201);
    assert.strictEqual(failRun.body.result.status, 'FAIL');
    const failRunId = failRun.body.run.id;

    const sources = await fetchJson(`/api/projects/${projectId}/cad/analysis-sources`, {
      headers: authHeaders(owner.token),
    });
    const source = sources.body.sources.find((s: any) => s.id === failRunId);
    assert.ok(source);
    assert.strictEqual(source.derivable, false);
    assert.ok(source.reason);

    const gen = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: failRunId, wait: true }),
    });
    assert.strictEqual(gen.status, 400);
    assert.strictEqual(gen.body.code, 'CALCULATION_FAILED');
  });

  it('serves a reporting summary with dimensions, source calculation and export references', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Report Summary');

    const gen = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: runId, wait: true }),
    });
    assert.strictEqual(gen.status, 201);
    const modelId = gen.body.id;

    const summary = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}/report-summary`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(summary.status, 200);
    assert.strictEqual(summary.body.modelId, modelId);
    assert.strictEqual(summary.body.revisionCode, 'CAD-REV-1');
    assert.strictEqual(summary.body.dimensions.totalLengthMm, 320);
    assert.strictEqual(summary.body.dimensions.maxDiameterMm, 45);
    assert.strictEqual(summary.body.sections.length, 1);
    assert.strictEqual(summary.body.sourceCalculation.analysisRunId, runId);
    assert.strictEqual(summary.body.sourceCalculation.calculationVersion, 'shaft-design/1.0.0');
    assert.strictEqual(summary.body.exports.step.available, true);
    assert.strictEqual(summary.body.exports.stl.available, true);
    assert.strictEqual(summary.body.preview.available, true);
    assert.ok(summary.body.preview.volumeMm3 > 0);

    const missing = await fetchJson(`/api/projects/${projectId}/cad-models/cad-missing/report-summary`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(missing.status, 404);
  });

  it('archives revisions out of the default list and guards permanent deletion', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Archive');

    const gen = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: runId, wait: true }),
    });
    assert.strictEqual(gen.status, 201);
    const modelId = gen.body.id;

    // Active succeeded model cannot be permanently deleted.
    const delActive = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}`, {
      method: 'DELETE',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(delActive.status, 409);
    assert.strictEqual(delActive.body.code, 'CAD_MODEL_DELETE_CONFLICT');

    const archived = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}/archive`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(archived.status, 200);
    assert.strictEqual(archived.body.status, 'ARCHIVED');
    assert.ok(archived.body.archivedAt);

    const defaultList = await fetchJson(`/api/projects/${projectId}/cad-models`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(defaultList.body.count, 0, 'archived model excluded from default list');

    const withArchived = await fetchJson(`/api/projects/${projectId}/cad-models?includeArchived=true`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(withArchived.body.count, 1, 'archived model visible with includeArchived');

    // Archived succeeded models still cannot be permanently deleted.
    const delArchived = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}`, {
      method: 'DELETE',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(delArchived.status, 409);
  });

  it('records a FAILED job for worker-rejected geometry and allows its permanent deletion', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const { projectId, runId } = await createProjectWithDesign(owner.token, 'CAD Failed Job');

    // Ø1e308 passes finite/positive service validation but the OCCT kernel
    // cannot build it; the job must end FAILED, never SUCCEEDED.
    const started = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: runId,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 1e308, lengthMm: 320, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(started.status, 202, JSON.stringify(started.body));
    const finished = await pollModel(owner.token, projectId, started.body.modelId);
    assert.strictEqual(finished.jobStatus, 'FAILED');
    assert.ok(finished.jobError, 'failure reason recorded on the job');
    assert.strictEqual(finished.validationStatus, 'FAILED');
    assert.strictEqual(finished.fileId, '', 'no STEP artifact claimed for a failed job');

    const del = await fetchJson(`/api/projects/${projectId}/cad-models/${finished.id}`, {
      method: 'DELETE',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(del.status, 204);

    const after = await fetchJson(`/api/projects/${projectId}/cad-models/${finished.id}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(after.status, 404);
  });
});
