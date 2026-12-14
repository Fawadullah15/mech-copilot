import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Phase 5 brief §13 end-to-end workflow, driven through the real
 * AgentOrchestrator with a scripted mock provider (no real Gemini calls;
 * isolated test database only). The mock provider plays the model's role:
 * it requests tool calls, while requirements extraction, corrections,
 * stale invalidation, calculation, CAD generation and persistence are all
 * executed by production code.
 *
 * Steps that need a live browser (rendered CAD preview pixels) are covered
 * at API level here: the generated CAD model record, its tessellation
 * payload availability and export references are asserted instead.
 */

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-copilot-e2e-'));
process.env.TEST_DATABASE_URL = ':memory:';
process.env.TEST_DATA_DIR = TMP_DIR;
process.env.NODE_ENV = 'test';

const { default: app } = await import('../app.js');
const { getDb } = await import('../db/client.js');
const { runMigrations } = await import('../db/migrations.js');
const { AgentOrchestrator } = await import('../services/agent/agentOrchestrator.js');
const { ensureTestOwnerSession, authHeaders } = await import('./testAuthHelper.js');
const { getOcpAvailability } = await import('./ocpTestHelper.js');

runMigrations();

const EXPECTED_TORQUE_NM = (60 * 75000) / (2 * Math.PI * 1450); // 493.929...

function makeScriptedProvider(capture: { runId: string | null; torqueNm: number | null; fos: number | null }) {
  return {
    name: 'gemini' as const,
    getStatus: async () => ({ configured: true, available: true, model: 'mock-gemini' }),
    generateTurn: async (req: any) => {
      // The orchestrator prepends bracketed context; branch on the user's own text (last line).
      const msg: string = String(req.userMessage || '').split('\n').pop() || '';
      const base = { completionStatus: 'completed', updatedHistory: req.history || [], model: 'mock-gemini' };
      if (/yield strength 655/i.test(msg)) {
        return {
          ...base,
          assistantText: '',
          completionStatus: 'requires_tool_action',
          toolCalls: [
            {
              id: 'tc-run-design',
              name: 'run_shaft_design',
              arguments: {
                powerKw: 75,
                speedRpm: 1450,
                diameterMm: 45,
                lengthMm: 320,
                manualYieldStrengthMPa: 655,
                manualMaterialName: 'AISI 4140',
                targetSafetyFactor: 2,
                criterion: 'von_mises',
              },
            },
          ],
        };
      }
      if (/3d model/i.test(msg)) {
        return {
          ...base,
          assistantText: '',
          completionStatus: 'requires_tool_action',
          toolCalls: [
            {
              id: 'tc-cad',
              name: 'generate_cad_model',
              arguments: {
                diameterMm: 45,
                lengthMm: 320,
                analysisRunId: capture.runId || undefined,
                provenance: 'ENGINEERING_SELECTED',
              },
            },
          ],
        };
      }
      if (/aisi 4140/i.test(msg)) {
        return {
          ...base,
          assistantText: '',
          completionStatus: 'requires_tool_action',
          toolCalls: [
            {
              id: 'tc-validate',
              name: 'validate_shaft_requirements',
              arguments: {
                operation: 'size_and_verify',
                powerValue: 75,
                powerUnit: 'kW',
                rotationalSpeedValue: 1450,
                rotationalSpeedUnit: 'RPM',
                diameterValue: 45,
                diameterUnit: 'mm',
                materialId: 'aisi-4140',
                requiredSafetyFactor: 2,
              },
            },
          ],
        };
      }
      if (/explain/i.test(msg)) {
        return {
          ...base,
          assistantText:
            `The deterministic calculation gives torque ${capture.torqueNm?.toFixed(2)} Nm at 1450 RPM. ` +
            `The equivalent stress is below the allowable for the target factor of safety of 2, so the static check passes. ` +
            `Fatigue, stress concentrations and deflection were not evaluated.`,
          toolCalls: [],
        };
      }
      if (/change the speed/i.test(msg)) {
        return {
          ...base,
          assistantText: 'Speed updated to 1500 RPM.',
          toolCalls: [],
        };
      }
      return {
        ...base,
        assistantText: 'I have the power, speed, factor of safety and length. Which material should I use?',
        toolCalls: [],
      };
    },
    continueWithToolResults: async (req: any, results: any[]) => {
      const base = { completionStatus: 'completed', updatedHistory: req.history || [], model: 'mock-gemini', toolCalls: [] };
      const first = results?.[0];
      if (first?.name === 'run_shaft_design' && first.result?.ok) {
        capture.runId = first.result.data.runId;
        capture.torqueNm = first.result.data.torqueNm;
        capture.fos = first.result.data.factorOfSafety?.actual;
        return {
          ...base,
          assistantText:
            `Calculation complete: torque ${first.result.data.torqueNm.toFixed(2)} Nm, ` +
            `factor of safety ${first.result.data.factorOfSafety.actual.toFixed(2)} against a target of 2. ` +
            `Status ${first.result.data.status}. The result is saved to the project.`,
        };
      }
      if (first?.name === 'generate_cad_model') {
        return {
          ...base,
          assistantText: first.result?.ok
            ? `CAD model ${first.result.data.revisionCode} generated from the saved analysis. Geometry validity is separate from mechanical safety.`
            : `CAD generation could not complete: ${first.result?.error?.message || 'unknown error'}`,
        };
      }
      if (first?.name === 'validate_shaft_requirements') {
        return {
          ...base,
          assistantText:
            'Requirements recorded. The catalog properties for AISI 4140 are unverified, so please confirm the yield strength to use before I run a verified calculation.',
        };
      }
      return { ...base, assistantText: 'Done.' };
    },
  };
}

