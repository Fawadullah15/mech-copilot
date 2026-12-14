import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 031: CAD generation job lifecycle (Phase 4 brief).
 *
 * Adds async job tracking to `cad_models`:
 * - job_status: QUEUED | RUNNING | SUCCEEDED | FAILED | SUPERSEDED
 *   (existing rows default to SUCCEEDED — they were generated synchronously)
 * - job_error: failure message for FAILED jobs (row is preserved)
 * - job_sequence: per project+component monotonic sequence used to detect
 *   stale generations finishing after a newer revision succeeded
 * - changed_parameters: JSON diff vs the previous succeeded revision
 * - source_calculation_version: engine version of the source analysis run
 * - archived_at: soft-archive timestamp (NULL = active listing)
 */
export function migration031_cad_jobs(database: DatabaseSync): void {
  addColumnIfMissing(database, 'cad_models', 'job_status', "TEXT NOT NULL DEFAULT 'SUCCEEDED'");
  addColumnIfMissing(database, 'cad_models', 'job_error', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'job_sequence', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(database, 'cad_models', 'changed_parameters', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'source_calculation_version', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'archived_at', 'TEXT');

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_cad_models_job ON cad_models(project_id, component_id, job_sequence DESC);
    CREATE INDEX IF NOT EXISTS idx_cad_models_job_status ON cad_models(project_id, job_status);
  `);
}
