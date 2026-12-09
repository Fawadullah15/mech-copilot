import test, { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { processChatRequest } from '../services/llm.ts';
import { env } from '../config/env.ts';
import { createProject } from '../services/projectService.js';

describe('LLM Integration (Mocked API)', () => {
  const originalFetch = global.fetch;
  const originalKey = env.OPENAI_API_KEY;
  const originalProvider = env.LLM_PROVIDER;

  before(() => {
    env.LLM_PROVIDER = 'openai';
    env.OPENAI_API_KEY = 'test_key';
  });

  after(() => {
    global.fetch = originalFetch;
    env.OPENAI_API_KEY = originalKey;
    env.LLM_PROVIDER = originalProvider;
  });

  it('Test 1 — Diameter tool result: should process and return engineeringResult', async () => {
    // @ts-ignore
    global.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.messages.length === 2) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_123',
                type: 'function',
                function: {
                  name: 'calculate_required_shaft_diameter',
                  arguments: JSON.stringify({ torqueNm: 1000, yieldStrengthMPa: 250, safetyFactor: 2.5, criterion: 'Von Mises' })
                }
              }]
            }
          }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: 'The required shaft diameter is 46.7 mm.'
          }
        }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const response = await processChatRequest(
      [{ role: 'user', content: 'Calculate required shaft diameter for 1000 Nm torque using yield strength 250 MPa, factor of safety 2.5, and Von Mises criterion.' }],
      undefined,
      { provider: 'openai', userId: 'test-owner', userRole: 'owner' }
    );
    assert.ok(response);

    assert.strictEqual(response.message.content, 'The required shaft diameter is 46.7 mm.');
    assert.ok(response.toolsUsed?.includes('calculate_required_shaft_diameter'));
    assert.ok(response.engineeringResult, 'engineeringResult should exist');
    assert.strictEqual(response.engineeringResult.tool, 'calculate_required_shaft_diameter');
    assert.strictEqual(response.engineeringResult.inputs.torqueNm, 1000);
    assert.ok(response.engineeringResult.outputs.requiredDiameterMm > 0);
  });

  it('Test 2 — Full shaft analysis: blocks model-supplied values without a saved project', async () => {
    // @ts-ignore
    global.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      if (body.messages.length === 2) {
        return new Response(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_123',
                type: 'function',
                function: {
                  name: 'run_full_shaft_analysis',
                  arguments: JSON.stringify({
                    torqueNm: 1000, radialForceN: 500, diameterMm: 50, lengthMm: 1000,
                    rpm: 1500, yieldStrengthMPa: 400, tensileStrengthMPa: 500,
                    elasticModulusGPa: 200, targetSafetyFactor: 2.0, operatingTempC: 25,
                    bendingLoadCase: 'simply_supported_midspan_point', criterion: 'Von Mises', deflectionLimitRatio: 1000
                  })
                }
              }]
            }
          }]
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'Analysis complete.' } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const response = await processChatRequest(
      [{ role: 'user', content: 'Run a full shaft analysis for 1000 Nm torque, 500 N radial load, 50 mm diameter, 1000 mm span, 1500 RPM, material yield strength 400 MPa, tensile strength 500 MPa, elastic modulus 200 GPa, factor of safety 2, operating temperature 25 C, simply supported midspan point load, Von Mises criterion and deflection limit L/1000.' }],
      undefined,
      { provider: 'openai', userId: 'test-owner', userRole: 'owner' }
    );
    assert.ok(response);
    assert.strictEqual(response.operationState, 'Failed');
    assert.strictEqual(response.engineeringResult, undefined);
    assert.match(response.message.content, /saved project|recorded inputs/i);
  });

  it('stops a multi-tool response immediately when its first tool awaits approval', async () => {
    const project = createProject({ name: 'Approval Batch Stop Test' });
    global.fetch = async () => new Response(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: null,
          tool_calls: [
            {
              id: 'call_approval',
              type: 'function',
              function: {
                name: 'set_torque',
                arguments: JSON.stringify({ projectId: project.id, torqueNm: 100 }),
              },
            },
            {
              id: 'call_must_not_run',
              type: 'function',
              function: {
                name: 'calculate_power',
                arguments: JSON.stringify({ torqueNm: 100, rpm: 1500 }),
              },
            },
          ],
        },
      }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const response = await processChatRequest(
      [{ role: 'user', content: 'Set torque to 100 Nm and calculate power at 1500 RPM.' }],
      undefined,
      { provider: 'openai', projectId: project.id, userId: 'test-owner', userRole: 'owner' }
    );

    assert.strictEqual(response.operationState, 'Waiting for Approval');
    assert.deepStrictEqual(response.toolsUsed, ['set_torque']);
    assert.strictEqual(response.toolExecutionLogs?.length, 1);
    assert.strictEqual(response.toolExecutionLogs?.[0].status, 'awaiting_approval');
    assert.ok(response.proposedChange);
  });

  it('Test 3 — Normal chat: should not contain engineeringResult', async () => {
    // @ts-ignore
    global.fetch = async () => {
      return new Response(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'A shaft transmits power.' } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };

    const response = await processChatRequest([{ role: 'user', content: 'What is a shaft?' }]);
    assert.ok(response);
    
    assert.strictEqual(response.message.content, 'A shaft transmits power.');
    assert.strictEqual(response.engineeringResult, undefined);
  });
});
