import assert from 'node:assert/strict';
import { describe, it, before, after, beforeEach } from 'node:test';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { ocpDescribeOptions } from './ocpTestHelper.ts';
import { executeMvpShaftTool } from '../services/agent/mvpShaftTools.ts';
import { resourceService } from '../services/resourceService.js';

/**
 * Phase 6 slice F2: comparison/selection APIs, calculation snapshot
 * preservation, CAD material assignment, and Copilot material tools.
 */

let server: Server;
let BASE_URL = '';

async function fetchJson(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function createProject(token: string, name: string): Promise<string> {
  const { status, body } = await fetchJson('/api/projects', {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name }),
  });
  assert.strictEqual(status, 201, JSON.stringify(body));
  return body.id;
}

function catalogDesignInput(materialId: string, diameterMm = 45) {
  return {
    operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
    loading: { bendingMoment: { value: 0, unit: 'Nm' } },
    geometry: { diameter: { value: diameterMm, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
    material: { materialId },
    requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
  };
}

describe('Phase 6 F2: materials comparison, selection, CAD assignment, copilot tools', () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as any;
    BASE_URL = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('compares materials with basis, sources and explicit missing values', async () => {
    const owner = ensureTestOwnerSession();
    const { status, body } = await fetchJson('/api/resources/materials/compare', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialIds: ['aisi-4140-qt', 'al-6061-t6', 'ci-a48-35'] }),
    });
    assert.strictEqual(status, 200, JSON.stringify(body));
    assert.strictEqual(body.materials.length, 3);
    const yieldRow = body.rows.find((r: any) => r.propertyKey === 'yield_strength');
    assert.ok(yieldRow, 'yield row present');
    const qt = yieldRow.values.find((v: any) => v.materialId === 'aisi-4140-qt');
    assert.match(qt.display, /740/);
    assert.match(qt.display, /min/i);
    const iron = yieldRow.values.find((v: any) => v.materialId === 'ci-a48-35');
    assert.match(iron.display, /not applicable|unavailable/i);
    assert.ok(body.warnings.some((w: string) => /static/i.test(w)), 'static-only scope stated');
    assert.ok(body.tradeoffs.length > 0);
  });

  it('selects shaft candidates deterministically with PASS gating and mass ordering', async () => {
    const owner = ensureTestOwnerSession();
    const { status, body } = await fetchJson('/api/resources/materials/select-for-shaft', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        powerKw: 75,
        speedRpm: 1450,
        lengthMm: 320,
        targetSafetyFactor: 2,
        candidateMaterialIds: ['aisi-4140-qt', 'ss-304', 'al-6061-t6', 'ci-a48-35'],
      }),
    });
    assert.strictEqual(status, 200, JSON.stringify(body));
    const qt = body.eligible.find((e: any) => e.materialId === 'aisi-4140-qt');
    assert.ok(qt, '4140 Q&T eligible');
    assert.strictEqual(qt.status, 'PASS');
    assert.strictEqual(qt.yieldUsedMPa, 740);
    assert.ok(qt.estimatedMassKg > 0);
    assert.ok(body.ineligible.some((e: any) => e.materialId === 'al-6061-t6'), 'typical yield ineligible');
    assert.ok(body.ineligible.some((e: any) => e.materialId === 'ci-a48-35'), 'no-yield iron ineligible');
    const masses = body.eligible.map((e: any) => e.estimatedMassKg);
    assert.deepEqual(masses, [...masses].sort((a: number, b: number) => a - b));
    assert.match(body.scopeNote, /fatigue/i);
  });

  it('preserves the sourced material snapshot in saved calculations and marks runs outdated on property change', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Snapshot Preservation');
    const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: catalogDesignInput('aisi-4140-qt', 45) }),
    });
    assert.strictEqual(run.status, 201, JSON.stringify(run.body));
    assert.strictEqual(run.body.result.status, 'PASS');
    assert.strictEqual(run.body.result.material.yieldStrengthMPa, 740);
    const runId = run.body.run.id;

    const fetched = await fetchJson(`/api/projects/${projectId}/analyses/${runId}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(fetched.status, 200);
    const snapMaterial = fetched.body.resultsSnapshot.material;
    assert.strictEqual(snapMaterial.yieldStrengthMPa, 740);
    assert.ok(Array.isArray(snapMaterial.yieldOptions) && snapMaterial.yieldOptions.length > 0, 'yield options preserved');
    assert.strictEqual(snapMaterial.yieldOptions[0].passEligible, true);
    assert.ok(Array.isArray(snapMaterial.properties) && snapMaterial.properties.length > 0, 'property records preserved');
    assert.ok(snapMaterial.propertyVersion >= 1, 'property version preserved');

    // Correct the sourced yield (superseding revision) → the saved run must
    // be flagged outdated, while its stored snapshot keeps the old value.
    const actor = { userId: owner.user.id, role: 'owner', workspaceId: 'ws-default', workspaceIds: ['ws-default'] };
    const { materialIntelligence } = await import('../services/materialIntelligence.js');
    const before = resourceService.getMaterialById('aisi-4140-qt');
    const designYield = before.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.isDesignBasis);
    materialIntelligence.addProperty('aisi-4140-qt', {
      propertyKey: 'yield_strength',
      value: 730,
      unit: 'MPa',
      basis: 'minimum_specified',
      provenanceTier: 'manufacturer',
      sourceId: designYield.sourceId,
      conditionLabel: designYield.conditionLabel,
      productForm: designYield.productForm,
      sizeRange: designYield.sizeRange,
      isDesignBasis: true,
    } as any, actor as any);

    const afterChange = await fetchJson(`/api/projects/${projectId}/analyses/${runId}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(afterChange.body.resultsSnapshot.material.yieldStrengthMPa, 740, 'historical snapshot unchanged');
    const list = await fetchJson(`/api/projects/${projectId}/analyses`, { headers: authHeaders(owner.token) });
    const listed = list.body.analyses.find((a: any) => a.id === runId);
    assert.ok(listed.isOutdated === true || listed.isStale === true, 'run marked outdated after material property change');
  });

  it('assigns a material to a CAD model without changing geometry and reports it in the summary', ocpDescribeOptions, async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'CAD Material Assignment');
    const run = await fetchJson(`/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ input: catalogDesignInput('aisi-4140-qt', 45) }),
    });
    assert.strictEqual(run.body.result.status, 'PASS');
    const gen = await fetchJson(`/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: run.body.run.id, wait: true }),
    });
    assert.strictEqual(gen.status, 201, JSON.stringify(gen.body));
    assert.strictEqual(gen.body.jobStatus, 'SUCCEEDED');
    const modelId = gen.body.id;
    const volumeBefore = gen.body.volumeMm3;
    const bboxBefore = JSON.stringify(gen.body.boundingBox);
    // Material snapshot from the source analysis is attached at creation.
    assert.strictEqual(gen.body.materialId, 'aisi-4140-qt');

    const assign = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}/material`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'ss-304' }),
    });
    assert.strictEqual(assign.status, 200, JSON.stringify(assign.body));
    assert.strictEqual(assign.body.model.materialId, 'ss-304');
    assert.ok(
      (assign.body.warnings || []).some((w: string) => /re-run|geometry was not changed/i.test(w)),
      'mismatch with source analysis is warned'
    );

    const fetched = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(fetched.body.volumeMm3, volumeBefore, 'geometry unchanged by material assignment');
    assert.strictEqual(JSON.stringify(fetched.body.boundingBox), bboxBefore);
    assert.strictEqual(fetched.body.materialId, 'ss-304');
    assert.strictEqual(fetched.body.materialSnapshot.yieldStrength, 190);
    assert.strictEqual(fetched.body.materialSnapshot.yieldProvenance.designValueMPa, 190);
    assert.strictEqual(fetched.body.materialSnapshot.yieldProvenance.passEligible, true);

    const summary = await fetchJson(`/api/projects/${projectId}/cad-models/${modelId}/report-summary`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(summary.status, 200, JSON.stringify(summary.body));
    assert.strictEqual(summary.body.material.materialId, 'ss-304');
    assert.match(JSON.stringify(summary.body), /FEA|stress simulation/i, 'no-FEA limitation stated');
  });

  it('exposes copilot material tools with assignment confirmation gating', async () => {
    const owner = ensureTestOwnerSession();
    const projectId = await createProject(owner.token, 'Copilot Materials');
    const ctx: any = {
      projectId,
      conversationId: 'conv-p6f2',
      userId: owner.user.id,
      userRole: 'owner',
      workspaceIds: ['ws-default'],
    };

    const search = executeMvpShaftTool('search_materials', { query: '4140', passEligibleOnly: true }, ctx);
    assert.strictEqual(search.ok, true, JSON.stringify(search));
    assert.ok(search.data.materials.some((m: any) => m.materialId === 'aisi-4140-qt' && m.yieldPassEligible === true));

    const details = executeMvpShaftTool('get_material_details', { materialId: 'aisi-4140-qt' }, ctx);
    assert.strictEqual(details.ok, true);
    assert.strictEqual(details.data.pricingStatus, 'unavailable', 'no invented prices');
    assert.ok(details.data.properties.some((p: any) => p.propertyKey === 'yield_strength' && p.source));

    const compare = executeMvpShaftTool('compare_materials', { materialIds: ['aisi-4140-qt', 'ss-304'] }, ctx);
    assert.strictEqual(compare.ok, true);
    assert.strictEqual(compare.data.materials.length, 2);

    const noLoad = executeMvpShaftTool('select_material_candidates', {}, ctx);
    assert.strictEqual(noLoad.ok, false);
    assert.strictEqual(noLoad.error?.code, 'MISSING_INPUT', 'selection asks for load instead of assuming');

    const select = executeMvpShaftTool(
      'select_material_candidates',
      { powerKw: 75, speedRpm: 1450, lengthMm: 320, requiredSafetyFactor: 2, candidateMaterialIds: ['aisi-4140-qt', 'al-6061-t6'] },
      ctx
    );
    assert.strictEqual(select.ok, true, JSON.stringify(select));
    assert.ok(select.data.eligible.some((e: any) => e.materialId === 'aisi-4140-qt'));
    assert.match(select.data.note, /not a confirmed selection/i);

    const unconfirmed = executeMvpShaftTool('assign_material_to_project', { materialId: 'aisi-4140-qt' }, ctx);
    assert.strictEqual(unconfirmed.ok, false);
    assert.strictEqual(unconfirmed.error?.code, 'MATERIAL_ASSIGNMENT_NOT_CONFIRMED');

    const confirmed = executeMvpShaftTool(
      'assign_material_to_project',
      { materialId: 'aisi-4140-qt' },
      { ...ctx, userConfirmedMaterialAssignment: true }
    );
    assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
    assert.strictEqual(confirmed.data.assigned, true);

    const projectMaterial = executeMvpShaftTool('get_project_material', {}, ctx);
    assert.strictEqual(projectMaterial.ok, true);
    assert.strictEqual(projectMaterial.data.assigned, true);
    assert.strictEqual(projectMaterial.data.materialId, 'aisi-4140-qt');
    assert.strictEqual(projectMaterial.data.snapshot.yieldStrength, 740);
    assert.strictEqual(projectMaterial.data.snapshot.yieldProvenance.passEligible, true);
  });
});
