import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { loginWithPassword, registerUser } from '../services/authService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 5: CAD Geometry Intelligence & Manufacturability Inspection Engine', () => {
  let server: Server;
  const PORT = 3025;
  const BASE_URL = `http://localhost:${PORT}`;
  let fixtureDir = '';

  before(async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-ocp-fixtures-'));
    const venvPy = path.resolve(process.cwd(), 'server/workers/.venv/Scripts/python.exe');
    const pyBin = fs.existsSync(venvPy) ? venvPy : 'python';
    const scriptPath = path.resolve(process.cwd(), 'server/__tests__/fixtures/generateOcpFixtures.py');
    execFileSync(pyBin, [scriptPath, fixtureDir], { windowsHide: true, stdio: 'pipe' });

    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(() => {
    server.close();
    if (fixtureDir && fs.existsSync(fixtureDir)) {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    resetDatabase();
  });

  async function setupProjectAndTeam() {
    const owner = ensureTestOwnerSession('dfm-owner@daudsons.com', 'OwnerPass!2026', 'Ayesha Owner');
    const engReg = registerUser({
      name: 'Bilal DFM Eng',
      email: 'dfm-eng@daudsons.com',
      password: 'EngPass!2026',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engReg.user.email, 'EngPass!2026');

    const viewerReg = registerUser({
      name: 'Zain Viewer',
      email: 'dfm-viewer@daudsons.com',
      password: 'ViewerPass!2026',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'ViewerPass!2026');

    const outsiderReg = registerUser({
      name: 'Outsider Eng',
      email: 'outsider-dfm@other.com',
      password: 'OtherPass!2026',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    const outsider = loginWithPassword(outsiderReg.user.email, 'OtherPass!2026');

    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-dfm-test',
        name: 'DFM Geometry Suite',
        description: 'Prompt 5 geometry & DFM validation project',
        type: 'Assembly',
        status: 'Active',
        progress: 25,
        lastModified: '2026-11-29T10:00:00Z',
        created: '2026-11-29T10:00:00Z',
        parameters: { diameter: 40, length: 160, torque: 450, force: 5000, rpm: 1450 },
        tags: ['dfm'],
      }),
    });
    assert.equal(projRes.status, 201);
    return { owner, engineer, viewer, outsider, projectId: 'proj-dfm-test' };
  }

  async function uploadFixture(projectId: string, token: string, filename: string, buffer?: Buffer) {
    const data = buffer ?? fs.readFileSync(path.join(fixtureDir, filename));
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'x-file-name': filename,
      },
      body: new Uint8Array(data),
    });
    assert.equal(res.status, 201, `Upload failed for ${filename}`);
    const json = await res.json();
    await cadIngestionService.waitForJob(json.job.id, 15000);
    return json.file;
  }

  it('extracts exact OpenCASCADE B-rep volume, area, faceTriangleRanges, and turning suitability on cylindrical & stepped shafts', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();
    const cylFile = await uploadFixture(projectId, engineer.token, 'cylindrical_shaft.step');

    const geomRes = await fetch(`${BASE_URL}/api/files/${cylFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(geomRes.status, 201);
    const { analysis } = await geomRes.json();
    assert.equal(analysis.status, 'completed');
    assert.equal(analysis.measurementBasis, 'brep_exact');
    assert.match(analysis.kernelName, /OpenCASCADE/i);
    assert.equal(analysis.isValidBrep, true);
    assert.ok((analysis.summary?.closedShellCount ?? 0) >= 1);
    assert.equal(analysis.summary?.solidCount, 1);

    // Analytical volume of Ø40 x 160 mm cylinder: pi * 20^2 * 160 = 201061.93 mm^3
    const expectedVol = Math.PI * 20 * 20 * 160;
    const expectedArea = 2 * Math.PI * 20 * 20 + 2 * Math.PI * 20 * 160;
    assert.ok(Math.abs(analysis.summary.volumeMm3 - expectedVol) / expectedVol < 0.001, `Volume ${analysis.summary.volumeMm3} vs ${expectedVol}`);
    assert.ok(Math.abs(analysis.summary.surfaceAreaMm2 - expectedArea) / expectedArea < 0.001, `Area ${analysis.summary.surfaceAreaMm2} vs ${expectedArea}`);

    // Viewer payload should include per-face triangle ranges for B-rep highlighting
    const viewerRes = await fetch(`${BASE_URL}/api/files/${cylFile.id}/viewer`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    assert.equal(viewerRes.status, 200);
    const viewerData = await viewerRes.json();
    assert.ok(Array.isArray(viewerData.payload.faceTriangleRanges));
    assert.ok(viewerData.payload.faceTriangleRanges.length >= 3);

    // Stepped shaft 2-axis turning DFM check with real Phase 2 material + lathe
    const steppedFile = await uploadFixture(projectId, engineer.token, 'stepped_shaft.step');
    const steppedGeomRes = await fetch(`${BASE_URL}/api/files/${steppedFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(steppedGeomRes.status, 201);
    const matsRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const matsJson = await matsRes.json();
    const steelMat = (matsJson.materials || []).find((m: any) => /steel|6061|1045|4140/i.test(m.name)) || matsJson.materials[0];

    const machRes = await fetch(`${BASE_URL}/api/resources/machines`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const machJson = await machRes.json();
    const lathe = (machJson.machines || []).find((m: any) => /LATHE|TURNING/i.test(m.machineCategory)) || machJson.machines[0];

    const dfmRes = await fetch(`${BASE_URL}/api/files/${steppedFile.id}/dfm-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        materialId: steelMat?.id || null,
        machineId: lathe?.id || null,
        targetProcess: '2_axis_turning',
      }),
    });
    assert.equal(dfmRes.status, 201);
    const { inspection } = await dfmRes.json();
    assert.equal(inspection.turningSuitability.rotationalSymmetryDetected, true);
    assert.equal(inspection.turningSuitability.status, 'PASS');
    assert.ok((inspection.turningSuitability.coaxialFeatureCount ?? 0) >= 3);
    assert.ok(inspection.findings.some((f: any) => f.category === 'turning' && f.severity === 'PASS'));
  });

  it('recognizes holes, counterbore, pocket, fillet, detects ray-cast thin wall (<1.5mm), and flags turning unsuitability on machined plate', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();
    const plateFile = await uploadFixture(projectId, engineer.token, 'machined_plate.step');

    const geomRes = await fetch(`${BASE_URL}/api/files/${plateFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(geomRes.status, 201);
    const { analysis } = await geomRes.json();
    assert.equal(analysis.measurementBasis, 'brep_exact');

    const featureTypes = new Set((analysis.features || []).map((f: any) => f.featureType));
    assert.ok(featureTypes.has('through_hole') || featureTypes.has('cylindrical_bore'), `Expected hole feature, got ${[...featureTypes]}`);
    assert.ok(featureTypes.has('pocket') || featureTypes.has('slot'), `Expected pocket/slot feature, got ${[...featureTypes]}`);
    assert.ok(featureTypes.has('fillet'), `Expected fillet feature, got ${[...featureTypes]}`);

    // Wall thickness ray-cast should catch the 1.1 mm thin wall
    assert.ok(analysis.wallThickness, 'Expected wallThickness metrics');
    assert.ok(analysis.wallThickness.sampleCount > 0);
    assert.ok(
      analysis.wallThickness.minMm !== null && analysis.wallThickness.minMm < 1.5,
      `Expected min wall thickness < 1.5 mm, got ${analysis.wallThickness.minMm}`
    );

    // Run 2-axis turning check -> should flag FAIL/not suitable
    const turnDfmRes = await fetch(`${BASE_URL}/api/files/${plateFile.id}/dfm-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetProcess: '2_axis_turning' }),
    });
    assert.equal(turnDfmRes.status, 201);
    const { inspection: turnInsp } = await turnDfmRes.json();
    assert.equal(turnInsp.turningSuitability.rotationalSymmetryDetected, false);
    assert.ok(['FAIL', 'WARNING'].includes(turnInsp.turningSuitability.status));
    assert.ok(turnInsp.findings.some((f: any) => (f.severity === 'FAIL' || f.severity === 'WARNING') && f.category === 'turning'));

    // Run 3-axis milling check -> should catch thin-wall warning/fail and support Markdown/JSON export + revision comparison
    const millDfmRes = await fetch(`${BASE_URL}/api/files/${plateFile.id}/dfm-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetProcess: '3_axis_milling' }),
    });
    assert.equal(millDfmRes.status, 201);
    const { inspection: millInsp } = await millDfmRes.json();
    assert.ok(millInsp.findings.some((f: any) => f.category === 'wall_thickness'));

    const compareRes = await fetch(
      `${BASE_URL}/api/files/dfm-inspections/compare?baseId=${encodeURIComponent(turnInsp.id)}&compareId=${encodeURIComponent(millInsp.id)}`,
      { headers: { Authorization: `Bearer ${engineer.token}` } }
    );
    assert.equal(compareRes.status, 200);
    const compareJson = await compareRes.json();
    assert.equal(typeof compareJson.deltas.failCountDelta, 'number');

    const mdExportRes = await fetch(`${BASE_URL}/api/files/dfm-inspections/${millInsp.id}/export?format=md`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    assert.equal(mdExportRes.status, 200);
    const mdText = await mdExportRes.text();
    assert.match(mdText, /# DFM & Manufacturability Inspection Report/);
    assert.match(mdText, /machined_plate\.step/);
  });

  it('handles multi-solid STEP assemblies, IGES B-rep solids, honest STL mesh limits, cancellation, and strict RBAC', async () => {
    const { engineer, viewer, outsider, projectId } = await setupProjectAndTeam();

    // 1. Assembly STEP
    const asmFile = await uploadFixture(projectId, engineer.token, 'assembly_shaft_housing.step');
    const asmGeomRes = await fetch(`${BASE_URL}/api/files/${asmFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(asmGeomRes.status, 201);
    const { analysis: asmGeom } = await asmGeomRes.json();
    assert.equal(asmGeom.summary?.solidCount, 2);

    // 2. IGES solid
    const igesFile = await uploadFixture(projectId, engineer.token, 'bracket.iges');
    const igesGeomRes = await fetch(`${BASE_URL}/api/files/${igesFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(igesGeomRes.status, 201);
    const { analysis: igesGeom } = await igesGeomRes.json();
    assert.equal(igesGeom.measurementBasis, 'brep_exact');

    // 3. STL mesh — must NOT fabricate B-rep wall thickness or features
    const stlFile = await uploadFixture(projectId, engineer.token, 'cylindrical_shaft.stl');
    const stlGeomRes = await fetch(`${BASE_URL}/api/files/${stlFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(stlGeomRes.status, 201);
    const { analysis: stlGeom } = await stlGeomRes.json();
    assert.equal(stlGeom.measurementBasis, 'mesh_approximation');
    assert.equal(stlGeom.wallThickness, null);
    assert.equal(stlGeom.features.length, 0);

    // 4. DFM without material/machine returns INSUFFICIENT_DATA rather than inventing kc11
    const stlDfmRes = await fetch(`${BASE_URL}/api/files/${stlFile.id}/dfm-inspect`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetProcess: 'auto' }),
    });
    assert.equal(stlDfmRes.status, 201);
    const { inspection: stlDfm } = await stlDfmRes.json();
    assert.ok(stlDfm.findings.some((f: any) => f.severity === 'INSUFFICIENT_DATA'));

    // 5. Async start + cancel
    const asyncRes = await fetch(`${BASE_URL}/api/files/${asmFile.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: false }),
    });
    assert.equal(asyncRes.status, 202);
    const { analysis: queuedAnalysis } = await asyncRes.json();
    const cancelRes = await fetch(`${BASE_URL}/api/files/geometry-analysis/${queuedAnalysis.id}/cancel`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
    });
    assert.equal(cancelRes.status, 200);

    // 6. RBAC checks: unauthenticated -> 401, viewer cannot mutate -> 403, outsider cannot read -> 403
    const unauth = await fetch(`${BASE_URL}/api/files/${asmFile.id}/geometry-analysis`);
    assert.equal(unauth.status, 401);

    const viewerMut = await fetch(`${BASE_URL}/api/files/${asmFile.id}/dfm-inspect`, {
      method: 'POST',
      headers: authHeaders(viewer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ targetProcess: 'auto' }),
    });
    assert.equal(viewerMut.status, 403);

    const outsiderRead = await fetch(`${BASE_URL}/api/files/${asmFile.id}/dfm-inspections`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderRead.status, 403);
  });
});
