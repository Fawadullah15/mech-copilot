import assert from 'node:assert/strict';
import { describe, it, before, after, beforeEach } from 'node:test';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession, httpAuthSession } from './testAuthHelper.ts';

let server: Server;
let BASE_URL = '';

async function fetchJson(path: string, init?: RequestInit): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE_URL}${path}`, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

describe('Phase 2: Project Management System', () => {
  before(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as any;
    BASE_URL = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetDatabase();
  });

  it('creates a basic project with only a name: server supplies id, Draft status, empty parameters', async () => {
    const owner = ensureTestOwnerSession();
    const { status, body } = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Minimal Phase 2 Project' }),
    });
    assert.strictEqual(status, 201);
    assert.ok(body.id, 'server generated an id');
    assert.strictEqual(body.status, 'Draft');
    assert.deepStrictEqual(body.parameters, {}, 'no engineering parameters were invented');
    assert.deepStrictEqual(body.requirements, { summary: '', specifications: [], constraints: [] });
    assert.ok(body.created && body.lastModified, 'server timestamps present');

    // It appears in the listing and opens with the saved information.
    const list = await fetchJson('/api/projects', { headers: authHeaders(owner.token) });
    assert.strictEqual(list.status, 200);
    assert.ok(list.body.some((p: any) => p.id === body.id));
    const opened = await fetchJson(`/api/projects/${body.id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(opened.status, 200);
    assert.strictEqual(opened.body.name, 'Minimal Phase 2 Project');
  });

  it('persists requirements, specifications, discipline and status; edits survive re-fetch (refresh)', async () => {
    const owner = ensureTestOwnerSession();
    const created = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        name: 'Requirements Project',
        description: 'Gearbox input shaft',
        type: 'Shaft Design',
        engineeringCategory: 'Powertrain Engineering',
        requirements: {
          summary: 'Transmit 500 N·m at 1450 RPM continuously.',
          specifications: [
            { name: 'Rated torque', value: '500', unit: 'N·m' },
            { name: 'Speed', value: '1450', unit: 'RPM' },
          ],
          constraints: ['Envelope length under 400 mm'],
        },
      }),
    });
    assert.strictEqual(created.status, 201);
    assert.strictEqual(created.body.engineeringCategory, 'Powertrain Engineering');
    assert.strictEqual(created.body.requirements.specifications.length, 2);

    const updated = await fetchJson(`/api/projects/${created.body.id}`, {
      method: 'PATCH',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        status: 'In Progress',
        requirements: {
          summary: 'Transmit 600 N·m at 1450 RPM continuously.',
          specifications: [{ name: 'Rated torque', value: '600', unit: 'N·m' }],
          constraints: ['Envelope length under 400 mm', 'Reuse existing bearing seats'],
        },
        expectedVersion: created.body.optimisticVersion,
      }),
    });
    assert.strictEqual(updated.status, 200);

    const refetched = await fetchJson(`/api/projects/${created.body.id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(refetched.body.status, 'In Progress');
    assert.strictEqual(refetched.body.requirements.specifications[0].value, '600');
    assert.strictEqual(refetched.body.requirements.constraints.length, 2);
  });

  it('supports server-side search, filtering and sorting', async () => {
    const owner = ensureTestOwnerSession();
    for (const name of ['Alpha Gearbox', 'Beta Shaft', 'Gamma Gearbox']) {
      await fetchJson('/api/projects', {
        method: 'POST',
        headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ name, type: name.includes('Gearbox') ? 'Gearbox Design' : 'Shaft Design', status: 'Active' }),
      });
    }
    const searched = await fetchJson('/api/projects?search=gearbox&paginated=true', { headers: authHeaders(owner.token) });
    assert.strictEqual(searched.status, 200);
    assert.ok(searched.body.items.every((p: any) => p.name.toLowerCase().includes('gearbox')));
    assert.ok(searched.body.total >= 2);

    const sorted = await fetchJson('/api/projects?sortBy=name&sortDir=asc&paginated=true&limit=100', { headers: authHeaders(owner.token) });
    const names = sorted.body.items.map((p: any) => p.name);
    const sortedNames = [...names].sort((a: string, b: string) => a.localeCompare(b));
    assert.deepStrictEqual(names, sortedNames);

    const byStatus = await fetchJson('/api/projects?status=Draft&paginated=true', { headers: authHeaders(owner.token) });
    assert.ok(byStatus.body.items.every((p: any) => p.status === 'Draft'));
  });

  it('archives, unarchives, soft-deletes, restores and permanently deletes consistently', async () => {
    const owner = ensureTestOwnerSession();
    const created = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Lifecycle Project' }),
    });
    const id = created.body.id;

    const archived = await fetchJson(`/api/projects/${id}/archive`, { method: 'POST', headers: authHeaders(owner.token) });
    assert.strictEqual(archived.status, 200);
    assert.strictEqual(archived.body.status, 'Archived');

    const unarchived = await fetchJson(`/api/projects/${id}/unarchive`, { method: 'POST', headers: authHeaders(owner.token) });
    assert.strictEqual(unarchived.status, 200);
    assert.notStrictEqual(unarchived.body.status, 'Archived');

    const deleted = await fetchJson(`/api/projects/${id}`, { method: 'DELETE', headers: authHeaders(owner.token) });
    assert.strictEqual(deleted.status, 200);
    const gone = await fetchJson(`/api/projects/${id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(gone.status, 404);
    const list = await fetchJson('/api/projects', { headers: authHeaders(owner.token) });
    assert.ok(!list.body.some((p: any) => p.id === id), 'soft-deleted project leaves the active list');

    const restored = await fetchJson(`/api/projects/${id}/restore`, { method: 'POST', headers: authHeaders(owner.token) });
    assert.strictEqual(restored.status, 200);
    const back = await fetchJson(`/api/projects/${id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(back.status, 200);

    const impact = await fetchJson(`/api/projects/${id}/permanent-impact`, { headers: authHeaders(owner.token) });
    assert.strictEqual(impact.status, 200);
    assert.ok(impact.body.counts);

    await fetchJson(`/api/projects/${id}`, { method: 'DELETE', headers: authHeaders(owner.token) });
    const unconfirmed = await fetchJson(`/api/projects/${id}/permanent`, { method: 'DELETE', headers: authHeaders(owner.token) });
    assert.strictEqual(unconfirmed.status, 400, 'permanent delete requires explicit confirmation');
    const permanent = await fetchJson(`/api/projects/${id}/permanent`, {
      method: 'DELETE',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ confirmPermanentDelete: true }),
    });
    assert.strictEqual(permanent.status, 200);
    const afterPermanent = await fetchJson(`/api/projects/${id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(afterPermanent.status, 404);
  });

  it('rejects invalid input, missing projects and unauthorized access', async () => {
    const owner = ensureTestOwnerSession();

    const invalid = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: '   ' }),
    });
    assert.strictEqual(invalid.status, 400);

    const badRequirements = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Bad Requirements', requirements: { specifications: [{ name: '', value: '1' }] } }),
    });
    assert.strictEqual(badRequirements.status, 400);

    const missing = await fetchJson('/api/projects/proj-does-not-exist', { headers: authHeaders(owner.token) });
    assert.strictEqual(missing.status, 404);

    const unauthenticated = await fetch(`${BASE_URL}/api/projects`);
    assert.strictEqual(unauthenticated.status, 401);

    // Another user cannot read or modify the owner's project.
    const created = await fetchJson('/api/projects', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Owner Only Project' }),
    });
    const regB = await httpAuthSession(await fetch(`${BASE_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Outsider', email: 'outsider-p2@example.com', password: 'OutsiderStrong!2026' }),
    }));
    const crossRead = await fetchJson(`/api/projects/${created.body.id}`, { headers: authHeaders(regB.token) });
    assert.ok([403, 404].includes(crossRead.status), `cross-user read blocked (${crossRead.status})`);
    const crossUpdate = await fetchJson(`/api/projects/${created.body.id}`, {
      method: 'PATCH',
      headers: authHeaders(regB.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    assert.ok([403, 404].includes(crossUpdate.status), `cross-user update blocked (${crossUpdate.status})`);
  });

  it('enforces no-project-no-analysis in the backend and isolates records per project', async () => {
    const owner = ensureTestOwnerSession();

    // Analysis / CAD / report against a nonexistent project are refused.
    const noProjectAnalysis = await fetchJson('/api/projects/proj-missing/analyses', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisType: 'shaft_static_design', parameters: {} }),
    });
    assert.strictEqual(noProjectAnalysis.status, 404);

    const noProjectCad = await fetchJson('/api/projects/proj-missing/cad/generate', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: 'run-missing' }),
    });
    assert.ok([404, 400].includes(noProjectCad.status));

    const noProjectReport = await fetchJson('/api/projects/proj-missing/reports', {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ analysisRunId: 'run-missing' }),
    });
    assert.strictEqual(noProjectReport.status, 404);

    // Two projects keep separate parameters and analysis records.
    const mkProject = async (name: string, diameter: number) => {
      const res = await fetchJson('/api/projects', {
        method: 'POST',
        headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          name,
          parameters: { materialId: 'aisi-4140', diameter, length: 320, torque: 500, force: 2500, rpm: 1450, safetyFactor: 2.0 },
        }),
      });
      assert.strictEqual(res.status, 201);
      return res.body;
    };
    const projA = await mkProject('Isolation A', 40);
    const projB = await mkProject('Isolation B', 60);

    const runA = await fetchJson(`/api/projects/${projA.id}/analyses`, {
      method: 'POST',
      headers: authHeaders(owner.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({}),
    });
    assert.strictEqual(runA.status, 201);

    const listA = await fetchJson(`/api/projects/${projA.id}/analyses`, { headers: authHeaders(owner.token) });
    const listB = await fetchJson(`/api/projects/${projB.id}/analyses`, { headers: authHeaders(owner.token) });
    assert.ok(listA.body.analyses.length >= 1);
    assert.strictEqual(listB.body.analyses.length, 0, 'project B sees none of project A analyses');

    const detailB = await fetchJson(`/api/projects/${projB.id}`, { headers: authHeaders(owner.token) });
    assert.strictEqual(detailB.body.parameters.diameter, 60, 'project B parameters unchanged by project A work');
  });
});