describe('Phase 5 E2E: natural-language shaft design → calculation → CAD → correction → restart', () => {
  let server: http.Server;
  let BASE_URL = '';
  let user: any;
  let token = '';
  let projectId = '';
  let conversationId = '';
  const capture: { runId: string | null; torqueNm: number | null; fos: number | null } = {
    runId: null,
    torqueNm: null,
    fos: null,
  };

  async function startServer() {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        BASE_URL = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  }

  before(async () => {
    await startServer();
    const s = ensureTestOwnerSession('e2e@test.local', 'StrongPass123!', 'E2E Engineer');
    user = s.user;
    token = s.token;
    const res = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'E2E Shaft Project' }),
    });
    assert.strictEqual(res.status, 201);
    const body = await res.json();
    projectId = body.id || body.project?.id;
    assert.ok(projectId, 'project created');
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('runs the full brief workflow with deterministic requirements, calculation, CAD, stale invalidation and persistence', async () => {
    const orch = new AgentOrchestrator(() => makeScriptedProvider(capture) as any);
    const turn = (userMessage: string) =>
      orch.handleUserTurn({
        authUser: user,
        projectId,
        conversationId: conversationId || undefined,
        userMessage,
      });

    // Steps 2-5: NL request → extraction → missing material question
    const t1 = await turn(
      'I need a solid steel shaft for a machine operating at 75 kW and 1450 RPM. It should have a factor of safety of 2. I want a shaft length of 320 mm.'
    );
    conversationId = t1.conversationId;
    assert.ok(conversationId);
    assert.strictEqual(t1.requirements?.fields.power?.value, 75);
    assert.strictEqual(t1.requirements?.fields.power?.provenance, 'USER_PROVIDED');
    assert.strictEqual(t1.requirements?.fields.speed?.value, 1450);
    assert.strictEqual(t1.requirements?.fields.targetSafetyFactor?.value, 2);
    assert.strictEqual(t1.requirements?.fields.length?.value, 320);
    assert.ok(t1.requirements?.missing.includes('material'), 'material identified as missing');
    assert.ok(t1.requirements?.questions.some((q) => /grade|yield/i.test(q)), 'focused material question asked');
    assert.ok(/material/i.test(t1.assistantMessage));

    // Step 5-6: provide material + diameter → draft with field provenance;
    // unverified catalog properties keep material "missing" until Sy confirmed
    const t2 = await turn('Use AISI 4140, diameter 45 mm');
    assert.strictEqual((t2.requirements?.fields.material?.value as any)?.materialId, 'aisi-4140');
    assert.strictEqual(t2.requirements?.fields.diameter?.value, 45);
    assert.ok(t2.requirements?.missing.includes('material'), 'unverified catalog Sy still needs confirmation');
    const validateTool = t2.toolsExecuted.find((x) => x.tool === 'validate_shaft_requirements');
    assert.ok(validateTool?.ok, 'validate_shaft_requirements executed');
    assert.strictEqual(validateTool.dataSummary.fieldProvenance.power.provenance, 'USER_PROVIDED');
    assert.strictEqual(validateTool.dataSummary.fieldProvenance.material.provenance, 'MATERIAL_DATABASE');
    const draftRow = getDb()
      .prepare('SELECT payload_json FROM shaft_requirement_drafts WHERE id = ?;')
      .get(validateTool.dataSummary.requirementDraftId) as any;
    assert.ok(JSON.parse(draftRow.payload_json).fieldProvenance, 'fieldProvenance persisted on draft');

    // Steps 6-9: confirm Sy → deterministic calculation → PASS, saved
    const t3 = await turn('Use yield strength 655 MPa and run the shaft design calculation');
    assert.deepStrictEqual(t3.requirements?.missing, [], 'requirements complete after Sy confirmation');
    assert.ok(t3.savedAnalysisRunId, 'analysis saved');
    assert.strictEqual(t3.savedAnalysisRunId, capture.runId);
    assert.ok(Math.abs((capture.torqueNm || 0) - EXPECTED_TORQUE_NM) < 0.01, `torque ${capture.torqueNm} ≈ ${EXPECTED_TORQUE_NM}`);
    assert.strictEqual((t3.activeCalculationResult as any)?.status, 'PASS');
    assert.notStrictEqual(t3.proseVerification?.status, 'RESULT_UNVERIFIED', 'prose numbers match tool output');
    const runRow = getDb()
      .prepare('SELECT analysis_type, is_outdated FROM analysis_runs WHERE id = ?;')
      .get(capture.runId) as any;
    assert.strictEqual(runRow.analysis_type, 'shaft_design');
    assert.strictEqual(runRow.is_outdated, 0);

    // Step 9: explanation uses actual results
    const t4 = await turn('Explain the result');
    assert.ok(t4.assistantMessage.includes(EXPECTED_TORQUE_NM.toFixed(2).slice(0, 5)));
    assert.notStrictEqual(t4.proseVerification?.status, 'RESULT_UNVERIFIED');

    // Steps 10-12: CAD generation through the real pipeline
    const ocp = getOcpAvailability();
    const t5 = await turn('Generate the 3D model of this shaft');
    if (ocp.available) {
      assert.ok(t5.generatedCadModel, 'CAD model generated');
      assert.strictEqual(t5.generatedCadModel.revisionCode, 'CAD-REV-1');
      assert.strictEqual(t5.generatedCadModel.validationStatus, 'VALIDATED');
      const cadRow = getDb()
        .prepare('SELECT job_status, revision_code FROM cad_models WHERE id = ?;')
        .get(t5.generatedCadModel.cadModelId) as any;
      assert.strictEqual(cadRow.job_status, 'SUCCEEDED');
      assert.strictEqual(cadRow.revision_code, 'CAD-REV-1');
    } else {
      const cadTool = t5.toolsExecuted.find((x) => x.tool === 'generate_cad_model');
      assert.ok(cadTool && !cadTool.ok, 'CAD failure is structured, never faked');
      assert.ok(!t5.generatedCadModel);
    }

    // Correction → stale invalidation
    const t6 = await turn('Change the speed to 1500 RPM');
    assert.ok(t6.requirements?.changedFields.includes('speed'));
    assert.strictEqual(t6.requirements?.fields.speed?.value, 1500);
    assert.ok(t6.requirements?.staleAnalysisRunIds.includes(capture.runId!), 'previous run flagged stale');
    assert.ok(/outdated/i.test(t6.assistantMessage), 'stale state stated to the user');
    assert.strictEqual(t6.activeCalculationResult, null, 'stale result not presented as current');
    const staleRow = getDb()
      .prepare('SELECT is_outdated FROM analysis_runs WHERE id = ?;')
      .get(capture.runId) as any;
    assert.strictEqual(staleRow.is_outdated, 1, 'run marked outdated in DB');

    // Steps 13-16: restart (close + re-listen, fresh orchestrator) → retained
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await startServer();
    const stateRes = await fetch(`${BASE_URL}/api/chat/conversations/${conversationId}/state`, {
      headers: authHeaders(token),
    });
    assert.strictEqual(stateRes.status, 200);
    const state = await stateRes.json();
    assert.strictEqual(state.requirements?.fields?.speed?.value, 1500, 'requirements retained after restart');
    assert.strictEqual(state.requirements?.fields?.power?.value, 75);
    assert.ok(state.messages.length >= 12, `conversation retained (${state.messages.length} messages)`);

    const analysesRes = await fetch(`${BASE_URL}/api/projects/${projectId}/analyses`, {
      headers: authHeaders(token),
    });
    assert.strictEqual(analysesRes.status, 200);
    const analyses = await analysesRes.json();
    const saved = (analyses.analyses || []).find((a: any) => a.id === capture.runId);
    assert.ok(saved, 'saved analysis retained after restart');
    assert.strictEqual(saved.isOutdated, true, 'stale flag retained');

    if (ocp.available) {
      const cadRes = await fetch(`${BASE_URL}/api/projects/${projectId}/cad-models`, {
        headers: authHeaders(token),
      });
      assert.strictEqual(cadRes.status, 200);
      const cadBody = await cadRes.json();
      const models = cadBody.models || cadBody.cadModels || cadBody;
      assert.ok(Array.isArray(models) && models.some((m: any) => m.revisionCode === 'CAD-REV-1'), 'CAD model retained');
    }
  });
});
