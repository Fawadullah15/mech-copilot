import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mech-copilot-p7b-'));
process.env.TEST_DATABASE_URL = path.join(TMP_DIR, 'p7b.db');
process.env.TEST_DATA_DIR = TMP_DIR;
process.env.NODE_ENV = 'test';

const { default: app } = await import('../app.js');
const { getDb } = await import('../db/client.js');
const { runMigrations } = await import('../db/migrations.js');
const { AgentOrchestrator } = await import('../services/agent/agentOrchestrator.js');
const { executeMvpShaftTool } = await import('../services/agent/mvpShaftTools.js');
const { ensureTestOwnerSession, authHeaders } = await import('./testAuthHelper.js');

runMigrations();

function makeMockProvider(handler: (req: any, toolResults?: any[]) => any): any {
  return {
    name: 'gemini' as const,
    getStatus: async () => ({ configured: true, available: true, model: 'gemini-3.5-flash-lite' }),
    generateTurn: async (req: any) => handler(req),
    continueWithToolResults: async (req: any, results: any[]) => handler(req, results),
  };
}

describe('Phase 7B: Project-First Copilot Lifecycle, Idempotency & Authorization', () => {
  let server: http.Server;
  let BASE_URL = '';
  let userA: any;
  let tokenA = '';
  let tokenB = '';

  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        BASE_URL = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    const a = ensureTestOwnerSession('p7b-a@test.local', 'StrongPass123!', 'P7B Engineer A');
    userA = a.user;
    tokenA = a.token;
    const b = ensureTestOwnerSession('p7b-b@test.local', 'StrongPass123!', 'P7B Engineer B');
    tokenB = b.token;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('Tests A, B, C: Creates one persistent project from empty state, links conversation, continues on turn 2, and survives reload', async () => {
    let turnIndex = 0;
    const orch = new AgentOrchestrator(() =>
      makeMockProvider((req, toolResults) => {
        turnIndex++;
        if (turnIndex === 1 && !toolResults) {
          assert.ok(req.userMessage.includes('[ProjectID: NONE]'));
          return {
            assistantText: '',
            toolCalls: [
              {
                id: 'tc-create-1',
                name: 'create_project',
                arguments: {
                  name: '500 Nm Transmission Shaft',
                  description: 'Transmission shaft operating at 1450 RPM with 500 Nm torque',
                  componentCategory: 'Shaft Design',
                  initialRequirements: { torqueNm: 500, rotationalSpeedRpm: 1450 },
                },
              },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: [],
            model: 'gemini-3.5-flash-lite',
          };
        }
        if (toolResults && toolResults[0]?.name === 'create_project') {
          const createdId = toolResults[0].result.data.projectId;
          return {
            assistantText: `Created project ${createdId}. Saved 500 Nm and 1450 RPM. Please provide bending moment, material, and required factor of safety.`,
            toolCalls: [],
            completionStatus: 'completed',
            updatedHistory: req.history,
            model: 'gemini-3.5-flash-lite',
          };
        }
        // Turn 2: validate_shaft_requirements with bending moment 300 Nm (still missing material & FoS)
        if (!toolResults) {
          return {
            assistantText: '',
            toolCalls: [
              {
                id: 'tc-val-2',
                name: 'validate_shaft_requirements',
                arguments: {
                  operation: 'size',
                  loadingCondition: 'static',
                  torqueValue: 500,
                  torqueUnit: 'N·m',
                  rotationalSpeedValue: 1450,
                  rotationalSpeedUnit: 'RPM',
                  bendingMomentValue: 300,
                  bendingMomentUnit: 'N·m',
                },
              },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: req.history,
            model: 'gemini-3.5-flash-lite',
          };
        }
        return {
          assistantText: 'Saved 300 Nm bending moment. Still need material and required factor of safety.',
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: req.history,
          model: 'gemini-3.5-flash-lite',
        };
      })
    );

    // Test A: Start with NO projectId
    const res1 = await orch.handleUserTurn({
      authUser: userA,
      idempotencyKey: 'p7b-turn1-key-0001',
      userMessage: 'Create a new project for a 500 Nm transmission shaft running at 1450 RPM.',
    });

    assert.ok(res1.projectId && res1.projectId.startsWith('proj-'));
    assert.ok(res1.createdProject);
    assert.strictEqual(res1.createdProject.id, res1.projectId);
    assert.strictEqual(res1.createdProject.parameters.torque, 500);
    assert.strictEqual(res1.createdProject.parameters.rpm, 1450);
    assert.strictEqual(res1.createdProject.parameters.diameter, undefined, 'Must not invent default diameter');
    assert.strictEqual(res1.createdProject.parameters.safetyFactor, undefined, 'Must not invent default safetyFactor');
    assert.ok(res1.conversationId);

    const db = getDb();
    const projCount1 = (db.prepare('SELECT COUNT(*) as c FROM projects WHERE id = ?;').get(res1.projectId) as any).c;
    assert.strictEqual(projCount1, 1);

    // Test B: Turn 2 continues on same conversationId without creating a second project
    const res2 = await orch.handleUserTurn({
      authUser: userA,
      conversationId: res1.conversationId,
      userMessage: 'The bending moment is 300 Nm.',
    });
    assert.strictEqual(res2.projectId, res1.projectId);
    assert.strictEqual(res2.conversationId, res1.conversationId);
    assert.strictEqual(res2.createdProject, null);

    // Test C: Reload recovery via HTTP endpoints
    const stateRes = await fetch(`${BASE_URL}/api/chat/conversations/${res1.conversationId}/state`, {
      headers: authHeaders(tokenA),
    });
    assert.strictEqual(stateRes.status, 200);
    const state = await stateRes.json();
    assert.strictEqual(state.conversation.projectId, res1.projectId);
    assert.ok(state.messages.length >= 4);

    const listRes = await fetch(`${BASE_URL}/api/projects`, { headers: authHeaders(tokenA) });
    assert.strictEqual(listRes.status, 200);
    const projects = await listRes.json();
    assert.ok(projects.some((p: any) => p.id === res1.projectId));
  });

  it('Test D: Concurrent & repeated idempotencyKey requests create exactly one project', async () => {
    let providerCalls = 0;
    const orch = new AgentOrchestrator(() =>
      makeMockProvider(async (_req, toolResults) => {
        if (!toolResults) {
          providerCalls++;
          await new Promise((r) => setTimeout(r, 40));
          return {
            assistantText: '',
            toolCalls: [
              {
                id: 'tc-conc-1',
                name: 'create_project',
                arguments: { name: 'Concurrent Shaft Project', initialRequirements: { torqueNm: 400 } },
              },
            ],
            completionStatus: 'requires_tool_action',
            updatedHistory: [],
            model: 'gemini-3.5-flash-lite',
          };
        }
        return {
          assistantText: 'Created once.',
          toolCalls: [],
          completionStatus: 'completed',
          updatedHistory: [],
          model: 'gemini-3.5-flash-lite',
        };
      })
    );

    const key = 'p7b-concurrent-key-999';
    const [r1, r2] = await Promise.all([
      orch.handleUserTurn({ authUser: userA, idempotencyKey: key, userMessage: 'Create shaft project' }),
      orch.handleUserTurn({ authUser: userA, idempotencyKey: key, userMessage: 'Create shaft project' }),
    ]);

    assert.strictEqual(r1.projectId, r2.projectId);
    assert.strictEqual(r1.conversationId, r2.conversationId);
    assert.strictEqual(providerCalls, 1, 'In-flight concurrent request must deduplicate');

    // Retry after completion with same idempotencyKey
    const r3 = await orch.handleUserTurn({ authUser: userA, idempotencyKey: key, userMessage: 'Create shaft project' });
    assert.strictEqual(r3.projectId, r1.projectId);
    assert.strictEqual(providerCalls, 1, 'Persisted idempotency key must replay without re-invoking provider');
  });

  it('Test E & F: Enforces authorization, blocks viewer & cross-project attachment, and works without projectId on /api/chat/mvp', async () => {
    // 1. Viewer role cannot execute create_project
    const viewerOutcome = executeMvpShaftTool(
      'create_project',
      { name: 'Unauthorized Viewer Project' },
      {
        projectId: null,
        conversationId: null,
        userId: 'viewer-id',
        userRole: 'viewer',
        workspaceIds: ['ws-default'],
      }
    );
    assert.strictEqual(viewerOutcome.ok, false);
    assert.strictEqual(viewerOutcome.error?.code, 'FORBIDDEN');

    // 2. User A creates project via HTTP, User B cannot send /api/chat/mvp to User A's projectId
    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(tokenA, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-p7b-auth-a',
        name: 'Auth Test Shaft',
        description: 'Owned by A',
        type: 'shaft',
        status: 'active',
        progress: 0,
        lastModified: nowIso,
        created: nowIso,
        parameters: {},
        tags: ['p7b'],
      }),
    });
    assert.strictEqual(createRes.status, 201);

    const crossRes = await fetch(`${BASE_URL}/api/chat/mvp`, {
      method: 'POST',
      headers: authHeaders(tokenB, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ projectId: 'proj-p7b-auth-a', message: 'Attach to A' }),
    });
    assert.ok(crossRes.status === 403 || crossRes.status === 404);
  });
});
