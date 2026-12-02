import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 023: CAD Assembly Kinematics, Joint Definitions & Motion Drivers (Prompt 22)
 */
export function migration023_cad_assembly_kinematics(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cad_assembly_kinematics_configs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      project_id TEXT NOT NULL,
      cad_file_id TEXT NOT NULL,
      source_revision_hash TEXT,
      config_name TEXT NOT NULL,
      revision_number INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'VALID',
      joints_json TEXT NOT NULL DEFAULT '[]',
      drivers_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      created_by TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cad_kinematics_ws_file
      ON cad_assembly_kinematics_configs(workspace_id, cad_file_id);
    CREATE INDEX IF NOT EXISTS idx_cad_kinematics_project
      ON cad_assembly_kinematics_configs(project_id);
  `);
}
