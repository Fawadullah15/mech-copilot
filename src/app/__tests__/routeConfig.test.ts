import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTHENTICATED_PATH,
  PRIMARY_ROUTES,
  getRouteById,
  getRouteByPath,
  normalizePathname,
  resolvePathForPageId,
} from '../routeConfig.ts';

describe('routeConfig — Central 8-Page Navigation Contract', () => {
  it('defines exactly eight primary navigation destinations in canonical order', () => {
    assert.strictEqual(PRIMARY_ROUTES.length, 8);
    assert.deepStrictEqual(
      PRIMARY_ROUTES.map((r) => ({ id: r.id, label: r.label, path: r.path })),
      [
        { id: 'dashboard', label: 'Dashboard', path: '/dashboard' },
        { id: 'projects', label: 'Projects', path: '/projects' },
        { id: 'copilot', label: 'AI Copilot', path: '/copilot' },
        { id: 'engineering', label: 'Engineering', path: '/engineering' },
        { id: 'cad-workspace', label: '3D CAD Workspace', path: '/cad-workspace' },
        { id: 'materials', label: 'Materials', path: '/materials' },
        { id: 'reports', label: 'Reports', path: '/reports' },
        { id: 'settings', label: 'Settings', path: '/settings' },
      ]
    );
  });

  it('uses /dashboard as the default authenticated landing path', () => {
    assert.strictEqual(DEFAULT_AUTHENTICATED_PATH, '/dashboard');
  });

  it('resolves direct paths and trailing slashes, and rejects unknown paths', () => {
    for (const route of PRIMARY_ROUTES) {
      assert.strictEqual(getRouteByPath(route.path)?.id, route.id);
      assert.strictEqual(getRouteByPath(`${route.path}/`)?.id, route.id);
      assert.strictEqual(getRouteById(route.id).path, route.path);
    }
    assert.strictEqual(normalizePathname('/projects/'), '/projects');
    assert.strictEqual(normalizePathname('/'), '/');
    assert.strictEqual(getRouteByPath('/unknown-route'), undefined);
    assert.strictEqual(getRouteByPath('/production'), undefined);
    assert.strictEqual(getRouteByPath('/industrial-pilot'), undefined);
  });

  it('maps legacy PageIds to canonical routes without exposing removed ERP/MES pages', () => {
    assert.strictEqual(resolvePathForPageId('workspace'), '/cad-workspace');
    assert.strictEqual(resolvePathForPageId('files'), '/cad-workspace');
    assert.strictEqual(resolvePathForPageId('calculations'), '/engineering');
    assert.strictEqual(resolvePathForPageId('analysis'), '/engineering');
    assert.strictEqual(resolvePathForPageId('copilot'), '/copilot');
    assert.strictEqual(resolvePathForPageId('nonexistent'), '/dashboard');
  });
});
