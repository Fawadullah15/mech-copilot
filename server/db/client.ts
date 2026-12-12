import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { ensureStorageLayout, isTestEnvironment } from '../config/storageConfig.js';
import { runMigrations } from './migrations.js';

/**
 * Returns true if running in any automated test environment.
 */
export function isTestMode(): boolean {
  return isTestEnvironment();
}

/**
 * Resolves the SQLite database path:
 * - Test mode: defaults to ':memory:' or process.env.TEST_DATABASE_URL
 * - Explicit DATABASE_URL (non-legacy): honored directly
 * - Default workstation/production: stored cleanly outside the source repo in MechanicalCopilotData/database/mechanical_copilot.db.
 *   If a populated legacy repo DB exists at ./data/mech-copilot.db and the external DB does not yet exist,
 *   migrates it safely with an untouched legacy archive backup.
 */
export function resolveDatabasePath(): string {
  if (isTestMode()) {
    const testUrl = process.env.TEST_DATABASE_URL || ':memory:';
    if (testUrl !== ':memory:') {
      const target = testUrl.startsWith('file:') ? testUrl.slice(5) : testUrl;
      const dir = path.dirname(path.resolve(target));
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      return path.resolve(target);
    }
    return ':memory:';
  }

  const paths = ensureStorageLayout();
  const explicitUrl = process.env.DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  const legacyRepoDb = path.resolve(process.cwd(), 'data', 'mech-copilot.db');

  const isPostgresUri = Boolean(
    explicitUrl && (explicitUrl.startsWith('postgres://') || explicitUrl.startsWith('postgresql://'))
  );

  if (explicitUrl && !isPostgresUri && explicitUrl !== 'file:./data/mech-copilot.db' && explicitUrl !== './data/mech-copilot.db') {
    const filePath = explicitUrl.startsWith('file:') ? explicitUrl.slice(5) : explicitUrl;
    if (filePath !== ':memory:') {
      const resolved = path.resolve(filePath);
      const dir = path.dirname(resolved);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      return resolved;
    }
    return ':memory:';
  }

  const externalDbPath = path.join(paths.databaseDir, 'mechanical_copilot.db');

  // Preserve existing repo database cleanly upon first transition to external MechanicalCopilotData
  if (!fs.existsSync(externalDbPath) && fs.existsSync(legacyRepoDb)) {
    try {
      const legacyStat = fs.statSync(legacyRepoDb);
      if (legacyStat.size > 0) {
        const archiveCopy = path.join(paths.dbBackupsDir, `legacy-import-${Date.now()}.db`);
        fs.copyFileSync(legacyRepoDb, archiveCopy);
        const tmpTarget = `${externalDbPath}.tmp.${process.pid}`;
        fs.copyFileSync(legacyRepoDb, tmpTarget);
        fs.renameSync(tmpTarget, externalDbPath);
        console.log(`[Database] Preserved existing user database safely into external storage: ${externalDbPath}`);
      }
    } catch (err: any) {
      console.warn('[Database] Failed legacy DB external copy, falling back safely:', err?.message);
      return legacyRepoDb;
    }
  }

  return externalDbPath;
}

function configureDatabaseConnection(database: DatabaseSync, dbPath: string): void {
  database.exec('PRAGMA foreign_keys = ON;');
  database.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') {
    try {
      database.exec('PRAGMA journal_mode = WAL;');
      database.exec('PRAGMA synchronous = NORMAL;');
    } catch {
      // Ignore if database opened read-only or restricted
    }
  }
}

export let activeDbPath = resolveDatabasePath();
export let db = new DatabaseSync(activeDbPath);
configureDatabaseConnection(db, activeDbPath);

export function getDb(): DatabaseSync {
  return db;
}

export function initDatabase() {
  return runMigrations(db, activeDbPath);
}

export function checkpointWal(database: DatabaseSync = db): void {
  if (activeDbPath === ':memory:') return;
  try {
    database.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // Non-fatal
  }
}

export function runSqliteIntegrityCheck(database: DatabaseSync = db): {
  ok: boolean;
  integrityCheck: string;
  foreignKeyViolations: any[];
} {
  const integrityRow = database.prepare('PRAGMA integrity_check;').get() as { integrity_check: string } | undefined;
  const fkViolations = database.prepare('PRAGMA foreign_key_check;').all() as any[];
  const integrityCheck = integrityRow?.integrity_check || 'unknown';
  return {
    ok: integrityCheck === 'ok' && fkViolations.length === 0,
    integrityCheck,
    foreignKeyViolations: fkViolations,
  };
}

/**
 * Safely closes active SQLite handle after flushing WAL checkpoint.
 */
export function closeDatabase(): void {
  try {
    checkpointWal(db);
    db.close();
  } catch {
    // Already closed or in-memory
  }
}

/**
 * Atomically switches active DB file (used after verified disaster recovery swap).
 */
