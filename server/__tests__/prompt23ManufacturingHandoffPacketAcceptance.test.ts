import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.js';
import { getDb } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.js';
import { registerUser, loginWithPassword } from '../services/authService.js';

const jsonHeaders = (token: string) => authHeaders(token, { 'Content-Type': 'application/json' });

describe('Prompt 23: Persistent Manufacturing Handoff Packet & End-to-End Traceability', () => {
  let server: Server;
  let baseUrl: string;
  let ownerToken: string;
  let ownerUserId: string;
  let ownerWorkspaceId: string;
  let viewerToken: string;
  let otherWsToken: string;
  let projectId: string;
  let otherProjectId: string;
  let cadFileId: string;
  let packetId: string;

  before(async () => {
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;
    ownerUserId = owner.user.id;
    ownerWorkspaceId = owner.user.workspaceIds[0];

    const viewerEmail = `p23-viewer-${Date.now()}@test.local`;
    registerUser({
      name: 'P23 Viewer',
      email: viewerEmail,
      password: 'StrongTestPassword!123',
      role: 'viewer',
      workspaceId: ownerWorkspaceId,
    });
    viewerToken = loginWithPassword(viewerEmail, 'StrongTestPassword!123').token;

    const otherEmail = `p23-other-${Date.now()}@test.local`;
    registerUser({
      name: 'P23 Other Admin',
      email: otherEmail,
      password: 'StrongTestPassword!123',
      role: 'administrator',
      createOwnWorkspace: true,
    });
    otherWsToken = loginWithPassword(otherEmail, 'StrongTestPassword!123').token;

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1. Creates project, detects missing inputs/blockers on initial handoff packet, and blocks approval until resolved', async () => {
    const nowIso = new Date().toISOString();
    const pRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({
        id: `proj-p23-${Date.now()}`,
        name: 'Prompt 23 Gearbox Shaft Project',
        description: 'Prompt 23 handoff packet traceability shaft',
        type: 'Power Transmission Shaft',
        status: 'Active',
        progress: 25,
        lastModified: nowIso,
        created: nowIso,
        tags: ['prompt23'],
        parameters: { materialId: 'aisi-4140', diameter: 40, length: 240, torque: 450, force: 2000, rpm: 1450 },
      }),
    });
    assert.equal(pRes.status, 201);
    const projBody = await pRes.json();
    projectId = projBody.id;

    // Create a second project in other workspace for cross-project isolation tests
    const opRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: jsonHeaders(otherWsToken),
      body: JSON.stringify({
        id: `proj-p23-other-${Date.now()}`,
        name: 'Isolated Workspace Project',
        description: 'Other workspace project',
        type: 'Power Transmission Shaft',
        status: 'Active',
        progress: 10,
        lastModified: nowIso,
        created: nowIso,
        tags: ['isolated'],
        parameters: { materialId: 'aisi-4140', diameter: 30, length: 180, torque: 200, force: 1000, rpm: 1000 },
      }),
    });
    assert.equal(opRes.status, 201);
    otherProjectId = (await opRes.json()).id;

    // Create initial packet before analysis / CAD / process plan -> must be DRAFT with explicit blockers
    const pktRes = await fetch(`${baseUrl}/api/production/handoff-packets`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ projectId }),
    });
    const pktBody = await pktRes.json();
    assert.equal(pktRes.status, 201, `Expected 201, got ${pktRes.status}: ${JSON.stringify(pktBody)}`);
    packetId = pktBody.packet.id;
    assert.equal(pktBody.packet.status, 'DRAFT');
    assert.ok(pktBody.packet.blockers.length >= 2);

    // Attempt to approve while blockers exist -> 400
    const blockApprove = await fetch(`${baseUrl}/api/production/handoff-packets/${packetId}/approve`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ notes: 'Should fail' }),
    });
    assert.equal(blockApprove.status, 400);
  });

  it('2. Rejects invalid resource references, unauthorized viewer mutations, and cross-workspace/cross-project access', async () => {
    // Invalid materialId -> 404
    const badMat = await fetch(`${baseUrl}/api/production/handoff-packets`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ projectId, materialId: 'non-existent-mat-999' }),
    });
    assert.equal(badMat.status, 404);

    // Viewer cannot create packet -> 403
    const viewerCreate = await fetch(`${baseUrl}/api/production/handoff-packets`, {
      method: 'POST',
      headers: jsonHeaders(viewerToken),
      body: JSON.stringify({ projectId }),
    });
    assert.equal(viewerCreate.status, 403);

    // Cross-workspace read -> 403
    const crossRead = await fetch(`${baseUrl}/api/production/handoff-packets/${packetId}`, {
      headers: jsonHeaders(otherWsToken),
    });
    assert.equal(crossRead.status, 403);
  });

  it('3. Links real engineering analysis, CAD file (no raw host paths), machine/process plan, approves packet, and invalidates on revision change', async () => {
    const db = getDb();
    const now = new Date().toISOString();

    // Seed real analysis_runs record for project
    const analysisId = `an-p23-${Date.now()}`;
    db.prepare(
      `INSERT INTO analysis_runs (id, project_id, analysis_type, calculation_engine_version, inputs_snapshot, results_snapshot, status, started_at)
       VALUES (?, ?, 'shaft_analysis', 'quantum-mechai-v1', ?, ?, 'pass', ?)`
    ).run(
      analysisId,
      projectId,
      JSON.stringify({ diameter: 40, torque: 450 }),
      JSON.stringify({ safetyFactor: 2.35, maxVonMisesMpa: 195 }),
      now
    );

    // Upload real STEP CAD file to project
    const stepContent = 'ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((\'P23 Shaft\'),\'2;1\');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
    const upRes = await fetch(`${baseUrl}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/octet-stream', 'x-file-name': 'p23_shaft.step' }),
      body: stepContent,
    });
    assert.equal(upRes.status, 201);
    const upBody = await upRes.json();
    cadFileId = upBody.file.id;

    // Seed a machine and process plan for project
    const machinesRes = await fetch(`${baseUrl}/api/resources/machines`, { headers: authHeaders(ownerToken) });
    const machinesBody = await machinesRes.json();
    const machineId = machinesBody.machines?.[0]?.id;
    assert.ok(machineId);

    const planId = `plan-p23-${Date.now()}`;
    db.prepare(
      `INSERT INTO process_plans (
        id, project_id, file_id, analysis_id, material_id, machine_id,
        target_process, batch_profile, quantity, revision_number, approval_status,
        plan_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'aisi-4140', ?, '2_axis_turning', 'small_batch', 10, 1, 'approved', ?, ?, ?, ?)`
    ).run(
      planId,
      projectId,
      cadFileId,
      analysisId,
      machineId,
      JSON.stringify({ id: planId, status: 'VALIDATED', totalCycleTimeMinutes: 18.5, operations: [], warnings: [], selectedMachineId: machineId }),
      ownerUserId,
      now,
      now
    );

    // Create Revision 2 packet with all linked evidence -> READY_FOR_REVIEW (0 blockers)
    const rev2Res = await fetch(`${baseUrl}/api/production/handoff-packets`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ projectId, cadFileId, processPlanId: planId, machineId }),
    });
    const rev2Body = await rev2Res.json();
    assert.equal(rev2Res.status, 201, `Expected 201, got ${rev2Res.status}: ${JSON.stringify(rev2Body)}`);
    const rev2Packet = rev2Body.packet;
    assert.equal(rev2Packet.packetRevision, 2);
    assert.equal(rev2Packet.status, 'READY_FOR_REVIEW');
    assert.equal(rev2Packet.blockers.length, 0);
    assert.equal(rev2Packet.cadCamEvidence.fileId, cadFileId);
    // Ensure no raw filesystem path leaks in CAD evidence
    assert.equal((rev2Packet.cadCamEvidence as any).storagePath, undefined);

    // Approve Rev 2 packet
    const appRes = await fetch(`${baseUrl}/api/production/handoff-packets/${rev2Packet.id}/approve`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ notes: 'Verified for production release' }),
    });
    assert.equal(appRes.status, 200);
    const appBody = await appRes.json();
    assert.equal(appBody.packet.status, 'APPROVED');

    // Generate final report from persisted packet data
    const repRes = await fetch(`${baseUrl}/api/production/handoff-packets/${rev2Packet.id}/report`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
    });
    assert.equal(repRes.status, 200);
    const repBody = await repRes.json();
    assert.ok(repBody.packet.reportMarkdown.includes('Manufacturing Handoff Packet'));
    assert.ok(repBody.packet.reportMarkdown.includes('p23_shaft.step'));

    // Invalidate on engineering/CAD revision change -> NEEDS_REVIEW (never silently overwritten)
    const invRes = await fetch(`${baseUrl}/api/production/handoff-packets/project/${projectId}/invalidate`, {
      method: 'POST',
      headers: jsonHeaders(ownerToken),
      body: JSON.stringify({ reason: 'Torque requirement updated to 600 Nm' }),
    });
    assert.equal(invRes.status, 200);
    const invBody = await invRes.json();
    assert.equal(invBody.updatedCount, 1);

    const reloadRes = await fetch(`${baseUrl}/api/production/handoff-packets/${rev2Packet.id}`, {
      headers: authHeaders(ownerToken),
    });
    assert.equal(reloadRes.status, 200);
    const reloadBody = await reloadRes.json();
    assert.equal(reloadBody.packet.status, 'NEEDS_REVIEW');
    assert.equal(reloadBody.packet.invalidatedReason, 'Torque requirement updated to 600 Nm');
  });
});
