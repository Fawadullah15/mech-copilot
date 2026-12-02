import { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 017: Project Lifecycle Completeness, Component Revisions,
 * File/Analysis/Conversation Linkage, Idempotency & Integrity Indexes (Prompt 13).
 *
 * Purely additive & non-destructive to all existing records across v1..v16.
 */
export function migration017_project_lifecycle_and_copilot_context(database: DatabaseSync): void {
  // 1. Extend project_components with component code, description, active revision, lifecycle status & soft-delete
  addColumnIfMissing(database, 'project_components', 'component_code', 'TEXT');
  addColumnIfMissing(database, 'project_components', 'description', "TEXT NOT NULL DEFAULT ''");
  addColumnIfMissing(database, 'project_components', 'active_revision', "TEXT NOT NULL DEFAULT 'Rev A'");
  addColumnIfMissing(database, 'project_components', 'status', "TEXT NOT NULL DEFAULT 'active'");
  addColumnIfMissing(database, 'project_components', 'deleted_at', 'TEXT');

  database.exec(`
    UPDATE project_components
    SET active_revision = 'Rev A'
    WHERE active_revision IS NULL OR active_revision = '';

    UPDATE project_components
    SET status = 'active'
    WHERE status IS NULL OR status = '';

    CREATE INDEX IF NOT EXISTS idx_project_components_active
      ON project_components(project_id, deleted_at, sort_order ASC);
  `);

  // 2. Immutable Component Revisions table
  database.exec(`
    CREATE TABLE IF NOT EXISTS component_revisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES project_components(id) ON DELETE CASCADE,
      revision_code TEXT NOT NULL,
      revision_status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(revision_status IN ('DRAFT', 'RELEASED', 'OBSOLETE')),
      parameters_json TEXT NOT NULL DEFAULT '{}',
      geometry_data_json TEXT NOT NULL DEFAULT '{}',
      material_id TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'user-default-owner',
      created_at TEXT NOT NULL,
      UNIQUE(component_id, revision_code)
    );

    CREATE INDEX IF NOT EXISTS idx_comp_revisions_comp
      ON component_revisions(component_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_comp_revisions_proj
      ON component_revisions(project_id, created_at DESC);
  `);

  // Backfill baseline Rev A snapshot for existing project components cleanly
  database.exec(`
    INSERT OR IGNORE INTO component_revisions (
      id, project_id, component_id, revision_code, revision_status,
      parameters_json, geometry_data_json, material_id, notes, created_by, created_at
    )
    SELECT
      'crev-init-' || substr(id, 1, 24),
      project_id,
      id,
      COALESCE(NULLIF(active_revision, ''), 'Rev A'),
      'DRAFT',
      COALESCE(NULLIF(dimensions, ''), '{}'),
      COALESCE(NULLIF(geometry_data, ''), '{}'),
      material_id,
      'Baseline component revision backfilled by Migration 017',
      'system',
      created_at
    FROM project_components
    WHERE deleted_at IS NULL;
  `);

  // 3. Link files & analysis_runs to components and component revisions
  addColumnIfMissing(database, 'files', 'component_id', 'TEXT REFERENCES project_components(id) ON DELETE SET NULL');
  addColumnIfMissing(database, 'files', 'component_revision', 'TEXT');
  addColumnIfMissing(database, 'files', 'updated_at', 'TEXT');
  database.exec(`
    UPDATE files SET updated_at = created_at WHERE updated_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_files_component ON files(project_id, component_id, deleted_at, created_at DESC);
  `);

  addColumnIfMissing(database, 'analysis_runs', 'component_id', 'TEXT REFERENCES project_components(id) ON DELETE SET NULL');
  addColumnIfMissing(database, 'analysis_runs', 'component_revision', 'TEXT');
  addColumnIfMissing(database, 'analysis_runs', 'calculation_method', 'TEXT');
  addColumnIfMissing(database, 'analysis_runs', 'source', "TEXT NOT NULL DEFAULT 'deterministic_engine'");
  addColumnIfMissing(database, 'analysis_runs', 'assumptions_json', "TEXT NOT NULL DEFAULT '[]'");
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_analysis_runs_component
      ON analysis_runs(project_id, component_id, started_at DESC);
  `);

  // 4. Link conversations & agent_executions persistently to workspace, active component & revision
  addColumnIfMissing(database, 'conversations', 'workspace_id', "TEXT DEFAULT 'ws-default'");
  addColumnIfMissing(database, 'conversations', 'active_component_id', 'TEXT REFERENCES project_components(id) ON DELETE SET NULL');
  addColumnIfMissing(database, 'conversations', 'component_revision', 'TEXT');
  addColumnIfMissing(database, 'conversations', 'last_agent_execution_id', 'TEXT');
  addColumnIfMissing(database, 'conversations', 'context_summary', 'TEXT');

  database.exec(`
    UPDATE conversations
    SET workspace_id = COALESCE(
      (SELECT p.workspace_id FROM projects p WHERE p.id = conversations.projectId LIMIT 1),
      'ws-default'
    )
    WHERE workspace_id IS NULL OR workspace_id = '';

    CREATE INDEX IF NOT EXISTS idx_conversations_proj_user_updated
      ON conversations(projectId, user_id, deleted_at, updated_at DESC);
  `);

  addColumnIfMissing(database, 'agent_executions', 'active_component_id', 'TEXT REFERENCES project_components(id) ON DELETE SET NULL');
  addColumnIfMissing(database, 'agent_executions', 'component_revision', 'TEXT');
  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_agent_exec_proj_conv_started
      ON agent_executions(project_id, conversation_id, started_at DESC);
  `);

  // 5. Centralized idempotency keys table for duplicate-request prevention
  database.exec(`
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      user_id TEXT NOT NULL DEFAULT 'user-default-owner',
      idempotency_key TEXT NOT NULL,
      request_hash TEXT,
      entity_id TEXT,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(scope, workspace_id, idempotency_key)
    );

    CREATE INDEX IF NOT EXISTS idx_idempotency_lookup
      ON idempotency_keys(scope, workspace_id, idempotency_key);

    CREATE INDEX IF NOT EXISTS idx_process_plans_project_rev
      ON process_plans(project_id, revision_number DESC);
    CREATE INDEX IF NOT EXISTS idx_cam_inspections_project_created
      ON cam_gcode_inspections(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sim_jobs_project_created
      ON simulation_jobs(project_id, created_at DESC);
  `);
}
