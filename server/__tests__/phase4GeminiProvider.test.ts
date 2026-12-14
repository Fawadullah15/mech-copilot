import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiInteractionsProvider } from '../services/providers/geminiProvider.ts';
import { LLMProviderError } from '../services/providers/types.ts';
import { env } from '../config/env.ts';

describe('Phase 4: GeminiInteractionsProvider Unit & Error Matrix Tests', () => {
  const origKey = env.GEMINI_API_KEY;
  const origEnabled = env.GEMINI_ENABLED;
  const origModel = env.GEMINI_MODEL;

  beforeEach(() => {
    env.GEMINI_API_KEY = 'test-fake-key-never-logged';
    env.GEMINI_ENABLED = 'true';
    env.GEMINI_MODEL = 'gemini-3.8-flash';
  });

  afterEach(() => {
    env.GEMINI_API_KEY = origKey;
    env.GEMINI_ENABLED = origEnabled;
    env.GEMINI_MODEL = origModel;
  });

  it('rejects missing API key and disabled flag with AI_NOT_CONFIGURED', async () => {
    env.GEMINI_API_KEY = '';
    const provider = new GeminiInteractionsProvider();
    await assert.rejects(
      () =>
        provider.generateTurn({
          conversationId: 'c1',
          userMessage: 'Design a shaft',
          history: [],
          systemInstruction: 'sys',
          tools: [],
        }),
      (err: any) => err instanceof LLMProviderError && err.code === 'AI_NOT_CONFIGURED'
    );

    env.GEMINI_API_KEY = 'test-fake-key';
    env.GEMINI_ENABLED = 'false';
    await assert.rejects(
      () =>
        provider.generateTurn({
          conversationId: 'c1',
          userMessage: 'Design a shaft',
          history: [],
          systemInstruction: 'sys',
          tools: [],
        }),
      (err: any) => err instanceof LLMProviderError && err.code === 'AI_NOT_CONFIGURED'
    );
  });

  it('enforces store:false, parses text-only response, and extracts token usage', async () => {
    let capturedParams: any = null;
    const provider = new GeminiInteractionsProvider(() => ({
      interactions: {
        create: async (params: any) => {
          capturedParams = params;
          return {
            status: 'completed',
            finish_reason: 'STOP',
            steps: [{ type: 'text', text: 'Please supply the bending moment and material.' }],
            usage: { total_input_tokens: 120, total_output_tokens: 18, total_tokens: 138 },
          };
        },
      },
    }));

    const res = await provider.generateTurn({
      conversationId: 'c1',
      userMessage: 'Design a 500 Nm shaft',
      history: [],
      systemInstruction: 'sys',
      tools: [],
    });

    assert.strictEqual(capturedParams.store, false);
    assert.strictEqual(capturedParams.model, 'gemini-3.8-flash');
    assert.strictEqual(res.completionStatus, 'completed');
    assert.strictEqual(res.assistantText, 'Please supply the bending moment and material.');
    assert.strictEqual(res.usage?.totalTokens, 138);
  });

  it('parses single and multiple function calls and continues with tool results', async () => {
    let callIndex = 0;
    const provider = new GeminiInteractionsProvider(() => ({
      interactions: {
        create: async (params: any) => {
          callIndex++;
          if (callIndex === 1) {
            return {
              status: 'requires_action',
              steps: [
                { type: 'function_call', id: 'fc-1', name: 'get_project_context', arguments: {} },
                { type: 'function_call', id: 'fc-2', name: 'get_material_properties', arguments: { materialId: 'aisi-4140' } },
              ],
            };
          }
          assert.ok(params.input.some((s: any) => s.type === 'function_result' && s.call_id === 'fc-1'));
          assert.ok(params.input.some((s: any) => s.type === 'function_result' && s.call_id === 'fc-2'));
          return {
            status: 'completed',
            steps: [{ type: 'text', text: 'Material AISI 4140 has Sy = 655 MPa.' }],
          };
        },
      },
    }));

    const turn1 = await provider.generateTurn({
      conversationId: 'c1',
      userMessage: 'Check AISI 4140',
      history: [],
      systemInstruction: 'sys',
      tools: [],
    });
    assert.strictEqual(turn1.completionStatus, 'requires_tool_action');
    assert.strictEqual(turn1.toolCalls.length, 2);

    const turn2 = await provider.continueWithToolResults(
      { conversationId: 'c1', history: turn1.updatedHistory, systemInstruction: 'sys', tools: [] },
      [
        { callId: 'fc-1', name: 'get_project_context', result: { ok: true } },
        { callId: 'fc-2', name: 'get_material_properties', result: { yieldStrengthMPa: 655 } },
      ]
    );
    assert.strictEqual(turn2.completionStatus, 'completed');
    assert.ok(turn2.assistantText.includes('655 MPa'));
  });

  it('classifies malformed, safety-blocked, invalid-model, auth, rate-limit, quota, timeout, and network errors', async () => {
    const cases: Array<{ mockResp: () => Promise<any>; expectedCode: string }> = [
      { mockResp: async () => ({ status: 'completed', steps: [] }), expectedCode: 'MALFORMED_RESPONSE' },
      {
        mockResp: async () => ({
          status: 'requires_action',
          steps: [{ type: 'function_call', id: 'fc-bad', name: 'size_solid_shaft', arguments: 'not-an-object' }],
        }),
        expectedCode: 'MALFORMED_RESPONSE',
      },
      { mockResp: async () => ({ status: 'failed', finish_reason: 'SAFETY', steps: [] }), expectedCode: 'SAFETY_BLOCKED' },
      { mockResp: async () => { throw new Error('404 model gemini-3.8-flash not found'); }, expectedCode: 'INVALID_MODEL' },
      { mockResp: async () => { throw new Error('401 API_KEY_INVALID'); }, expectedCode: 'AUTH_ERROR' },
      { mockResp: async () => { throw new Error('429 rate limit exceeded'); }, expectedCode: 'RATE_LIMIT' },
      { mockResp: async () => { throw new Error('RESOURCE_EXHAUSTED: quota exceeded'); }, expectedCode: 'AI_QUOTA_EXCEEDED' },
      { mockResp: async () => { throw new Error('Request timeout ETIMEDOUT'); }, expectedCode: 'TIMEOUT' },
      { mockResp: async () => { throw new Error('fetch failed ECONNREFUSED'); }, expectedCode: 'NETWORK_ERROR' },
    ];

    for (const c of cases) {
      const provider = new GeminiInteractionsProvider(() => ({
        interactions: { create: c.mockResp },
      }));
      await assert.rejects(
        () =>
          provider.generateTurn({
            conversationId: 'c1',
            userMessage: 'Test',
            history: [],
            systemInstruction: 'sys',
            tools: [],
          }),
        (err: any) => err instanceof LLMProviderError && err.code === c.expectedCode,
        `Expected ${c.expectedCode}`
      );
    }
  });
});
