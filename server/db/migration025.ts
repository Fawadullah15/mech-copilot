import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 025: Parametric OpenCASCADE CAD Models & Analysis-Run Traceability.
 * Additive columns on existing `cad_models` table; preserves all prior rows.
 */
export function migration025_parametric_cad_models(database: DatabaseSync): void {
  addColumnIfMissing(database, 'cad_models', 'component_id', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'analysis_run_id', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'revision_code', "TEXT NOT NULL DEFAULT 'CAD-REV-1'");
  addColumnIfMissing(database, 'cad_models', 'geometry_type', "TEXT NOT NULL DEFAULT 'solid_shaft'");
  addColumnIfMissing(database, 'cad_models', 'validation_status', "TEXT NOT NULL DEFAULT 'PENDING'");
  addColumnIfMissing(database, 'cad_models', 'validation_report', "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(database, 'cad_models', 'kernel_version', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'volume_mm3', 'REAL');
  addColumnIfMissing(database, 'cad_models', 'bounding_box', "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(database, 'cad_models', 'tessellation_file_id', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'status', "TEXT NOT NULL DEFAULT 'ACTIVE'");
  addColumnIfMissing(database, 'cad_models', 'created_by', 'TEXT');

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_cad_models_analysis_run ON cad_models(analysis_run_id);
    CREATE INDEX IF NOT EXISTS idx_cad_models_project_rev ON cad_models(project_id, created_at DESC);
  `);
}
