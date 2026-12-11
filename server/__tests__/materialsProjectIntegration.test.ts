import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-mat-int-'));
process.env.NODE_ENV = 'test';
process.env.TEST_DATABASE_URL = path.join(TMP_DIR, 'materials-integration.db');
process.env.TEST_DATA_DIR = path.join(TMP_DIR, 'data');

const { default: app } = await import('../app.ts');
const { getDb, resetDatabase } = await import('../db/client.ts');
const { ensureTestOwnerSession } = await import('./testAuthHelper.ts');
const { registerUser, loginWithPassword } = await import('../services/authService.js');

let server: any;
let baseUrl = '';
let adminToken = '';
let viewerToken = '';

describe('Prompt 5: Materials Provenance, Project Selection & Snapshot Integration', () => {
  before(async () => {
    resetDatabase();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as any;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const ownerSession = ensureTestOwnerSession();
    adminToken = ownerSession.token;
    registerUser({
      name: 'Materials Viewer',
      email: 'mat-viewer@quantummechai.test',
      password: 'ViewerPassword123!',
      role: 'viewer',
      workspaceId: ownerSession.user.workspaceIds[0],
      createOwnWorkspace: false,
    });
    viewerToken = loginWithPassword('mat-viewer@quantummechai.test', 'ViewerPassword123!').token;
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('prevents marking a material verified without a verified source record, and records revision history', async () => {
    // 1. Attempt to create material claiming verificationStatus: 'verified' with no sourceId
    const createRes = await fetch(`${baseUrl}/api/resources/materials`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'Unverified Test Steel',
        category: 'Alloy Steel',
        yieldStrength: 450,
        tensileStrength: 700,
        elasticModulus: 205,
        density: 7850,
        verificationStatus: 'verified',
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    assert.strictEqual(created.verificationStatus, 'unverified');

    // 2. PATCH attempt to force verified without sourceId must remain unverified
    const patchRes = await fetch(`${baseUrl}/api/resources/materials/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        yieldStrength: 460,
        verificationStatus: 'verified',
      }),
    });
    assert.strictEqual(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.strictEqual(patched.verificationStatus, 'unverified');
    assert.strictEqual(patched.yieldStrength, 460);

    // 3. Revision history endpoint returns created + updated revisions
    const revRes = await fetch(`${baseUrl}/api/resources/materials/${created.id}/revisions`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.strictEqual(revRes.status, 200);
    const revBody = await revRes.json();
    assert.ok(revBody.count >= 2);
  });

  it('persists project material selection with immutable snapshot, RBAC, and cross-project isolation', async () => {
    // Create Project A and Project B
    const nowIso = new Date().toISOString();
    const pARes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        id: 'proj-mat-a',
        name: 'Mat Proj A',
        description: 'Materials integration project A',
        type: 'Shaft',
        status: 'active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: ['materials'],
      }),
    });
    assert.strictEqual(pARes.status, 201);
    const projA = await pARes.json();

    const pBRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        id: 'proj-mat-b',
        name: 'Mat Proj B',
        description: 'Materials integration project B',
        type: 'Shaft',
        status: 'active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: ['materials'],
      }),
    });
    assert.strictEqual(pBRes.status, 201);
    const projB = await pBRes.json();

    // Viewer cannot assign project material
    const viewerRes = await fetch(`${baseUrl}/api/projects/${projA.id}/material`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({ materialId: 'aisi-4140' }),
    });
    assert.strictEqual(viewerRes.status, 403);

    // Non-existent project returns 404
    const missingProjRes = await fetch(`${baseUrl}/api/projects/proj-does-not-exist/material`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ materialId: 'aisi-4140' }),
    });
    assert.strictEqual(missingProjRes.status, 404);

    // Non-existent material returns 404
    const missingMatRes = await fetch(`${baseUrl}/api/projects/${projA.id}/material`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ materialId: 'mat-does-not-exist' }),
    });
    const missingMatBody = await missingMatRes.text();
    assert.strictEqual(missingMatRes.status, 404, `Expected 404, got ${missingMatRes.status}: ${missingMatBody}`);

    // Create custom material, assign to Project A, then mutate catalog material -> Project A snapshot stays immutable
    const customMatRes = await fetch(`${baseUrl}/api/resources/materials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        name: 'Snapshot Test Steel',
        category: 'Alloy Steel',
        yieldStrength: 510,
        tensileStrength: 780,
        elasticModulus: 205,
        density: 7850,
      }),
    });
    const customMat = await customMatRes.json();

    const assignRes = await fetch(`${baseUrl}/api/projects/${projA.id}/material`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ materialId: customMat.id }),
    });
    assert.strictEqual(assignRes.status, 200);
    const assignBody = await assignRes.json();
    assert.strictEqual(assignBody.selection.materialId, customMat.id);
    assert.strictEqual(assignBody.selection.materialSnapshot.yieldStrength, 510);

    // Mutate catalog material to 590 MPa
    await fetch(`${baseUrl}/api/resources/materials/${customMat.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ yieldStrength: 590 }),
    });

    // Project A's historical selection snapshot still records 510 MPa
    const getARes = await fetch(`${baseUrl}/api/projects/${projA.id}/material`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const getABody = await getARes.json();
    assert.strictEqual(getABody.selection.materialSnapshot.yieldStrength, 510);

    // Project B remains isolated (no selection)
    const getBRes = await fetch(`${baseUrl}/api/projects/${projB.id}/material`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const getBBody = await getBRes.json();
    assert.strictEqual(getBBody.selection, null);

    // Audit log recorded project_material_selected
    const auditRow = getDb()
      .prepare(
        "SELECT action_type FROM audit_logs WHERE project_id = ? AND action_type = 'project_material_selected' LIMIT 1;"
      )
      .get(projA.id) as any;
    assert.strictEqual(auditRow?.action_type, 'project_material_selected');
  });
});
