import assert from 'node:assert/strict';
import { describe, it, before, after, beforeEach } from 'node:test';
import type { Server } from 'node:http';
import app from '../app.ts';
import { resetDatabase } from '../db/client.js';
import { authHeaders, ensureTestOwnerSession } from './testAuthHelper.ts';

let server: Server;
let BASE_URL = '';

async function createProject(token: string, payload: Record<string, any>): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE_URL}/api/projects`, {
    method: 'POST',
    headers: authHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

describe('Phase 4 Slice A: DXF drawing export', () => {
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

  it('exports a DXF drawing for a project with shaft parameters', async () => {
    const owner = ensureTestOwnerSession();
    const created = await createProject(owner.token, {
      name: 'DXF Shaft Project',
      parameters: { diameter: 45, length: 320, materialId: 'aisi-4140' },
    });
    assert.strictEqual(created.status, 201);
    const projectId = created.body.id;

    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/drawing/export?format=dxf`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/dxf/);
    assert.match(res.headers.get('content-disposition') || '', /shaft-drawing-.*\.dxf/);
    const body = await res.text();
    assert.ok(body.includes('SECTION'), 'DXF contains SECTION');
    assert.ok(body.includes('$INSUNITS'), 'DXF declares $INSUNITS');
    assert.ok(body.includes('%%C45'), 'DXF contains %%C45 diameter text');
    assert.ok(body.includes('PROFILE'), 'DXF contains PROFILE layer');
  });

  it('returns 400 INPUT_INCOMPLETE for a project without shaft parameters', async () => {
    const owner = ensureTestOwnerSession();
    const created = await createProject(owner.token, { name: 'Empty DXF Project' });
    assert.strictEqual(created.status, 201);
    const projectId = created.body.id;

    const res = await fetch(`${BASE_URL}/api/projects/${projectId}/drawing/export?format=dxf`, {
      headers: authHeaders(owner.token),
    });
    assert.strictEqual(res.status, 400);
    const body = await res.json();
    assert.strictEqual(body.code, 'INPUT_INCOMPLETE');
    assert.ok(Array.isArray(body.missingInputs) && body.missingInputs.includes('diameter'));
    assert.ok(body.missingInputs.includes('length'));
  });
});
