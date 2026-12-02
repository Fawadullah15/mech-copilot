import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, isInTransaction, resetDatabase, runInTransaction } from '../db/client.js';
import { createProject, getProjectById, updateProject } from '../services/projectService.js';
import { createDesignVersion, getVersionsByProjectId, restoreDesignVersion } from '../services/versionService.js';

describe('SQLite Savepoint Transaction Management & Version Restore', () => {
  beforeEach(() => {
    resetDatabase();
    db.exec('CREATE TABLE IF NOT EXISTS tx_probe (id TEXT PRIMARY KEY, val TEXT NOT NULL);');
    db.exec('DELETE FROM tx_probe;');
  });

  it('commits a normal transaction cleanly and clears transaction state', () => {
    assert.strictEqual(isInTransaction(db), false);

    const out = runInTransaction(db, () => {
      assert.strictEqual(isInTransaction(db), true);
      db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('k1', 'v1');
      return 'committed';
    });

    assert.strictEqual(out, 'committed');
    assert.strictEqual(isInTransaction(db), false);
    const row = db.prepare('SELECT val FROM tx_probe WHERE id = ?;').get('k1') as { val: string } | undefined;
    assert.strictEqual(row?.val, 'v1');
  });

  it('rolls back a normal transaction on error and resets state', () => {
    assert.throws(() => {
      runInTransaction(db, () => {
        db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('k-fail', 'partial');
        throw new Error('forced failure');
      });
    }, /forced failure/);

    assert.strictEqual(isInTransaction(db), false);
    const row = db.prepare('SELECT val FROM tx_probe WHERE id = ?;').get('k-fail');
    assert.strictEqual(row, undefined);
  });

  it('supports nested transaction success using SQLite SAVEPOINT', () => {
    runInTransaction(db, () => {
      db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('outer', 'ok');
      runInTransaction(db, () => {
        assert.strictEqual(isInTransaction(db), true);
        db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('inner', 'ok');
        runInTransaction(db, () => {
          db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('deep', 'ok');
        });
      });
    });

    assert.strictEqual(isInTransaction(db), false);
    const rows = db.prepare('SELECT id FROM tx_probe ORDER BY id ASC;').all() as { id: string }[];
    assert.deepStrictEqual(rows.map((r) => r.id), ['deep', 'inner', 'outer']);
  });

  it('allows an inner transaction to roll back without corrupting the outer transaction', () => {
    runInTransaction(db, () => {
      db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('outer-before', 'keep');

      assert.throws(() => {
        runInTransaction(db, () => {
          db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('inner-fail', 'discard');
          throw new Error('inner failure');
        });
      }, /inner failure/);

      // Outer transaction remains healthy and active
      assert.strictEqual(isInTransaction(db), true);
      db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('outer-after', 'keep');
    });

    assert.strictEqual(isInTransaction(db), false);
    const ids = (db.prepare('SELECT id FROM tx_probe ORDER BY id ASC;').all() as { id: string }[]).map((r) => r.id);
    assert.deepStrictEqual(ids, ['outer-after', 'outer-before']);
  });

  it('rolls back both inner savepoint and outer transaction when outer also throws', () => {
    assert.throws(() => {
      runInTransaction(db, () => {
        db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('outer-1', 'discard');
        try {
          runInTransaction(db, () => {
            db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('inner-1', 'discard');
            throw new Error('inner boom');
          });
        } catch (err) {
          throw new Error(`outer aborted after: ${(err as Error).message}`);
        }
      });
    }, /outer aborted after: inner boom/);

    assert.strictEqual(isInTransaction(db), false);
    const count = db.prepare('SELECT COUNT(*) as c FROM tx_probe;').get() as { c: number };
    assert.strictEqual(count.c, 0);
  });

  it('recovers cleanly for subsequent transactions after a failed transaction', () => {
    assert.throws(() => {
      runInTransaction(db, () => {
        db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('bad', 'x');
        throw new Error('first failed');
      });
    }, /first failed/);

    assert.strictEqual(isInTransaction(db), false);

    runInTransaction(db, () => {
      db.prepare('INSERT INTO tx_probe (id, val) VALUES (?, ?);').run('good', 'ok');
    });

    assert.strictEqual(isInTransaction(db), false);
    const row = db.prepare('SELECT val FROM tx_probe WHERE id = ?;').get('good') as { val: string } | undefined;
    assert.strictEqual(row?.val, 'ok');
  });

  it('executes restoreDesignVersion and inner updateProject atomically without nested transaction errors', () => {
    const project = createProject({
      name: 'Savepoint Restore Shaft',
      parameters: {
        materialId: 'aisi-4140',
        diameter: 50,
        length: 300,
        torque: 400,
        force: 2000,
        rpm: 1500,
        safetyFactor: 2.0,
      },
    });

    const snap = createDesignVersion({
      projectId: project.id,
      version: 'v1.1',
      label: 'Baseline 50mm',
      parameters: { ...project.parameters, diameter: 50 },
    });

    // Mutate project to 70mm and then restore back to 50mm snapshot
    updateProject(project.id, { parameters: { ...project.parameters, diameter: 70 } });
    assert.strictEqual(getProjectById(project.id)?.parameters.diameter, 70);

    runInTransaction(db, () => {
      const restored = restoreDesignVersion(project.id, snap.id, db);
      assert.strictEqual(restored.project.parameters.diameter, 50);
      assert.ok(restored.newVersion?.restoredFromVersion === 'v1.1');
    });

    assert.strictEqual(isInTransaction(db), false);
    const fresh = getProjectById(project.id, false, db);
    assert.strictEqual(fresh?.parameters.diameter, 50);
    const versions = getVersionsByProjectId(project.id, db);
    assert.ok(versions.length >= 2);
  });
});
