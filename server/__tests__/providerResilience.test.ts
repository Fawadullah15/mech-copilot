import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';
import { withTransientRetry, isTransientProviderError } from '../services/providers/retry.ts';
import { classifyGeminiError, GeminiInteractionsProvider } from '../services/providers/geminiProvider.ts';
import { classifyOpenAIError } from '../services/providers/openaiProvider.ts';
import { LLMProviderError, type LLMProvider, type ProviderRequest, type ProviderResponse, type ProviderToolResult } from '../services/providers/types.ts';
import { verifyCopilotProse } from '../services/copilotProseVerifier.ts';
import { AgentOrchestrator } from '../services/agent/agentOrchestrator.ts';
import { getMessagesByConversationId } from '../services/conversationService.ts';
import { env } from '../config/env.ts';

const noSleep = async (_ms: number) => undefined;
const zeroJitter = () => 0;

describe('Phase 5C: transient retry helper', () => {
  it('retries a transient failure then succeeds, recording backoff delays', async () => {
    const delays: number[] = [];
    let calls = 0;
    const result = await withTransientRetry(
      async () => {
        calls += 1;
        if (calls === 1) {
          const err: any = new Error('Service unavailable');
          err.status = 503;
          throw err;
        }
        return 'ok';
      },
      { attempts: 3, baseDelayMs: 250, sleep: async (ms) => { delays.push(ms); }, random: zeroJitter }
    );
    assert.strictEqual(result.value, 'ok');
    assert.strictEqual(result.attempts, 2);
    assert.deepStrictEqual(delays, [250]);
  });

  it('never retries a non-transient failure', async () => {
    let calls = 0;
    await assert.rejects(
      () =>
        withTransientRetry(
          async () => {
            calls += 1;
            const err: any = new Error('Invalid API key');
            err.status = 401;
            throw err;
          },
          { attempts: 3, sleep: noSleep, random: zeroJitter }
        ),
      /Invalid API key/
    );
    assert.strictEqual(calls, 1);
  });

  it('exhausts bounded retries and throws the last error', async () => {
    const delays: number[] = [];
    let calls = 0;
    await assert.rejects(
      () =>
        withTransientRetry(
          async () => {
            calls += 1;
            const err: any = new Error(`boom ${calls}`);
            err.code = 'ECONNRESET';
            throw err;
          },
          { attempts: 3, baseDelayMs: 250, sleep: async (ms) => { delays.push(ms); }, random: zeroJitter }
        ),
      /boom 3/
    );
    assert.strictEqual(calls, 3);
    assert.deepStrictEqual(delays, [250, 500]);
  });

  it('classifies transient vs non-transient errors', () => {
    const withStatus = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
    assert.strictEqual(isTransientProviderError(withStatus(429)), true);
    assert.strictEqual(isTransientProviderError(withStatus(500)), true);
    assert.strictEqual(isTransientProviderError(withStatus(502)), true);
    assert.strictEqual(isTransientProviderError(withStatus(503)), true);
    assert.strictEqual(isTransientProviderError(withStatus(504)), true);
    assert.strictEqual(isTransientProviderError(withStatus(400)), false);
    assert.strictEqual(isTransientProviderError(withStatus(401)), false);
    assert.strictEqual(isTransientProviderError(withStatus(403)), false);
    assert.strictEqual(isTransientProviderError(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), true);
    assert.strictEqual(isTransientProviderError(new Error('fetch failed')), true);
    assert.strictEqual(isTransientProviderError(new Error('Request timed out')), true);
    assert.strictEqual(isTransientProviderError(new Error('RESOURCE_EXHAUSTED: quota exceeded')), false);
    assert.strictEqual(
      isTransientProviderError(new LLMProviderError('RATE_LIMIT', 'slow down', 'gemini', 429, true)),
      true
    );
    assert.strictEqual(
      isTransientProviderError(new LLMProviderError('AUTH_ERROR', 'bad key', 'gemini', 401, false)),
      false
    );
  });

  it('classifies Gemini 5xx and OpenAI errors with correct retryability', () => {
    assert.strictEqual(classifyGeminiError(new Error('500 Internal error')).retryable, true);
    assert.strictEqual(classifyGeminiError(new Error('502 Bad Gateway')).retryable, true);
    assert.strictEqual(classifyGeminiError(new Error('504 Gateway Timeout')).code, 'TIMEOUT');
    assert.strictEqual(classifyGeminiError(new Error('API key not valid')).retryable, false);

    assert.strictEqual(classifyOpenAIError(Object.assign(new Error('overloaded'), { status: 503 })).retryable, true);
    assert.strictEqual(classifyOpenAIError(Object.assign(new Error('rate'), { status: 429 })).code, 'RATE_LIMIT');
    assert.strictEqual(classifyOpenAIError(Object.assign(new Error('bad key'), { status: 401 })).code, 'AUTH_ERROR');
    assert.strictEqual(classifyOpenAIError(new Error('insufficient_quota')).retryable, false);
    assert.strictEqual(classifyOpenAIError(Object.assign(new Error('conn'), { code: 'ETIMEDOUT' })).code, 'TIMEOUT');
  });

  it('GeminiInteractionsProvider recovers from one transient failure and reports attempts', async () => {
    const origKey = env.GEMINI_API_KEY;
    const origEnabled = env.GEMINI_ENABLED;
    env.GEMINI_API_KEY = 'test-key-not-real';
    env.GEMINI_ENABLED = 'true';
    try {
      let creates = 0;
      const provider = new GeminiInteractionsProvider(() => ({
        interactions: {
          create: async () => {
            creates += 1;
            if (creates === 1) {
              throw new Error('503 Service Unavailable: high demand');
            }
            return {
              status: 'completed',
              steps: [{ type: 'text', text: 'Ready.' }],
              usage: { total_input_tokens: 1, total_output_tokens: 1, total_tokens: 2 },
            };
          },
        },
      }));
      const resp = await provider.generateTurn({
        conversationId: 'c-retry',
        userMessage: 'hello',
        history: [],
        systemInstruction: 'sys',
        tools: [],
      });
      assert.strictEqual(resp.assistantText, 'Ready.');
      assert.strictEqual(creates, 2);
      assert.strictEqual(resp.providerMetadata?.attempts, 2);
      assert.strictEqual(resp.providerMetadata?.retries, 1);
    } finally {
      env.GEMINI_API_KEY = origKey;
      env.GEMINI_ENABLED = origEnabled;
    }
  });
});

