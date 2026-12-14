import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hasActiveProject, resolveActiveProjectPointer } from '../activeProject.ts';
import { filterProjects, sortProjects } from '../projectListUtils.ts';
import type { Project } from '../../types/index.ts';

function project(partial: Partial<Project>): Project {
  return {
    id: 'proj-1',
    name: 'Project',
    description: '',
    type: 'Shaft Design',
    status: 'Active',
    progress: 0,
    lastModified: '2026-12-14T00:00:00.000Z',
    created: '2026-12-01T00:00:00.000Z',
    parameters: {
      materialId: '',
      diameter: 0,
      length: 0,
      torque: 0,
      force: 0,
      rpm: 0,
      safetyFactor: 0,
      temperature: 20,
      criterion: 'Von Mises',
      deflectionLimitRatio: 1000,
    },
    tags: [],
    ...partial,
  } as Project;
}

describe('Phase 2: active project resolution', () => {
  const a = project({ id: 'proj-a', name: 'A' });
  const b = project({ id: 'proj-b', name: 'B' });

  it('restores a verified pointer', () => {
    assert.strictEqual(resolveActiveProjectPointer([a, b], 'proj-b')?.id, 'proj-b');
  });

  it('returns null for a deleted or foreign pointer instead of substituting another project', () => {
    assert.strictEqual(resolveActiveProjectPointer([a, b], 'proj-gone'), null);
    assert.strictEqual(resolveActiveProjectPointer([], 'proj-a'), null);
    assert.strictEqual(resolveActiveProjectPointer([a, b], null), null);
  });

  it('keeps the still-valid current project when the pointer is missing', () => {
    assert.strictEqual(resolveActiveProjectPointer([a, b], null, 'proj-a')?.id, 'proj-a');
    assert.strictEqual(resolveActiveProjectPointer([a, b], 'proj-gone', 'proj-b')?.id, 'proj-b');
  });

  it('hasActiveProject gates project-specific work', () => {
    assert.strictEqual(hasActiveProject(a), true);
    assert.strictEqual(hasActiveProject(null), false);
    assert.strictEqual(hasActiveProject(undefined), false);
  });
});

describe('Phase 2: project list filter and sort', () => {
  const projects = [
    project({ id: '1', name: 'Alpha Gearbox', type: 'Gearbox Design', status: 'Active', progress: 40, created: '2026-12-03T00:00:00.000Z', lastModified: '2026-12-10T00:00:00.000Z', requirements: { summary: 'High torque drive', specifications: [], constraints: [] } }),
    project({ id: '2', name: 'Beta Shaft', type: 'Shaft Design', status: 'Review', progress: 80, created: '2026-12-01T00:00:00.000Z', lastModified: '2026-12-12T00:00:00.000Z' }),
    project({ id: '3', name: 'Gamma Shaft', type: 'Shaft Design', status: 'Archived', progress: 100, created: '2026-12-02T00:00:00.000Z', lastModified: '2026-12-11T00:00:00.000Z' }),
  ];

  it('filters by type and status, excluding archived from All', () => {
    assert.deepStrictEqual(filterProjects(projects, '', 'All').map((p) => p.id), ['1', '2']);
    assert.deepStrictEqual(filterProjects(projects, '', 'Gears').map((p) => p.id), ['1']);
    assert.deepStrictEqual(filterProjects(projects, '', 'Archived').map((p) => p.id), ['3']);
    assert.deepStrictEqual(filterProjects(projects, '', 'Review').map((p) => p.id), ['2']);
  });

  it('searches name and requirements text', () => {
    assert.deepStrictEqual(filterProjects(projects, 'beta', 'All').map((p) => p.id), ['2']);
    assert.deepStrictEqual(filterProjects(projects, 'high torque', 'All').map((p) => p.id), ['1']);
  });

  it('sorts by name, created, progress and lastModified in both directions', () => {
    assert.deepStrictEqual(sortProjects(projects, 'name', 'asc').map((p) => p.id), ['1', '2', '3']);
    assert.deepStrictEqual(sortProjects(projects, 'name', 'desc').map((p) => p.id), ['3', '2', '1']);
    assert.deepStrictEqual(sortProjects(projects, 'created', 'asc').map((p) => p.id), ['2', '3', '1']);
    assert.deepStrictEqual(sortProjects(projects, 'progress', 'desc').map((p) => p.id), ['3', '2', '1']);
    assert.deepStrictEqual(sortProjects(projects, 'lastModified', 'desc').map((p) => p.id), ['2', '3', '1']);
  });

  it('does not mutate the input array when sorting', () => {
    const before = projects.map((p) => p.id);
    sortProjects(projects, 'name', 'desc');
    assert.deepStrictEqual(projects.map((p) => p.id), before);
  });
});
