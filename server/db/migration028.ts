import type { DatabaseSync } from 'node:sqlite';

/**
 * Migration 028: Project Material Selections & Immutable Snapshots.
 *
 * Records server-verified project-to-material associations with an immutable
 * snapshot of the material's properties, verification status, and source
 * provenance at selection time.
 */
export function migration028_project_material_selections(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_material_selections (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      material_id TEXT NOT NULL,
      material_name TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      material_snapshot_json TEXT NOT NULL,
      selected_by TEXT NOT NULL,
      selected_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (material_id) REFERENCES materials_catalog(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_project_material_selections_proj_time
      ON project_material_selections(project_id, selected_at DESC);
    CREATE INDEX IF NOT EXISTS idx_project_material_selections_material
      ON project_material_selections(material_id);
  `);
}
