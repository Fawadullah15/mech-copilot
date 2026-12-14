import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { AgentOrchestrator } from '../services/agent/agentOrchestrator.ts';
import { LLMProviderError, type LLMProvider } from '../services/providers/types.ts';

/**
 * Phase 5: when the AI provider is unavailable (not configured, rate
 * limited, timeout), the copilot must continue deterministically —
 * collect requirements, ask for missing inputs, and validate complete
 * requirements into a confirmable draft — instead of dead-ending.
 */
function createFailingProvider(code: 'AI_NOT_CONFIGURED' | 'RATE_LIMIT' | 'TIMEOUT'): LLMProvider {
  const fail = async () => {
    throw new LLMProviderError(code, `Simulated provider failure (${code})`, 'gemini', 503, true);
  };
  return {
    name: 'gemini',
    generateTurn: fail,
    continueWithToolResults: fail,
    getStatus: async () => ({
      provider: 'gemini',
      status: 'unconfigured',
      displayStatus: 'Provider unavailable (simulated)',
      model: 'none',
      verified: false,
    }),
  };
}

describe('Phase 5: deterministic fallback when the AI provider is unavailable', () => {
  let server: Server;
  const PORT = 3097;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let ownerUser: any;
  let projectId = '';

  before(async () => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    authToken = session.token;
    ownerUser = session.user;
    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });
    const nowIso = new Date().toISOString();
    const p = await (
      await fetch(`${BASE_URL}/api/projects`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          id: 'proj-fallback-shaft',
          name: 'Fallback Shaft Project',
          description: 'Deterministic fallback verification',
          type: 'shaft',
          status: 'active',
          progress: 0,
          lastModified: nowIso,
          created: nowIso,
          parameters: {},
          tags: ['phase5'],
        }),
      })
    ).json();
    projectId = p.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('collects requirements and asks for missing inputs without the provider', async () => {
    const orchestrator = new AgentOrchestrator(() => createFailingProvider('AI_NOT_CONFIGURED'));
    const result = await orchestrator.handleUserTurn({
      userMessage: 'Design a solid steel shaft for 75 kW at 1450 RPM with a factor of safety of 2 and length 320 mm.',
      projectId,
      authUser: ownerUser,
    });
    assert.strictEqual(result.model, 'deterministic-fallback');
    assert.ok(result.assistantMessage.includes('deterministic mode'));
    assert.ok(result.requirements, 'requirements block present');
    assert.ok(result.requirements!.missing.includes('material'), 'material reported missing');
    assert.ok(result.requirements!.questions.length > 0, 'focused question asked');
    assert.strictEqual(result.requirements!.fields.power?.value, 75);
    assert.strictEqual(result.requirements!.fields.speed?.value, 1450);
    assert.strictEqual(result.savedAnalysisRunId, null, 'no calculation claimed without inputs');
  });

  it('validates complete requirements into a confirmable draft without the provider', async () => {
    const orchestrator = new AgentOrchestrator(() => createFailingProvider('RATE_LIMIT'));
    const first = await orchestrator.handleUserTurn({
      userMessage: 'Design a shaft for 75 kW at 1450 RPM, factor of safety 2, length 320 mm, diameter 45 mm.',
      projectId,
      authUser: ownerUser,
    });
    const second = await orchestrator.handleUserTurn({
      userMessage: 'Use AISI 4140, yield strength 655 MPa.',
      projectId,
      conversationId: first.conversationId,
      authUser: ownerUser,
    });
    assert.strictEqual(second.model, 'deterministic-fallback');
    assert.ok(second.activeRequirementDraft, 'validated draft created');
    assert.strictEqual(second.activeRequirementDraft.validationStatus, 'VALID');
    assert.ok(second.toolsExecuted.some((t) => t.tool === 'validate_shaft_requirements' && t.ok));
    assert.ok(second.assistantMessage.includes('Run shaft analysis'));
  });

  it('executes the calculation and CAD generation on explicit intent without the provider', async () => {
    const orchestrator = new AgentOrchestrator(() => createFailingProvider('TIMEOUT'));
    const first = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'Design a shaft for 75 kW at 1450 RPM, factor of safety 2, length 320 mm, diameter 45 mm. Use AISI 4140 with yield strength 655 MPa confirmed.',
    });
    assert.ok(first.activeRequirementDraft, 'draft validated');
    const run = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      conversationId: first.conversationId,
      userMessage: 'Please run the calculation and save the result.',
    });
    assert.ok(run.savedAnalysisRunId, 'calculation executed and saved');
    assert.strictEqual(run.workflowState, 'RESULT_SAVED');
    const torque = run.activeCalculationResult?.result?.torqueNm ?? run.activeCalculationResult?.torqueNm;
    if (typeof torque === 'number') {
      assert.ok(Math.abs(torque - 493.93) < 0.5, `torque ${torque} ≈ 493.93`);
    }
    const cad = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      conversationId: first.conversationId,
      userMessage: 'Generate the 3D model of this shaft.',
    });
    assert.ok(cad.generatedCadModel, 'CAD generation executed');
    assert.ok(cad.toolsExecuted.some((t) => t.tool === 'generate_cad_from_analysis' && t.ok));
  });

  it('does not fall back for non-availability provider errors', async () => {
    const safetyProvider: LLMProvider = {
      name: 'gemini',
      generateTurn: async () => {
        throw new LLMProviderError('SAFETY_BLOCKED', 'Blocked by safety filter', 'gemini', 400, false);
      },
      continueWithToolResults: async () => {
        throw new LLMProviderError('SAFETY_BLOCKED', 'Blocked by safety filter', 'gemini', 400, false);
      },
      getStatus: async () => ({
        provider: 'gemini',
        status: 'connected',
        displayStatus: 'Gemini Connected (Mocked)',
        model: 'gemini-3.8-flash',
        verified: true,
      }),
    };
    const orchestrator = new AgentOrchestrator(() => safetyProvider);
    await assert.rejects(
      () => orchestrator.handleUserTurn({ userMessage: 'Design a shaft for 75 kW at 1450 RPM.', projectId, authUser: ownerUser }),
      /Blocked by safety filter/
    );
  });
});
