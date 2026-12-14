import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import app from '../app.ts';
import { env } from '../config/env.ts';
import { db, resetDatabase } from '../db/client.js';
import { fileStorageService } from '../services/fileStorageService.js';
import { resolveDataRoot } from '../config/storageConfig.ts';
import { authHeaders, httpAuthSession, sessionTokenFromResponse } from './testAuthHelper.ts';

describe('Task 10 End-to-End Critical Workflows (A-E) & Security Hardening', () => {
  let server: Server;
  const PORT = 3019;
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

  it('Workflow A: Auth Setup -> Create Project -> Edit Parameters -> Run Analysis -> Logout -> Re-Login Persistence', async () => {
    const setupRes = await fetch(`${BASE_URL}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Fawad Lead Engineer',
        email: 'lead@daudsons-e2e.com',
        password: 'DaudsonsStrong!2026',
        workspaceName: 'Daudsons Production',
      }),
    });
    assert.strictEqual(setupRes.status, 201);
    const setupBody = await setupRes.json();
    assert.strictEqual(setupBody.token, undefined, 'session token must not be returned in JSON');
    const token1 = sessionTokenFromResponse(setupRes);

    const nowIso = new Date().toISOString();
    const createRes = await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(token1, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-e2e-a',
        name: 'Drive Line Mill Shaft',
        description: 'E2E Workflow A verification',
        type: 'Shaft Design',
        status: 'Active',
        progress: 20,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 42, length: 300, torque: 450, force: 2200, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        tags: ['e2e-a'],
      }),
    });
    assert.strictEqual(createRes.status, 201);

    const patchRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-a`, {
      method: 'PATCH',
      headers: authHeaders(token1, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ parameters: { diameter: 54, safetyFactor: 2.2 } }),
    });
    assert.strictEqual(patchRes.status, 200);

    const origProvider = env.LLM_PROVIDER;
    const origGem = env.GEMINI_API_KEY;
    const origOai = env.OPENAI_API_KEY;
    env.LLM_PROVIDER = 'offline';
    env.GEMINI_API_KEY = undefined;
    env.OPENAI_API_KEY = undefined;
    try {
      const chatRes = await fetch(`${BASE_URL}/api/chat`, {
        method: 'POST',
        headers: authHeaders(token1, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          projectId: 'proj-e2e-a',
          conversationId: 'conv-e2e-a',
          userMessage: { id: 'um-1', role: 'user', content: 'Check this shaft design.', timestamp: nowIso },
          messages: [{ role: 'user', content: 'Check this shaft design.' }],
        }),
      });
      assert.strictEqual(chatRes.status, 200);
      const chatData = await chatRes.json();
      assert.ok(chatData.toolsUsed.includes('run_full_shaft_analysis'));
      assert.ok(chatData.engineeringResult.outputs.actualFactorOfSafety > 0);
    } finally {
      env.LLM_PROVIDER = origProvider;
      env.GEMINI_API_KEY = origGem;
      env.OPENAI_API_KEY = origOai;
    }

    // Logout -> 401 -> Re-login -> Data intact
    await fetch(`${BASE_URL}/api/auth/logout`, { method: 'POST', headers: authHeaders(token1) });
    assert.strictEqual((await fetch(`${BASE_URL}/api/projects/proj-e2e-a`, { headers: authHeaders(token1) })).status, 401);

    const relogin = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'lead@daudsons-e2e.com', password: 'DaudsonsStrong!2026' }),
      }));
    const fetched = await (await fetch(`${BASE_URL}/api/projects/proj-e2e-a`, { headers: authHeaders(relogin.token) })).json();
    assert.strictEqual(fetched.parameters.diameter, 54);
    assert.strictEqual(fetched.parameters.safetyFactor, 2.2);
  });

  it('Workflow B: Version Snapshot History & Atomic Transaction Restore', async () => {
    const setup = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ver Owner', email: 'ver@e2e.com', password: 'VerPassword!123' }),
      }));

    const nowIso = new Date().toISOString();
    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-e2e-b',
        name: 'Versioned Shaft',
        description: 'E2E B',
        type: 'Shaft Design',
        status: 'Active',
        progress: 30,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        tags: [],
      }),
    });

    const v11 = await (
      await fetch(`${BASE_URL}/api/projects/proj-e2e-b/versions`, {
        method: 'POST',
        headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          label: 'Baseline 45mm',
          parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        }),
      })
    ).json();
    assert.strictEqual(v11.version, 'v1.1');

    await fetch(`${BASE_URL}/api/projects/proj-e2e-b`, {
      method: 'PATCH',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ parameters: { diameter: 72 } }),
    });

    const restoreRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-b/versions/${v11.id}/restore`, {
      method: 'POST',
      headers: authHeaders(setup.token),
    });
    assert.strictEqual(restoreRes.status, 200);
    const restored = await restoreRes.json();
    assert.strictEqual(restored.project.parameters.diameter, 45);
  });

  it('Workflow C: AI Proposal Approval Gate, Viewer Restriction & Replay Prevention', async () => {
    const setup = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Gate Owner', email: 'gate@e2e.com', password: 'GatePassword!123' }),
      }));

    await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Viewer QA',
        email: 'viewer-gate@e2e.com',
        password: 'ViewerPassword!123',
        role: 'viewer',
        workspaceId: 'ws-default',
      }),
    });
    const viewer = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'viewer-gate@e2e.com', password: 'ViewerPassword!123' }),
      }));

    const nowIso = new Date().toISOString();
    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-e2e-c',
        name: 'Approval Guarded Shaft',
        description: 'E2E C',
        type: 'Shaft Design',
        status: 'Active',
        progress: 40,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        tags: [],
      }),
    });

    const origFetch = global.fetch;
    const origProvider = env.LLM_PROVIDER;
    const origKey = env.OPENAI_API_KEY;
    env.LLM_PROVIDER = 'openai';
    env.OPENAI_API_KEY = 'sk-e2e-mock-key';

    let approvalId = '';
    try {
      // @ts-ignore
      global.fetch = async (url: string, init?: RequestInit) => {
        if (String(url).includes('api.openai.com')) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'call_e2e_c',
                        type: 'function',
                        function: { name: 'set_shaft_diameter', arguments: JSON.stringify({ projectId: 'proj-e2e-c', diameterMm: 58 }) },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return origFetch(url, init);
      };

      const chatRes = await fetch(`${BASE_URL}/api/chat`, {
        method: 'POST',
        headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          projectId: 'proj-e2e-c',
          messages: [{ role: 'user', content: 'Change diameter to 58 mm' }],
        }),
      });
      assert.strictEqual(chatRes.status, 200);
      const chatData = await chatRes.json();
      assert.strictEqual(chatData.operationState, 'Waiting for Approval');
      approvalId = chatData.proposedChange.approvalRequestId;
    } finally {
      global.fetch = origFetch;
      env.LLM_PROVIDER = origProvider;
      env.OPENAI_API_KEY = origKey;
    }

    // DB unchanged prior to approval
    const beforeProj = await (await fetch(`${BASE_URL}/api/projects/proj-e2e-c`, { headers: authHeaders(setup.token) })).json();
    assert.strictEqual(beforeProj.parameters.diameter, 45);

    // Viewer cannot approve
    const viewerApprove = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
      method: 'POST',
      headers: authHeaders(viewer.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(viewerApprove.status, 403);

    // Owner approves -> mutates diameter cleanly -> replay blocked 409
    const ownerApprove = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ reason: 'E2E verified' }),
    });
    assert.strictEqual(ownerApprove.status, 200);
    const approvedBody = await ownerApprove.json();
    assert.strictEqual(approvedBody.project.parameters.diameter, 58);

    const replayApprove = await fetch(`${BASE_URL}/api/chat/approvals/${approvalId}/approve`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(replayApprove.status, 409);
  });

  it('Workflow D & E: Soft Delete -> Restore -> Generate Certified PDF -> Authorized Integrity Download', async () => {
    const setup = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Doc Owner', email: 'doc@e2e.com', password: 'DocPassword!123' }),
      }));

    const nowIso = new Date().toISOString();
    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-e2e-de',
        name: 'Spindle ⌀50×350 E2E',
        description: 'Soft delete and PDF report E2E',
        type: 'Shaft Design',
        status: 'Active',
        progress: 90,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 50, length: 350, torque: 540, force: 2400, rpm: 1450, safetyFactor: 2.0, materialId: 'aisi-4140' },
        tags: ['certified'],
      }),
    });

    // Execute analysis run, then generate certified PDF before soft delete
    const anlRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-de/analyses`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(anlRes.status, 201);
    const createdAnl = await anlRes.json();

    const genRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-de/reports`, {
      method: 'POST',
      headers: authHeaders(setup.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: createdAnl.id }),
    });
    assert.strictEqual(genRes.status, 201);
    const report = await genRes.json();
    assert.ok(report.fileId);

    const storedPdf = fileStorageService.getFileById(report.fileId, true)!;
    // Test storage must stay inside the resolved isolated test data root
    // (TEST_DATA_DIR when set, otherwise os.tmpdir()).
    assert.ok(storedPdf.storagePath.startsWith(resolveDataRoot()));
    assert.ok(fs.existsSync(storedPdf.storagePath));

    // Soft delete preserves PDF artifact
    const delRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-de`, {
      method: 'DELETE',
      headers: authHeaders(setup.token),
    });
    assert.strictEqual(delRes.status, 200);
    assert.ok(fs.existsSync(storedPdf.storagePath));

    // Restore project -> verifies file integrity & serves PDF download
    const restoreRes = await fetch(`${BASE_URL}/api/projects/proj-e2e-de/restore`, {
      method: 'POST',
      headers: authHeaders(setup.token),
    });
    assert.strictEqual(restoreRes.status, 200);
    const restoreData = await restoreRes.json();
    assert.ok(restoreData.verifiedFilesCount >= 1);

    const pdfDl = await fetch(`${BASE_URL}${report.downloadUrl}`, { headers: authHeaders(setup.token) });
    assert.strictEqual(pdfDl.status, 200);
    const pdfBuf = Buffer.from(await pdfDl.arrayBuffer());
    const pdfText = pdfBuf.toString('latin1');
    assert.ok(pdfText.startsWith('%PDF-1.4'));
    assert.ok(pdfText.includes('Dia. 50x350'));
  });

  it('enforces security response headers and rate-limiting on authentication routes', async () => {
    const res = await fetch(`${BASE_URL}/api/health`);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(res.headers.get('referrer-policy'), 'no-referrer');
    assert.strictEqual(res.headers.get('x-powered-by'), null);
    assert.ok((res.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"));

    // Rate limiter triggers 429 after 30 auth requests when enforced
    let got429 = false;
    for (let i = 0; i < 32; i++) {
      const r = await fetch(`${BASE_URL}/api/auth/setup-status`, {
        headers: { 'x-test-ratelimit': 'enforce' },
      });
      if (r.status === 429) {
        got429 = true;
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        break;
      }
    }
    assert.strictEqual(got429, true, 'Rate limiter must return 429 with Retry-After once threshold is exceeded');
  });
});
