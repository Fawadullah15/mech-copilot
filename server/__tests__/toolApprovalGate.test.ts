import { describe, it, beforeEach, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { env } from '../config/env.ts';
import { db, resetDatabase } from '../db/client.js';
import { createProject, getProjectById, updateProject } from '../services/projectService.js';
import { processChatRequest } from '../services/llm.ts';
import {
  approveToolExecution,
  executeGuardedTool,
  getApprovalRequestById,
  rejectToolExecution,
  ToolApprovalError,
} from '../services/toolExecutionService.js';
import { componentService } from '../services/componentService.js';
import { EngineeringAgent } from '../services/engineeringAgent.ts';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

describe('Task 5: Centralized Tool Permission Gate, Approval Endpoints & Real Tools', () => {
  let server: Server;
  const PORT = 3015;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let ownerUserId = '';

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
    const sess = ensureTestOwnerSession();
    authToken = sess.token;
    ownerUserId = sess.user.id;
  });

  it('blocks tool execution without an authenticated user identity', () => {
    const project = createProject({
      name: 'Unauthenticated Tool Gate Test',
      ownerId: ownerUserId,
      workspaceId: 'ws-default',
      parameters: {},
    });
    const result = executeGuardedTool(
      'set_shaft_diameter',
      { projectId: project.id, diameterMm: 60 },
      { provider: 'offline', projectId: project.id }
    );
    assert.equal(result.blocked, true);
    assert.equal(result.executed, false);
    assert.equal(result.toolExecutionId, '');
    assert.match(result.error || '', /Authenticated user context is required/);
    assert.equal(getProjectById(project.id)?.parameters.diameter, undefined);
  });

  it('forces every provider shaft analysis to use saved loads and verified catalog material inputs', () => {
    const project = createProject({
      name: 'Verified Shaft Analysis Input Gate',
      ownerId: ownerUserId,
      workspaceId: 'ws-default',
      parameters: {
        materialId: 'aisi-4140',
        diameter: 45,
        length: 320,
        torque: 500,
        force: 2500,
        rpm: 1450,
        safetyFactor: 2,
        temperature: 20,
        bendingLoadCase: 'simply_supported_midspan_point',
        criterion: 'Von Mises',
        deflectionLimitRatio: 1000,
      },
    });
    const ctx = { provider: 'openai' as const, projectId: project.id, userId: ownerUserId, userRole: 'owner' as const };
    const validArgs = {
      torqueNm: 500,
      radialForceN: 2500,
      diameterMm: 45,
      lengthMm: 320,
      rpm: 1450,
      yieldStrengthMPa: 655,
      tensileStrengthMPa: 1020,
      elasticModulusGPa: 205,
      targetSafetyFactor: 2,
      operatingTempC: 20,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    };

    const valid = executeGuardedTool('run_full_shaft_analysis', validArgs, ctx);
    assert.strictEqual(valid.executed, true, valid.error || 'Recorded shaft inputs should execute.');
    assert.strictEqual(valid.parsedResult.success, true);
    assert.strictEqual(valid.parsedResult.solverStatus, 'pass');
    assert.strictEqual(valid.parsedResult.overallStatus, 'REVIEW_REQUIRED');
    assert.strictEqual(valid.parsedResult.designReleaseStatus, 'REVIEW_REQUIRED');

    const tampered = executeGuardedTool('run_full_shaft_analysis', {
      ...validArgs,
      torqueNm: 900,
    }, ctx);
    assert.strictEqual(tampered.executed, false);
    assert.strictEqual(tampered.blocked, true);
    assert.match(tampered.error || '', /torqueNm does not match recorded project input/i);

    const unbound = executeGuardedTool('run_full_shaft_analysis', validArgs, {
      provider: 'openai', userId: ownerUserId, userRole: 'owner',
    });
    assert.strictEqual(unbound.executed, false);
    assert.match(unbound.error || '', /select an active project or provide server-recorded engineering inputs/i);

    const wrongMaterial = executeGuardedTool('run_full_shaft_analysis', {
      ...validArgs, yieldStrengthMPa: 900,
    }, ctx);
    assert.strictEqual(wrongMaterial.executed, false);
    assert.match(wrongMaterial.error || '', /yieldStrengthMPa conflicts with the verified selected material record/i);
  });

  it('prevents unapproved OpenAI tool mutations, persists agent/tool execution logs with secret redaction, and executes only after HTTP approval', async () => {
    const project = createProject({
      name: 'Approval Gate OpenAI Shaft',
      parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140', safetyFactor: 2, temperature: 20, bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises', deflectionLimitRatio: 1000 },
    });

    const originalFetch = global.fetch;
    const originalProvider = env.LLM_PROVIDER;
    const originalKey = env.OPENAI_API_KEY;
    env.LLM_PROVIDER = 'openai';
    env.OPENAI_API_KEY = 'sk-test-fake-openai-key';

    try {
      // Mock OpenAI attempting a direct diameter change WITH an accidental leaked secret in args
      // @ts-ignore
      global.fetch = async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_mut_1',
                      type: 'function',
                      function: {
                        name: 'set_shaft_diameter',
                        arguments: JSON.stringify({
                          projectId: project.id,
                          diameterMm: 62,
                          apiKey: 'AIzaSyDummySecretValue1234567890',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      const chatRes = await processChatRequest(
        [{ role: 'user', content: 'Change diameter to 62 mm' }],
        { id: project.id, projectId: project.id, ...project.parameters },
        { projectId: project.id, userId: ownerUserId, userRole: 'owner' }
      );

      assert.strictEqual(chatRes.operationState, 'Waiting for Approval');
      assert.ok(chatRes.proposedChange?.approvalRequestId);
      const approvalId = chatRes.proposedChange!.approvalRequestId!;

      // Database MUST NOT be mutated yet
      const unchanged = getProjectById(project.id)!;
      assert.strictEqual(unchanged.parameters.diameter, 45);

      // agent_executions, tool_executions, and tool_approval_requests must be persisted & redacted
      const toolExec = db
        .prepare('SELECT * FROM tool_executions WHERE approval_request_id = ?;')
        .get(approvalId) as any;
      assert.ok(toolExec);
      assert.strictEqual(toolExec.execution_status, 'awaiting_approval');
      assert.ok(!toolExec.input_summary.includes('AIzaSyDummySecretValue'));
      assert.ok(toolExec.input_summary.includes('[REDACTED]'));

      // Restore real fetch before calling Express HTTP approval endpoints
      global.fetch = originalFetch;

      // Approve via HTTP endpoint
      const approveResp = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ reason: 'Engineer reviewed stress margin' }),
      });
      assert.strictEqual(approveResp.status, 200);
      const approvedData = await approveResp.json();
      assert.strictEqual(approvedData.approved, true);
      assert.strictEqual(approvedData.execution.executed, true);
      assert.strictEqual(approvedData.project.parameters.diameter, 62);

      // Replay must be rejected with 409 Conflict
      const replayResp = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({}),
      });
      assert.strictEqual(replayResp.status, 409);
    } finally {
      global.fetch = originalFetch;
      env.LLM_PROVIDER = originalProvider;
      env.OPENAI_API_KEY = originalKey;
    }
  });

  it('persists the explicit beam model and design acceptance criteria through update_project', () => {
    const project = createProject({
      name: 'Explicit Shaft Input Update',
      ownerId: ownerUserId,
      workspaceId: 'ws-default',
      parameters: { materialId: 'aisi-4140', diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450 },
    });
    const pending = executeGuardedTool('update_project', {
      projectId: project.id,
      safetyFactor: 2,
      temperature: 20,
      bendingLoadCase: 'simply_supported_midspan_point',
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    }, { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'owner' });
    assert.strictEqual(pending.awaitingApproval, true);
    const approved = approveToolExecution(pending.approvalRequestId!, {
      userId: ownerUserId, userRole: 'owner',
    });
    assert.strictEqual(approved.execution.executed, true);
    const saved = getProjectById(project.id)!.parameters;
    assert.strictEqual(saved.bendingLoadCase, 'simply_supported_midspan_point');
    assert.strictEqual(saved.criterion, 'Von Mises');
    assert.strictEqual(saved.safetyFactor, 2);
    assert.strictEqual(saved.deflectionLimitRatio, 1000);
  });

  it('supports rejection workflow without mutating project state and blocks replay', async () => {
    const project = createProject({
      name: 'Rejection Workflow Shaft',
      parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140' },
    });

    const outcome = executeGuardedTool(
      'set_shaft_diameter',
      { projectId: project.id, diameterMm: 75 },
      { provider: 'gemini', projectId: project.id, userId: ownerUserId, userRole: 'owner' }
    );
    assert.strictEqual(outcome.awaitingApproval, true);
    const approvalId = outcome.approvalRequestId!;

    const rejResp = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/reject`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ reason: 'Excessive bearing housing change' }),
    });
    assert.strictEqual(rejResp.status, 200);
    const rejData = await rejResp.json();
    assert.strictEqual(rejData.rejected, true);
    assert.strictEqual(rejData.approval.status, 'rejected');

    // Original diameter remains intact
    assert.strictEqual(getProjectById(project.id)?.parameters.diameter, 45);

    // Subsequent approve on rejected request returns 409
    const postRejApprove = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
      method: 'POST',
      headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(postRejApprove.status, 409);
  });

  it('blocks viewer role from executing or approving mutating tools across offline & agent paths', () => {
    const project = createProject({
      name: 'Viewer Guard Project',
      parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140' },
    });

    const guarded = executeGuardedTool(
      'update_project_parameters',
      { projectId: project.id, diameter: 80 },
      { provider: 'offline', projectId: project.id, userId: 'viewer-1', userRole: 'viewer' }
    );
    assert.strictEqual(guarded.blocked, true);
    assert.strictEqual(guarded.executed, false);
    assert.strictEqual(getProjectById(project.id)?.parameters.diameter, 45);

    const agent = new EngineeringAgent({
      projectId: project.id,
      userId: 'viewer-1',
      userRole: 'viewer',
    });
    const wfResult = agent.executeWorkflow('Change its length to 400 mm.');
    assert.strictEqual(wfResult.operationState, 'Failed');
    assert.strictEqual(getProjectById(project.id)?.parameters.length, 320);

    // Even if an approval exists, viewer role cannot approve it
    const pending = executeGuardedTool(
      'set_shaft_diameter',
      { projectId: project.id, diameterMm: 52 },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'owner' }
    );
    assert.throws(
      () => approveToolExecution(pending.approvalRequestId!, { userId: 'viewer-1', userRole: 'viewer' }),
      (err: any) => err instanceof ToolApprovalError && err.statusCode === 403
    );
    assert.strictEqual(getApprovalRequestById(pending.approvalRequestId!)?.status, 'pending');
  });

  it('implements real drawing export, component add/remove, CAD model status/regenerate, and full design comparison', async () => {
    const project = createProject({
      name: 'Real Tools Integration Shaft',
      parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140' },
    });

    // 1. Model status before generation -> NOT_GENERATED
    const statusBefore = executeGuardedTool(
      'get_model_status',
      { projectId: project.id },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    assert.strictEqual(statusBefore.parsedResult.status, 'NOT_GENERATED');
    assert.strictEqual(statusBefore.parsedResult.hasPendingChanges, true);

    // 2. Regenerate model via approved request -> persists cad_models row -> status becomes READY
    const regReq = executeGuardedTool(
      'regenerate_model',
      { projectId: project.id },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    assert.strictEqual(regReq.awaitingApproval, true);
    const approvedReg = approveToolExecution(regReq.approvalRequestId!, {
      userId: ownerUserId,
      userRole: 'owner',
    });
    assert.strictEqual(approvedReg.execution.executed, true);
    assert.ok(approvedReg.execution.parsedResult.cadModelId);
    assert.strictEqual(componentService.getCadModels(project.id).length, 1);

    const statusReady = executeGuardedTool(
      'get_model_status',
      { projectId: project.id },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    assert.strictEqual(statusReady.parsedResult.status, 'READY');
    assert.strictEqual(statusReady.parsedResult.hasPendingChanges, false);

    // Modify parameters -> model status becomes OUTDATED
    await new Promise((r) => setTimeout(r, 10));
    updateProject(project.id, { parameters: { ...project.parameters, diameter: 48 } });
    const statusOutdated = executeGuardedTool(
      'get_model_status',
      { projectId: project.id },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    assert.strictEqual(statusOutdated.parsedResult.status, 'OUTDATED');
    assert.strictEqual(statusOutdated.parsedResult.hasPendingChanges, true);

    // 3. Export drawing SVG via HTTP and verify real SVG payload; verify PNG returns 501 NOT_IMPLEMENTED
    const svgRes = await fetch(`${BASE_URL}/api/projects/${project.id}/drawing/export?format=svg`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(svgRes.status, 200);
    const svgText = await svgRes.text();
    assert.ok(svgText.includes('<svg') && svgText.includes('FRONT VIEW'));

    const pngRes = await fetch(`${BASE_URL}/api/projects/${project.id}/drawing/export?format=png`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(pngRes.status, 501);

    // 4. Add real shaft section and remove real/missing feature
    const addReq = executeGuardedTool(
      'add_shaft_section',
      { projectId: project.id, sectionType: 'hub', diameterMm: 60, lengthMm: 40, position: 'mid' },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    const approvedAdd = approveToolExecution(addReq.approvalRequestId!, {
      userId: ownerUserId,
      userRole: 'owner',
    });
    assert.strictEqual(approvedAdd.execution.executed, true);
    assert.ok(componentService.getComponentsByProject(project.id).some((c) => c.componentType === 'shaft_hub'));

    const remMissingReq = executeGuardedTool(
      'remove_shaft_feature',
      { projectId: project.id, featureType: 'undercut' },
      { provider: 'offline', projectId: project.id, userId: ownerUserId, userRole: 'engineer' }
    );
    const remMissingExec = approveToolExecution(remMissingReq.approvalRequestId!, {
      userId: ownerUserId,
      userRole: 'owner',
    });
    assert.strictEqual(remMissingExec.execution.parsedResult.success, false);
    assert.strictEqual(remMissingExec.execution.parsedResult.status, 'NOT_FOUND');

    // 5. Compare two shaft designs (real stress, FoS, deflection, and mass calculation)
    const cmpRes = executeGuardedTool(
      'compare_shaft_designs',
      {
        designA: {
          name: '45mm Shaft',
          materialId: 'aisi-4140',
          torqueNm: 500,
          radialForceN: 2500,
          diameterMm: 45,
          lengthMm: 320,
          rpm: 1450,
          targetSafetyFactor: 2,
          operatingTempC: 20,
          bendingLoadCase: 'simply_supported_midspan_point',
          criterion: 'Von Mises',
          deflectionLimitRatio: 1000,
        },
        designB: {
          name: '60mm Shaft',
          materialId: 'aisi-4140',
          torqueNm: 500,
          radialForceN: 2500,
          diameterMm: 60,
          lengthMm: 320,
          rpm: 1450,
          targetSafetyFactor: 2,
          operatingTempC: 20,
          bendingLoadCase: 'simply_supported_midspan_point',
          criterion: 'Von Mises',
          deflectionLimitRatio: 1000,
        },
      },
      { provider: 'offline', userRole: 'engineer' }
    );
    assert.strictEqual(cmpRes.executed, true);
    assert.ok(cmpRes.parsedResult.comparison.safetyFactorDelta > 0);
    assert.ok(cmpRes.parsedResult.comparison.massDeltaKg > 0);
    assert.ok(cmpRes.parsedResult.comparison.stressDeltaMPa < 0);
  });
});
