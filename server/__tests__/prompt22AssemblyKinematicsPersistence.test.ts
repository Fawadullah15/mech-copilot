import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../db/client.js';
import { assemblyKinematicsService, AssemblyKinematicsError } from '../services/assemblyKinematicsService.js';

describe('Prompt 22: CAD Assembly Kinematics Persistence & Revision Invalidation', () => {
  before(() => {
    initDatabase();
  });

  it('1. Saves, reloads, and increments revision of assembly kinematics configs while blocking demo persistence', () => {
    assert.throws(
      () =>
        assemblyKinematicsService.saveConfig({
          workspaceId: 'ws-p22-a',
          projectId: 'proj-demo',
          cadFileId: 'demo-two-stage-gearbox',
          name: 'Blocked Demo',
          joints: [],
          drivers: [],
          userId: 'u-eng',
          actorRole: 'engineer',
        }),
      (err: unknown) => err instanceof AssemblyKinematicsError && err.code === 'DEMO_PERSISTENCE_BLOCKED'
    );

    const saved = assemblyKinematicsService.saveConfig({
      workspaceId: 'ws-p22-a',
      projectId: 'proj-p22-1',
      cadFileId: 'file-asm-001',
      sourceRevisionHash: 'sha256-rev1',
      name: 'Gearbox Assembly v1',
      joints: [{ id: 'j1', name: 'Input Rev', type: 'revolute', parentComponent: 'Base', childComponent: 'Shaft', origin: [0, 0, 0], axis: [1, 0, 0] }],
      drivers: [{ id: 'd1', jointId: 'j1', driverType: 'revolute_rpm', rpm: 60, direction: 1 }],
      userId: 'u-eng',
      actorRole: 'engineer',
    });

    assert.equal(saved.revisionNumber, 1);
    assert.equal(saved.status, 'VALID');

    const loaded = assemblyKinematicsService.listConfigsForFile('file-asm-001', 'ws-p22-a', 'sha256-rev1');
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].joints.length, 1);
  });

  it('2. Enforces workspace isolation, viewer RBAC, and invalidates config to NEEDS_REVIEW when CAD revision changes', () => {
    const saved = assemblyKinematicsService.saveConfig({
      workspaceId: 'ws-p22-b',
      projectId: 'proj-p22-2',
      cadFileId: 'file-asm-002',
      sourceRevisionHash: 'sha256-old',
      name: 'Slider Mechanism',
      joints: [],
      drivers: [],
      userId: 'u-eng',
      actorRole: 'engineer',
    });

    assert.throws(
      () => assemblyKinematicsService.getConfigById(saved.id, 'ws-other'),
      (err: unknown) => err instanceof AssemblyKinematicsError && err.statusCode === 403
    );

    assert.throws(
      () =>
        assemblyKinematicsService.saveConfig({
          workspaceId: 'ws-p22-b',
          projectId: 'proj-p22-2',
          cadFileId: 'file-asm-002',
          name: 'Blocked Viewer Edit',
          joints: [],
          drivers: [],
          userId: 'u-viewer',
          actorRole: 'viewer',
        }),
      (err: unknown) => err instanceof AssemblyKinematicsError && err.statusCode === 403
    );

    // CAD file revision hash changes -> dependent config becomes NEEDS_REVIEW
    const afterRevChange = assemblyKinematicsService.listConfigsForFile('file-asm-002', 'ws-p22-b', 'sha256-new-rev');
    assert.equal(afterRevChange[0].status, 'NEEDS_REVIEW');

    assemblyKinematicsService.deleteConfig(saved.id, 'ws-p22-b', 'engineer');
    assert.equal(assemblyKinematicsService.listConfigsForFile('file-asm-002', 'ws-p22-b').length, 0);
  });
});
