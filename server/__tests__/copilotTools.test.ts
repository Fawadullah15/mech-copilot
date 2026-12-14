import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { ocpDescribeOptions } from './ocpTestHelper.ts';
import {
  executeMvpShaftTool,
  MVP_TOOL_NAMES,
  mvpShaftToolDeclarations,
} from '../services/agent/mvpShaftTools.ts';
import { EngineeringToolRegistry } from '../services/agenticToolRegistry.ts';
import { executeEngineeringTool } from '../tools/engineeringTools.ts';

// Phase 5-brief Slice E2: copilot tool completeness.
// New tools: list_project_calculations, list_cad_models, get_cad_job_status,
// generate_cad_from_analysis, compare_design_revisions, get_project_history,
// plus manual-CAD labelling on generate_cad_model.

const NEW_TOOLS = [
  'list_project_calculations',
  'list_cad_models',
  'get_cad_job_status',
  'generate_cad_from_analysis',
  'compare_design_revisions',
  'get_project_history',
];

describe('Phase 5 Slice E2: Copilot Tools (list / CAD-from-analysis / compare / history)', () => {
  let server: Server;
  let baseUrl = '';
  let token = '';
  let owner: any;

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    const addr: any = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    token = session.token;
    owner = session.user;
  });

  async function createProject(name: string): Promise<string> {
    const res = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name }),
    });
    assert.strictEqual(res.status, 201, `project create failed: ${res.status}`);
    const body = await res.json();
    return body.id;
  }

  function ctxFor(projectId: string, extra: Record<string, any> = {}) {
    return {
      projectId,
      conversationId: 'conv-e2-tools',
      userId: owner.id,
      userRole: owner.role,
      workspaceIds: owner.workspaceIds,
      userConfirmedCadRequest: true,
      ...extra,
    };
  }

  function runShaftDesign(projectId: string, diameterMm: number) {
    const res = executeMvpShaftTool(
      'run_shaft_design',
      {
        powerKw: 75,
        speedRpm: 1450,
        bendingMomentNm: 960,
        diameterMm,
        lengthMm: 320,
        manualYieldStrengthMPa: 655,
        manualUltimateTensileStrengthMPa: 1020,
        manualElasticModulusGPa: 205,
        targetSafetyFactor: 2,
        criterion: 'von_mises',
      },
      ctxFor(projectId)
    );
    assert.strictEqual(res.ok, true, `run_shaft_design failed: ${JSON.stringify(res.error)}`);
    assert.strictEqual(res.data.saved, true);
    return res.data;
  }

  it('registers all six new tools in the MVP allowlist, declarations, and agentic registry', () => {
    for (const name of NEW_TOOLS) {
      assert.ok(MVP_TOOL_NAMES.has(name), `${name} missing from MVP_TOOL_NAMES`);
      assert.ok(
        mvpShaftToolDeclarations.some((d) => d.name === name),
        `${name} missing from mvpShaftToolDeclarations`
      );
      assert.ok(EngineeringToolRegistry.get(name), `${name} missing from EngineeringToolRegistry`);
    }
    const cadTool = EngineeringToolRegistry.get('generate_cad_from_analysis');
    assert.strictEqual(cadTool?.governanceTier, 'REVERSIBLE');
    assert.strictEqual(cadTool?.requiresApproval, true);
  });

  it('list_project_calculations returns saved runs with filter and limit', async () => {
    const projectId = await createProject('E2 Calculations Project');
    const run45 = runShaftDesign(projectId, 45);
    const run50 = runShaftDesign(projectId, 50);
    assert.strictEqual(run45.status, 'PASS');
    assert.strictEqual(run50.status, 'PASS');

    const listed = executeMvpShaftTool('list_project_calculations', {}, ctxFor(projectId));
    assert.strictEqual(listed.ok, true);
    assert.strictEqual(listed.data.count, 2);
    const ids = listed.data.calculations.map((c: any) => c.id);
    assert.ok(ids.includes(run45.runId) && ids.includes(run50.runId));
    const first = listed.data.calculations[0];
    assert.strictEqual(first.analysisType, 'shaft_design');
    assert.strictEqual(first.status, 'PASS');
    assert.strictEqual(first.isOutdated, false);
    assert.ok(first.createdAt);

    const filtered = executeMvpShaftTool(
      'list_project_calculations',
      { analysisType: 'shaft_static_design' },
      ctxFor(projectId)
    );
    assert.strictEqual(filtered.ok, true);
    assert.strictEqual(filtered.data.count, 0);

    const limited = executeMvpShaftTool('list_project_calculations', { limit: 1 }, ctxFor(projectId));
    assert.strictEqual(limited.data.count, 1);
    assert.strictEqual(limited.data.total, 2);

    const badLimit = executeMvpShaftTool('list_project_calculations', { limit: 500 }, ctxFor(projectId));
    assert.strictEqual(badLimit.ok, false);
    assert.strictEqual(badLimit.error?.code, 'INVALID_ARGUMENTS');
  });

  it('compare_design_revisions reports a positive FoS delta for the larger shaft and rejects wrong inputs', async () => {
    const projectId = await createProject('E2 Compare Project');
    const otherProjectId = await createProject('E2 Compare Other Project');
    const run45 = runShaftDesign(projectId, 45);
    const run50 = runShaftDesign(projectId, 50);
    const foreignRun = runShaftDesign(otherProjectId, 45);

    const cmp = executeMvpShaftTool(
      'compare_design_revisions',
      { leftRunId: run45.runId, rightRunId: run50.runId },
      ctxFor(projectId)
    );
    assert.strictEqual(cmp.ok, true, JSON.stringify(cmp.error));
    const fosRow = cmp.data.rows.find((r: any) => r.field === 'factorOfSafety');
    assert.ok(fosRow, 'factorOfSafety row missing');
    assert.ok(fosRow.delta > 0, `expected FoS delta > 0, got ${fosRow.delta}`);
    assert.ok(String(cmp.data.verdict).includes('higher factor of safety'));

    const foreign = executeMvpShaftTool(
      'compare_design_revisions',
      { leftRunId: run45.runId, rightRunId: foreignRun.runId },
      ctxFor(projectId)
    );
    assert.strictEqual(foreign.ok, false);
    assert.strictEqual(foreign.error?.code, 'ANALYSIS_NOT_FOUND');

    // Non-shaft_design run → NOT_SHAFT_DESIGN_RUN
    const staticRes = await fetch(`${baseUrl}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisType: 'shaft_static_design',
        parameters: {
          mode: 'size_and_verify',
          torque: { value: 500, unit: 'N·m' },
          bendingMoment: { value: 300, unit: 'N·m' },
          diameter: { value: 40, unit: 'mm' },
          rotationalSpeed: { value: 1450, unit: 'RPM' },
          requiredSafetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
      }),
    });
    assert.strictEqual(staticRes.status, 201);
    const staticRun = await staticRes.json();
    const wrongType = executeMvpShaftTool(
      'compare_design_revisions',
      { leftRunId: run45.runId, rightRunId: staticRun.id },
      ctxFor(projectId)
    );
    assert.strictEqual(wrongType.ok, false);
    assert.strictEqual(wrongType.error?.code, 'NOT_SHAFT_DESIGN_RUN');
  });

  it('generate_cad_from_analysis rejects missing and failed analyses without creating a model', async () => {
    const projectId = await createProject('E2 CAD Rejection Project');
    const failedRun = runShaftDesign(projectId, 30);
    assert.strictEqual(failedRun.status, 'FAIL', `expected FAIL run, got ${failedRun.status}`);

    const missing = executeMvpShaftTool(
      'generate_cad_from_analysis',
      { analysisRunId: 'run-does-not-exist', wait: true },
      ctxFor(projectId)
    );
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.error?.code, 'ANALYSIS_RUN_NOT_FOUND');

    const failed = executeMvpShaftTool(
      'generate_cad_from_analysis',
      { analysisRunId: failedRun.runId, wait: true },
      ctxFor(projectId)
    );
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.error?.code, 'CALCULATION_FAILED');

    const unconfirmed = executeMvpShaftTool(
      'generate_cad_from_analysis',
      { analysisRunId: failedRun.runId, wait: true },
      ctxFor(projectId, { userConfirmedCadRequest: false })
    );
    assert.strictEqual(unconfirmed.ok, false);
    assert.strictEqual(unconfirmed.error?.code, 'CAD_GENERATION_NOT_CONFIRMED');

    const models = executeMvpShaftTool('list_cad_models', {}, ctxFor(projectId));
    assert.strictEqual(models.ok, true);
    assert.strictEqual(models.data.count, 0, 'no CAD model may exist after rejected generations');
  });

  it('get_project_history returns timeline entries after project activity', async () => {
    const projectId = await createProject('E2 History Project');
    runShaftDesign(projectId, 45);

    const history = executeMvpShaftTool('get_project_history', { limit: 10 }, ctxFor(projectId));
    assert.strictEqual(history.ok, true, JSON.stringify(history.error));
    assert.strictEqual(history.data.projectId, projectId);
    assert.ok(history.data.entries.length > 0, 'history timeline should not be empty');
    assert.ok(history.data.summaryCounts.analysisRuns >= 1);
    for (const entry of history.data.entries) {
      assert.ok(entry.timestamp && entry.actionType && entry.actionSummary);
    }

    const badLimit = executeMvpShaftTool('get_project_history', { limit: 0 }, ctxFor(projectId));
    assert.strictEqual(badLimit.ok, false);
    assert.strictEqual(badLimit.error?.code, 'INVALID_ARGUMENTS');
  });

  it('engineeringTools bridge executes the new tools with project isolation', async () => {
    const projectId = await createProject('E2 Bridge Project');
    const otherProjectId = await createProject('E2 Bridge Other Project');
    const run45 = runShaftDesign(projectId, 45);
    const run50 = runShaftDesign(projectId, 50);
    const context = { projectId, userId: owner.id, workspaceIds: owner.workspaceIds };

    const listed = JSON.parse(await executeEngineeringTool('list_project_calculations', '{}', context));
    assert.strictEqual(listed.success, true);
    assert.strictEqual(listed.count, 2);

    const cmp = JSON.parse(
      await executeEngineeringTool(
        'compare_design_revisions',
        JSON.stringify({ leftRunId: run45.runId, rightRunId: run50.runId }),
        context
      )
    );
    assert.strictEqual(cmp.success, true);
    const fosRow = cmp.rows.find((r: any) => r.field === 'factorOfSafety');
    assert.ok(fosRow.delta > 0);

    const history = JSON.parse(await executeEngineeringTool('get_project_history', '{}', context));
    assert.strictEqual(history.success, true);
    assert.ok(history.entries.length > 0);

    const models = JSON.parse(await executeEngineeringTool('list_cad_models', '{}', context));
    assert.strictEqual(models.success, true);
    assert.strictEqual(models.count, 0);

    const crossProject = JSON.parse(
      await executeEngineeringTool('list_project_calculations', JSON.stringify({ projectId: otherProjectId }), context)
    );
    assert.strictEqual(crossProject.success, false);
    assert.strictEqual(crossProject.code, 'PROJECT_ISOLATION_VIOLATION');

    const noModel = JSON.parse(
      await executeEngineeringTool('get_cad_job_status', JSON.stringify({ modelId: 'cad-nope' }), context)
    );
    assert.strictEqual(noModel.success, false);
    assert.strictEqual(noModel.code, 'CAD_MODEL_NOT_FOUND');
  });

  describe('CAD generation via tools (OpenCASCADE)', ocpDescribeOptions, () => {
    it('generate_cad_from_analysis (wait) succeeds with CAD-REV-1, provenance, and job status', async () => {
      const projectId = await createProject('E2 CAD From Analysis Project');
      const run45 = runShaftDesign(projectId, 45);

      const generated = executeMvpShaftTool(
        'generate_cad_from_analysis',
        { analysisRunId: run45.runId, wait: true },
        ctxFor(projectId)
      );
      assert.strictEqual(generated.ok, true, JSON.stringify(generated.error));
      assert.strictEqual(generated.data.jobStatus, 'SUCCEEDED');
      assert.strictEqual(generated.data.revisionCode, 'CAD-REV-1');
      assert.strictEqual(generated.data.manualCad, false);
      assert.strictEqual(generated.data.analysisRunId, run45.runId);
      assert.strictEqual(generated.data.sourceCalculationVersion, 'shaft-design/1.0.0');
      assert.ok(String(generated.data.note).includes('does not by itself prove'));

      const status = executeMvpShaftTool(
        'get_cad_job_status',
        { modelId: generated.data.modelId },
        ctxFor(projectId)
      );
      assert.strictEqual(status.ok, true);
      assert.strictEqual(status.data.jobStatus, 'SUCCEEDED');
      assert.strictEqual(status.data.jobError, null);
      assert.strictEqual(status.data.verification.withinTolerance, true);
      assert.strictEqual(status.data.verification.expectedLengthMm, 320);
      assert.strictEqual(status.data.stepAvailable, true);
      assert.strictEqual(status.data.stlAvailable, true);

      const models = executeMvpShaftTool('list_cad_models', {}, ctxFor(projectId));
      assert.strictEqual(models.data.count, 1);
      assert.strictEqual(models.data.models[0].id, generated.data.modelId);
      assert.strictEqual(models.data.models[0].jobStatus, 'SUCCEEDED');

      // Cross-project model lookup must not leak the model.
      const otherProjectId = await createProject('E2 CAD Other Project');
      const foreign = executeMvpShaftTool(
        'get_cad_job_status',
        { modelId: generated.data.modelId },
        ctxFor(otherProjectId)
      );
      assert.strictEqual(foreign.ok, false);
      assert.strictEqual(foreign.error?.code, 'CAD_MODEL_NOT_FOUND');
    });

    it('generate_cad_from_analysis (async) returns QUEUED and reaches SUCCEEDED via job status polling', async () => {
      const projectId = await createProject('E2 CAD Async Project');
      const run45 = runShaftDesign(projectId, 45);

      const queued = executeMvpShaftTool(
        'generate_cad_from_analysis',
        { analysisRunId: run45.runId },
        ctxFor(projectId)
      );
      assert.strictEqual(queued.ok, true, JSON.stringify(queued.error));
      assert.ok(['QUEUED', 'RUNNING'].includes(queued.data.jobStatus), `unexpected jobStatus ${queued.data.jobStatus}`);

      let finalStatus: any = null;
      for (let attempt = 0; attempt < 120; attempt++) {
        const polled = executeMvpShaftTool(
          'get_cad_job_status',
          { modelId: queued.data.modelId },
          ctxFor(projectId)
        );
        assert.strictEqual(polled.ok, true);
        if (['SUCCEEDED', 'FAILED', 'SUPERSEDED'].includes(polled.data.jobStatus)) {
          finalStatus = polled.data;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      assert.ok(finalStatus, 'CAD job did not reach a terminal state');
      assert.strictEqual(finalStatus.jobStatus, 'SUCCEEDED', `job failed: ${finalStatus.jobError}`);
      assert.strictEqual(finalStatus.revisionCode, 'CAD-REV-1');
    });

    it('generate_cad_model manual path is labelled manualCad and not mechanically verified', async () => {
      const projectId = await createProject('E2 Manual CAD Project');
      const generated = executeMvpShaftTool(
        'generate_cad_model',
        { diameterMm: 45, lengthMm: 320 },
        ctxFor(projectId)
      );
      assert.strictEqual(generated.ok, true, JSON.stringify(generated.error));
      assert.strictEqual(generated.data.manualCad, true);
      assert.strictEqual(generated.data.engineeringVerification, 'NOT_MECHANICALLY_VERIFIED');
      assert.ok(String(generated.data.note).includes('not mechanically verified'));

      // Idempotent replay in the same turn returns the labelled payload.
      const replay = executeMvpShaftTool(
        'generate_cad_model',
        { diameterMm: 45, lengthMm: 320 },
        ctxFor(projectId, { turnIdempotencyKey: 'turn-e2-manual' })
      );
      assert.strictEqual(replay.ok, true);
      const replay2 = executeMvpShaftTool(
        'generate_cad_model',
        { diameterMm: 45, lengthMm: 320 },
        ctxFor(projectId, { turnIdempotencyKey: 'turn-e2-manual' })
      );
      assert.strictEqual(replay2.ok, true);
      assert.strictEqual(replay2.data.alreadyGenerated, true);
      assert.strictEqual(replay2.data.manualCad, true);
      assert.strictEqual(replay2.data.cadModelId, replay.data.cadModelId);
    });
  });
});

describe('Phase 5 draft reuse: requirements fingerprint identity', () => {
  let server2: Server;
  let baseUrl2 = '';
  let token2 = '';
  let owner2: any;

  before(async () => {
    await new Promise<void>((resolve) => {
      server2 = app.listen(0, () => resolve());
    });
    const addr: any = server2.address();
    baseUrl2 = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server2.close();
  });

  beforeEach(() => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    token2 = session.token;
    owner2 = session.user;
  });

  it('reuses the draft when the same requirements arrive through different tool-arg shapes', async () => {
    const projectRes = await fetch(`${baseUrl2}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token2, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Draft Reuse Project' }),
    });
    assert.strictEqual(projectRes.status, 201);
    const project = await projectRes.json();

    const { getDb } = await import('../db/client.ts');
    getDb()
      .prepare('INSERT INTO conversations (id, projectid, title, createdat) VALUES (?, ?, ?, ?);')
      .run('conv-draft-reuse-test', project.id, 'Draft reuse test', new Date().toISOString());

    const requirementsState: any = {
      operation: 'size',
      fields: {
        torque: { value: 500, unit: 'Nm', provenance: 'USER_PROVIDED' },
        speed: { value: 1450, unit: 'RPM', provenance: 'USER_PROVIDED' },
        bendingMoment: { value: 300, unit: 'Nm', provenance: 'USER_PROVIDED' },
        targetSafetyFactor: { value: 2, provenance: 'USER_PROVIDED' },
        material: {
          value: { materialId: 'aisi-4140', name: 'AISI 4140' },
          provenance: 'USER_PROVIDED',
        },
      },
      missing: [],
      conflicts: [],
      questions: [],
      limitations: [],
    };

    const ctx: any = {
      projectId: project.id,
      conversationId: 'conv-draft-reuse-test',
      userId: owner2.id,
      userRole: owner2.role,
      workspaceIds: owner2.workspaceIds,
      requirementsState,
    };

    // Provider-style args (geometry/loading fields, 'N·m' units).
    const first = executeMvpShaftTool(
      'validate_shaft_requirements',
      {
        operation: 'size',
        geometryType: 'solid_circular',
        loadingCondition: 'static',
        torqueValue: 500,
        torqueUnit: 'N·m',
        rotationalSpeedValue: 1450,
        rotationalSpeedUnit: 'RPM',
        bendingMomentValue: 300,
        bendingMomentUnit: 'N·m',
        materialId: 'aisi-4140',
        requiredSafetyFactor: 2.0,
      },
      ctx
    );
    assert.strictEqual(first.ok, true, JSON.stringify(first));
    const firstDraftId = (first as any).data.requirementDraftId;
    assert.ok(firstDraftId);

    // Fallback-style args (no geometry fields, 'Nm' units, same requirements).
    const second = executeMvpShaftTool(
      'validate_shaft_requirements',
      {
        operation: 'size',
        torqueValue: 500,
        torqueUnit: 'Nm',
        rotationalSpeedValue: 1450,
        rotationalSpeedUnit: 'RPM',
        bendingMomentValue: 300,
        bendingMomentUnit: 'Nm',
        materialId: 'aisi-4140',
        requiredSafetyFactor: 2.0,
      },
      ctx
    );
    assert.strictEqual(second.ok, true, JSON.stringify(second));
    assert.strictEqual(
      (second as any).data.requirementDraftId,
      firstDraftId,
      'unchanged requirements reuse the existing draft'
    );
    assert.strictEqual((second as any).data.reusedExistingDraft, true);

    // A changed requirement must mint a new draft.
    const changedState = JSON.parse(JSON.stringify(requirementsState));
    changedState.fields.torque.value = 600;
    const third = executeMvpShaftTool(
      'validate_shaft_requirements',
      {
        operation: 'size',
        torqueValue: 600,
        torqueUnit: 'Nm',
        rotationalSpeedValue: 1450,
        rotationalSpeedUnit: 'RPM',
        bendingMomentValue: 300,
        bendingMomentUnit: 'Nm',
        materialId: 'aisi-4140',
        requiredSafetyFactor: 2.0,
      },
      { ...ctx, requirementsState: changedState }
    );
    assert.strictEqual(third.ok, true, JSON.stringify(third));
    assert.notStrictEqual((third as any).data.requirementDraftId, firstDraftId);
  });
});