describe('Phase 5C: prose verifier acceptance', () => {
  it('replaces invented stress numbers with the deterministic summary', () => {
    const result = verifyCopilotProse({
      text: 'The equivalent stress is 999.9 MPa, so the shaft is fine.',
      toolOutputs: [
        {
          success: true,
          tool: 'run_full_shaft_analysis',
          equivalentStressMPa: 48.4,
          actualFactorOfSafety: 1.4,
          summary: 'PRELIMINARY: equivalent stress 48.4 MPa, FoS 1.40 (target 2.0).',
        },
      ],
      toolInputs: [{ torqueNm: 500, diameterMm: 45 }],
      userMessage: 'Check my shaft',
    });
    assert.strictEqual(result.status, 'RESULT_UNVERIFIED');
    assert.ok(result.unverifiedNumbers.includes(999.9));
    assert.ok(result.replacementText);
    // The invented claim must not survive as a statement of fact; the
    // replacement names the rejected numbers only inside its disclaimer.
    assert.ok(!result.replacementText!.includes('equivalent stress is 999.9'));
    assert.ok(result.replacementText!.includes('do not match the deterministic tool results'));
    assert.ok(result.replacementText!.includes('48.4'));
  });
});

function scriptedProvider(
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
      model: 'mock-model',
      verified: true,
    }),
  };
}

