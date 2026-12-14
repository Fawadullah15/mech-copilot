import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 029: CAD STL Export Artifacts.
 *
 * Adds nullable STL file/checksum columns to `cad_models`. STEP remains the
 * authoritative B-rep artifact (`file_id`/`checksum`); STL is the verified
 * tessellated export generated from the same OpenCASCADE solid.
 */
export function migration029_cad_stl_exports(database: DatabaseSync): void {
  addColumnIfMissing(database, 'cad_models', 'stl_file_id', 'TEXT');
  addColumnIfMissing(database, 'cad_models', 'stl_checksum', 'TEXT');

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_cad_models_stl_file ON cad_models(stl_file_id);
  `);
}
