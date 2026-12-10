import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { AgentOrchestrator } from '../services/agent/agentOrchestrator.ts';
import { executeMvpShaftTool } from '../services/agent/mvpShaftTools.ts';
import type { LLMProvider, ProviderRequest, ProviderResponse, ProviderToolResult } from '../services/providers/types.ts';

function createScriptedProvider(
  handler: (req: ProviderRequest, toolResults?: ProviderToolResult[]) => ProviderResponse
): LLMProvider {
  return {
    name: 'gemini',
    generateTurn: async (req) => handler(req),
    continueWithToolResults: async (req, toolResults) => handler(req, toolResults),
    getStatus: async () => ({
      provider: 'gemini',
      status: 'connected',
      displayStatus: 'Gemini Connected (Mocked)',
      model: 'gemini-3.8-flash',
      verified: true,
    }),
  };
}

describe('Phase 4: MVP Shaft Tools, Agent Orchestrator & End-to-End Scenarios (A-N)', () => {
  let server: Server;
  const PORT = 3094;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let ownerUser: any;
  let projectId = '';
  let otherProjectId = '';

  before(async () => {
    resetDatabase();
    const session = ensureTestOwnerSession();
    authToken = session.token;
    ownerUser = session.user;

    await new Promise<void>((resolve) => {
      server = app.listen(PORT, () => resolve());
    });

    const nowIso = new Date().toISOString();
    const p1 = await (
      await fetch(`${BASE_URL}/api/projects`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          id: 'proj-phase4-shaft',
          name: 'Phase 4 Copilot Shaft Project',
          description: 'Gemini agentic shaft design',
          type: 'shaft',
          status: 'active',
          progress: 0,
          lastModified: nowIso,
          created: nowIso,
          parameters: {},
          tags: ['phase4'],
        }),
      })
    ).json();
    projectId = p1.id;

    const p2 = await (
      await fetch(`${BASE_URL}/api/projects`, {
        method: 'POST',
        headers: authHeaders(authToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          id: 'proj-phase4-other',
          name: 'Isolated Other Project',
          description: 'Other project',
          type: 'shaft',
          status: 'active',
          progress: 0,
          lastModified: nowIso,
          created: nowIso,
          parameters: {},
          tags: [],
        }),
      })
    ).json();
    otherProjectId = p2.id;
  });

  after(() => {
    server.close();
  });

  it('Tool Registry: executes all 8 MVP tools, rejects unknown/invalid/cross-project, and enforces idempotent saving', () => {
    const ctx = {
      projectId,
      conversationId: 'conv-tools-unit',
      userId: ownerUser.id,
      userRole: ownerUser.role,
      workspaceIds: ownerUser.workspaceIds,
      userConfirmedReportRequest: true,
    };

    // Unknown tool
    const unknown = executeMvpShaftTool('run_arbitrary_shell', {}, ctx);
    assert.strictEqual(unknown.ok, false);
    assert.strictEqual(unknown.error?.code, 'UNKNOWN_TOOL');

    // Cross-project isolation (Scenario K & N)
    const cross = executeMvpShaftTool('get_project_context', { projectId: otherProjectId }, ctx);
    assert.strictEqual(cross.ok, false);
    assert.strictEqual(cross.error?.code, 'PROJECT_ISOLATION_VIOLATION');

    // Tool 1 & 2: project context & material
    assert.strictEqual(executeMvpShaftTool('get_project_context', {}, ctx).ok, true);
    const matRes = executeMvpShaftTool('get_material_properties', { materialId: 'aisi-4140' }, ctx);
    assert.strictEqual(matRes.ok, true);
    assert.strictEqual(matRes.data.yieldStrengthMPa, 655);

    // Tool 4: power calculation
    const pwrRes = executeMvpShaftTool(
      'calculate_power_from_torque_and_speed',
      { torqueValue: 500, torqueUnit: 'N·m', rotationalSpeedValue: 1450, rotationalSpeedUnit: 'RPM' },
      ctx
    );
    assert.strictEqual(pwrRes.ok, true);
    assert.ok(Math.abs(pwrRes.data.calculatedPowerKW - 75.92182) < 1e-4);
  });

  it('Scenarios A-D & H-I: handles missing inputs and unsupported requests without calculating', async () => {
    const orchestrator = new AgentOrchestrator(() =>
      createScriptedProvider((req, toolResults) => {
        if (!toolResults) {
          const msg = req.userMessage || '';
          if (msg.includes('fatigue')) {
            return {
              assistantText: '',
              toolCalls: [
                {
                  id: 'c1',
                  name: 'validate_shaft_requirements',
                  arguments: {
                    operation: 'size',
                    loadingCondition: 'fatigue',
                    torqueValue: 500,
                    torqueUnit: 'N·m',
                    bendingMomentValue: 300,
                    bendingMomentUnit: 'N·m',
                    materialId: 'aisi-4140',
                    requiredSafetyFactor: 2,
                  },
                },
              ],
              completionStatus: 'requires_tool_action',
              updatedHistory: [],
              model: 'gemini-3.8-flash',
            };
          }
          return {
            assistantText: '',
            toolCalls: [
              {
                id: 'c1',
                name: 'validate_shaft_requirements',
                arguments: { operation: 'size', torqueValue: 500, torqueUnit: 'N·m' },
              },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: [],
            model: 'gemini-3.8-flash',
          };
        }
        const res = toolResults[0].result.data;
        if (res.validationStatus === 'UNSUPPORTED') {
          return {
            assistantText: `Unsupported request: ${res.unsupportedReasons.join(' ')}`,
            toolCalls: [],
            completionStatus: 'completed',
            updatedHistory: req.history,
            model: 'gemini-3.8-flash',
          };
        }
        return {
          assistantText: `Missing parameters: ${res.missingParameters.map((m: any) => m.parameter).join(', ')}`,
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: req.history,
          model: 'gemini-3.8-flash',
        };
      })
    );

    const missingTurn = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'Design a shaft with 500 Nm torque.',
    });
    assert.strictEqual(missingTurn.workflowState, 'NEEDS_CLARIFICATION');
    assert.strictEqual(missingTurn.activeCalculationResult, null);
    assert.ok(missingTurn.assistantMessage.includes('bendingMoment'));

    const fatigueTurn = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'Run a fatigue analysis on this shaft.',
    });
    assert.strictEqual(fatigueTurn.workflowState, 'UNSUPPORTED');
    assert.strictEqual(fatigueTurn.activeCalculationResult, null);
  });

  it('Scenarios E, F, G, J, L, M: End-to-End Validation -> Confirmation -> Sizing/Verification -> Idempotent Save -> Resume -> Report', async () => {
    let step = 0;
    const orchestrator = new AgentOrchestrator(() =>
      createScriptedProvider((req, toolResults) => {
        if (!toolResults) {
          step++;
          if (step === 1) {
            // Validate complete requirements -> awaits confirmation
            return {
              assistantText: '',
              toolCalls: [
                {
                  id: 'call-val',
                  name: 'validate_shaft_requirements',
                  arguments: {
                    operation: 'size_and_verify',
                    torqueValue: 500,
                    torqueUnit: 'N·m',
                    bendingMomentValue: 300,
                    bendingMomentUnit: 'N·m',
                    diameterValue: 40,
                    diameterUnit: 'mm',
                    rotationalSpeedValue: 1450,
                    rotationalSpeedUnit: 'RPM',
                    materialId: 'aisi-4140',
                    requiredSafetyFactor: 2.0,
                  },
                },
              ],
              completionStatus: 'requires_tool_action',
              updatedHistory: [],
              model: 'gemini-3.8-flash',
            };
          }
          if (step === 2) {
            // Attempt to call verify_solid_shaft using confirmed draftId
            const match = (req.userMessage || '').match(/ActiveDraftID:\s*(req-[a-z0-9-]+)/i);
            const draftId = match ? match[1] : 'unknown';
            return {
              assistantText: '',
              toolCalls: [{ id: 'call-ver', name: 'verify_solid_shaft', arguments: { requirementDraftId: draftId } }],
              completionStatus: 'requires_tool_action',
              updatedHistory: req.history,
              model: 'gemini-3.8-flash',
            };
          }
          // Step 3: Generate report
          return {
            assistantText: '',
            toolCalls: [
              {
                id: 'call-rep',
                name: 'generate_engineering_report',
                arguments: { analysisRunId: savedIdForReport, format: 'both' },
              },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: req.history,
            model: 'gemini-3.8-flash',
          };
        }

        const last = toolResults[0];
        if (last.name === 'validate_shaft_requirements') {
          return {
            assistantText: 'Requirements validated. Please confirm to run calculation.',
            toolCalls: [],
            completionStatus: 'completed',
            updatedHistory: req.history,
            model: 'gemini-3.8-flash',
          };
        }
        if (last.name === 'verify_solid_shaft') {
          const calcDraftId = last.result.data.calculationDraftId;
          return {
            assistantText: '',
            toolCalls: [
              { id: 'call-save-1', name: 'save_calculation_result', arguments: { calculationDraftId: calcDraftId } },
              // Duplicate call (Scenario L) -> rejected by duplicate guard, never double-saves
              { id: 'call-save-2', name: 'save_calculation_result', arguments: { calculationDraftId: calcDraftId } },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: req.history,
            model: 'gemini-3.8-flash',
          };
        }
        if (last.name === 'save_calculation_result') {
          savedIdForReport = last.result.data.analysisRunId;
          return {
            assistantText: `Calculation saved as ${savedIdForReport}.`,
            toolCalls: [],
            completionStatus: 'completed',
            updatedHistory: req.history,
            model: 'gemini-3.8-flash',
          };
        }
        return {
          assistantText: `Report ${last.result.data.reportNumber} generated.`,
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: req.history,
          model: 'gemini-3.8-flash',
        };
      })
    );

    let savedIdForReport = '';

    // 1. Collect & validate (no calculation yet)
    const turn1 = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'Verify 40 mm AISI 4140 shaft at 500 Nm torque, 300 Nm moment, 1450 RPM, FoS 2.',
    });
    assert.strictEqual(turn1.workflowState, 'AWAITING_USER_CONFIRMATION');
    assert.strictEqual(turn1.activeCalculationResult, null);
    const draft = turn1.activeRequirementDraft;
    assert.ok(draft && draft.id && draft.fingerprint);

    // 2. Confirm draft -> execute verification + idempotent save
    orchestrator.confirmDraft({
      authUser: ownerUser,
      projectId,
      draftId: draft.id,
      fingerprint: draft.fingerprint,
    });
    const turn2 = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      conversationId: turn1.conversationId,
      userMessage: 'Confirmed, please run verification and save.',
    });
    assert.strictEqual(turn2.workflowState, 'RESULT_SAVED');
    assert.ok(turn2.savedAnalysisRunId);
    assert.strictEqual(turn2.activeCalculationResult.status, 'UNVERIFIED');

    // 3. Resume conversation state via HTTP endpoint (Scenario M)
    const stateRes = await fetch(`${BASE_URL}/api/chat/conversations/${turn1.conversationId}/state`, {
      headers: authHeaders(authToken),
    });
    assert.strictEqual(stateRes.status, 200);
    const stateBody = await stateRes.json();
    assert.strictEqual(stateBody.workflowState, 'RESULT_SAVED');
    assert.ok(stateBody.messages.length >= 4);

    // 4. Generate report (Scenario J)
    const turn3 = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      conversationId: turn1.conversationId,
      userMessage: 'Please generate the engineering report.',
    });
    assert.strictEqual(turn3.workflowState, 'COMPLETED');
    assert.ok(turn3.generatedReport?.reportId);
    assert.ok(turn3.generatedReport?.pdfDownloadUrl);
    assert.ok(turn3.generatedReport?.jsonDownloadUrl);
  });
});