describe('Phase 5C: orchestrator limit + prose persistence acceptance', () => {
  let server: Server;
  const PORT = 3097;
  const BASE_URL = `http://localhost:${PORT}`;
  let authToken = '';
  let ownerUser: any;
  let projectId = '';
  const origRounds = env.GEMINI_MAX_TOOL_ROUNDS;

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
          id: 'proj-phase5c',
          name: 'Phase 5C Resilience Project',
          description: 'Provider resilience acceptance',
          type: 'shaft',
          status: 'active',
          progress: 0,
          lastModified: nowIso,
          created: nowIso,
          parameters: {},
          tags: ['phase5c'],
        }),
      })
    ).json();
    projectId = p.id;
  });

  after(() => {
    env.GEMINI_MAX_TOOL_ROUNDS = origRounds;
    server.close();
  });

  beforeEach(() => {
    env.GEMINI_MAX_TOOL_ROUNDS = '3';
  });

  afterEach(() => {
    env.GEMINI_MAX_TOOL_ROUNDS = origRounds;
  });

  it('stops at the tool-round cap with a structured limit outcome', async () => {
    let callSeq = 0;
    const provider = scriptedProvider((req) => {
      callSeq += 1;
      return {
        assistantText: '',
        toolCalls: [
          {
            id: `call-${callSeq}`,
            name: 'validate_shaft_requirements',
            arguments: { torqueNm: 400 + callSeq, speedRpm: 1450, materialId: 'aisi-4140', targetSafetyFactor: 2 },
          },
        ],
        completionStatus: 'requires_tool_action',
        updatedHistory: [...(req.history || []), { step: callSeq }],
        model: 'mock-model',
      };
    });
    const orchestrator = new AgentOrchestrator(() => provider);
    const result = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'Design a shaft, keep refining it',
    });
    assert.strictEqual(result.limitReached, true);
    assert.strictEqual(result.roundsUsed, 3);
    assert.ok(result.assistantMessage.includes('Tool-round limit reached (3 rounds)'));
    assert.ok(result.assistantMessage.includes('no final engineering conclusion is claimed'));
    assert.ok(result.toolsExecuted.length >= 3);
  });

  it('replaces invented prose numbers and persists the verification outcome', async () => {
    let turn = 0;
    const provider = scriptedProvider((req) => {
      turn += 1;
      if (turn === 1) {
        return {
          assistantText: '',
          toolCalls: [{ id: 'call-mat', name: 'get_material_properties', arguments: { materialId: 'aisi-4140' } }],
          completionStatus: 'requires_tool_action',
          updatedHistory: [...(req.history || []), { step: 1 }],
          model: 'mock-model',
        };
      }
      return {
        assistantText: 'AISI 4140 has a yield strength of 999.9 MPa and the stress is 999.9 MPa.',
        toolCalls: [],
        completionStatus: 'completed',
        updatedHistory: [...(req.history || []), { step: 2 }],
        model: 'mock-model',
      };
    });
    const orchestrator = new AgentOrchestrator(() => provider);
    const result = await orchestrator.handleUserTurn({
      authUser: ownerUser,
      projectId,
      userMessage: 'What is the yield strength of AISI 4140?',
    });
    assert.strictEqual(result.limitReached, false);
    assert.strictEqual(result.proseVerification?.status, 'RESULT_UNVERIFIED');
    assert.ok(
      !result.assistantMessage.includes('yield strength of 999.9'),
      'invented claim must not reach the user as fact'
    );
    assert.ok(result.assistantMessage.includes('do not match the deterministic tool results'));

    const messages = getMessagesByConversationId(result.conversationId);
    const assistantMsgs = messages.filter((m: any) => m.role === 'assistant');
    assert.ok(assistantMsgs.length >= 1);
    const last = assistantMsgs[assistantMsgs.length - 1];
    assert.ok(last.proseVerification, 'verification outcome persisted on the saved message');
    assert.strictEqual(last.proseVerification.status, 'RESULT_UNVERIFIED');
    assert.ok(last.proseVerification.unverifiedCount >= 1);
  });
});
