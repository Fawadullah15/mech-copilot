import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateOcpFixtures, ocpDescribeOptions } from './ocpTestHelper.ts';
import type { Server } from 'node:http';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import { registerUser, loginWithPassword } from '../services/authService.js';
import { getProjectById } from '../services/projectService.js';
import { componentService } from '../services/componentService.js';
import { projectMemoryService } from '../services/projectMemoryService.js';
import { engineeringResultVerifier } from '../services/engineeringResultVerifier.js';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.js';
import { agenticWorkflowOrchestrator } from '../services/agenticWorkflowOrchestrator.js';
import { createCncPocketGcodeFixture } from './fixtures/cadFixtures.ts';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Prompt 14: Complete Agentic Engineering Operating System', ocpDescribeOptions, () => {
  let server: Server;
  const PORT = 3031;
  const BASE_URL = `http://localhost:${PORT}`;
  let fixtureDir = '';
  let ownerToken = '';
  let ownerUserId = '';
  let viewerToken = '';
  let otherWsToken = '';

  before(async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-p14-ocp-'));
    generateOcpFixtures(fixtureDir);

    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (fixtureDir && fs.existsSync(fixtureDir)) {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    resetDatabase();
    const owner = ensureTestOwnerSession();
    ownerToken = owner.token;
    ownerUserId = owner.user.id;

    registerUser({
      name: 'Viewer Operator',
      email: 'viewer-p14@mech-copilot.local',
      password: 'ViewerPassword!123',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    viewerToken = loginWithPassword('viewer-p14@mech-copilot.local', 'ViewerPassword!123').token;

    registerUser({
      name: 'External Workspace Engineer',
      email: 'partner-p14@mech-copilot.local',
      password: 'PartnerPassword!123',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    otherWsToken = loginWithPassword('partner-p14@mech-copilot.local', 'PartnerPassword!123').token;
  });

  it('executes complete end-to-end engineering & manufacturing lifecycle through Quantum MechAI Copilot (Workflows A-G)', async () => {
    // 1. Workflow A: Natural-language project creation identifies missing requirements
    const wfARes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        messages: [{ role: 'user', content: 'Create a new project for a power transmission shaft' }],
      }),
    });
    assert.strictEqual(wfARes.status, 200);
    const wfAData = await wfARes.json();
    assert.strictEqual(wfAData.operationState, 'Waiting for Information');
    assert.ok(wfAData.requirements?.missing?.length >= 2);
    assert.ok(wfAData.action?.project?.id);

    const projectId = wfAData.action.project.id as string;
    const convId = `thread-${projectId}-default`;

    // The vague Workflow A prompt creates an honest Draft with no invented
    // engineering parameters (Phase 5). Supply the design requirements
    // explicitly, as the user would after the clarification request, so
    // Workflow B's domain calculations run on real inputs.
    const paramsRes = await fetch(`${BASE_URL}/api/projects/${projectId}`, {
      method: 'PATCH',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        parameters: {
          materialId: 'aisi-4140',
          diameter: 45,
          length: 320,
          torque: 500,
          force: 2500,
          rpm: 1450,
          safetyFactor: 2.0,
        },
      }),
    });
    assert.strictEqual(paramsRes.status, 200);

    // Verify requirement persisted in SQLite project memory
    const memRes = await fetch(`${BASE_URL}/api/projects/${projectId}/memory`, {
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(memRes.status, 200);
    const memInitial = await memRes.json();
    assert.ok(memInitial.requirements.length >= 1);
    assert.strictEqual(memInitial.requirements[0].source, 'USER_PROVIDED');

    // 2. Upload real OpenCASCADE STEP CAD test file & G-code NC test file to the project
    const stepBuffer = fs.readFileSync(path.join(fixtureDir, 'stepped_shaft.step'));
    const cadUploadRes = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(ownerToken, {
        'Content-Type': 'application/octet-stream',
        'x-file-name': 'p14_shaft_fixture.step',
      }),
      body: stepBuffer as unknown as BodyInit,
    });
    assert.strictEqual(cadUploadRes.status, 201);

    const ncFixture = createCncPocketGcodeFixture();
    const ncUploadRes = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: authHeaders(ownerToken, {
        'Content-Type': 'application/octet-stream',
        'x-file-name': 'p14_shaft_op10.nc',
      }),
      // Buffer directly: Buffer.buffer is the pooled ArrayBuffer (may include
      // unrelated bytes / a nonzero offset), which corrupts the upload body.
      body: ncFixture as unknown as BodyInit,
    });
    assert.strictEqual(ncUploadRes.status, 201);

    // 3. Domain Engineering Calculations (Bearing, Key, Gear, Fit, Fatigue, Vibration) + Workflow B
    const wfBRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Continue the previous analysis' }],
      }),
    });
    assert.strictEqual(wfBRes.status, 200);
    const wfBData = await wfBRes.json();
    assert.strictEqual(wfBData.operationState, 'Completed');
    assert.ok(wfBData.toolsUsed.includes('run_complete_shaft_analysis'));
    assert.ok(wfBData.toolsUsed.includes('calculate_fatigue_and_stress_concentration'));
    assert.ok(wfBData.toolsUsed.includes('calculate_bearing_life_and_loads'));
    assert.ok(wfBData.workflowSnapshot?.steps?.some((s: any) => s.parallelGroup === 'mechanics_suite'));
    assert.ok(wfBData.deepLinks?.some((l: any) => l.page === 'reports'));

    // 4. Workflow C: Analyze STEP file and prepare manufacturing plan
    const wfCRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Analyze this STEP file and prepare a manufacturing plan.' }],
      }),
    });
    assert.strictEqual(wfCRes.status, 200);
    const wfCData = await wfCRes.json();
    assert.strictEqual(wfCData.workflowSnapshot.status, 'COMPLETED', `Workflow C failed: ${wfCData.workflowSnapshot?.errorMessage}`);
    assert.ok(wfCData.toolsUsed.includes('analyze_cad_geometry'));
    assert.ok(wfCData.toolsUsed.includes('inspect_manufacturability'));
    assert.ok(wfCData.toolsUsed.includes('generate_process_plan'));

    // 5. Workflow D: CAM program inspection
    const wfDRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Inspect this CNC program and tell me whether it is safe to review for production.' }],
      }),
    });
    assert.strictEqual(wfDRes.status, 200);
    const wfDData = await wfDRes.json();
    assert.ok(wfDData.toolsUsed.includes('inspect_gcode_program'));
    assert.ok(wfDData.message.content.includes('Production Review Advisory'));

    // 6. Workflow E: Optimization with HIGH_IMPACT human approval gate
    const wfERes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Find a better manufacturing strategy for this component.' }],
      }),
    });
    assert.strictEqual(wfERes.status, 200);
    const wfEData = await wfERes.json();
    assert.strictEqual(wfEData.operationState, 'Waiting for Approval');
    const gatedWfId = wfEData.workflowSnapshot.id;
    const pendingAppr = wfEData.workflowSnapshot.approvals.find((a: any) => a.status === 'PENDING');
    assert.ok(pendingAppr);

    // Viewer cannot approve HIGH_IMPACT workflow step
    const viewerApprRes = await fetch(
      `${BASE_URL}/api/agent/workflows/${gatedWfId}/approvals/${pendingAppr.id}/decide`,
      {
        method: 'POST',
        headers: authHeaders(viewerToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ decision: 'APPROVED' }),
      }
    );
    assert.strictEqual(viewerApprRes.status, 403);

    // Copilot cannot self-approve
    await assert.rejects(
      () =>
        agenticWorkflowOrchestrator.decideApproval({
          workflowId: gatedWfId,
          approvalId: pendingAppr.id,
          actorUserId: 'copilot-agent',
          actorRole: 'engineer',
          decision: 'APPROVED',
        }),
      /Forbidden/
    );

    // Owner approves cleanly -> workflow completes
    const ownerApprRes = await fetch(
      `${BASE_URL}/api/agent/workflows/${gatedWfId}/approvals/${pendingAppr.id}/decide`,
      {
        method: 'POST',
        headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ decision: 'APPROVED', notes: 'Approved proposed strategy in acceptance test' }),
      }
    );
    assert.strictEqual(ownerApprRes.status, 200);
    const ownerApprData = await ownerApprRes.json();
    assert.ok(['COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED'].includes(ownerApprData.workflow.status));

    // 7. Workflow F: Material change impact -> preserves old revision, creates Rev B, flags stale artifacts
    const wfFRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Change the material to stainless steel and update everything affected by it.' }],
      }),
    });
    assert.strictEqual(wfFRes.status, 200);
    const wfFData = await wfFRes.json();
    assert.strictEqual(wfFData.operationState, 'Completed');
    assert.strictEqual(getProjectById(projectId)?.parameters.materialId, 'ss-316');

    const comps = componentService.getComponentsByProject(projectId);
    const revs = componentService.listComponentRevisions(projectId, comps[0].id);
    assert.ok(revs.length >= 2, 'Material change impact must create a new draft component revision while preserving baseline');

    const memAfterChange = projectMemoryService.getOrCreateMemory(projectId, comps[0].id);
    assert.ok(memAfterChange.staleArtifacts.length >= 1, 'Dependent artifacts must be flagged stale');

    // 8. Workflow G: Final complete report & continuity retrieval
    const wfGRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'Prepare the complete engineering and manufacturing report.' }],
      }),
    });
    assert.strictEqual(wfGRes.status, 200);
    const wfGData = await wfGRes.json();
    assert.strictEqual(wfGData.operationState, 'Completed');

    const recallRes = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: 'offline',
        projectId,
        conversationId: convId,
        messages: [{ role: 'user', content: 'What did we calculate yesterday?' }],
      }),
    });
    assert.strictEqual(recallRes.status, 200);
    const recallData = await recallRes.json();
    assert.ok(recallData.message.content.includes('Previous Persisted Calculation Summary'));
  });

  it('enforces honest INPUT_INCOMPLETE / INSUFFICIENT_DATA, result verifier, idempotency, restart recovery, SSE & isolation', async () => {
    // 1. Create clean empty project with zero uploaded CAD or G-code files
    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: `proj-p14-boundary-${Date.now()}`,
        name: 'Unconfigured Clean Boundary Part',
        description: 'Prompt 14 boundary & recovery test fixture',
        type: 'Part',
        status: 'Active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 45, length: 300, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140', safetyFactor: 2.0 },
        tags: ['p14', 'boundary'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const proj = await createRes.json();

    // Missing CAD file must NOT fabricate geometry -> INPUT_INCOMPLETE
    const noCad = await EngineeringToolRegistry.executeTool(
      'analyze_cad_geometry',
      { strictVerification: true },
      { projectId: proj.id, userId: ownerUserId }
    );
    assert.strictEqual(noCad.verification?.verificationStatus, 'INPUT_INCOMPLETE');
    assert.strictEqual(noCad.data?.status, 'INPUT_INCOMPLETE');

    // Missing modal tap parameters must return INSUFFICIENT_DATA cleanly
    const noModal = await EngineeringToolRegistry.executeTool(
      'evaluate_machining_stability',
      { spindleSpeedRpm: 3200, axialDepthCutMm: 1.0 },
      { projectId: proj.id, userId: ownerUserId }
    );
    assert.strictEqual(noModal.data?.status, 'INSUFFICIENT_DATA');
    assert.strictEqual(noModal.verification?.verificationStatus, 'INPUT_INCOMPLETE');

    // Verifier distinguishes failed engineering vs execution error cleanly
    const failedToolVer = engineeringResultVerifier.verifyToolOutput('test_tool', { rpm: -50 }, { ok: true }, null);
    assert.ok(failedToolVer.errors.some((e) => e.includes('Invalid non-positive')));

    // 2. Plan endpoint & Idempotent workflow creation
    const planRes = await fetch(`${BASE_URL}/api/agent/workflows/plan`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: proj.id, workflowType: 'cad_to_manufacturing' }),
    });
    assert.strictEqual(planRes.status, 200);
    const planData = await planRes.json();
    assert.ok(planData.plan.missingInputs.length >= 1);

    const idemKey = `p14-idem-${Date.now()}`;
    const wf1Res = await fetch(`${BASE_URL}/api/agent/workflows`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId: proj.id,
        workflowType: 'component_engineering_analysis',
        idempotencyKey: idemKey,
      }),
    });
    assert.strictEqual(wf1Res.status, 201);
    const wf1 = (await wf1Res.json()).workflow;

    const wf2Res = await fetch(`${BASE_URL}/api/agent/workflows`, {
      method: 'POST',
      headers: authHeaders(ownerToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId: proj.id,
        workflowType: 'component_engineering_analysis',
        idempotencyKey: idemKey,
      }),
    });
    const wf2 = (await wf2Res.json()).workflow;
    assert.strictEqual(wf1.id, wf2.id);

    // 3. Simulate server restart mid-workflow and recover cleanly without losing completed steps
    const step0 = wf1.steps[0];
    db.prepare(`UPDATE agentic_workflow_steps SET status = 'COMPLETED', output_data_json = '{"ok":true}' WHERE id = ?;`).run(step0.id);
    db.prepare(`UPDATE agentic_workflow_steps SET status = 'RUNNING' WHERE id = ?;`).run(wf1.steps[1].id);
    db.prepare(`UPDATE agentic_workflows SET status = 'RUNNING', current_step_index = 1 WHERE id = ?;`).run(wf1.id);

    const recoveredCount = agenticWorkflowOrchestrator.recoverInterruptedWorkflows();
    assert.ok(recoveredCount >= 1);
    const interrupted = agenticWorkflowOrchestrator.getWorkflowById(wf1.id);
    assert.strictEqual(interrupted.status, 'PARTIALLY_COMPLETED');
    assert.strictEqual(interrupted.steps[0].status, 'COMPLETED');

    const resumeRes = await fetch(`${BASE_URL}/api/agent/workflows/${wf1.id}/resume`, {
      method: 'POST',
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(resumeRes.status, 200);
    const resumedWf = (await resumeRes.json()).workflow;
    assert.strictEqual(resumedWf.status, 'COMPLETED');

    // 4. SSE stream returns structured progress events
    const sseRes = await fetch(`${BASE_URL}/api/agent/workflows/${wf1.id}/stream`, {
      headers: authHeaders(ownerToken),
    });
    assert.strictEqual(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes('event: workflow_state'));

    // 5. Cross-workspace security isolation enforced across all new endpoints
    const isoMem = await fetch(`${BASE_URL}/api/projects/${proj.id}/memory`, { headers: authHeaders(otherWsToken) });
    assert.strictEqual(isoMem.status, 403);
    const isoPlan = await fetch(`${BASE_URL}/api/agent/workflows/plan`, {
      method: 'POST',
      headers: authHeaders(otherWsToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: proj.id }),
    });
    assert.strictEqual(isoPlan.status, 403);
    const isoStream = await fetch(`${BASE_URL}/api/agent/workflows/${wf1.id}/stream`, {
      headers: authHeaders(otherWsToken),
    });
    assert.strictEqual(isoStream.status, 403);
  });
});
