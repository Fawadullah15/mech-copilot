import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { cadIngestionService } from '../services/cadIngestionService.js';
import { loginWithPassword, registerUser } from '../services/authService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import {
  createBearingHousingObjFixture,
  createCncPocketGcodeFixture,
  createGearboxAssemblyStepFixture,
  createIgesBracketFixture,
  createMachinedPlateDxfFixture,
  createSolidWorksOle2StubFixture,
  createSteppedShaftStepFixture,
  createWatertightFlangeBinaryStlFixture,
} from './fixtures/cadFixtures.ts';

describe('Prompt 4: Industrial CAD/CAM File Ingestion & Processing Pipeline', () => {
  let server: Server;
  const PORT = 3024;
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

  async function setupProjectAndTeam() {
    const owner = ensureTestOwnerSession('cad-owner@daudsons.com', 'OwnerPass!2026', 'Ayesha Owner');
    const engReg = registerUser({
      name: 'Bilal CAD Eng',
      email: 'cad-eng@daudsons.com',
      password: 'EngPass!2026',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engReg.user.email, 'EngPass!2026');

    const viewerReg = registerUser({
      name: 'Zain Viewer',
      email: 'cad-viewer@daudsons.com',
      password: 'ViewerPass!2026',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'ViewerPass!2026');

    const outsiderReg = registerUser({
      name: 'Outsider Eng',
      email: 'outsider-cad@other.com',
      password: 'OtherPass!2026',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    const outsider = loginWithPassword(outsiderReg.user.email, 'OtherPass!2026');

    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-cad-test',
        name: 'CAD Ingestion Test Rig',
        description: 'Prompt 4 validation project',
        type: 'Assembly',
        status: 'Active',
        progress: 20,
        lastModified: '2026-11-29T10:00:00Z',
        created: '2026-11-29T10:00:00Z',
        parameters: { diameter: 40, length: 200, torque: 450, force: 5000, rpm: 1450 },
        tags: ['cad'],
      }),
    });
    assert.strictEqual(projRes.status, 201);
    return { owner, engineer, viewer, outsider, projectId: 'proj-cad-test' };
  }

  async function uploadAndAwait(projectId: string, token: string, filename: string, buffer: Buffer) {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(token, {
        'Content-Type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(filename),
      }),
      body: new Uint8Array(buffer),
    });
    const body = await res.json();
    assert.strictEqual(res.status, 201, `Upload failed for ${filename}: ${JSON.stringify(body)}`);
    await cadIngestionService.waitForJob(body.job.id, 15000);
    return body;
  }

  it('processes STEP, IGES, binary STL, OBJ, DXF, G-code, and native SolidWorks files with accurate geometry & metadata', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();

    // 1. Binary STL Flange (80 x 80 x 20 mm) -> exact analytical reference checks
    const stlUp = await uploadAndAwait(projectId, engineer.token, 'flange_4bolt.stl', createWatertightFlangeBinaryStlFixture());
    const stlDet = await (await fetch(`${BASE_URL}/api/files/${stlUp.file.id}`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(stlDet.result.formatCode, 'STL');
    assert.strictEqual(stlDet.result.measurementBasis, 'mesh_approximation');
    assert.strictEqual(stlDet.result.unitsAssumed, true);
    assert.strictEqual(stlDet.result.geometryMetadata.triangleCount, 12);
    assert.strictEqual(stlDet.result.geometryMetadata.watertight, true);
    assert.strictEqual(stlDet.result.geometryMetadata.connectedComponents, 1);
    assert.strictEqual(stlDet.result.geometryMetadata.volume, 128000);
    assert.strictEqual(stlDet.result.geometryMetadata.surfaceArea, 19200);
    assert.deepStrictEqual(stlDet.result.boundingBox.dimensions, [80, 80, 20]);

    const stlViewer = await (await fetch(`${BASE_URL}/api/files/${stlUp.file.id}/viewer`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(stlViewer.payload.kind, 'mesh');
    assert.strictEqual(stlViewer.payload.positions.length, 12 * 9);

    // 2. Stepped Shaft STEP (200 x 40 x 40 mm)
    const stepUp = await uploadAndAwait(projectId, engineer.token, 'shaft_stepped.step', createSteppedShaftStepFixture());
    const stepDet = await (await fetch(`${BASE_URL}/api/files/${stepUp.file.id}/geometry`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(stepDet.formatCode, 'STEP');
    assert.strictEqual(stepDet.units, 'mm');
    assert.strictEqual(stepDet.geometryMetadata.solidCount, 1);
    assert.strictEqual(stepDet.geometryMetadata.faceCount, 2);
    assert.deepStrictEqual(stepDet.boundingBox.dimensions, [200, 40, 40]);

    // 3. Gearbox Sub-Assembly STEP -> assembly hierarchy preserved
    const asmUp = await uploadAndAwait(projectId, engineer.token, 'gearbox_subassembly.step', createGearboxAssemblyStepFixture());
    const asmDet = await (await fetch(`${BASE_URL}/api/files/${asmUp.file.id}/geometry`, { headers: authHeaders(engineer.token) })).json();
    assert.ok(Array.isArray(asmDet.assemblyHierarchy));
    assert.strictEqual(asmDet.assemblyHierarchy.length, 2);
    assert.strictEqual(asmDet.assemblyHierarchy[0].referenceName, 'Housing_Plate');

    // 4. IGES Bracket
    const igesUp = await uploadAndAwait(projectId, engineer.token, 'bracket_l_profile.igs', createIgesBracketFixture());
    const igesDet = await (await fetch(`${BASE_URL}/api/files/${igesUp.file.id}/geometry`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(igesDet.supportStatus, 'PARTIALLY_SUPPORTED');
    assert.deepStrictEqual(igesDet.boundingBox.dimensions, [100, 60, 40]);

    // 5. Bearing Housing OBJ (multi-group)
    const objUp = await uploadAndAwait(projectId, engineer.token, 'bearing_housing.obj', createBearingHousingObjFixture());
    const objDet = await (await fetch(`${BASE_URL}/api/files/${objUp.file.id}/geometry`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(objDet.extractedMetadata.componentCount, 2);
    assert.strictEqual(objDet.geometryMetadata.watertight, true);
    assert.strictEqual(objDet.geometryMetadata.volume, 60 * 50 * 30);

    // 6. Machined Plate DXF (layers, circles, polylines, text, explicit unsupported 3DFACE tracking)
    const dxfUp = await uploadAndAwait(projectId, engineer.token, 'machined_plate.dxf', createMachinedPlateDxfFixture());
    const dxfViewer = await (await fetch(`${BASE_URL}/api/files/${dxfUp.file.id}/viewer`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(dxfViewer.payload.kind, 'dxf_2d');
    assert.strictEqual(dxfViewer.payload.units, 'mm');
    assert.strictEqual(dxfViewer.payload.layers.length, 2);
    assert.strictEqual(dxfViewer.payload.unsupportedEntityCounts['3DFACE'], 1);
    assert.strictEqual(dxfViewer.payload.extents.width, 120);
    assert.strictEqual(dxfViewer.payload.extents.height, 90);

    // 7. G-Code CNC toolpath
    const ncUp = await uploadAndAwait(projectId, engineer.token, 'pocket_op10.nc', createCncPocketGcodeFixture());
    const ncDet = await (await fetch(`${BASE_URL}/api/files/${ncUp.file.id}/geometry`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(ncDet.measurementBasis, 'toolpath_modal');
    assert.deepStrictEqual(ncDet.extractedMetadata.tools, ['T1']);
    assert.strictEqual(ncDet.geometryMetadata.cuttingDistance, 95);

    // 8. Native SolidWorks OLE2 stub -> REQUIRES_CONVERSION
    const swUp = await uploadAndAwait(projectId, engineer.token, 'sample_part.sldprt', createSolidWorksOle2StubFixture());
    const swStatus = await (await fetch(`${BASE_URL}/api/files/${swUp.file.id}/status`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(swStatus.processingStatus, 'REQUIRES_CONVERSION');
    assert.match(swStatus.conversionGuidance, /STEP/i);

    // List & filter project files + verified original download
    const dxfList = await (await fetch(`${BASE_URL}/api/projects/${projectId}/files?formatCategory=drawing`, { headers: authHeaders(engineer.token) })).json();
    assert.strictEqual(dxfList.count, 1);
    const dlRes = await fetch(`${BASE_URL}/api/files/${stlUp.file.id}/download`, { headers: authHeaders(engineer.token) });
    assert.strictEqual(dlRes.status, 200);
    assert.strictEqual(dlRes.headers.get('x-content-checksum'), stlUp.file.checksum);
  });

  it('rejects invalid, spoofed, corrupted, executable, and unauthorized uploads and detects duplicates', async () => {
    const { engineer, viewer, outsider, projectId } = await setupProjectAndTeam();

    // Unauthenticated rejected 401
    assert.strictEqual((await fetch(`${BASE_URL}/api/projects/${projectId}/files`)).status, 401);

    // Viewer blocked from upload 403
    const viewerUp = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(viewer.token, { 'Content-Type': 'application/octet-stream', 'x-file-name': 'shaft.step' }),
      body: new Uint8Array(createSteppedShaftStepFixture()),
    });
    assert.strictEqual(viewerUp.status, 403);

    // Spoofed STEP without ISO-10303-21 rejected 400
    const badStep = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/octet-stream', 'x-file-name': 'fake.step' }),
      body: Buffer.from('NOT A REAL STEP FILE', 'utf8'),
    });
    assert.strictEqual(badStep.status, 400);

    // Double extension executable rejected 400
    const badExe = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/octet-stream', 'x-file-name': 'malicious.step.exe' }),
      body: Buffer.from('MZ\x90\x00', 'ascii'),
    });
    assert.strictEqual(badExe.status, 400);

    // Corrupted STL byte length rejected 400
    const badStl = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/octet-stream', 'x-file-name': 'corrupt.stl' }),
      body: Buffer.alloc(90),
    });
    assert.strictEqual(badStl.status, 400);

    // Duplicate upload detected by SHA-256 checksum
    const first = await uploadAndAwait(projectId, engineer.token, 'shaft_a.step', createSteppedShaftStepFixture());
    const dup = await uploadAndAwait(projectId, engineer.token, 'shaft_b.step', createSteppedShaftStepFixture());
    assert.strictEqual(dup.duplicateOfFileId, first.file.id);

    // Cross-project outsider gets 403 on file metadata, viewer, and download
    for (const url of [
      `${BASE_URL}/api/files/${first.file.id}`,
      `${BASE_URL}/api/files/${first.file.id}/viewer`,
      `${BASE_URL}/api/files/${first.file.id}/download`,
    ]) {
      const r = await fetch(url, { headers: authHeaders(outsider.token) });
      assert.strictEqual(r.status, 403);
    }

    // Soft-delete removes from active list
    const delRes = await fetch(`${BASE_URL}/api/files/${first.file.id}`, {
      method: 'DELETE',
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(delRes.status, 200);
    assert.strictEqual((await fetch(`${BASE_URL}/api/files/${first.file.id}`, { headers: authHeaders(engineer.token) })).status, 404);
  });

  it('handles processing timeout cleanly and supports retry recovery', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();
    const ing = cadIngestionService.ingestUploadedFile({
      projectId,
      originalFilename: 'timeout_test.step',
      buffer: createSteppedShaftStepFixture(),
      uploadedBy: engineer.user.id,
      processingTimeoutMs: 0, // force immediate timeout on worker race
    });
    const timedOutJob = await cadIngestionService.waitForJob(ing.job.id, 5000);
    assert.strictEqual(timedOutJob.status, 'timed_out');

    // Retry with normal timeout recovers cleanly to completed
    const retryRes = await fetch(`${BASE_URL}/api/files/${ing.file.id}/retry`, {
      method: 'POST',
      headers: authHeaders(engineer.token),
    });
    assert.strictEqual(retryRes.status, 200);
    const retryData = await retryRes.json();
    const doneJob = await cadIngestionService.waitForJob(retryData.job.id, 5000);
    assert.strictEqual(doneJob.status, 'completed');
  });
});
