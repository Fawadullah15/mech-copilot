import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { db, resetDatabase } from '../db/client.js';
import { executeGuardedTool } from '../services/toolExecutionService.js';
import { authHeaders, ensureTestOwnerSession, httpAuthSession } from './testAuthHelper.ts';
import { ocpDescribeOptions } from './ocpTestHelper.ts';

describe('Prompt 03: Parametric OpenCASCADE CAD Generation, B-Rep Validation & STEP/STL Export', ocpDescribeOptions, () => {
  let server: Server;
  const PORT = 3031;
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

  it('generates validated B-Rep solid + stepped shaft revisions, exports STEP, enforces RBAC, and rejects failed/missing inputs', async () => {
    // 1. Unauthenticated request rejected
    const unauth = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad-models`);
    assert.strictEqual(unauth.status, 401);

    const owner = ensureTestOwnerSession();
    const nowIso = new Date().toISOString();

    // 2. Create project with valid passing parameters
    const projRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-cad-gen',
        name: 'Parametric OCP Shaft Project',
        description: 'Prompt 03 CAD generation integration test',
        type: 'Shaft Design',
        status: 'Active',
        progress: 60,
        lastModified: nowIso,
        created: nowIso,
        parameters: {
          diameter: 50,
          length: 250,
          torque: 500,
          force: 2000,
          rpm: 1450,
          safetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
        tags: ['cad-gen'],
      }),
    });
    assert.strictEqual(projRes.status, 201);

    // 3. Execute passing analysis run
    const anlRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(anlRes.status, 201);
    const validRun = await anlRes.json();
    assert.strictEqual(validRun.status, 'pass');

    // 4. Reject missing/unconfirmed geometry spec (INPUT_INCOMPLETE)
    const missingSpecRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: validRun.id,
        geometrySpec: { geometryType: 'solid_shaft', unit: 'mm', sections: [] },
      }),
    });
    assert.strictEqual(missingSpecRes.status, 400);
    const missingBody = await missingSpecRes.json();
    assert.strictEqual(missingBody.code, 'INPUT_INCOMPLETE');

    // 5. Reject nonexistent analysisRunId
    const badRunRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: 'anl-does-not-exist',
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 50, lengthMm: 250, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(badRunRes.status, 404);

    // 6. Generate single-section solid shaft CAD model (CAD-REV-1)
    const gen1Res = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: validRun.id,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 50, lengthMm: 250, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(gen1Res.status, 201);
    const rev1 = await gen1Res.json();
    assert.ok(rev1.id.startsWith('cad-'));
    assert.strictEqual(rev1.revisionCode, 'CAD-REV-1');
    assert.strictEqual(rev1.analysisRunId, validRun.id);
    assert.strictEqual(rev1.validationStatus, 'VALIDATED');
    assert.strictEqual(rev1.validationReport.solidCount, 1);
    assert.strictEqual(rev1.validationReport.isValidBrep, true);
    assert.strictEqual(rev1.validationReport.stepExport.reimportVerified, true);
    assert.ok(rev1.tessellationPayload?.positions?.length > 0);
    assert.ok(rev1.checksum.length === 64);

    // 7. Generate multi-section stepped shaft revision (CAD-REV-2) without overwriting CAD-REV-1
    const gen2Res = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: validRun.id,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [
            { diameterMm: 40, lengthMm: 50, provenance: 'ENGINEERING_SELECTED' },
            { diameterMm: 52, lengthMm: 150, provenance: 'USER_PROVIDED' },
            { diameterMm: 40, lengthMm: 50, provenance: 'ENGINEERING_SELECTED' },
          ],
        },
      }),
    });
    assert.strictEqual(gen2Res.status, 201);
    const rev2 = await gen2Res.json();
    assert.strictEqual(rev2.revisionCode, 'CAD-REV-2');
    assert.notStrictEqual(rev2.id, rev1.id);

    // 8. List models -> both revisions preserved
    const listRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad-models`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(listRes.status, 200);
    const listBody = await listRes.json();
    assert.strictEqual(listBody.count, 2);

    // 9. Retrieve STEP binary via authenticated endpoint
    const stepRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad-models/${rev1.id}/step`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stepRes.status, 200);
    assert.strictEqual(stepRes.headers.get('X-Content-Checksum'), rev1.checksum);
    const stepText = await stepRes.text();
    assert.ok(stepText.includes('ISO-10303-21;'), 'STEP file must contain ISO-10303-21 header');

    // 9b. Retrieve verified binary STL via authenticated endpoint
    assert.ok(rev1.stlDownloadUrl?.endsWith('/stl'));
    assert.strictEqual(rev1.validationReport.stlExport.roundTripVerified, true);
    const stlRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad-models/${rev1.id}/stl`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(stlRes.status, 200);
    assert.strictEqual(stlRes.headers.get('Content-Type'), 'model/stl');
    assert.strictEqual(stlRes.headers.get('X-Content-Checksum'), rev1.stlChecksum);
    const stlBuffer = Buffer.from(await stlRes.arrayBuffer());
    assert.strictEqual(stlBuffer.length, rev1.validationReport.stlExport.byteLength);
    assert.strictEqual(stlBuffer.length, 84 + 50 * rev1.validationReport.stlExport.triangleCount);

    // 10. Failed engineering calculation blocks CAD generation
    const failAnlRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        parameters: {
          diameter: 12,
          length: 400,
          torque: 2000,
          force: 8000,
          rpm: 1450,
          safetyFactor: 2.0,
          materialId: 'aisi-4140',
        },
      }),
    });
    assert.strictEqual(failAnlRes.status, 201);
    const failedRun = await failAnlRes.json();
    assert.strictEqual(failedRun.status, 'fail');

    const blockedGenRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad/generate`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId: failedRun.id,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 12, lengthMm: 400, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(blockedGenRes.status, 400);
    const blockedBody = await blockedGenRes.json();
    assert.strictEqual(blockedBody.code, 'CALCULATION_FAILED');

    // 11. Guarded Copilot tool requires approval (REVERSIBLE)
    const toolOutcome = executeGuardedTool(
      'generate_shaft_cad_model',
      JSON.stringify({
        projectId: 'proj-cad-gen',
        analysisRunId: validRun.id,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ diameterMm: 50, lengthMm: 250, provenance: 'USER_PROVIDED' }],
        },
      }),
      {
        provider: 'offline',
        projectId: 'proj-cad-gen',
        userId: owner.user.id,
        userRole: owner.user.role,
        workspaceIds: owner.user.workspaceIds,
      }
    );
    assert.strictEqual(toolOutcome.awaitingApproval, true);
    assert.strictEqual(toolOutcome.executed, false);

    // 12. Cross-user isolation (403)
    const regResB = await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Outsider CAD Eng',
        email: 'outsider-cad@example.com',
        password: 'OutsiderPassword!1',
      }),
    });
    const outsider = await httpAuthSession(regResB);
    const outsiderStepRes = await fetch(`${BASE_URL}/api/projects/proj-cad-gen/cad-models/${rev1.id}/step`, {
      headers: authHeaders(outsider.token),
    });
    assert.strictEqual(outsiderStepRes.status, 403);
  });
});
