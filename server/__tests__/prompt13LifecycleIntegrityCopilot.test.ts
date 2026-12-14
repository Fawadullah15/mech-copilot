import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import app from '../app.ts';
import { env } from '../config/env.ts';
import { db, resetDatabase, runInTransaction } from '../db/client.js';
import { runMigrations } from '../db/migrations.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { createProject, getProjectById } from '../services/projectService.js';
import { backupService } from '../services/backupService.js';
import { projectContextService } from '../services/projectContextService.js';
import { executeGuardedTool } from '../services/toolExecutionService.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 13: Project Lifecycle, Database Integrity & Copilot Foundation', () => {
  let server: Server;
  const PORT = 3029;
  const BASE_URL = `http://localhost:${PORT}`;
  let ownerToken = '';
  let ownerUserId = '';
  let viewerToken = '';
  let otherWsToken = '';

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
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;
    ownerUserId = owner.user.id;

    registerUser({
      name: 'Viewer Tester',
      email: 'viewer-p13@mech-copilot.local',
      password: 'ViewerPassword!123',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    viewerToken = loginWithPassword('viewer-p13@mech-copilot.local', 'ViewerPassword!123').token;

    registerUser({
      name: 'Isolated Partner',
      email: 'partner-p13@mech-copilot.local',
      password: 'PartnerPassword!123',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    otherWsToken = loginWithPassword('partner-p13@mech-copilot.local', 'PartnerPassword!123').token;
  });

  // =========================================================================
  // 1. Project Lifecycle Operations (Create, Retrieve, Rename, Update,
  //    Duplicate, Archive, Restore, Delete, Components, Revisions, History)
  // =========================================================================
  it('supports full REST project lifecycle, multiple components, immutable revisions, analysis persistence & history', async () => {
    const nowIso = new Date().toISOString();
    const projId = 'proj-p13-lifecycle';

    // Create with idempotency key
    const createPayload = {
      id: projId,
      name: 'Conveyor Drive Gearbox',
      description: 'Primary reduction stage engineering',
      type: 'Gearbox Design',
      status: 'Active',
      progress: 15,
      lastModified: nowIso,
      created: nowIso,
      parameters: { materialId: 'aisi-4140', diameter: 48, length: 340, torque: 650, force: 3200, rpm: 1200, safetyFactor: 2.2 },
      tags: ['gearbox', 'industrial'],
    };

    const r1 = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json', 'x-idempotency-key': 'idem-create-gbx-1' }),
      body: JSON.stringify(createPayload),
    });
    assert.strictEqual(r1.status, 201);
    const created = await r1.json();
    assert.strictEqual(created.id, projId);
    assert.strictEqual(created.optimisticVersion, 1);

    // Duplicate idempotency request must NOT create a second distinct project
    const rDupReq = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json', 'x-idempotency-key': 'idem-create-gbx-1' }),
      body: JSON.stringify({ ...createPayload, id: 'proj-p13-duplicate-id' }),
    });
    assert.strictEqual(rDupReq.status, 201);
    const deduped = await rDupReq.json();
    assert.strictEqual(deduped.id, projId);

    // Mark opened
    const openRes = await fetch(`${BASE_URL}/api/projects/${projId}/open`, {
      method: 'POST',
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(openRes.status, 200);

    // Rename & update description with valid expectedVersion
    const patchRes = await fetch(`${BASE_URL}/api/projects/${projId}`, {
      method: 'PATCH',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Conveyor Drive Gearbox Rev2',
        description: 'Updated reduction stage purpose',
        expectedVersion: 1,
      }),
    });
    assert.strictEqual(patchRes.status, 200);
    const updated = await patchRes.json();
    assert.strictEqual(updated.name, 'Conveyor Drive Gearbox Rev2');
    assert.strictEqual(updated.optimisticVersion, 2);

    // Stale expectedVersion triggers 409 Conflict
    const conflictRes = await fetch(`${BASE_URL}/api/projects/${projId}`, {
      method: 'PATCH',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Stale Overwrite', expectedVersion: 1 }),
    });
    assert.strictEqual(conflictRes.status, 409);

    // Add a custom component & create multiple immutable component revisions
    const compRes = await fetch(`${BASE_URL}/api/projects/${projId}/components`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        componentName: 'Input Helical Pinion',
        componentType: 'gear',
        materialId: 'aisi-4140',
        dimensions: { pitchDiameterMm: 95, faceWidthMm: 42 },
      }),
    });
    assert.strictEqual(compRes.status, 201);
    const comp = await compRes.json();
    assert.strictEqual(comp.activeRevision, 'Rev A');

    const revBRes = await fetch(`${BASE_URL}/api/projects/${projId}/components/${comp.id}/revisions`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        revisionStatus: 'RELEASED',
        parameters: { pitchDiameterMm: 102, faceWidthMm: 45 },
        notes: 'Increased pitch diameter for tooth bending margin',
      }),
    });
    assert.strictEqual(revBRes.status, 201);
    const revB = await revBRes.json();
    assert.strictEqual(revB.revisionCode, 'Rev B');

    // Upload a fixture CAD file linked cleanly to component + revision
    const stepPayload = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('P13 Test'),'2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n`;
    const uploadRes = await fetch(`${BASE_URL}/api/projects/${projId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(ownerToken, {
        'Content-Type': 'application/octet-stream',
        'x-file-name': 'pinion_fixture.step',
        'x-component-id': comp.id,
        'x-component-revision': 'Rev B',
      }),
      body: Buffer.from(stepPayload, 'utf8'),
    });
    assert.strictEqual(uploadRes.status, 201);
    const uploaded = await uploadRes.json();
    assert.strictEqual(uploaded.file.componentId, comp.id);
    assert.strictEqual(uploaded.file.componentRevision, 'Rev B');

    // Execute two immutable historical analyses (older run preserved, never overwritten)
    const an1Res = await fetch(`${BASE_URL}/api/projects/${projId}/analyses`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ componentId: comp.id, componentRevision: 'Rev B', analysisType: 'shaft_structural' }),
    });
    assert.strictEqual(an1Res.status, 201);
    const an1 = await an1Res.json();
    assert.strictEqual(an1.componentId, comp.id);
    assert.strictEqual(an1.componentRevision, 'Rev B');

    const an2Res = await fetch(`${BASE_URL}/api/projects/${projId}/analyses`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        componentId: comp.id,
        componentRevision: 'Rev B',
        parameters: { diameter: 55 },
      }),
    });
    assert.strictEqual(an2Res.status, 201);
    const anListRes = await fetch(`${BASE_URL}/api/projects/${projId}/analyses`, {
      headers: authHeaders(ownerToken),
    });
    const anList = await anListRes.json();
    assert.strictEqual(anList.count, 2);

    // Retrieve unified complete project history
    const histRes = await fetch(`${BASE_URL}/api/projects/${projId}/history`, {
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(histRes.status, 200);
    const hist = await histRes.json();
    assert.ok(hist.summaryCounts.components >= 2);
    assert.strictEqual(hist.summaryCounts.analysisRuns, 2);
    assert.strictEqual(hist.summaryCounts.files, 1);

    // Duplicate project safely
    const dupRes = await fetch(`${BASE_URL}/api/projects/${projId}/duplicate`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Conveyor Drive Gearbox Clone' }),
    });
    assert.strictEqual(dupRes.status, 201);
    const cloned = await dupRes.json();
    assert.strictEqual(cloned.name, 'Conveyor Drive Gearbox Clone');
    assert.ok(cloned.componentCount >= 2);

    // Archive and Unarchive project
    const archRes = await fetch(`${BASE_URL}/api/projects/${projId}/archive`, {
      method: 'POST',
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(archRes.status, 200);
    assert.strictEqual((await archRes.json()).status, 'Archived');

    const unarchRes = await fetch(`${BASE_URL}/api/projects/${projId}/unarchive`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ status: 'Active' }),
    });
    assert.strictEqual(unarchRes.status, 200);
    assert.strictEqual((await unarchRes.json()).status, 'Active');

    // Authorized soft delete + restore + permanent delete
    const delRes = await fetch(`${BASE_URL}/api/projects/${projId}`, {
      method: 'DELETE',
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(delRes.status, 200);

    const restRes = await fetch(`${BASE_URL}/api/projects/${projId}/restore`, {
      method: 'POST',
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(restRes.status, 200);

    const permRes = await fetch(`${BASE_URL}/api/projects/${projId}/permanent`, {
      method: 'DELETE',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ confirmPermanentDelete: true }),
    });
    assert.strictEqual(permRes.status, 200);
    assert.strictEqual(getProjectById(projId, true), null);
  });

  // =========================================================================
  // 2. Database Integrity, Foreign Keys, Workspace Isolation, Rollback & Backup
  // =========================================================================
  it('enforces FK constraints, transaction rollback, simulation/workflow workspace isolation, and verified backup/audit', async () => {
    const ownerProj = createProject({
      name: 'Owner Isolated Assembly',
      ownerId: ownerUserId,
    });

    // Reject invalid component FK inside files/analyses
    assert.throws(() => {
      db.prepare(`INSERT INTO component_revisions (id, project_id, component_id, revision_code, created_at) VALUES ('bad-rev', ?, 'nonexistent-comp', 'Rev Z', ?);`).run(
        ownerProj.id,
        new Date().toISOString()
      );
    });

    // Transaction rollback leaves zero partial records
    assert.throws(() => {
      runInTransaction(() => {
        db.prepare(`INSERT INTO project_components (id, project_id, component_type, component_name, created_at, updated_at) VALUES ('tx-rollback-comp', ?, 'shaft', 'Rollback Shaft', datetime('now'), datetime('now'));`).run(ownerProj.id);
        throw new Error('Forced mid-transaction abort');
      });
    });
    const rolledBack = db.prepare('SELECT id FROM project_components WHERE id = ?;').get('tx-rollback-comp');
    assert.strictEqual(rolledBack, undefined);

    // Cross-workspace isolation on projects, components, history, simulations, and agent workflows
    const crossCompRes = await fetch(`${BASE_URL}/api/projects/${ownerProj.id}/components`, {
      headers: authHeaders(otherWsToken),
    });
    assert.strictEqual(crossCompRes.status, 403);

    const crossSimRes = await fetch(`${BASE_URL}/api/simulations/configurations/project/${ownerProj.id}`, {
      headers: authHeaders(otherWsToken),
    });
    assert.strictEqual(crossSimRes.status, 403);

    const crossWfRes = await fetch(`${BASE_URL}/api/agent/workflows/project/${ownerProj.id}`, {
      headers: authHeaders(otherWsToken),
    });
    assert.strictEqual(crossWfRes.status, 403);

    // Admin/Owner verified SQLite backup + full integrity audit
    const tmpBak = path.join(os.tmpdir(), `p13-bak-${Date.now()}.db`);
    try {
      const bak = backupService.createVerifiedBackup({
        backupType: 'manual',
        createdBy: ownerUserId,
        targetPath: tmpBak,
      });
      assert.strictEqual(bak.verificationStatus, 'verified');
      assert.ok(fs.existsSync(tmpBak));

      const validation = backupService.validateBackupFile(tmpBak, bak.checksum);
      assert.strictEqual(validation.valid, true);
      assert.strictEqual(validation.integrityCheck, 'ok');
      assert.deepStrictEqual(validation.foreignKeyViolations, []);

      const audit = backupService.runFullIntegrityAudit(ownerUserId);
      assert.strictEqual(audit.status, 'passed');
      assert.strictEqual(audit.foreignKeyOk, true);
    } finally {
      if (fs.existsSync(tmpBak)) fs.unlinkSync(tmpBak);
    }

    // Migration compatibility idempotency
    const secondMig = runMigrations(db);
    assert.strictEqual(secondMig.appliedCount, 0);
    assert.ok(secondMig.currentVersion >= 18);
  });

  // =========================================================================
  // 3. Copilot Project Lifecycle Operations & Persistent AI Context
  // =========================================================================
  it('creates, retrieves, updates, duplicates, archives, restores via Copilot & resumes persistent project context', async () => {
    const prevLlmProvider = env.LLM_PROVIDER;
    env.LLM_PROVIDER = 'offline';
    try {
    // A. User asks Copilot to create "Industrial Gearbox Design" without an active project
    const chatCreateRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Create a new project named Industrial Gearbox Design.' }],
        userMessage: {
          id: 'u-msg-p13-1',
          role: 'user',
          content: 'Create a new project named Industrial Gearbox Design.',
          timestamp: new Date().toISOString(),
        },
      }),
    });
    assert.strictEqual(chatCreateRes.status, 200);
    const chatCreated = await chatCreateRes.json();
    assert.strictEqual(chatCreated.operationState, 'Completed');
    assert.ok(chatCreated.toolsUsed.includes('list_projects'));
    assert.ok(chatCreated.toolsUsed.includes('create_project'));
    assert.ok(chatCreated.toolsUsed.includes('get_project'));
    assert.strictEqual(chatCreated.action?.type, 'project_created');

    const createdProjId = chatCreated.action.project.id;
    const convId = `thread-${createdProjId}-default`;
    assert.ok(getProjectById(createdProjId));

    // B. Asking to create the exact same project again opens the existing record without duplicating
    const chatRepeatRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'Create a new project named Industrial Gearbox Design.' }],
      }),
    });
    const chatRepeat = await chatRepeatRes.json();
    assert.strictEqual(chatRepeat.action?.type, 'project_opened');
    assert.strictEqual(chatRepeat.action?.projectId, createdProjId);

    // C. Resume the project conversation -> verify Copilot retrieves persisted project + component + analyses
    const chatResumeRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId: createdProjId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Retrieve and analyze the project' }],
        userMessage: {
          id: 'u-msg-p13-2',
          role: 'user',
          content: 'Retrieve and analyze the project',
          timestamp: new Date().toISOString(),
        },
      }),
    });
    assert.strictEqual(chatResumeRes.status, 200);
    const resumed = await chatResumeRes.json();
    assert.ok(resumed.toolsUsed.includes('get_project'));
    assert.ok(resumed.toolsUsed.includes('retrieve_project_history'));
    assert.ok(resumed.toolsUsed.includes('list_project_files'));
    // Phase 5 honesty: this project was created from a bare name with no
    // engineering parameters, so retrieval succeeds but analysis must be
    // blocked with the missing inputs named — never run on seeded defaults.
    assert.ok(!resumed.toolsUsed.includes('run_complete_shaft_analysis'), 'no analysis on invented parameters');
    assert.strictEqual(resumed.operationState, 'Waiting for Information');
    assert.ok(resumed.message.content.includes('Industrial Gearbox Design'));
    assert.ok(resumed.message.content.includes('diameter'), 'missing inputs are named');

    // D. Controlled project context distinguishes provenance and binds conversation -> active component
    const ctx = projectContextService.buildControlledProjectContext({
      projectId: createdProjId,
      conversationId: convId,
      userId: ownerUserId,
    });
    assert.strictEqual(ctx.authorized, true);
    assert.strictEqual(ctx.project?.id, createdProjId);
    assert.ok(ctx.activeComponent !== null);
    const formattedPrompt = projectContextService.formatContextForPrompt(ctx);
    assert.ok(formattedPrompt.includes('[DATABASE_RECORD]'));
    assert.ok(formattedPrompt.includes('[UNVERIFIED_ASSUMPTION]'));

    // E. Viewer and cross-workspace unauthorized requests blocked cleanly
    const viewerAttempt = executeGuardedTool(
      'archive_project',
      { projectId: createdProjId },
      { provider: 'offline', projectId: createdProjId, userId: 'viewer-p13', userRole: 'viewer' }
    );
    assert.strictEqual(viewerAttempt.blocked, true);

    const crossChatRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(otherWsToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId: createdProjId,
        messages: [{ role: 'user', content: 'List project components' }],
      }),
    });
    assert.strictEqual(crossChatRes.status, 403);

    // F. Missing project failure reported explicitly
    const missingTool = executeGuardedTool(
      'retrieve_project_history',
      { projectId: 'proj-does-not-exist' },
      { provider: 'offline', userId: ownerUserId, userRole: 'owner' }
    );
    assert.strictEqual(missingTool.executed, false);
    assert.ok(missingTool.parsedResult?.error);
    } finally {
      env.LLM_PROVIDER = prevLlmProvider;
    }
  });
});
