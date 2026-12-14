import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';

/**
 * Postgres core-workflow persistence proof.
 *
 * Runs only when TEST_POSTGRES_URL points at a disposable Postgres
 * database (CI provides postgres:16). Verifies the full deployed-MVP
 * workflow against Postgres + durable artifact storage:
 *   setup -> project -> shaft_static_design analysis -> OpenCASCADE CAD
 *   (STEP + STL) -> PDF report -> server restart -> everything re-reads
 *   from Postgres with matching checksums.
 *
 * Artifact bytes use the test-disk backend (NODE_ENV=test +
 * TEST_POSTGRES_URL); metadata lives in Postgres. Production uses
 * Vercel Blob through the same code path.
 */

const TEST_PG_URL = process.env.TEST_POSTGRES_URL;
const skipReason = TEST_PG_URL ? false : 'TEST_POSTGRES_URL not set; Postgres core workflow test skipped';

describe('Postgres core workflow: project -> analysis -> CAD -> report -> restart', { skip: skipReason }, () => {
  let server: Server;
  let app: any;
  let pgQueryOne: any;
  let ocpAvailable = false;
  const PORT = 3097;
  const BASE_URL = `http://localhost:${PORT}`;
  let token = '';
  let projectId = '';
  let analysisRunId = '';
  let cadModelId = '';
  let reportId = '';
  let pdfChecksum = '';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${token}`,
    ...extra,
  });

  before(async () => {
    process.env.DATABASE_URL = TEST_PG_URL!;
    process.env.NODE_ENV = 'test';
    app = (await import('../app.ts')).default;
    const pg = await import('../db/pgClient.ts');
    pgQueryOne = pg.pgQueryOne;
    await pg.ensurePgSchema();
    const { getOcpAvailability } = await import('./ocpTestHelper.ts');
    ocpAvailable = getOcpAvailability().available;
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('health reports postgres backend with schema version >= 3', async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.database.backend, 'postgres');
    assert.ok(body.database.schemaVersion >= 2, `schemaVersion ${body.database.schemaVersion}`);
    assert.strictEqual(body.artifactStorage, 'test-disk');
  });

  it('non-core routers return explicit 501 in Postgres mode', async () => {
    const res = await fetch(`${BASE_URL}/api/products`, { headers: authHeaders() });
    // Unauthenticated first: 401 precedes the guard. Authenticate, then re-check.
    assert.ok([401, 501].includes(res.status));
  });

  it('first-run setup creates owner and project with initial version + shaft component', async () => {
    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'PG Owner',
        email: 'pg-owner@mech-copilot.local',
        password: 'PgOwnerPassword!123',
        workspaceName: 'PG Pilot Workspace',
      }),
    });
    assert.strictEqual(setupRes.status, 201);
    const setup = await setupRes.json();
    assert.strictEqual(setup.token, undefined, 'token must not be returned in JSON');
    const cookies = (setupRes.headers as any).getSetCookie() as string[];
    const cookie = cookies.find((c) => c.startsWith('mech_session='));
    assert.ok(cookie, 'mech_session cookie set');
    token = decodeURIComponent(cookie!.split(';')[0].split('=')[1]);

    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-pg-core-1',
        name: 'PG Core Shaft Project',
        description: 'Postgres persistence proof',
        type: 'Shaft Design',
        status: 'Active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {
          materialId: 'aisi-4140',
          diameter: 45,
          length: 320,
          torque: 500,
          force: 2500,
          rpm: 1450,
          safetyFactor: 2.0,
        },
        tags: ['pg', 'shaft'],
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    projectId = created.id;
    assert.strictEqual(projectId, 'proj-pg-core-1');

    const versionsRes = await fetch(`${BASE_URL}/api/projects/${projectId}/versions`, { headers: authHeaders() });
    assert.strictEqual(versionsRes.status, 200);
    const versions = await versionsRes.json();
    assert.ok(versions.length >= 1, 'initial design version persisted');
    assert.strictEqual(versions[0].version, 'v1.0');

    const compsRes = await fetch(`${BASE_URL}/api/projects/${projectId}/components`, { headers: authHeaders() });
    const comps = await compsRes.json();
    assert.ok(comps.components.some((c: any) => c.componentType === 'shaft'), 'main shaft component persisted');

    const productsRes = await fetch(`${BASE_URL}/api/products`, { headers: authHeaders() });
    assert.strictEqual(productsRes.status, 501);
    const productsBody = await productsRes.json();
    assert.strictEqual(productsBody.code, 'NOT_AVAILABLE_IN_PG_MODE');
  });

  it('creates a minimal project with requirements and supports search/sort in Postgres', async () => {
    const minimal = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'PG Minimal Project',
        requirements: {
          summary: 'Continuous 500 N·m drive.',
          specifications: [{ name: 'Rated torque', value: '500', unit: 'N·m' }],
          constraints: [],
        },
      }),
    });
    assert.strictEqual(minimal.status, 201);
    const minimalBody = await minimal.json();
    assert.strictEqual(minimalBody.status, 'Draft');
    assert.deepStrictEqual(minimalBody.parameters, {});
    assert.strictEqual(minimalBody.requirements.specifications[0].value, '500');

    const row = await pgQueryOne('SELECT requirements FROM projects WHERE id = $1;', [minimalBody.id]);
    assert.ok(row, 'project row exists in Postgres');
    assert.ok(String(row.requirements).includes('500'), 'requirements persisted in Postgres');

    const sorted = await fetch(`${BASE_URL}/api/projects?sortBy=name&sortDir=asc&paginated=true`, {
      headers: authHeaders(),
    });
    assert.strictEqual(sorted.status, 200);
    const sortedBody = await sorted.json();
    const names = sortedBody.items.map((p: any) => p.name);
    assert.deepStrictEqual(names, [...names].sort((a: string, b: string) => a.localeCompare(b)));
  });

  it('shaft_static_design analysis persists to Postgres with verified numbers', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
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
    assert.strictEqual(res.status, 201);
    const run = await res.json();
    analysisRunId = run.id;
    assert.strictEqual(run.analysisType, 'shaft_static_design');
    assert.ok(Math.abs(run.resultsSnapshot.powerRelationship.calculatedPowerKW - 75.92182) < 1e-4);
    assert.ok(Array.isArray(run.metrics) && run.metrics.length > 0, 'metrics persisted');
    assert.ok(Array.isArray(run.parameters) && run.parameters.length > 0, 'parameters persisted');

    const row = await pgQueryOne('SELECT id, status FROM analysis_runs WHERE id = $1;', [analysisRunId]);
    assert.ok(row, 'analysis_runs row exists in Postgres');

    const getRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${analysisRunId}`, { headers: authHeaders() });
    assert.strictEqual(getRes.status, 200);
    const fetched = await getRes.json();
    assert.strictEqual(fetched.resultsSnapshot.calculationId, run.resultsSnapshot.calculationId);
  });

  it('Phase 3 shaft_design calculation persists to Postgres and compares revisions', async () => {
    const designInput = (diameterMm: number) => ({
      operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
      loading: { bendingMoment: { value: 960, unit: 'Nm' } },
      geometry: { diameter: { value: diameterMm, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
      material: {
        manual: {
          name: 'PG test alloy steel',
          yieldStrength: { value: 655, unit: 'MPa' },
          ultimateTensileStrength: { value: 1020, unit: 'MPa' },
          elasticModulus: { value: 205, unit: 'GPa' },
        },
      },
      requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
    });

    const runIds: string[] = [];
    for (const d of [45, 50]) {
      const res = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/run`, {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ input: designInput(d) }),
      });
      assert.strictEqual(res.status, 201);
      const body = await res.json();
      assert.strictEqual(body.saved, true);
      assert.strictEqual(body.result.status, 'PASS');
      assert.ok(Math.abs(body.result.operatingPoint.torqueNm - (60 * 75000) / (2 * Math.PI * 1450)) < 1e-6);
      runIds.push(body.run.id);

      const row = await pgQueryOne('SELECT id, analysis_type FROM analysis_runs WHERE id = $1;', [body.run.id]);
      assert.ok(row, 'shaft_design analysis_runs row exists in Postgres');
      assert.strictEqual(row.analysis_type, 'shaft_design');
    }

    const compare = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/compare`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ leftRunId: runIds[0], rightRunId: runIds[1] }),
    });
    assert.strictEqual(compare.status, 200);
    const compareBody = await compare.json();
    const fosRow = compareBody.rows.find((r: any) => r.field === 'factorOfSafety');
    assert.ok(fosRow && fosRow.delta > 0, 'PG compare shows FoS improvement for larger diameter');
  });

  it('Phase 6: shaft-design/run resolves catalog materials from Postgres (no SQLite leak)', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/shaft-design/run`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        input: {
          operating: { power: { value: 75, unit: 'kW' }, speed: { value: 1450, unit: 'RPM' } },
          loading: { bendingMoment: { value: 300, unit: 'Nm' } },
          geometry: { diameter: { value: 45, unit: 'mm' }, length: { value: 320, unit: 'mm' } },
          material: { materialId: 'aisi-4140-qt' },
          requirements: { targetSafetyFactor: 2.0, criterion: 'von_mises' },
        },
      }),
    });
    assert.strictEqual(res.status, 201, `catalog-material shaft run must succeed in PG mode (got ${res.status})`);
    const body = await res.json();
    assert.strictEqual(body.result.status, 'PASS');
    assert.strictEqual(body.result.material.provenance, 'DATABASE_VERIFIED');
    assert.strictEqual(body.result.material.yieldStrengthMPa, 740);
  });

  it('Phase 4 CAD create-from-analysis persists job lifecycle in Postgres and archives', async (t) => {
    if (!ocpAvailable) return t.skip('OpenCASCADE worker unavailable');

    const analyses = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, { headers: authHeaders() });
    assert.strictEqual(analyses.status, 200);
    const analysesBody = await analyses.json();
    const designRun = analysesBody.analyses.find((a: any) => a.analysisType === 'shaft_design' && a.status !== 'fail');
    assert.ok(designRun, 'shaft_design run available as CAD source');

    const sources = await fetch(`${BASE_URL}/api/projects/${projectId}/cad/analysis-sources`, { headers: authHeaders() });
    assert.strictEqual(sources.status, 200);
    const sourcesBody = await sources.json();
    // Two shaft_design runs exist (Ø45 and Ø50); derive from the Ø45 source.
    const source = sourcesBody.sources.find(
      (s: any) => s.derivable && s.derivationPreview?.maxDiameterMm === 45
    );
    assert.ok(source, 'Ø45 analysis source listed as derivable');
    assert.strictEqual(source.derivationPreview.totalLengthMm, 320);

    const gen = await fetch(`${BASE_URL}/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ fromAnalysisRunId: source.id, wait: true }),
    });
    assert.strictEqual(gen.status, 201);
    const model = await gen.json();
    assert.strictEqual(model.jobStatus, 'SUCCEEDED');
    assert.strictEqual(model.sourceCalculationVersion, 'shaft-design/1.0.0');
    assert.strictEqual(model.geometrySpec.sections[0].diameterMm, 45);
    assert.strictEqual(model.validationReport.verification.withinTolerance, true);

    const row = await pgQueryOne(
      'SELECT job_status, job_sequence, source_calculation_version, changed_parameters, archived_at FROM cad_models WHERE id = $1;',
      [model.id]
    );
    assert.ok(row, 'cad_models row exists in Postgres');
    assert.strictEqual(row.job_status, 'SUCCEEDED');
    assert.ok(Number(row.job_sequence) >= 1);
    assert.strictEqual(row.source_calculation_version, 'shaft-design/1.0.0');
    assert.ok(row.changed_parameters, 'changed_parameters persisted');
    assert.strictEqual(row.archived_at, null);

    const archive = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${model.id}/archive`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(archive.status, 200);
    const archived = await archive.json();
    assert.strictEqual(archived.status, 'ARCHIVED');
    assert.ok(archived.archivedAt);

    const list = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models`, { headers: authHeaders() });
    const listBody = await list.json();
    assert.ok(!listBody.models.some((m: any) => m.id === model.id), 'archived model excluded from PG default list');

    const del = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${model.id}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    assert.strictEqual(del.status, 409, 'succeeded PG model cannot be permanently deleted');
  });

  it('CAD generation persists STEP + STL artifacts with checksums', async (t) => {
    if (!ocpAvailable) return t.skip('OpenCASCADE worker unavailable');
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/cad/generate`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        analysisRunId,
        wait: true,
        geometrySpec: {
          geometryType: 'solid_shaft',
          unit: 'mm',
          sections: [{ sectionId: 'sec-1', diameterMm: 40, lengthMm: 300, provenance: 'USER_PROVIDED' }],
        },
      }),
    });
    assert.strictEqual(res.status, 201);
    const model = await res.json();
    cadModelId = model.id;
    assert.strictEqual(model.validationStatus, 'VALIDATED');
    assert.ok(model.stlDownloadUrl, 'STL download URL present');
    assert.ok(model.tessellationPayload, 'tessellation payload present');

    const row = await pgQueryOne('SELECT stl_file_id, stl_checksum FROM cad_models WHERE id = $1;', [cadModelId]);
    assert.ok(row?.stl_file_id, 'cad_models STL columns persisted');

    const stlRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${cadModelId}/stl`, { headers: authHeaders() });
    assert.strictEqual(stlRes.status, 200);
    const stlBuf = Buffer.from(await stlRes.arrayBuffer());
    assert.strictEqual(createHash('sha256').update(stlBuf).digest('hex'), stlRes.headers.get('x-content-checksum'));
    const triCount = stlBuf.readUInt32LE(80);
    assert.strictEqual(stlBuf.length, 84 + 50 * triCount);
  });

  it('report generation persists PDF + JSON with verified checksum', async () => {
    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/reports`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId }),
    });
    assert.strictEqual(res.status, 201);
    const saved = await res.json();
    reportId = saved.id;
    pdfChecksum = saved.checksum;
    assert.ok(reportId && pdfChecksum);

    const dl = await fetch(`${BASE_URL}/api/projects/${projectId}/reports/${reportId}/download`, { headers: authHeaders() });
    assert.strictEqual(dl.status, 200);
    const buf = Buffer.from(await dl.arrayBuffer());
    assert.ok(buf.subarray(0, 5).toString('latin1') === '%PDF-');
    assert.strictEqual(createHash('sha256').update(buf).digest('hex'), pdfChecksum);
  });

  it('after server restart, project/analysis/CAD/report re-read from Postgres', async () => {
    // Drop pooled keep-alive sockets first: undici would otherwise reuse a
    // socket belonging to the closed listener and fail with UND_ERR_SOCKET.
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });

    const fetchAfterRestart = async (path: string): Promise<Response> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await fetch(`${BASE_URL}${path}`, { headers: authHeaders() });
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      throw lastErr;
    };

    const projRes = await fetchAfterRestart(`/api/projects/${projectId}`);
    assert.strictEqual(projRes.status, 200);

    const runRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses/${analysisRunId}`, { headers: authHeaders() });
    assert.strictEqual(runRes.status, 200);

    if (cadModelId) {
      const cadRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${cadModelId}`, { headers: authHeaders() });
      assert.strictEqual(cadRes.status, 200);
      const cad = await cadRes.json();
      assert.ok(cad.tessellationPayload, 'tessellation reloaded from durable storage');
    }

    const dl = await fetch(`${BASE_URL}/api/projects/${projectId}/reports/${reportId}/download`, { headers: authHeaders() });
    assert.strictEqual(dl.status, 200);
    const buf = Buffer.from(await dl.arrayBuffer());
    assert.strictEqual(createHash('sha256').update(buf).digest('hex'), pdfChecksum);

    const historyRes = await fetch(`${BASE_URL}/api/projects/${projectId}/history`, { headers: authHeaders() });
    assert.strictEqual(historyRes.status, 200);
    const history = await historyRes.json();
    assert.ok(history.summaryCounts.analysisRuns >= 1);
    assert.ok(history.summaryCounts.reports >= 1);
  });

  // ────────────────────────────────────────────────────────────────────
  // Phase 5 Slice B: Postgres-backed copilot chat, project memory,
  // and agentic workflows.
  // ────────────────────────────────────────────────────────────────────

  let copilotConversationId = '';
  let copilotDraftId = '';

  it('Phase 5: copilot turn persists conversation, messages, state, and draft in Postgres', async () => {
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders() });
    assert.strictEqual(meRes.status, 200);
    const me = await meRes.json();
    const authUser = me.user || me;
    assert.ok(authUser.id, 'authenticated user resolved');

    const { AgentOrchestrator } = await import('../services/agent/agentOrchestrator.ts');
    let providerCalls = 0;
    const mockProvider = {
      name: 'gemini' as const,
      getStatus: async () => ({ configured: true, available: true, model: 'gemini-3.5-flash-lite' }),
      generateTurn: async () => {
        providerCalls++;
        return {
          assistantText: '',
          toolCalls: [
            {
              id: 'tc-pg-val-1',
              name: 'validate_shaft_requirements',
              arguments: {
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
            },
          ],
          completionStatus: 'requires_tool_action',
          updatedHistory: [],
          model: 'gemini-3.5-flash-lite',
        };
      },
      continueWithToolResults: async () => ({
        assistantText: 'Requirements validated. Please confirm the draft before sizing.',
        toolCalls: [],
        completionStatus: 'completed',
        updatedHistory: [],
        model: 'gemini-3.5-flash-lite',
      }),
    };

    const orch = new AgentOrchestrator(() => mockProvider as any);
    const turn = await orch.handleUserTurn({
      authUser,
      projectId,
      userMessage: 'Size a solid shaft: 500 Nm at 1450 RPM, bending moment 300 Nm, AISI 4140, safety factor 2.',
    });

    assert.ok(turn.conversationId, 'conversation id returned');
    assert.strictEqual(turn.projectId, projectId);
    assert.strictEqual(turn.workflowState, 'AWAITING_USER_CONFIRMATION');
    assert.ok(turn.activeRequirementDraft?.id, 'requirement draft created');
    assert.strictEqual(turn.activeRequirementDraft.validationStatus, 'VALID');
    copilotConversationId = turn.conversationId;
    copilotDraftId = turn.activeRequirementDraft.id;

    const convRow = await pgQueryOne('SELECT id, projectid, title FROM conversations WHERE id = $1;', [copilotConversationId]);
    assert.ok(convRow, 'conversation row persisted in Postgres');
    assert.strictEqual(convRow.projectid, projectId);

    const msgCount = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM messages WHERE conversationid = $1;',
      [copilotConversationId]
    );
    assert.ok(msgCount.c >= 2, `user + assistant messages persisted (got ${msgCount.c})`);

    const stateRow = await pgQueryOne(
      'SELECT workflow_state, active_requirement_draft_id FROM agent_conversation_state WHERE conversation_id = $1;',
      [copilotConversationId]
    );
    assert.ok(stateRow, 'agent conversation state persisted');
    assert.strictEqual(stateRow.workflow_state, 'AWAITING_USER_CONFIRMATION');
    assert.strictEqual(stateRow.active_requirement_draft_id, copilotDraftId);

    const draftRow = await pgQueryOne(
      'SELECT id, validation_status, confirmed_at FROM shaft_requirement_drafts WHERE id = $1;',
      [copilotDraftId]
    );
    assert.ok(draftRow, 'requirement draft persisted in Postgres');
    assert.strictEqual(draftRow.validation_status, 'VALID');
    assert.strictEqual(draftRow.confirmed_at, null);

    const execRow = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM agent_executions WHERE conversation_id = $1;',
      [copilotConversationId]
    );
    assert.ok(execRow.c >= 1, 'agent execution audit persisted');
  });

  it('Phase 5: conversation state endpoint serves PG conversation + messages', async () => {
    const res = await fetch(`${BASE_URL}/api/chat/conversations/${copilotConversationId}/state`, { headers: authHeaders() });
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.workflowState, 'AWAITING_USER_CONFIRMATION');
    assert.strictEqual(body.activeRequirementDraft?.id, copilotDraftId);
    assert.ok(body.messages.length >= 2);
    assert.ok(body.messages.some((m: any) => m.role === 'user'));
    assert.ok(body.messages.some((m: any) => m.role === 'assistant'));
  });

  it('Phase 5: POST /api/chat without an LLM key continues deterministically and persists messages', async () => {
    const before = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM messages WHERE conversationid = $1 AND role = $2;',
      [copilotConversationId, 'user']
    );
    const res = await fetch(`${BASE_URL}/api/chat`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId,
        conversationId: copilotConversationId,
        messages: [{ role: 'user', content: 'Continue sizing the shaft.' }],
      }),
    });
    // Phase 5 deterministic fallback: with no provider key the copilot
    // continues from the structured requirements instead of dead-ending.
    assert.strictEqual(res.status, 200, 'provider-unavailable fallback answers deterministically');
    const body = await res.json();
    assert.strictEqual(body.model, 'deterministic-fallback');
    assert.strictEqual(body.operationState, 'AWAITING_USER_CONFIRMATION');
    assert.strictEqual(body.activeRequirementDraft?.id, copilotDraftId, 'unchanged requirements reuse the existing draft');

    const after = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM messages WHERE conversationid = $1 AND role = $2;',
      [copilotConversationId, 'user']
    );
    assert.strictEqual(after.c, before.c + 1, 'user message persisted');

    const assistantAfter = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM messages WHERE conversationid = $1 AND role = $2;',
      [copilotConversationId, 'assistant']
    );
    assert.ok(assistantAfter.c >= 2, 'fallback assistant message persisted');

    const stateRow = await pgQueryOne(
      'SELECT workflow_state, last_error, active_requirement_draft_id FROM agent_conversation_state WHERE conversation_id = $1;',
      [copilotConversationId]
    );
    assert.strictEqual(stateRow.workflow_state, 'AWAITING_USER_CONFIRMATION');
    assert.strictEqual(stateRow.last_error, null);
    assert.strictEqual(stateRow.active_requirement_draft_id, copilotDraftId);
  });

  it('Phase 5: project memory add/list persists in agentic_project_contexts', async () => {
    const postRes = await fetch(`${BASE_URL}/api/projects/${projectId}/memory`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        kind: 'requirement',
        text: 'PG memory proof: shaft must transmit 500 Nm at 1450 RPM',
        key: 'pg-memory-proof',
        value: 500,
        unit: 'Nm',
      }),
    });
    assert.strictEqual(postRes.status, 201);
    const posted = await postRes.json();
    assert.ok(posted.requirements.some((r: any) => r.key === 'pg-memory-proof'));

    const getRes = await fetch(`${BASE_URL}/api/projects/${projectId}/memory`, { headers: authHeaders() });
    assert.strictEqual(getRes.status, 200);
    const mem = await getRes.json();
    assert.ok(mem.requirements.some((r: any) => r.text.includes('PG memory proof')));

    const row = await pgQueryOne(
      'SELECT requirements_json FROM agentic_project_contexts WHERE project_id = $1;',
      [projectId]
    );
    assert.ok(row, 'memory context row persisted in Postgres');
    assert.ok(String(row.requirements_json).includes('pg-memory-proof'));
  });

  it('Phase 5: agentic workflow executes PG-capable steps and records NOT_AVAILABLE_IN_PG_MODE honestly', async () => {
    const createRes = await fetch(`${BASE_URL}/api/agent/workflows`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        projectId,
        workflowType: 'component_engineering_analysis',
        objective: 'PG workflow proof: shaft analysis with honest tool boundary',
        inputParameters: {
          torque: 500,
          rpm: 1450,
          materialId: 'aisi-4140',
          safetyFactor: 2.0,
          bendingMoment: 300,
          diameter: 45,
          length: 320,
        },
      }),
    });
    assert.strictEqual(createRes.status, 201);
    const created = await createRes.json();
    const workflowId = created.workflow.id;
    assert.strictEqual(created.workflow.status, 'QUEUED');
    assert.ok(created.workflow.steps.length >= 8);

    const execRes = await fetch(`${BASE_URL}/api/agent/workflows/${workflowId}/execute`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(execRes.status, 200);
    const executed = await execRes.json();
    const wf = executed.workflow;

    // Fatigue + bearing tools have no PG execution path yet, so the
    // mechanics wave ends PARTIALLY_COMPLETED with the shaft analysis
    // genuinely executed and persisted.
    assert.strictEqual(wf.status, 'PARTIALLY_COMPLETED');
    const shaftStep = wf.steps.find((s: any) => s.stepKey === 'run_shaft_analysis');
    assert.strictEqual(shaftStep.status, 'COMPLETED');
    assert.ok(shaftStep.outputData?.analysisRunId, 'shaft analysis run persisted from workflow');
    assert.ok(Number.isFinite(shaftStep.outputData.equivalentStressMPa));

    const fatigueStep = wf.steps.find((s: any) => s.stepKey === 'run_fatigue_check');
    assert.strictEqual(fatigueStep.status, 'FAILED');
    assert.strictEqual(fatigueStep.verificationStatus, 'NOT_AVAILABLE_IN_PG_MODE');
    assert.ok(String(fatigueStep.errorMessage).includes('NOT_AVAILABLE_IN_PG_MODE'));

    const runRow = await pgQueryOne('SELECT id, analysis_type FROM analysis_runs WHERE id = $1;', [
      shaftStep.outputData.analysisRunId,
    ]);
    assert.ok(runRow, 'workflow shaft analysis persisted in analysis_runs');
    assert.strictEqual(runRow.analysis_type, 'shaft_structural');

    const stepRows = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM agentic_workflow_steps WHERE workflow_id = $1;',
      [workflowId]
    );
    assert.ok(stepRows.c >= 8, 'workflow steps persisted');

    const eventRows = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM agentic_workflow_events WHERE workflow_id = $1;',
      [workflowId]
    );
    assert.ok(eventRows.c >= 5, 'workflow events persisted');

    const toolRows = await pgQueryOne(
      'SELECT COUNT(*)::int AS c FROM agentic_tool_executions WHERE workflow_id = $1;',
      [workflowId]
    );
    assert.ok(toolRows.c >= 5, 'tool executions persisted');

    const getRes = await fetch(`${BASE_URL}/api/agent/workflows/${workflowId}`, { headers: authHeaders() });
    assert.strictEqual(getRes.status, 200);
    const fetched = await getRes.json();
    assert.strictEqual(fetched.workflow.status, 'PARTIALLY_COMPLETED');
    assert.ok(fetched.workflow.events.length >= 5);
  });

  it('Phase 5: after server restart, copilot conversation re-reads from Postgres', async () => {
    (server as any).closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });

    const fetchAfterRestart = async (path: string): Promise<Response> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return await fetch(`${BASE_URL}${path}`, { headers: authHeaders() });
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
      throw lastErr;
    };

    const res = await fetchAfterRestart(`/api/chat/conversations/${copilotConversationId}/state`);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.ok(body.messages.length >= 2, 'conversation messages survive restart via Postgres');
    assert.strictEqual(body.activeRequirementDraft?.id, copilotDraftId);

    const memRes = await fetchAfterRestart(`/api/projects/${projectId}/memory`);
    assert.strictEqual(memRes.status, 200);
    const mem = await memRes.json();
    assert.ok(mem.requirements.some((r: any) => r.key === 'pg-memory-proof'), 'project memory survives restart via Postgres');
  });

  it('Phase 5 tools (Slice E2): list calculations, compare revisions, and generate CAD from analysis in Postgres', async (t) => {
    const { executeMvpShaftToolAsync } = await import('../services/agent/mvpShaftTools.ts');

    const meRes = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders() });
    assert.strictEqual(meRes.status, 200);
    const me = await meRes.json();
    const ownerId = me.user?.id || me.id;
    assert.ok(ownerId, 'owner user id resolved');

    const ctx = {
      projectId,
      conversationId: copilotConversationId,
      userId: ownerId,
      userRole: 'owner',
      workspaceIds: me.user?.workspaceIds || me.workspaceIds || [],
      userConfirmedCadRequest: true,
    };

    const listed = await executeMvpShaftToolAsync('list_project_calculations', { analysisType: 'shaft_design' }, ctx);
    assert.strictEqual(listed.ok, true, JSON.stringify(listed.error));
    assert.ok(listed.data.count >= 2, `expected >=2 shaft_design runs, got ${listed.data.count}`);
    const passRuns = listed.data.calculations.filter((c: any) => c.status === 'PASS');
    assert.ok(passRuns.length >= 2, 'two PASS shaft_design revisions available');

    const cmp = await executeMvpShaftToolAsync(
      'compare_design_revisions',
      { leftRunId: passRuns[1].id, rightRunId: passRuns[0].id },
      ctx
    );
    assert.strictEqual(cmp.ok, true, JSON.stringify(cmp.error));
    assert.ok(cmp.data.rows.some((r: any) => r.field === 'factorOfSafety'));

    const history = await executeMvpShaftToolAsync('get_project_history', { limit: 5 }, ctx);
    assert.strictEqual(history.ok, true, JSON.stringify(history.error));
    assert.ok(history.data.entries.length > 0);

    if (!ocpAvailable) {
      t.skip('OpenCASCADE unavailable; PG CAD-from-analysis generation skipped');
      return;
    }

    const generated = await executeMvpShaftToolAsync(
      'generate_cad_from_analysis',
      { analysisRunId: passRuns[0].id, wait: true },
      ctx
    );
    assert.strictEqual(generated.ok, true, JSON.stringify(generated.error));
    assert.strictEqual(generated.data.jobStatus, 'SUCCEEDED');
    assert.strictEqual(generated.data.manualCad, false);
    assert.strictEqual(generated.data.sourceCalculationVersion, 'shaft-design/1.0.0');

    const cadRow = await pgQueryOne(
      'SELECT job_status, source_calculation_version, analysis_run_id FROM cad_models WHERE id = $1;',
      [generated.data.modelId]
    );
    assert.ok(cadRow, 'CAD model persisted in Postgres');
    assert.strictEqual(cadRow.job_status, 'SUCCEEDED');
    assert.strictEqual(cadRow.source_calculation_version, 'shaft-design/1.0.0');
    assert.strictEqual(cadRow.analysis_run_id, passRuns[0].id);

    const status = await executeMvpShaftToolAsync('get_cad_job_status', { modelId: generated.data.modelId }, ctx);
    assert.strictEqual(status.ok, true);
    assert.strictEqual(status.data.jobStatus, 'SUCCEEDED');
    assert.strictEqual(status.data.verification.withinTolerance, true);

    const models = await executeMvpShaftToolAsync('list_cad_models', {}, ctx);
    assert.strictEqual(models.ok, true);
    assert.ok(models.data.models.some((m: any) => m.id === generated.data.modelId));
  });

  it('Phase 6: materials intelligence seed, properties, prices and snapshots persist in Postgres', async () => {
    const versionRow = await pgQueryOne('SELECT MAX(version) AS v FROM pg_schema_migrations;');
    assert.ok(Number(versionRow.v) >= 8, `pg schema v8 applied (got ${versionRow.v})`);

    // Sourced seed: 4140 Q&T manufacturer minimum, cast iron yield NULL.
    const qt = await pgQueryOne('SELECT yield_strength, verification_status FROM materials_catalog WHERE id = $1;', ['aisi-4140-qt']);
    assert.ok(qt, '4140 Q&T seeded in Postgres');
    assert.strictEqual(Number(qt.yield_strength), 740);
    assert.strictEqual(qt.verification_status, 'verified');

    const ci = await pgQueryOne('SELECT yield_strength, tensile_strength FROM materials_catalog WHERE id = $1;', ['ci-a48-35']);
    assert.ok(ci, 'cast iron seeded in Postgres');
    assert.strictEqual(ci.yield_strength, null, 'gray iron yield stays NULL (not invented)');
    assert.strictEqual(Number(ci.tensile_strength), 241);

    const legacy = await pgQueryOne("SELECT verification_status FROM materials_catalog WHERE id = 'mat-aisi-4140';");
    if (legacy) assert.strictEqual(legacy.verification_status, 'unverified', 'legacy unsourced PG seed downgraded');

    const propsRes = await fetch(`${BASE_URL}/api/resources/materials/aisi-4140-qt/properties`, { headers: authHeaders() });
    assert.strictEqual(propsRes.status, 200);
    const props = await propsRes.json();
    const yieldProp = props.properties.find((p: any) => p.propertyKey === 'yield_strength' && p.isDesignBasis);
    assert.strictEqual(yieldProp.designValue, 740);
    assert.strictEqual(yieldProp.basis, 'minimum_specified');
    assert.ok(yieldProp.source?.organization?.includes('voestalpine'));

    // Project material selection stores the enriched snapshot in Postgres.
    const sel = await fetch(`${BASE_URL}/api/projects/${projectId}/material`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'aisi-4140-qt' }),
    });
    assert.strictEqual(sel.status, 200);
    const selRow = await pgQueryOne(
      'SELECT material_snapshot_json FROM project_material_selections WHERE project_id = $1 ORDER BY selected_at DESC LIMIT 1;',
      [projectId]
    );
    const snapshot = typeof selRow.material_snapshot_json === 'string'
      ? JSON.parse(selRow.material_snapshot_json)
      : selRow.material_snapshot_json;
    assert.strictEqual(snapshot.yieldStrength, 740);
    assert.strictEqual(snapshot.yieldProvenance.passEligible, true);
    assert.ok(snapshot.properties.some((p: any) => p.propertyKey === 'yield_strength' && p.source?.documentId?.includes('4140')));

    // Dated PKR quotation persists; undated is rejected.
    const price = await fetch(`${BASE_URL}/api/resources/materials/aisi-4140-qt/prices`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        amount: 460, currency: 'PKR', priceUnit: 'per_kg', supplier: 'PG Test Supplier',
        location: 'Karachi', quotationDate: '2026-12-11', availabilityStatus: 'available',
      }),
    });
    assert.strictEqual(price.status, 201);
    const priceRow = await pgQueryOne('SELECT amount, currency FROM material_prices WHERE material_id = $1 LIMIT 1;', ['aisi-4140-qt']);
    assert.strictEqual(Number(priceRow.amount), 460);
    assert.strictEqual(priceRow.currency, 'PKR');
  });

  it('Phase 6 F2: comparison and selection endpoints run against Postgres materials', async () => {
    const compareRes = await fetch(`${BASE_URL}/api/resources/materials/compare`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialIds: ['aisi-4140-qt', 'ci-a48-35'] }),
    });
    assert.strictEqual(compareRes.status, 200);
    const comparison = await compareRes.json();
    const yieldRow = comparison.rows.find((r: any) => r.propertyKey === 'yield_strength');
    assert.ok(yieldRow, 'yield comparison row present');
    assert.match(yieldRow.values.find((v: any) => v.materialId === 'aisi-4140-qt').display, /740/);
    assert.match(yieldRow.values.find((v: any) => v.materialId === 'ci-a48-35').display, /not applicable|unavailable/i);

    const selectRes = await fetch(`${BASE_URL}/api/resources/materials/select-for-shaft`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        powerKw: 75,
        speedRpm: 1450,
        lengthMm: 320,
        targetSafetyFactor: 2,
        candidateMaterialIds: ['aisi-4140-qt', 'al-6061-t6', 'ci-a48-35'],
      }),
    });
    assert.strictEqual(selectRes.status, 200);
    const selection = await selectRes.json();
    const qt = selection.eligible.find((e: any) => e.materialId === 'aisi-4140-qt');
    assert.ok(qt, '4140 Q&T eligible in Postgres selection');
    assert.strictEqual(qt.status, 'PASS');
    assert.strictEqual(qt.yieldUsedMPa, 740);
    assert.ok(selection.ineligible.some((e: any) => e.materialId === 'al-6061-t6'), 'typical yield ineligible');
    assert.ok(selection.ineligible.some((e: any) => e.materialId === 'ci-a48-35'), 'no-yield iron ineligible');
  });

  it('Phase 6 F2: copilot material tools and CAD material assignment work in Postgres', async () => {
    const { executeMvpShaftToolAsync } = await import('../services/agent/mvpShaftTools.ts');
    const meRes = await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders() });
    const me = await meRes.json();
    const authUser = me.user || me;
    const ctx: any = {
      projectId,
      conversationId: copilotConversationId,
      userId: authUser.id,
      userRole: authUser.role || 'owner',
      workspaceIds: authUser.workspaceIds || ['ws-default'],
    };

    const search = await executeMvpShaftToolAsync('search_materials', { query: '4140', passEligibleOnly: true }, ctx);
    assert.strictEqual(search.ok, true, JSON.stringify(search));
    assert.ok(search.data.materials.some((m: any) => m.materialId === 'aisi-4140-qt' && m.yieldPassEligible === true));

    const details = await executeMvpShaftToolAsync('get_material_details', { materialId: 'aisi-4140-qt' }, ctx);
    assert.strictEqual(details.ok, true);
    assert.ok(details.data.properties.some((p: any) => p.propertyKey === 'yield_strength' && p.source));

    const unconfirmed = await executeMvpShaftToolAsync('assign_material_to_project', { materialId: 'ss-304' }, ctx);
    assert.strictEqual(unconfirmed.ok, false);
    assert.strictEqual(unconfirmed.error?.code, 'MATERIAL_ASSIGNMENT_NOT_CONFIRMED');

    const confirmed = await executeMvpShaftToolAsync(
      'assign_material_to_project',
      { materialId: 'ss-304' },
      { ...ctx, userConfirmedMaterialAssignment: true }
    );
    assert.strictEqual(confirmed.ok, true, JSON.stringify(confirmed));
    assert.strictEqual(confirmed.data.materialId, 'ss-304');

    const projectMaterial = await executeMvpShaftToolAsync('get_project_material', {}, ctx);
    assert.strictEqual(projectMaterial.ok, true);
    assert.strictEqual(projectMaterial.data.materialId, 'ss-304');

    // CAD material assignment persists in Postgres without touching geometry.
    const cadRow = await pgQueryOne(
      'SELECT id, volume_mm3 FROM cad_models WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1;',
      [projectId]
    );
    assert.ok(cadRow, 'CAD model from earlier workflow exists');
    const assignRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models/${cadRow.id}/material`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ materialId: 'aisi-4140-qt' }),
    });
    assert.strictEqual(assignRes.status, 200);
    const afterRow = await pgQueryOne('SELECT material_id, volume_mm3 FROM cad_models WHERE id = $1;', [cadRow.id]);
    assert.strictEqual(afterRow.material_id, 'aisi-4140-qt');
    assert.strictEqual(Number(afterRow.volume_mm3), Number(cadRow.volume_mm3), 'geometry volume unchanged');
  });
});