export function reopenDatabaseConnection(newPath: string = activeDbPath): DatabaseSync {
  try {
    checkpointWal(db);
    db.close();
  } catch {
    // ignore if closed
  }
  activeDbPath = newPath;
  db = new DatabaseSync(activeDbPath);
  configureDatabaseConnection(db, activeDbPath);
  return db;
}

export function resetDatabase() {
  // CRITICAL SAFEGUARD: Never allow dropping tables from development/production database
  if (!isTestMode() && activeDbPath !== ':memory:' && !activeDbPath.includes('test')) {
    throw new Error(`CRITICAL SAFETY ERROR: Attempted to call resetDatabase() on protected database: ${activeDbPath}`);
  }
  db.exec(`
    DROP TRIGGER IF EXISTS trg_audit_logs_no_update;
    DROP TRIGGER IF EXISTS trg_audit_logs_no_delete;
    DROP TRIGGER IF EXISTS trg_bench_ref_evidence_no_update;
    DROP TABLE IF EXISTS project_material_selections;
    DROP TABLE IF EXISTS agent_conversation_state;
    DROP TABLE IF EXISTS shaft_calculation_drafts;
    DROP TABLE IF EXISTS shaft_requirement_drafts;
    DROP TABLE IF EXISTS benchmark_reports;
    DROP TABLE IF EXISTS benchmark_corrective_actions;
    DROP TABLE IF EXISTS benchmark_engineer_assessments;
    DROP TABLE IF EXISTS benchmark_numerical_error_metrics;
    DROP TABLE IF EXISTS benchmark_comparison_results;
    DROP TABLE IF EXISTS benchmark_reference_evidence;
    DROP TABLE IF EXISTS benchmark_reference_datasets;
    DROP TABLE IF EXISTS benchmark_components;
    DROP TABLE IF EXISTS benchmark_campaigns;
    DROP TABLE IF EXISTS pilot_reports;
    DROP TABLE IF EXISTS pilot_safety_releases;
    DROP TABLE IF EXISTS pilot_engineer_reviews;
    DROP TABLE IF EXISTS pilot_production_observations;
    DROP TABLE IF EXISTS pilot_validation_records;
    DROP TABLE IF EXISTS pilot_validation_datasets;
    DROP TABLE IF EXISTS pilot_material_quotations;
    DROP TABLE IF EXISTS pilot_workholding_profiles;
    DROP TABLE IF EXISTS pilot_tooling_profiles;
    DROP TABLE IF EXISTS pilot_machines;
    DROP TABLE IF EXISTS pilot_engineers;
    DROP TABLE IF EXISTS pilot_sites;
    DROP TABLE IF EXISTS pilot_organizations;
    DROP TABLE IF EXISTS integrity_checks;
    DROP TABLE IF EXISTS backup_settings;
    DROP TABLE IF EXISTS database_backups;
    DROP TABLE IF EXISTS audit_logs;
    DROP TABLE IF EXISTS application_settings;
    DROP TABLE IF EXISTS user_preferences;
    DROP TABLE IF EXISTS resource_revision_history;
    DROP TABLE IF EXISTS currency_exchange_rates;
    DROP TABLE IF EXISTS pricing_rate_history;
    DROP TABLE IF EXISTS pricing_rates;
    DROP TABLE IF EXISTS country_pricing_profiles;
    DROP TABLE IF EXISTS cutting_parameter_recommendations;
    DROP TABLE IF EXISTS tool_material_compatibility;
    DROP TABLE IF EXISTS cutting_tools;
    DROP TABLE IF EXISTS tool_holders;
    DROP TABLE IF EXISTS machine_spindle_curves;
    DROP TABLE IF EXISTS machine_axes_limits;
    DROP TABLE IF EXISTS cnc_machines;
    DROP TABLE IF EXISTS material_machining_profiles;
    DROP TABLE IF EXISTS manufacturing_operations;
    DROP TABLE IF EXISTS standards_catalog;
    DROP TABLE IF EXISTS materials_catalog;
    DROP TABLE IF EXISTS resource_sources;
    DROP TABLE IF EXISTS tool_approval_requests;
    DROP TABLE IF EXISTS tool_executions;
    DROP TABLE IF EXISTS agent_executions;
    DROP TABLE IF EXISTS reports;
    DROP TABLE IF EXISTS process_plan_approvals;
    DROP TABLE IF EXISTS process_plan_revisions;
    DROP TABLE IF EXISTS process_plans;
    DROP TABLE IF EXISTS simulation_reports;
    DROP TABLE IF EXISTS simulation_stability_records;
    DROP TABLE IF EXISTS simulation_cad_deviations;
    DROP TABLE IF EXISTS simulation_material_removals;
    DROP TABLE IF EXISTS simulation_collisions;
    DROP TABLE IF EXISTS simulation_jobs;
    DROP TABLE IF EXISTS simulation_configurations;
    DROP TABLE IF EXISTS simulation_fixtures;
    DROP TABLE IF EXISTS agentic_workflow_events;
    DROP TABLE IF EXISTS agentic_project_contexts;
    DROP TABLE IF EXISTS agentic_approvals;
    DROP TABLE IF EXISTS agentic_tool_executions;
    DROP TABLE IF EXISTS agentic_workflow_steps;
    DROP TABLE IF EXISTS agentic_workflows;
    DROP TABLE IF EXISTS cam_inspection_findings;
    DROP TABLE IF EXISTS cam_gcode_inspections;
    DROP TABLE IF EXISTS dfm_findings;
    DROP TABLE IF EXISTS dfm_inspections;
    DROP TABLE IF EXISTS cad_recognized_features;
    DROP TABLE IF EXISTS cad_geometry_analyses;
    DROP TABLE IF EXISTS file_processing_results;
    DROP TABLE IF EXISTS file_processing_jobs;
    DROP TABLE IF EXISTS file_versions;
    DROP TABLE IF EXISTS files;
    DROP TABLE IF EXISTS engineering_parameters;
    DROP TABLE IF EXISTS analysis_results;
    DROP TABLE IF EXISTS analysis_runs;
    DROP TABLE IF EXISTS cad_models;
    DROP TABLE IF EXISTS idempotency_keys;
    DROP TABLE IF EXISTS component_revisions;
    DROP TABLE IF EXISTS engineering_inputs;
    DROP TABLE IF EXISTS project_components;
    DROP TABLE IF EXISTS bom_lines;
    DROP TABLE IF EXISTS bom_headers;
    DROP TABLE IF EXISTS product_revisions;
    DROP TABLE IF EXISTS products;
    DROP TABLE IF EXISTS engineering_documents;
    DROP TABLE IF EXISTS engineering_workflows;
    DROP TABLE IF EXISTS design_versions;
    DROP TABLE IF EXISTS messages;
    DROP TABLE IF EXISTS conversations;
    DROP TABLE IF EXISTS projects;
    DROP TABLE IF EXISTS workspace_members;
    DROP TABLE IF EXISTS workspaces;
    DROP TABLE IF EXISTS user_sessions;
    DROP TABLE IF EXISTS users;
    DROP TABLE IF EXISTS schema_migrations;
  `);
  initDatabase();
}

