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
import {
  detectCircularDependencies,
  validateOperationSequence,
  type DependencyNode,
} from '../services/processPlanning/dependencyEngine.js';
import { executeEngineeringTool, getToolMetadata } from '../tools/engineeringTools.ts';

describe('Prompt 7: CNC Manufacturing Process Planning & Optimization Engine', () => {
  let server: Server;
  const PORT = 3027;
  const BASE_URL = `http://localhost:${PORT}`;
  let fixtureDir = '';

  before(async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-plan-fixtures-'));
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
    const owner = ensureTestOwnerSession('plan-owner@daudsons.com', 'OwnerPass!2026', 'Ayesha Owner');
    const engReg = registerUser({
      name: 'Bilal Plan Eng',
      email: 'plan-eng@daudsons.com',
      password: 'EngPass!2026',
      role: 'engineer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const engineer = loginWithPassword(engReg.user.email, 'EngPass!2026');

    const viewerReg = registerUser({
      name: 'Zain Viewer',
      email: 'plan-viewer@daudsons.com',
      password: 'ViewerPass!2026',
      role: 'viewer',
      workspaceId: owner.user.workspaceIds[0],
    });
    const viewer = loginWithPassword(viewerReg.user.email, 'ViewerPass!2026');

    const outsiderReg = registerUser({
      name: 'Outsider Eng',
      email: 'outsider-plan@other.com',
      password: 'OtherPass!2026',
      role: 'engineer',
      createOwnWorkspace: true,
    });
    const outsider = loginWithPassword(outsiderReg.user.email, 'OtherPass!2026');

    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-plan-test',
        name: 'Process Planning Suite',
        description: 'Prompt 7 validation project',
        type: 'Assembly',
        status: 'Active',
        progress: 40,
        lastModified: '2026-11-29T12:00:00Z',
        created: '2026-11-29T12:00:00Z',
        parameters: { diameter: 40, length: 160, torque: 450, force: 5000, rpm: 1450 },
        tags: ['process-plan'],
      }),
    });
    assert.equal(projRes.status, 201);
    return { owner, engineer, viewer, outsider, projectId: 'proj-plan-test' };
  }

  async function uploadAndAnalyze(projectId: string, token: string, filename: string) {
    const data = fs.readFileSync(path.join(fixtureDir, filename));
    const upRes = await fetch(`${BASE_URL}/api/projects/${projectId}/files/upload`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/octet-stream',
        'x-file-name': filename,
      },
      body: new Uint8Array(data),
    });
    assert.equal(upRes.status, 201);
    const upJson = await upRes.json();
    await cadIngestionService.waitForJob(upJson.job.id, 15000);

    const geomRes = await fetch(`${BASE_URL}/api/files/${upJson.file.id}/geometry-analysis`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ wait: true }),
    });
    assert.equal(geomRes.status, 201);
    return upJson.file;
  }

  it('detects circular dependencies and invalid roughing-after-finishing sequences', () => {
    const cyclicNodes: DependencyNode[] = [
      {
        operationId: 'op-10',
        sequenceOrder: 1,
        category: 'facing',
        operationType: 'Face',
        setupNumber: 1,
        machineType: '3_axis_milling',
        toolId: 't1',
        accessDirection: '+Z',
        targetFeatureIds: [],
        dependsOn: ['op-20'],
      },
      {
        operationId: 'op-20',
        sequenceOrder: 2,
        category: 'milling_rough',
        operationType: 'Rough Pocket',
        setupNumber: 1,
        machineType: '3_axis_milling',
        toolId: 't2',
        accessDirection: '+Z',
        targetFeatureIds: [],
        dependsOn: ['op-10'],
      },
    ];
    const cycle = detectCircularDependencies(cyclicNodes);
    assert.equal(cycle.hasCycle, true);
    assert.ok(cycle.cyclePath.length >= 2);

    const badSeq = validateOperationSequence([
      {
        operationId: 'op-10',
        sequenceOrder: 1,
        category: 'milling_finish',
        operationType: 'Finish Walls',
        setupNumber: 1,
        machineType: '3_axis_milling',
        toolId: 't1',
        accessDirection: '+Z',
        targetFeatureIds: [],
        dependsOn: [],
      },
      {
        operationId: 'op-20',
        sequenceOrder: 2,
        category: 'milling_rough',
        operationType: 'Rough Pocket',
        setupNumber: 1,
        machineType: '3_axis_milling',
        toolId: 't2',
        accessDirection: '+Z',
        targetFeatureIds: [],
        dependsOn: ['op-10'],
      },
    ]);
    assert.equal(badSeq.valid, false);
    assert.ok(badSeq.violations.some((v) => v.code === 'ROUGHING_AFTER_FINISHING'));
  });

  it('generates adaptive turning & milling process plans with machine/tool rankings, cutting params, batch time, and optimizations', async () => {
    const { engineer, projectId } = await setupProjectAndTeam();
    const shaftFile = await uploadAndAnalyze(projectId, engineer.token, 'stepped_shaft.step');
    const plateFile = await uploadAndAnalyze(projectId, engineer.token, 'machined_plate.step');

    const matsRes = await fetch(`${BASE_URL}/api/resources/materials`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    const { materials } = await matsRes.json();
    const steel = materials.find((m: any) => /4140|1045|6061|steel/i.test(m.name)) || materials[0];

    // 1. Stepped shaft -> 2-axis turning plan
    const shaftPlanRes = await fetch(`${BASE_URL}/api/process-plans/generate`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId,
        fileId: shaftFile.id,
        materialId: steel.id,
        batchProfile: 'medium_batch',
        quantity: 50,
      }),
    });
    assert.equal(shaftPlanRes.status, 201);
    const { plan: shaftPlan } = await shaftPlanRes.json();
    assert.equal(shaftPlan.targetProcess, '2_axis_turning');
    assert.equal(shaftPlan.recommendedStock.stockForm, 'Round Bar');
    assert.equal(shaftPlan.dependencyGraph.valid, true);
    assert.ok(shaftPlan.operations.some((o: any) => o.category === 'turning_rough'));
    assert.ok(shaftPlan.operations.some((o: any) => o.category === 'turning_finish'));
    assert.equal(shaftPlan.quantity, 50);
    assert.ok(shaftPlan.timeEstimate.totalBatchHours > shaftPlan.timeEstimate.theoreticalCuttingOnlyHours);

    // 2. Machined plate -> 3-axis milling plan
    const platePlanRes = await fetch(`${BASE_URL}/api/process-plans/generate`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId,
        fileId: plateFile.id,
        materialId: steel.id,
        batchProfile: 'small_batch',
      }),
    });
    assert.equal(platePlanRes.status, 201);
    const { plan: platePlan } = await platePlanRes.json();
    assert.equal(platePlan.targetProcess, '3_axis_milling');
    assert.equal(platePlan.recommendedStock.stockForm, 'Rectangular Billet / Plate');
    assert.ok(platePlan.operations.some((o: any) => o.category === 'milling_rough'));
    assert.ok(platePlan.operations.some((o: any) => o.category === 'drilling'));
    assert.ok(platePlan.optimizations.length >= 5);
    assert.ok(platePlan.alternatives.length >= 1);

    // 3. Revision update, approval, and Markdown export
    const patchRes = await fetch(`${BASE_URL}/api/process-plans/${platePlan.id}/operations`, {
      method: 'PATCH',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        operations: platePlan.operations,
        changeSummary: 'Verified operation durations for shop floor',
      }),
    });
    assert.equal(patchRes.status, 200);
    const { plan: rev2Plan } = await patchRes.json();
    assert.equal(rev2Plan.revisionNumber, 2);

    const appRes = await fetch(`${BASE_URL}/api/process-plans/${platePlan.id}/approve`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ notes: 'Approved for small batch' }),
    });
    assert.equal(appRes.status, 200);
    const { plan: approvedPlan } = await appRes.json();
    assert.equal(approvedPlan.approvalStatus, 'approved');

    const mdRes = await fetch(`${BASE_URL}/api/process-plans/${platePlan.id}/export?format=md`, {
      headers: { Authorization: `Bearer ${engineer.token}` },
    });
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.match(mdText, /# Manufacturing Process Plan Report/);
    assert.match(mdText, /machined_plate\.step/);
  });

  it('enforces missing material reporting, Copilot tool integration, and strict RBAC', async () => {
    const { engineer, viewer, outsider, projectId } = await setupProjectAndTeam();
    const plateFile = await uploadAndAnalyze(projectId, engineer.token, 'machined_plate.step');

    // Missing material -> explicit missingInformation
    const noMatRes = await fetch(`${BASE_URL}/api/process-plans/generate`, {
      method: 'POST',
      headers: authHeaders(engineer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId, fileId: plateFile.id }),
    });
    assert.equal(noMatRes.status, 201);
    const { plan: noMatPlan } = await noMatRes.json();
    assert.ok(noMatPlan.missingInformation.some((m: string) => /material/i.test(m)));

    // Copilot tool: generate_manufacturing_process_plan + approve requiresApproval=true
    const copilotOut = JSON.parse(
      executeEngineeringTool(
        'generate_manufacturing_process_plan',
        JSON.stringify({ fileId: plateFile.id, batchProfile: 'prototype' }),
        { projectId, userId: engineer.user.id }
      )
    );
    assert.equal(copilotOut.success, true);
    assert.equal(copilotOut.plan.quantity, 1);
    assert.equal(getToolMetadata('approve_manufacturing_process_plan')?.requiresApproval, true);

    // RBAC
    const unauth = await fetch(`${BASE_URL}/api/process-plans/project/${projectId}`);
    assert.equal(unauth.status, 401);

    const viewerGen = await fetch(`${BASE_URL}/api/process-plans/generate`, {
      method: 'POST',
      headers: authHeaders(viewer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId, fileId: plateFile.id }),
    });
    assert.equal(viewerGen.status, 403);

    const outsiderRead = await fetch(`${BASE_URL}/api/process-plans/project/${projectId}`, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    });
    assert.equal(outsiderRead.status, 403);
  });
});
