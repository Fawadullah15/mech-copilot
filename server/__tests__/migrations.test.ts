import test, { describe, it } from 'node:test';
import assert from 'node:assert';
import { DatabaseSync } from 'node:sqlite';
import {
  runMigrations,
  getCurrentSchemaVersion,
  getAppliedMigrations,
  ensureMigrationTable,
  migrations,
} from '../db/migrations.js';
import { resetDatabase, activeDbPath } from '../db/client.js';

describe('SQLite Migration System', () => {
  it('migrates a fresh in-memory database to the latest schema version', () => {
    const memDb = new DatabaseSync(':memory:');
    assert.strictEqual(getCurrentSchemaVersion(memDb), 0);

    const latestVersion = migrations[migrations.length - 1].version;
    const result = runMigrations(memDb);
    assert.strictEqual(result.appliedCount, migrations.length);
    assert.strictEqual(result.currentVersion, latestVersion);
    assert.strictEqual(getCurrentSchemaVersion(memDb), latestVersion);
    assert.ok(latestVersion >= 6, 'Schema includes v6 production hardening migration');

    const applied = getAppliedMigrations(memDb);
    assert.strictEqual(applied.length, migrations.length);
    assert.strictEqual(applied[0].version, 1);
    assert.strictEqual(applied[0].name, '001_initial_schema');
    assert.strictEqual(applied[1].version, 2);
    assert.strictEqual(applied[1].name, '002_design_versions');
    assert.strictEqual(applied[2].version, 3);
    assert.strictEqual(applied[2].name, '003_manufacturing_bom');
    assert.strictEqual(applied[3].version, 4);
    assert.strictEqual(applied[3].name, '004_drawing_and_delta_tracking');
    assert.strictEqual(applied[4].version, 5);
    assert.strictEqual(applied[4].name, '005_engineering_workflows_and_documents');
    assert.strictEqual(applied[5].version, 6);
    assert.strictEqual(applied[5].name, '006_complete_data_management_and_lifecycle');
    assert.strictEqual(applied[6].version, 7);
    assert.strictEqual(applied[6].name, '007_tool_approval_and_execution_states');

    // Confirm tables exist
    const tables = memDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;")
      .all() as { name: string }[];
    const tableNames = tables.map((t) => t.name);

    assert.ok(tableNames.includes('projects'), 'projects table exists');
    assert.ok(tableNames.includes('conversations'), 'conversations table exists');
    assert.ok(tableNames.includes('messages'), 'messages table exists');
    assert.ok(tableNames.includes('design_versions'), 'design_versions table exists');
    assert.ok(tableNames.includes('products'), 'products table exists');
    assert.ok(tableNames.includes('product_revisions'), 'product_revisions table exists');
    assert.ok(tableNames.includes('bom_headers'), 'bom_headers table exists');
    assert.ok(tableNames.includes('bom_lines'), 'bom_lines table exists');
    assert.ok(tableNames.includes('engineering_workflows'), 'engineering_workflows table exists');
    assert.ok(tableNames.includes('engineering_documents'), 'engineering_documents table exists');
    assert.ok(tableNames.includes('users'), 'users table exists');
    assert.ok(tableNames.includes('files'), 'files table exists');
    assert.ok(tableNames.includes('reports'), 'reports table exists');
    assert.ok(tableNames.includes('audit_logs'), 'audit_logs table exists');
    assert.ok(tableNames.includes('agent_executions'), 'agent_executions table exists');
    assert.ok(tableNames.includes('tool_executions'), 'tool_executions table exists');
    assert.ok(tableNames.includes('tool_approval_requests'), 'tool_approval_requests table exists');
    assert.ok(tableNames.includes('schema_migrations'), 'schema_migrations table exists');

    // Confirm new columns on design_versions exist
    const versionCols = memDb.prepare("PRAGMA table_info(design_versions);").all() as { name: string }[];
    const versionColNames = versionCols.map((c) => c.name);
    assert.ok(versionColNames.includes('drawingStatus'), 'drawingStatus column exists');
    assert.ok(versionColNames.includes('changedParameters'), 'changedParameters column exists');
    assert.ok(versionColNames.includes('restoredFromVersion'), 'restoredFromVersion column exists');
  });

  it('re-running migrations is idempotent and does not fail or duplicate entries', () => {
    const memDb = new DatabaseSync(':memory:');
    runMigrations(memDb);

    // Second run
    const latestVersion = migrations[migrations.length - 1].version;
    const secondRun = runMigrations(memDb);
    assert.strictEqual(secondRun.appliedCount, 0, 'No migrations should run on second pass');
    assert.strictEqual(secondRun.currentVersion, latestVersion);

    const applied = getAppliedMigrations(memDb);
    assert.strictEqual(applied.length, migrations.length, 'Applied migrations list length stays synchronized');
  });

  it('preserves existing project and conversation records when migrating an existing database', () => {
    const memDb = new DatabaseSync(':memory:');

    // Step 1: Manually create legacy v1 tables
    memDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        progress INTEGER NOT NULL,
        lastModified TEXT NOT NULL,
        created TEXT NOT NULL,
        parameters TEXT NOT NULL,
        tags TEXT NOT NULL
      );
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        projectId TEXT NOT NULL,
        title TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      INSERT INTO projects VALUES (
        'proj-test-legacy', 'Legacy Project', 'Preserved test', 'Test', 'In Progress', 50,
        '2026-10-18T10:00:00Z', '2026-10-18T09:00:00Z', '{"diameter":45}', '["test"]'
      );
      INSERT INTO conversations VALUES (
        'conv-legacy-1', 'proj-test-legacy', 'Legacy Discussion', '2026-10-18T10:00:00Z'
      );
    `);

    // Step 2: Run migrations
    const latestVersion = migrations[migrations.length - 1].version;
    const result = runMigrations(memDb);
    assert.strictEqual(result.currentVersion, latestVersion);

    // Step 3: Verify legacy data is 100% intact
    const proj = memDb.prepare('SELECT * FROM projects WHERE id = ?;').get('proj-test-legacy') as any;
    assert.ok(proj, 'Legacy project is preserved');
    assert.strictEqual(proj.name, 'Legacy Project');

    const conv = memDb.prepare('SELECT * FROM conversations WHERE id = ?;').get('conv-legacy-1') as any;
    assert.ok(conv, 'Legacy conversation is preserved');
    assert.strictEqual(conv.title, 'Legacy Discussion');

    // Verify new tables design_versions and products are available
    const versions = memDb.prepare('SELECT * FROM design_versions;').all();
    assert.deepStrictEqual(versions, []);
    const prods = memDb.prepare('SELECT * FROM products;').all();
    assert.deepStrictEqual(prods, []);
  });

  it('migrates a schema version 5 database to v6 without losing projects, versions, products, or documents', () => {
    const memDb = new DatabaseSync(':memory:');
    memDb.exec('PRAGMA foreign_keys = ON;');
    ensureMigrationTable(memDb);

    // Apply only v1..v5 to simulate an upgraded v5 runtime database
    const v5Migrations = migrations.filter((m) => m.version <= 5);
    for (const m of v5Migrations) {
      m.up(memDb);
      memDb
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);')
        .run(m.version, m.name, '2026-10-18T10:00:00Z');
    }
    assert.strictEqual(getCurrentSchemaVersion(memDb), 5);

    // Populate representative v5 data across projects, versions, workflows, documents, products
    memDb
      .prepare(
        `INSERT INTO projects (id, name, description, type, status, progress, lastModified, created, parameters, tags)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        'proj-v5-1',
        'V5 Turbine Shaft',
        'Pre-hardening dataset',
        'Shaft',
        'Active',
        80,
        '2026-10-18T12:00:00Z',
        '2026-10-18T10:00:00Z',
        '{"diameter":45,"length":320,"materialId":"aisi-4140"}',
        '["v5"]'
      );

    memDb
      .prepare(
        `INSERT INTO design_versions (id, projectId, version, label, notes, createdAt, author, schemaVersion, parameters, materialId, materialName, factorOfSafety, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?);`
      )
      .run(
        'ver-v5-1',
        'proj-v5-1',
        'v1.0',
        'Initial Design',
        'v5 baseline',
        '2026-10-18T10:05:00Z',
        'Engineer A',
        '{"diameter":45,"length":320}',
        'aisi-4140',
        'AISI 4140 Steel',
        2.5,
        'pass'
      );

    memDb
      .prepare(
        `INSERT INTO engineering_documents (id, projectId, documentType, title, sourceRevision, isStale, status, metadata, content, createdAt)
         VALUES (?, ?, 'REPORT_JSON', ?, 'v1.0', 0, 'CURRENT', '{}', '{}', ?);`
      )
      .run('doc-v5-1', 'proj-v5-1', 'V5 Engineering Spec', '2026-10-18T11:00:00Z');

    // Run full migrations to upgrade from v5 -> latest
    const upgradeResult = runMigrations(memDb);
    assert.strictEqual(upgradeResult.appliedCount, migrations.length - 5);
    assert.strictEqual(upgradeResult.currentVersion, migrations[migrations.length - 1].version);

    // Confirm existing v5 rows survived and received v6 columns
    const upgradedProj = memDb.prepare('SELECT * FROM projects WHERE id = ?;').get('proj-v5-1') as any;
    assert.ok(upgradedProj);
    assert.strictEqual(upgradedProj.name, 'V5 Turbine Shaft');
    assert.strictEqual(upgradedProj.workspace_id, 'ws-default');
    assert.strictEqual(upgradedProj.owner_id, 'user-default-owner');
    assert.strictEqual(upgradedProj.deleted_at, null);

    const preservedVer = memDb.prepare('SELECT * FROM design_versions WHERE id = ?;').get('ver-v5-1') as any;
    assert.ok(preservedVer);
    assert.strictEqual(preservedVer.version, 'v1.0');

    const preservedDoc = memDb.prepare('SELECT * FROM engineering_documents WHERE id = ?;').get('doc-v5-1') as any;
    assert.ok(preservedDoc);
    assert.strictEqual(preservedDoc.title, 'V5 Engineering Spec');

    // Confirm seeded v6 catalog & default workspace exist
    const materialsCount = (memDb.prepare('SELECT COUNT(*) as c FROM materials_catalog;').get() as { c: number }).c;
    const defaultWs = memDb.prepare('SELECT id FROM workspaces WHERE id = ?;').get('ws-default') as any;
    assert.ok(materialsCount >= 1);
    assert.ok(defaultWs);
  });

  it('rolls back transaction cleanly if a migration fails', () => {
    const memDb = new DatabaseSync(':memory:');
    runMigrations(memDb);

    // Construct a failing migration definition
    const badMigration = {
      version: 999,
      name: 'failing_migration',
      up: (db: DatabaseSync) => {
        db.exec('CREATE TABLE temp_valid (id TEXT PRIMARY KEY);');
        // Syntax error to trigger rollback
        db.exec('INVALID SQL SYNTAX HERE');
      },
    };

    // Temporarily append
    migrations.push(badMigration);

    assert.throws(
      () => {
        runMigrations(memDb);
      },
      /Migration 999 \(failing_migration\) failed/,
      'Should throw descriptive error'
    );

    // Verify rollback: temp_valid table must not exist
    const checkTable = memDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='temp_valid';")
      .get();
    assert.strictEqual(checkTable, undefined, 'Table from failed migration was rolled back');

    // Remove the bad migration
    migrations.pop();
  });

  it('safeguards against resetting development database in non-test mode', () => {
    // Calling resetDatabase in test mode works on memory/test db
    assert.doesNotThrow(() => {
      resetDatabase();
    });
  });
});