const txDepthMap = new WeakMap<DatabaseSync, number>();
let savepointSeq = 0;

/**
 * Returns true if the given SQLite connection currently has an active transaction.
 */
export function isInTransaction(database: DatabaseSync = db): boolean {
  const trackedDepth = txDepthMap.get(database) ?? 0;
  const nativeTx = Boolean((database as unknown as { isTransaction?: boolean }).isTransaction);
  return trackedDepth > 0 || nativeTx;
}

/**
 * Executes a synchronous unit of work atomically inside a SQLite transaction.
 * Top-level calls use `BEGIN IMMEDIATE`; nested calls use SQLite `SAVEPOINT`
 * so inner rollbacks never throw "cannot start a transaction within a transaction"
 * and can recover without corrupting an outer transaction.
 */
export function runInTransaction<T>(fn: () => T): T;
export function runInTransaction<T>(database: DatabaseSync, fn: () => T): T;
export function runInTransaction<T>(
  databaseOrFn: DatabaseSync | (() => T),
  maybeFn?: () => T
): T {
  const database = typeof databaseOrFn === 'function' ? db : databaseOrFn;
  const fn = typeof databaseOrFn === 'function' ? databaseOrFn : maybeFn!;

  const depth = txDepthMap.get(database) ?? 0;
  const nativeTx = Boolean((database as unknown as { isTransaction?: boolean }).isTransaction);
  const useSavepoint = depth > 0 || nativeTx;
  const savepointName = useSavepoint ? `sp_tx_${++savepointSeq}` : '';

  if (useSavepoint) {
    database.exec(`SAVEPOINT ${savepointName};`);
  } else {
    database.exec('BEGIN IMMEDIATE;');
  }

  txDepthMap.set(database, depth + 1);
  try {
    const result = fn();
    if (useSavepoint) {
      database.exec(`RELEASE SAVEPOINT ${savepointName};`);
    } else {
      database.exec('COMMIT;');
    }
    return result;
  } catch (err) {
    if (useSavepoint) {
      try {
        database.exec(`ROLLBACK TO SAVEPOINT ${savepointName};`);
      } catch {}
      try {
        database.exec(`RELEASE SAVEPOINT ${savepointName};`);
      } catch {}
    } else {
      try {
        database.exec('ROLLBACK;');
      } catch {}
    }
    throw err;
  } finally {
    if (depth === 0) {
      txDepthMap.delete(database);
    } else {
      txDepthMap.set(database, depth);
    }
  }
}
