import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 026: Persistent MVP Shaft Agent Workflow State, Requirement Drafts,
 * and Pending Calculation Drafts (Phase 4).
 */
export function migration026_mvp_agent_drafts(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS shaft_requirement_drafts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      operation TEXT NOT NULL CHECK(operation IN ('size', 'verify', 'size_and_verify')),
      payload_json TEXT NOT NULL,
      normalized_json TEXT NOT NULL DEFAULT '{}',
      material_provenance_json TEXT NOT NULL DEFAULT '{}',
      missing_json TEXT NOT NULL DEFAULT '[]',
      invalid_json TEXT NOT NULL DEFAULT '[]',
      unsupported_json TEXT NOT NULL DEFAULT '[]',
      validation_status TEXT NOT NULL CHECK(validation_status IN ('VALID', 'NEEDS_INPUT', 'INVALID', 'UNSUPPORTED')),
      fingerprint TEXT NOT NULL,
      confirmed_at TEXT,
      confirmed_by TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_shaft_req_drafts_conv
      ON shaft_requirement_drafts(conversation_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_shaft_req_drafts_proj
      ON shaft_requirement_drafts(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS shaft_calculation_drafts (
      id TEXT PRIMARY KEY,
      requirement_draft_id TEXT NOT NULL REFERENCES shaft_requirement_drafts(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      solver_name TEXT NOT NULL,
      solver_version TEXT NOT NULL,
      result_json TEXT NOT NULL,
      committed_analysis_id TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_shaft_calc_drafts_conv
      ON shaft_calculation_drafts(conversation_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_conversation_state (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      workflow_state TEXT NOT NULL DEFAULT 'IDLE',
      active_requirement_draft_id TEXT,
      active_calculation_draft_id TEXT,
      provider_history_json TEXT NOT NULL DEFAULT '[]',
      last_error TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_conv_state_proj
      ON agent_conversation_state(project_id, updated_at DESC);
  `);
}
