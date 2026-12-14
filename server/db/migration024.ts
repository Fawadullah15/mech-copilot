import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 024: Persistent Manufacturing Handoff Packet & End-to-End Traceability (Prompt 23)
 */
export function migration024_manufacturing_handoff_packets(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS manufacturing_handoff_packets (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      project_id TEXT NOT NULL,
      project_revision INTEGER NOT NULL DEFAULT 1,
      packet_revision INTEGER NOT NULL DEFAULT 1,
      packet_number TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      analysis_id TEXT,
      cad_file_id TEXT,
      kinematics_config_id TEXT,
      process_plan_id TEXT,
      job_id TEXT,
      material_id TEXT,
      machine_id TEXT,
      project_identity_json TEXT NOT NULL DEFAULT '{}',
      engineering_evidence_json TEXT NOT NULL DEFAULT '{}',
      cad_cam_evidence_json TEXT NOT NULL DEFAULT '{}',
      resources_evidence_json TEXT NOT NULL DEFAULT '{}',
      process_plan_evidence_json TEXT NOT NULL DEFAULT '{}',
      production_evidence_json TEXT NOT NULL DEFAULT '{}',
      cost_evidence_json TEXT NOT NULL DEFAULT '{}',
      blockers_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      report_markdown TEXT,
      approved_by TEXT,
      approved_at TEXT,
      approval_notes TEXT,
      invalidated_reason TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_handoff_packets_ws_proj
      ON manufacturing_handoff_packets(workspace_id, project_id, packet_revision DESC);
    CREATE INDEX IF NOT EXISTS idx_handoff_packets_status
      ON manufacturing_handoff_packets(status);
  `);
}
