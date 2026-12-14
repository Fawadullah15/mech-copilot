import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import fs from 'node:fs';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import { fileStorageService } from '../services/fileStorageService.js';
import { createConversation, addMessage, getConversationsByProjectId } from '../services/conversationService.js';
import { resourceService } from '../services/resourceService.js';
import { authHeaders, sessionTokenFromResponse } from './testAuthHelper.ts';

describe('Task 6 & Task 7: Auth Enforcement, RBAC, Ownership & Recoverable Soft Delete', () => {
  let server: Server;
  const PORT = 3016;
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

  it('rejects unauthenticated requests across all protected endpoints with 401 and blocks workspace/role spoofing on registration', async () => {
    const setupStatusRes = await fetch(`${BASE_URL}/api/auth/setup-status`);
    assert.strictEqual(setupStatusRes.status, 200);
    const setupStatus = await setupStatusRes.json();
    assert.strictEqual(setupStatus.setupRequired, true);
    assert.strictEqual(setupStatus.authMode, 'enforced');

    for (const [method, path] of [
      ['GET', '/api/auth/me'],
      ['GET', '/api/projects'],
      ['POST', '/api/projects'],
      ['POST', '/api/chat'],
      ['GET', '/api/products'],
      ['GET', '/api/boms'],
    ] as const) {
      const r = await fetch(`${BASE_URL}${path}`, { method });
      assert.strictEqual(r.status, 401, `${method} ${path} must reject unauthenticated caller with 401`);
    }

    // Cannot self-register before initial admin setup
    const preSetupReg = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Early User',
        email: 'early@example.com',
        password: 'StrongPassword!123',
      }),
    });
    assert.strictEqual(preSetupReg.status, 403);

    // Invalid/expired bearer token always yields 401
    const badTokRes = await fetch(`${BASE_URL}/api/projects`, {
      headers: { Authorization: 'Bearer invalid-forged-token-00000000' },
    });
    assert.strictEqual(badTokRes.status, 401);
  });

  it('supports first-run admin setup, registration isolation, login/logout revocation, cross-user 403, and viewer read-only 403', async () => {
    // 1. First-run setup provisions real Owner and disables one-time setup endpoint afterward
    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Ayesha Admin',
        email: 'ayesha@daudsons.com',
        password: 'OwnerPassword!2026',
        workspaceName: 'Daudsons Plant A',
      }),
    });
    assert.strictEqual(setupRes.status, 201);
    const ownerSession = await setupRes.json();
    assert.strictEqual(ownerSession.token, undefined, 'session token must not be returned in JSON');
    ownerSession.token = sessionTokenFromResponse(setupRes);
    assert.ok(ownerSession.token);
    assert.strictEqual(ownerSession.user.role, 'owner');
    assert.strictEqual(ownerSession.setupRequired, false);

    // Setup cannot be re-executed once completed
    const setupAgain = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Attacker',
        email: 'attacker@example.com',
        password: 'AttackerPassword!1',
      }),
    });
    assert.strictEqual(setupAgain.status, 403);

    // Owner creates Project A
    const nowIso = new Date().toISOString();
    const createProjRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(ownerSession.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-owner-a',
        name: 'Daudsons Conveyor Gearbox Shaft',
        description: 'Primary drive line',
        type: 'Shaft Design',
        status: 'Active',
        progress: 25,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 50, length: 400, torque: 650, force: 3000, rpm: 1450, materialId: 'aisi-4140' },
        tags: ['plant-a'],
      }),
    });
    assert.strictEqual(createProjRes.status, 201);

    // 2. Unauthenticated registration CANNOT hijack ws-default or claim owner/administrator role
    const hijackRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Outsider',
        email: 'outsider@example.com',
        password: 'OutsiderPassword!123',
        workspaceId: 'ws-default',
      }),
    });
    assert.strictEqual(hijackRes.status, 403);

    const roleSpoofRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Role Spoofer',
        email: 'spoofer@example.com',
        password: 'SpoofPassword!123',
        role: 'administrator',
      }),
    });
    assert.strictEqual(roleSpoofRes.status, 403);

    // 3. Valid public signup creates User B in an isolated personal workspace -> 403 on User A's project
    const regBRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bilal Engineer',
        email: 'bilal@otherfirm.com',
        password: 'BilalPassword!123',
      }),
    });
    assert.strictEqual(regBRes.status, 201);
    const userBSession = await regBRes.json();
    userBSession.token = sessionTokenFromResponse(regBRes);
    assert.strictEqual(userBSession.user.role, 'engineer');
    assert.ok(!userBSession.user.workspaceIds.includes('ws-default'));

    // Cross-user GET projects excludes Owner's project
    const listB = await (await fetch(`${BASE_URL}/api/projects`, { headers: authHeaders(userBSession.token) })).json();
    assert.strictEqual(listB.some((p: any) => p.id === 'proj-owner-a'), false);

    // Cross-user direct access / mutation / chat targeting proj-owner-a MUST return 403
    const crossGet = await fetch(`${BASE_URL}/api/projects/proj-owner-a`, { headers: authHeaders(userBSession.token) });
    assert.strictEqual(crossGet.status, 403);

    const crossPatch = await fetch(`${BASE_URL}/api/projects/proj-owner-a`, {
      method: 'PATCH',
      headers: authHeaders(userBSession.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ parameters: { diameter: 90 } }),
    });
    assert.strictEqual(crossPatch.status, 403);

    const crossChat = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(userBSession.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId: 'proj-owner-a',
        messages: [{ role: 'user', content: 'Analyze this shaft' }],
      }),
    });
    assert.strictEqual(crossChat.status, 403);

    // 4. Owner invites a read-only Viewer into ws-default -> GET allowed, all mutations rejected 403
    const inviteViewerRes = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: authHeaders(ownerSession.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Zara QA Viewer',
        email: 'zara@daudsons.com',
        password: 'ViewerPassword!123',
        role: 'viewer',
        workspaceId: 'ws-default',
      }),
    });
    assert.strictEqual(inviteViewerRes.status, 201);

    const viewerLoginRes = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'zara@daudsons.com', password: 'ViewerPassword!123' }),
    });
    const viewerLogin = await viewerLoginRes.json();
    viewerLogin.token = sessionTokenFromResponse(viewerLoginRes);

    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/projects/proj-owner-a`, { headers: authHeaders(viewerLogin.token) })).status,
      200
    );
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/projects/proj-owner-a`, {
          method: 'PATCH',
          headers: authHeaders(viewerLogin.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ parameters: { diameter: 60 } }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/projects/proj-owner-a`, {
          method: 'DELETE',
          headers: authHeaders(viewerLogin.token),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/products`, {
          method: 'POST',
          headers: authHeaders(viewerLogin.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ item_code: 'VIEWER-FAIL', name: 'Blocked', item_type: 'COMPONENT', base_unit: 'EA' }),
        })
      ).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/boms`, {
          method: 'POST',
          headers: authHeaders(viewerLogin.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ parent_product_id: 'x', bom_code: 'BOM-FAIL' }),
        })
      ).status,
      403
    );

    // 5. Logout revokes token cleanly
    const logoutRes = await fetch(`${BASE_URL}/api/auth/logout`, {
      method: 'POST',
      headers: authHeaders(viewerLogin.token),
    });
    assert.strictEqual(logoutRes.status, 200);
    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/projects/proj-owner-a`, { headers: authHeaders(viewerLogin.token) })).status,
      401
    );
  });

  it('Task 7: performs recoverable soft delete preserving files, versions, and conversations, then restores cleanly and guards permanent deletion', async () => {
    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Factory Owner',
        email: 'owner@plant.com',
        password: 'PlantOwner!2026',
      }),
    });
    const owner = await setupRes.json();
    owner.token = sessionTokenFromResponse(setupRes);

    // Invite a non-admin engineer into ws-default
    await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Workshop Engineer',
        email: 'eng@plant.com',
        password: 'EngPassword!2026',
        role: 'engineer',
        workspaceId: 'ws-default',
      }),
    });
    const engLogin = await (
      await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'eng@plant.com', password: 'EngPassword!2026' }),
      })
    ).json();

    const nowIso = new Date().toISOString();
    const createProjRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-softdel-test',
        name: 'Recoverable Gearbox Assembly',
        description: 'Must survive soft delete and restore cleanly',
        type: 'Shaft Design',
        status: 'Active',
        progress: 55,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 48, length: 340, torque: 520, force: 2600, rpm: 1450, materialId: 'aisi-4140' },
        tags: ['recovery'],
      }),
    });
    assert.strictEqual(createProjRes.status, 201);

    // Attach a stored file, a version snapshot, and a conversation message
    const storedFile = fileStorageService.storeProjectFile({
      projectId: 'proj-softdel-test',
      category: 'attachments',
      originalFilename: 'spec-note.txt',
      buffer: Buffer.from('Material AISI 4140 certified spec note', 'utf8'),
      mimeTypeOverride: 'text/plain',
      uploadedBy: owner.user.id,
    });
    assert.ok(fs.existsSync(storedFile.storagePath));

    const verRes = await fetch(`${BASE_URL}/api/projects/proj-softdel-test/versions`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        label: 'Pre-Delete Snapshot',
        parameters: { diameter: 48, length: 340, torque: 520, force: 2600, rpm: 1450, materialId: 'aisi-4140' },
      }),
    });
    assert.strictEqual(verRes.status, 201);

    createConversation('conv-soft-1', 'proj-softdel-test', 'Design Review', nowIso, owner.user.id);
    addMessage('conv-soft-1', { id: 'msg-soft-1', role: 'user', content: 'Check keyway', timestamp: nowIso });

    const baselineMaterialsCount = resourceService.getAllMaterials().length;

    // 1. DELETE /api/projects/:id soft-deletes project
    const delRes = await fetch(`${BASE_URL}/api/projects/proj-softdel-test`, {
      method: 'DELETE',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(delRes.status, 200);
    const delBody = await delRes.json();
    assert.strictEqual(delBody.softDeleted, true);
    assert.ok(delBody.project.deletedAt);

    // Hidden from active list and GET /:id, visible in GET /deleted
    const activeList = await (await fetch(`${BASE_URL}/api/projects`, { headers: authHeaders(owner.token) })).json();
    assert.strictEqual(activeList.some((p: any) => p.id === 'proj-softdel-test'), false);
    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/projects/proj-softdel-test`, { headers: authHeaders(owner.token) })).status,
      404
    );

    const deletedList = await (await fetch(`${BASE_URL}/api/projects/deleted`, { headers: authHeaders(owner.token) })).json();
    assert.strictEqual(deletedList.some((p: any) => p.id === 'proj-softdel-test'), true);

    // Underlying file, versions, and conversation remain intact while soft-deleted
    assert.ok(fs.existsSync(storedFile.storagePath));
    assert.strictEqual(getConversationsByProjectId('proj-softdel-test').length, 1);

    // 2. Restore recovers project and verifies stored files
    const restoreRes = await fetch(`${BASE_URL}/api/projects/proj-softdel-test/restore`, {
      method: 'POST',
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(restoreRes.status, 200);
    const restoreBody = await restoreRes.json();
    assert.strictEqual(restoreBody.project.id, 'proj-softdel-test');
    assert.ok(restoreBody.verifiedFilesCount >= 1);
    assert.strictEqual(restoreBody.brokenFiles.length, 0);

    // Re-DELETE for permanent delete guard tests
    await fetch(`${BASE_URL}/api/projects/proj-softdel-test`, {
      method: 'DELETE',
      headers: authHeaders(owner.token),
    });

    // Non-admin engineer cannot inspect permanent-impact or permanently delete
    assert.strictEqual(
      (await fetch(`${BASE_URL}/api/projects/proj-softdel-test/permanent-impact`, { headers: authHeaders(engLogin.token) })).status,
      403
    );
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/projects/proj-softdel-test/permanent`, {
          method: 'DELETE',
          headers: authHeaders(engLogin.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ confirmPermanentDelete: true }),
        })
      ).status,
      403
    );

    // Owner sees accurate impact counts
    const impactRes = await fetch(`${BASE_URL}/api/projects/proj-softdel-test/permanent-impact`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(impactRes.status, 200);
    const impact = await impactRes.json();
    assert.ok(impact.counts.versions >= 2);
    assert.ok(impact.counts.files >= 1);
    assert.strictEqual(impact.counts.conversations, 1);
    assert.strictEqual(impact.sharedResourcesAffected, false);

    // Missing confirmation rejected with 400
    assert.strictEqual(
      (
        await fetch(`${BASE_URL}/api/projects/proj-softdel-test/permanent`, {
          method: 'DELETE',
          headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({}),
        })
      ).status,
      400
    );

    // Explicit confirmed permanent delete cleans project + storage while preserving shared material catalog
    const permRes = await fetch(`${BASE_URL}/api/projects/proj-softdel-test/permanent`, {
      method: 'DELETE',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ confirmPermanentDelete: true }),
    });
    assert.strictEqual(permRes.status, 200);
    assert.strictEqual(fs.existsSync(storedFile.storagePath), false);
    assert.strictEqual((db.prepare('SELECT id FROM projects WHERE id = ?;').get('proj-softdel-test') as any) ?? null, null);
    assert.strictEqual(resourceService.getAllMaterials().length, baselineMaterialsCount);
  });
});
