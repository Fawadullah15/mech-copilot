import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import app from '../app.ts';
import { env } from '../config/env.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession, httpAuthSession, sessionTokenFromResponse } from './testAuthHelper.ts';

describe('Task 9 Backend Endpoints: Normalized Provider Status, User Preferences & Scoped Audit Logs', () => {
  let server: Server;
  const PORT = 3018;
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

  it('returns normalized providerStatus schema matching frontend expectations', async () => {
    const owner = ensureTestOwnerSession();
    const originalProvider = env.LLM_PROVIDER;
    const originalGemini = env.GEMINI_API_KEY;
    const originalOpenAI = env.OPENAI_API_KEY;
    env.LLM_PROVIDER = 'offline';
    env.GEMINI_API_KEY = undefined;
    env.OPENAI_API_KEY = undefined;

    try {
      const unauth = await fetch(`${BASE_URL}/api/chat/status`);
      assert.strictEqual(unauth.status, 401);

      const res = await fetch(`${BASE_URL}/api/chat/status`, {
        headers: authHeaders(owner.token),
      });
      assert.strictEqual(res.status, 200);
      const status = await res.json();
      assert.strictEqual(status.provider, 'offline');
      assert.ok(['connected', 'failed', 'offline', 'unconfigured'].includes(status.status));
      assert.strictEqual(typeof status.displayStatus, 'string');
      assert.ok(status.displayStatus.length > 0);
      assert.strictEqual(typeof status.model, 'string');
      assert.strictEqual(typeof status.verified, 'boolean');
    } finally {
      env.LLM_PROVIDER = originalProvider;
      env.GEMINI_API_KEY = originalGemini;
      env.OPENAI_API_KEY = originalOpenAI;
    }
  });

  it('persists and loads user preferences per authenticated user and updates operator profile', async () => {
    const owner = ensureTestOwnerSession();

    assert.strictEqual((await fetch(`${BASE_URL}/api/resources/preferences`)).status, 401);

    const getInitial = await fetch(`${BASE_URL}/api/resources/preferences`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(getInitial.status, 200);
    const prefs = await getInitial.json();
    assert.strictEqual(prefs.userId, owner.user.id);
    assert.strictEqual(prefs.theme, 'light');

    const saveRes = await fetch(`${BASE_URL}/api/resources/preferences`, {
      method: 'PUT',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        theme: 'dark',
        numericalPrecision: 4,
        showDatumGrid: false,
        show3dDimensions: true,
        defaultFit: 'H7/g6',
        profileName: 'Dr. Ayesha Khan',
        profileTitle: 'Chief Manufacturing Engineer',
      }),
    });
    assert.strictEqual(saveRes.status, 200);
    const updated = await saveRes.json();
    assert.strictEqual(updated.theme, 'dark');
    assert.strictEqual(updated.numericalPrecision, 4);
    assert.strictEqual(updated.showDatumGrid, false);
    assert.strictEqual(updated.defaultFit, 'H7/g6');
    assert.strictEqual(updated.profileName, 'Dr. Ayesha Khan');

    const meRes = await (await fetch(`${BASE_URL}/api/auth/me`, { headers: authHeaders(owner.token) })).json();
    assert.strictEqual(meRes.user.name, 'Dr. Ayesha Khan');
    assert.strictEqual(meRes.user.jobTitle, 'Chief Manufacturing Engineer');
  });

  it('serves materials, standards, and strictly scopes /api/audit-logs to user permissions', async () => {
    const owner = ensureTestOwnerSession();
    const nowIso = new Date().toISOString();

    await fetch(`${BASE_URL}/api/projects`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: 'proj-audit-a',
        name: 'Audit Scoped Shaft',
        description: 'Scope test',
        type: 'Shaft Design',
        status: 'Active',
        progress: 10,
        lastModified: nowIso,
        created: nowIso,
        parameters: { diameter: 45, length: 320, torque: 500, force: 2500, rpm: 1450, materialId: 'aisi-4140' },
        tags: [],
      }),
    });

    const regB = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'User B',
          email: 'userb-audit@example.com',
          password: 'PasswordB!123',
        }),
      }));

    // User B cannot query audit logs for Owner's project
    const crossAudit = await fetch(`${BASE_URL}/api/audit-logs?projectId=proj-audit-a`, {
      headers: authHeaders(regB.token),
    });
    assert.strictEqual(crossAudit.status, 403);

    // Unfiltered /api/audit-logs for User B must NOT leak Owner's project events
    const listB = await (
      await fetch(`${BASE_URL}/api/audit-logs`, { headers: authHeaders(regB.token) })
    ).json();
    assert.strictEqual(listB.items.some((e: any) => e.projectId === 'proj-audit-a'), false);

    // Owner sees proj-audit-a creation audit event
    const listOwner = await (
      await fetch(`${BASE_URL}/api/audit-logs?projectId=proj-audit-a`, { headers: authHeaders(owner.token) })
    ).json();
    assert.ok(listOwner.items.some((e: any) => e.actionType === 'project_created'));

    // Materials & standards endpoints return real catalog items
    const mats = await (await fetch(`${BASE_URL}/api/resources/materials`, { headers: authHeaders(owner.token) })).json();
    const stds = await (await fetch(`${BASE_URL}/api/resources/standards`, { headers: authHeaders(owner.token) })).json();
    assert.ok(mats.count >= 1);
    assert.ok(stds.count >= 1);
  });
});
