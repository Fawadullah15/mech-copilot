import { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 018: Complete Agentic Engineering Operating System (Prompt 14).
 *
 * Purely additive & non-destructive on active databases:
 * 1. Extends `agentic_workflows` with template key, component/revision/conversation links,
 *    structured DAG plan graph, aggregated verification summary, idempotency key, & recovery timestamp.
 * 2. Extends `agentic_workflow_steps` with DAG dependencies, parallel wave group, retries,
 *    timeout budgets, approval flags, and deterministic EngineeringResultVerifier status/notes.
 * 3. Creates `agentic_project_contexts` for structured persistent engineering project memory.
 * 4. Creates `agentic_workflow_events` for unified streaming & audit progress telemetry.
 */
export function migration018_agentic_operating_system(database: DatabaseSync): void {
  // 1. Additive workflow metadata columns
  addColumnIfMissing(database, 'agentic_workflows', 'workflow_template', 'TEXT');
  addColumnIfMissing(database, 'agentic_workflows', 'agent_objective', 'TEXT');
  addColumnIfMissing(
    database,
    'agentic_workflows',
    'component_id',
    'TEXT REFERENCES project_components(id) ON DELETE SET NULL'
  );
  addColumnIfMissing(database, 'agentic_workflows', 'component_revision', 'TEXT');
  addColumnIfMissing(
    database,
    'agentic_workflows',
    'conversation_id',
    'TEXT REFERENCES conversations(id) ON DELETE SET NULL'
  );
  addColumnIfMissing(database, 'agentic_workflows', 'plan_graph_json', "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(database, 'agentic_workflows', 'verification_summary_json', "TEXT NOT NULL DEFAULT '{}'");
  addColumnIfMissing(database, 'agentic_workflows', 'idempotency_key', 'TEXT');
  addColumnIfMissing(database, 'agentic_workflows', 'interrupted_at', 'TEXT');

  database.exec(`
    UPDATE agentic_workflows
    SET workflow_template = workflow_type
    WHERE workflow_template IS NULL OR workflow_template = '';

    CREATE INDEX IF NOT EXISTS idx_agent_wf_idempotency
      ON agentic_workflows(project_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_agent_wf_component
      ON agentic_workflows(project_id, component_id);
  `);

  // 2. Additive step DAG, retry & result-verification columns
  addColumnIfMissing(database, 'agentic_workflow_steps', 'dependencies_json', "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(database, 'agentic_workflow_steps', 'parallel_group', 'TEXT');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'retry_count', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'max_retries', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'timeout_ms', 'INTEGER NOT NULL DEFAULT 30000');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'requires_approval', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'verification_status', 'TEXT');
  addColumnIfMissing(database, 'agentic_workflow_steps', 'verification_notes_json', "TEXT NOT NULL DEFAULT '{}'");

  // 3. Structured Persistent Project & Component Memory
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_project_contexts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      component_id TEXT REFERENCES project_components(id) ON DELETE SET NULL,
      component_revision TEXT DEFAULT 'Rev A',
      requirements_json TEXT NOT NULL DEFAULT '[]',
      constraints_json TEXT NOT NULL DEFAULT '[]',
      design_decisions_json TEXT NOT NULL DEFAULT '[]',
      engineering_corrections_json TEXT NOT NULL DEFAULT '[]',
      outstanding_tasks_json TEXT NOT NULL DEFAULT '[]',
      stale_artifacts_json TEXT NOT NULL DEFAULT '[]',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      revision_hash TEXT,
      updated_by TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_agentic_ctx_proj_comp
      ON agentic_project_contexts(project_id, COALESCE(component_id, ''));
    CREATE INDEX IF NOT EXISTS idx_agentic_ctx_project
      ON agentic_project_contexts(project_id);
  `);

  // 4. Unified Append-Only Workflow Execution Event Stream
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_workflow_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workflow_id TEXT NOT NULL REFERENCES agentic_workflows(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      step_key TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_agent_wf_events_wf
      ON agentic_workflow_events(workflow_id, id ASC);
  `);
}
