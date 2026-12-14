import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { MATERIALS_SEED, MATERIAL_SOURCES_SEED, propertyDesignValue } from './materialSeedData.js';

// Standard TCP Postgres driver: works against Neon (which accepts normal
// pg connections) and against plain Postgres (CI service containers,
// local development). The Neon serverless WebSocket driver cannot talk
// to a plain Postgres server, which is why CI's pg-core job failed at
// schema initialization before this change.
function pgSslConfig(url: string): { rejectUnauthorized: boolean } | undefined {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    const sslmode = parsed.searchParams.get('sslmode');
    if (sslmode === 'disable') return undefined;
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return undefined;
    if (sslmode === 'require' || sslmode === 'verify-ca' || sslmode === 'verify-full' || host.endsWith('.neon.tech')) {
      return { rejectUnauthorized: sslmode === 'verify-full' };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

let pgPool: Pool | null = null;
let schemaInitPromise: Promise<void> | null = null;

/**
 * Returns the configured PostgreSQL connection URL when running with Neon/Postgres.
 * Local SQLite tests and workstation runs leave DATABASE_URL unset (or as a file path).
 */
export function resolvePostgresUrl(): string | null {
  const candidates = [
    process.env.POSTGRES_URL,
    process.env.DATABASE_URL,
    process.env.POSTGRES_PRISMA_URL,
  ];
  for (const raw of candidates) {
    const val = raw?.trim();
    if (val && (val.startsWith('postgres://') || val.startsWith('postgresql://'))) {
      return val;
    }
  }
  return null;
}

export function isPostgresEnabled(): boolean {
  return resolvePostgresUrl() !== null;
}

export function getPgPool(): Pool {
  if (!pgPool) {
    const url = resolvePostgresUrl();
    if (!url) {
      throw new Error('Postgres URL is not configured (POSTGRES_URL / DATABASE_URL)');
    }
    pgPool = new Pool({ connectionString: url, ssl: pgSslConfig(url) });
  }
  return pgPool;
}

export async function ensurePgSchema(): Promise<void> {
  if (!isPostgresEnabled()) return;
  if (!schemaInitPromise) {
    schemaInitPromise = initializePgSchema().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  return schemaInitPromise;
}

export async function pgQuery<T extends QueryResultRow = any>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  await ensurePgSchema();
  const res = await getPgPool().query<T>(sql, params);
  return res.rows;
}

export async function pgQueryOne<T extends QueryResultRow = any>(
  sql: string,
  params: unknown[] = []
): Promise<T | undefined> {
  const rows = await pgQuery<T>(sql, params);
  return rows[0];
}

export async function pgExecute(sql: string, params: unknown[] = []): Promise<number> {
  await ensurePgSchema();
  const res = await getPgPool().query(sql, params);
  return res.rowCount ?? 0;
}

export async function pgWithTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensurePgSchema();
  const client = await getPgPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function getPgSchemaVersion(): Promise<number> {
  if (!isPostgresEnabled()) return 0;
  await ensurePgSchema();
  const rows = await getPgPool().query<{ version: number }>(
    'SELECT COALESCE(MAX(version), 0) AS version FROM pg_schema_migrations;'
  );
  return Number(rows.rows[0]?.version || 0);
}

async function initializePgSchema(): Promise<void> {
  const pool = getPgPool();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS pg_schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
  const applied = await pool.query<{ version: number }>('SELECT version FROM pg_schema_migrations;');
  const appliedVersions = new Set(applied.rows.map((r) => Number(r.version)));

  if (!appliedVersions.has(1)) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'engineer' CHECK(role IN ('owner', 'administrator', 'engineer', 'viewer')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'inactive', 'suspended')),
      job_title TEXT DEFAULT 'Mechanical Engineer',
      avatar_initials TEXT DEFAULT 'ME',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_pg_user_sessions_expires ON user_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('owner', 'administrator', 'engineer', 'viewer')),
      joined_at TEXT NOT NULL,
      UNIQUE(workspace_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_pg_workspace_members_user ON workspace_members(user_id);

    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      theme TEXT NOT NULL DEFAULT 'light',
      unit_system TEXT NOT NULL DEFAULT 'SI',
      numerical_precision INTEGER NOT NULL DEFAULT 2,
      show_datum_grid INTEGER NOT NULL DEFAULT 1,
      show_3d_dimensions INTEGER NOT NULL DEFAULT 1,
      default_fit TEXT NOT NULL DEFAULT 'H7/h6',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS application_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      is_sensitive INTEGER NOT NULL DEFAULT 0,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      project_id TEXT,
      action_type TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      action_summary TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      timestamp TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'api'
    );
    CREATE INDEX IF NOT EXISTS idx_pg_audit_logs_project ON audit_logs(project_id, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_audit_logs_action ON audit_logs(action_type, timestamp DESC);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      progress INTEGER NOT NULL,
      lastModified TEXT NOT NULL,
      created TEXT NOT NULL,
      parameters TEXT NOT NULL,
      tags TEXT NOT NULL,
      workspace_id TEXT DEFAULT 'ws-default',
      owner_id TEXT DEFAULT 'user-default-owner',
      project_code TEXT,
      engineering_category TEXT DEFAULT 'Shaft Design',
      current_version TEXT DEFAULT 'v1.0',
      last_opened_at TEXT,
      deleted_at TEXT,
      deleted_by TEXT,
      optimistic_version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_pg_projects_ws_del ON projects(workspace_id, deleted_at, lastModified DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_projects_owner ON projects(owner_id);

    CREATE TABLE IF NOT EXISTS design_versions (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      label TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'Current User',
      schemaVersion INTEGER NOT NULL DEFAULT 1,
      snapshot_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS idx_pg_design_versions_proj ON design_versions(projectId, createdAt DESC);

    CREATE TABLE IF NOT EXISTS project_components (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_component_id TEXT,
      component_type TEXT NOT NULL,
      component_name TEXT NOT NULL,
      geometry_data TEXT NOT NULL DEFAULT '{}',
      material_id TEXT,
      dimensions TEXT NOT NULL DEFAULT '{}',
      configuration TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_visible INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_project_components_proj ON project_components(project_id, sort_order ASC);

    CREATE TABLE IF NOT EXISTS materials_catalog (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      designation TEXT,
      specification TEXT,
      yield_strength DOUBLE PRECISION NOT NULL,
      tensile_strength DOUBLE PRECISION NOT NULL,
      elastic_modulus DOUBLE PRECISION NOT NULL,
      density DOUBLE PRECISION NOT NULL,
      poissons_ratio DOUBLE PRECISION DEFAULT 0.29,
      max_operating_temp_c DOUBLE PRECISION,
      properties_json TEXT NOT NULL DEFAULT '{}',
      resource_origin TEXT NOT NULL DEFAULT 'system',
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      grade TEXT,
      standard_designation TEXT,
      manufacturer_or_supplier TEXT,
      hardness_hb DOUBLE PRECISION,
      hardness_hrc DOUBLE PRECISION,
      hardness_hv DOUBLE PRECISION,
      thermal_conductivity_w_mk DOUBLE PRECISION,
      specific_heat_j_kgk DOUBLE PRECISION,
      iso_material_group TEXT,
      machinability_rating DOUBLE PRECISION,
      machinability_method TEXT,
      heat_treatment_conditions TEXT,
      suitable_processes_json TEXT,
      workspace_id TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      archived_by TEXT,
      source_id TEXT,
      source_type TEXT NOT NULL DEFAULT 'catalog',
      verification_status TEXT NOT NULL DEFAULT 'unverified'
    );

    CREATE TABLE IF NOT EXISTS project_material_selections (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE RESTRICT,
      material_name TEXT NOT NULL,
      verification_status TEXT NOT NULL,
      material_snapshot_json TEXT NOT NULL,
      selected_by TEXT NOT NULL,
      selected_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_proj_mat_sel_proj ON project_material_selections(project_id, selected_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pg_proj_mat_sel_mat ON project_material_selections(material_id);

    CREATE TABLE IF NOT EXISTS analysis_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      project_version_id TEXT,
      analysis_type TEXT NOT NULL,
      calculation_engine_version TEXT NOT NULL DEFAULT '2.4.0',
      material_snapshot TEXT NOT NULL DEFAULT '{}',
      inputs_snapshot TEXT NOT NULL DEFAULT '{}',
      results_snapshot TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL,
      is_outdated INTEGER NOT NULL DEFAULT 0,
      overall_summary TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      requested_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pg_analysis_runs_proj ON analysis_runs(project_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS analysis_results (
      id TEXT PRIMARY KEY,
      analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
      metric_name TEXT NOT NULL,
      metric_value TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'info',
      summary TEXT
    );

    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      file_type TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      storage_path TEXT NOT NULL,
      checksum TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'attachments',
      uploaded_by TEXT NOT NULL DEFAULT 'user-default-owner',
      deleted_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_files_proj ON files(project_id, deleted_at, created_at DESC);

    CREATE TABLE IF NOT EXISTS cad_models (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      project_version_id TEXT,
      model_format TEXT NOT NULL,
      geometry_spec TEXT NOT NULL DEFAULT '{}',
      file_id TEXT,
      checksum TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_cad_models_proj ON cad_models(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      analysis_run_id TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL,
      project_version_id TEXT,
      report_name TEXT NOT NULL,
      report_type TEXT NOT NULL,
      report_number TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      json_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      inputs_snapshot TEXT NOT NULL DEFAULT '{}',
      material_snapshot TEXT NOT NULL DEFAULT '{}',
      results_snapshot TEXT NOT NULL DEFAULT '{}',
      standards_snapshot TEXT NOT NULL DEFAULT '[]',
      calculation_engine_version TEXT NOT NULL DEFAULT '2.4.0',
      generation_status TEXT NOT NULL DEFAULT 'completed',
      ai_assisted INTEGER NOT NULL DEFAULT 0,
      checksum TEXT,
      generated_by TEXT NOT NULL DEFAULT 'user-default-owner',
      generated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pg_reports_proj ON reports(project_id, generated_at DESC);

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      user_id TEXT DEFAULT 'user-default-owner',
      updated_at TEXT,
      deleted_at TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversationId TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      type TEXT,
      structuredData TEXT,
      actions TEXT,
      reasoningChain TEXT,
      saved INTEGER DEFAULT 0,
      engineeringResult TEXT,
      message_type TEXT,
      operation_state TEXT,
      tool_execution_logs TEXT,
      requirements TEXT,
      proposed_change TEXT
    );

    CREATE TABLE IF NOT EXISTS shaft_requirement_drafts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      normalized_json TEXT NOT NULL DEFAULT '{}',
      material_provenance_json TEXT NOT NULL DEFAULT '{}',
      missing_json TEXT NOT NULL DEFAULT '[]',
      invalid_json TEXT NOT NULL DEFAULT '[]',
      unsupported_json TEXT NOT NULL DEFAULT '[]',
      validation_status TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      confirmed_at TEXT,
      confirmed_by TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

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

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      response_status INTEGER NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      UNIQUE(scope, idempotency_key)
    );
  `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (1, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['001_initial_pg_schema', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(2)) {
    // Core-workflow parity with the SQLite schema (migrations 025 + 029):
    // analysis component/method/source columns, CAD validation + STL
    // columns, file component columns, and engineering_parameters.
    await pool.query(`
      ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS component_id TEXT;
      ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS component_revision TEXT;
      ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS calculation_method TEXT;
      ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'deterministic_engine';
      ALTER TABLE analysis_runs ADD COLUMN IF NOT EXISTS assumptions_json TEXT NOT NULL DEFAULT '[]';

      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS result_type TEXT;
      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS result_value TEXT;
      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS numeric_value DOUBLE PRECISION;
      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'info';
      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS result_details TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE analysis_results ADD COLUMN IF NOT EXISTS created_at TEXT;
      ALTER TABLE analysis_results ALTER COLUMN metric_name DROP NOT NULL;
      ALTER TABLE analysis_results ALTER COLUMN metric_value DROP NOT NULL;

      CREATE TABLE IF NOT EXISTS engineering_parameters (
        id TEXT PRIMARY KEY,
        analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
        parameter_name TEXT NOT NULL,
        parameter_value TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT '',
        parameter_category TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_engineering_params_run ON engineering_parameters(analysis_run_id);

      ALTER TABLE files ADD COLUMN IF NOT EXISTS component_id TEXT;
      ALTER TABLE files ADD COLUMN IF NOT EXISTS component_revision TEXT;
      ALTER TABLE files ADD COLUMN IF NOT EXISTS updated_at TEXT;

      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS component_id TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS analysis_run_id TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS revision_code TEXT NOT NULL DEFAULT 'CAD-REV-1';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS geometry_type TEXT NOT NULL DEFAULT 'solid_shaft';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS tessellation_file_id TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS stl_file_id TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS stl_checksum TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS validation_status TEXT NOT NULL DEFAULT 'PENDING';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS validation_report TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS kernel_version TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS volume_mm3 DOUBLE PRECISION;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS bounding_box TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS created_by TEXT;
      CREATE INDEX IF NOT EXISTS idx_pg_cad_models_stl_file ON cad_models(stl_file_id);

      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS parameters TEXT NOT NULL DEFAULT '{}';
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS material_id TEXT;
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS material_name TEXT;
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS factor_of_safety DOUBLE PRECISION;
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pass';
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS calculation_summary TEXT;
      ALTER TABLE design_versions ADD COLUMN IF NOT EXISTS calculation_engine_version TEXT NOT NULL DEFAULT '0.1.0';

      ALTER TABLE project_components ADD COLUMN IF NOT EXISTS component_code TEXT;
      ALTER TABLE project_components ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
      ALTER TABLE project_components ADD COLUMN IF NOT EXISTS active_revision TEXT NOT NULL DEFAULT 'Rev A';
      ALTER TABLE project_components ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
      ALTER TABLE project_components ADD COLUMN IF NOT EXISTS deleted_at TEXT;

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
      CREATE INDEX IF NOT EXISTS idx_pg_comp_revisions_comp ON component_revisions(component_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_comp_revisions_proj ON component_revisions(project_id, created_at DESC);
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (2, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['002_core_workflow_parity', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(3)) {
    // Phase 2: first-class project requirements + project-system indexes.
    await pool.query(`
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS requirements TEXT NOT NULL DEFAULT '{}';
      CREATE INDEX IF NOT EXISTS idx_pg_projects_owner ON projects(owner_id);
      CREATE INDEX IF NOT EXISTS idx_pg_projects_workspace ON projects(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_pg_projects_status ON projects(status);
      CREATE INDEX IF NOT EXISTS idx_pg_projects_last_modified ON projects(lastModified DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_analysis_runs_project_started ON analysis_runs(project_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_cad_models_project_created ON cad_models(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_reports_project ON reports(project_id, generated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_files_project ON files(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_design_versions_project ON design_versions(projectId, createdAt DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_project_components_project ON project_components(project_id, sort_order);
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (3, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['003_project_requirements', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(4)) {
    // Phase 5: Postgres-backed copilot chat, agentic workflows, project
    // memory. Mirrors SQLite migrations 007 (agent/tool executions +
    // approvals), 014 (agentic workflows/steps/tool executions/approvals)
    // and 018 (workflow DAG columns, project contexts, workflow events),
    // plus conversation context columns and idempotency parity columns.
    await pool.query(`
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS workspace_id TEXT DEFAULT 'ws-default';
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS active_component_id TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS component_revision TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_agent_execution_id TEXT;
      ALTER TABLE conversations ADD COLUMN IF NOT EXISTS context_summary TEXT;
      CREATE INDEX IF NOT EXISTS idx_pg_conversations_project ON conversations(projectId, deleted_at);
      CREATE INDEX IF NOT EXISTS idx_pg_messages_conversation ON messages(conversationId, timestamp ASC);
      CREATE INDEX IF NOT EXISTS idx_pg_req_drafts_conv ON shaft_requirement_drafts(conversation_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_calc_drafts_conv ON shaft_calculation_drafts(conversation_id, created_at DESC);

      ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS workspace_id TEXT;
      ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS user_id TEXT;
      ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS entity_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_pg_idempotency_scope_ws ON idempotency_keys(scope, workspace_id, idempotency_key);

      CREATE TABLE IF NOT EXISTS agent_executions (
        id TEXT PRIMARY KEY,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT,
        operation_name TEXT NOT NULL,
        execution_status TEXT NOT NULL CHECK(execution_status IN (
          'suggested', 'attempted', 'awaiting_approval', 'approved', 'rejected', 'executed', 'completed', 'failed', 'interrupted'
        )),
        started_at TEXT NOT NULL,
        completed_at TEXT,
        execution_summary TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_executions_project ON agent_executions(project_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_executions_conv ON agent_executions(conversation_id);

      CREATE TABLE IF NOT EXISTS tool_executions (
        id TEXT PRIMARY KEY,
        agent_execution_id TEXT NOT NULL REFERENCES agent_executions(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        category TEXT,
        permission TEXT,
        approval_request_id TEXT,
        input_summary TEXT NOT NULL DEFAULT '{}',
        output_summary TEXT NOT NULL DEFAULT '{}',
        execution_status TEXT NOT NULL CHECK(execution_status IN (
          'attempted', 'awaiting_approval', 'approved', 'rejected', 'executed', 'success', 'failed', 'skipped'
        )),
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pg_tool_executions_agent ON tool_executions(agent_execution_id);

      CREATE TABLE IF NOT EXISTS tool_approval_requests (
        id TEXT PRIMARY KEY,
        agent_execution_id TEXT REFERENCES agent_executions(id) ON DELETE SET NULL,
        tool_execution_id TEXT,
        project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        provider TEXT NOT NULL DEFAULT 'offline',
        requested_by TEXT NOT NULL DEFAULT 'user-default-owner',
        tool_name TEXT NOT NULL,
        category TEXT,
        permission TEXT NOT NULL CHECK(permission IN ('READ_ONLY', 'REVERSIBLE', 'HIGH_IMPACT')),
        arguments_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'executed', 'failed', 'expired')),
        proposed_change_json TEXT,
        decision_by TEXT,
        decision_reason TEXT,
        decided_at TEXT,
        execution_result_json TEXT,
        executed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_tool_approvals_project ON tool_approval_requests(project_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_tool_approvals_status ON tool_approval_requests(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS agentic_workflows (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        workflow_type TEXT NOT NULL CHECK(workflow_type IN (
          'cad_to_manufacturing_plan',
          'cam_program_inspection',
          'complete_manufacturing_simulation',
          'cost_and_process_optimization',
          'custom_engineering_query'
        )),
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN (
          'QUEUED', 'PLANNING', 'WAITING_FOR_INPUT', 'RUNNING',
          'WAITING_FOR_APPROVAL', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED'
        )),
        current_step_index INTEGER NOT NULL DEFAULT 0,
        total_steps INTEGER NOT NULL DEFAULT 0,
        input_parameters_json TEXT NOT NULL DEFAULT '{}',
        context_snapshot_json TEXT NOT NULL DEFAULT '{}',
        final_result_json TEXT,
        report_markdown TEXT,
        error_message TEXT,
        cancellation_reason TEXT,
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        workflow_template TEXT,
        agent_objective TEXT,
        component_id TEXT REFERENCES project_components(id) ON DELETE SET NULL,
        component_revision TEXT,
        conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        plan_graph_json TEXT NOT NULL DEFAULT '{}',
        verification_summary_json TEXT NOT NULL DEFAULT '{}',
        idempotency_key TEXT,
        interrupted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_project ON agentic_workflows(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_status ON agentic_workflows(status);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_idempotency ON agentic_workflows(project_id, idempotency_key);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_component ON agentic_workflows(project_id, component_id);

      CREATE TABLE IF NOT EXISTS agentic_workflow_steps (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES agentic_workflows(id) ON DELETE CASCADE,
        step_order INTEGER NOT NULL,
        step_key TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        tool_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN (
          'PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED', 'WAITING_FOR_APPROVAL'
        )),
        input_data_json TEXT NOT NULL DEFAULT '{}',
        output_data_json TEXT,
        error_message TEXT,
        duration_ms INTEGER,
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        parallel_group TEXT,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 1,
        timeout_ms INTEGER NOT NULL DEFAULT 30000,
        requires_approval INTEGER NOT NULL DEFAULT 0,
        verification_status TEXT,
        verification_notes_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE(workflow_id, step_order)
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_steps_wf ON agentic_workflow_steps(workflow_id, step_order ASC);

      CREATE TABLE IF NOT EXISTS agentic_tool_executions (
        id TEXT PRIMARY KEY,
        workflow_id TEXT REFERENCES agentic_workflows(id) ON DELETE SET NULL,
        step_id TEXT REFERENCES agentic_workflow_steps(id) ON DELETE SET NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_category TEXT NOT NULL,
        input_payload_json TEXT NOT NULL,
        output_payload_json TEXT,
        is_success INTEGER NOT NULL,
        execution_duration_ms INTEGER NOT NULL,
        error_code TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_tool_exec_wf ON agentic_tool_executions(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_tool_exec_project ON agentic_tool_executions(project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS agentic_approvals (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES agentic_workflows(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL REFERENCES agentic_workflow_steps(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        description TEXT NOT NULL,
        previous_state_json TEXT,
        proposed_state_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
        approved_by TEXT,
        approver_role TEXT,
        decision_notes TEXT,
        decided_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_appr_wf ON agentic_approvals(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_pg_agent_appr_status ON agentic_approvals(status);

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
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_pg_agentic_ctx_proj_comp
        ON agentic_project_contexts(project_id, COALESCE(component_id, ''));
      CREATE INDEX IF NOT EXISTS idx_pg_agentic_ctx_project ON agentic_project_contexts(project_id);

      CREATE TABLE IF NOT EXISTS agentic_workflow_events (
        id BIGSERIAL PRIMARY KEY,
        workflow_id TEXT NOT NULL REFERENCES agentic_workflows(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        step_key TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_agent_wf_events_wf ON agentic_workflow_events(workflow_id, id ASC);
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (4, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['004_copilot_workflows_memory', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(5)) {
    // Phase 4 brief: CAD generation job lifecycle (mirrors SQLite 031).
    await pool.query(`
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS job_status TEXT NOT NULL DEFAULT 'SUCCEEDED';
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS job_error TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS job_sequence INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS changed_parameters TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS source_calculation_version TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS archived_at TEXT;
      CREATE INDEX IF NOT EXISTS idx_pg_cad_models_job ON cad_models(project_id, component_id, job_sequence DESC);
      CREATE INDEX IF NOT EXISTS idx_pg_cad_models_job_status ON cad_models(project_id, job_status);
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (5, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['005_cad_jobs', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(6)) {
    // Phase 5: copilot prose-verification outcome on assistant messages
    // (mirrors SQLite migration 032).
    await pool.query(`
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS prose_verification TEXT;
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (6, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['006_message_prose_verification', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(7)) {
    // Phase 5: structured copilot requirements per conversation
    // (mirrors SQLite migration 033).
    await pool.query(`
      ALTER TABLE agent_conversation_state ADD COLUMN IF NOT EXISTS requirements_json TEXT NOT NULL DEFAULT '{}';
    `);
    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (7, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['007_conversation_requirements', new Date().toISOString()]
    );
  }

  if (!appliedVersions.has(8)) {
    // Phase 6: Materials Intelligence (mirrors SQLite migration 034).
    // Property-level sourced values, supplier prices, nullable catalog
    // engineering values (missing properties stay missing), CAD material
    // assignment, and the shared sourced seed.
    const now = new Date().toISOString();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS resource_sources (
        id TEXT PRIMARY KEY,
        source_name TEXT NOT NULL,
        source_type TEXT NOT NULL,
        reference_url TEXT,
        document_id TEXT,
        publication_date TEXT,
        retrieval_date TEXT,
        conditions TEXT,
        verification_status TEXT NOT NULL DEFAULT 'verified',
        notes TEXT,
        workspace_id TEXT,
        created_by TEXT DEFAULT 'system',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        organization TEXT,
        title TEXT,
        standard_designation TEXT,
        table_section TEXT,
        grade TEXT,
        condition_label TEXT,
        product_form TEXT,
        access_date TEXT,
        applicability_notes TEXT
      );
      CREATE TABLE IF NOT EXISTS resource_revision_history (
        id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        change_type TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        source_id TEXT,
        changed_by TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        notes TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pg_res_rev_entity ON resource_revision_history(entity_type, entity_id, version_number DESC);
      CREATE TABLE IF NOT EXISTS material_properties (
        id TEXT PRIMARY KEY,
        material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
        property_key TEXT NOT NULL,
        value DOUBLE PRECISION,
        value_min DOUBLE PRECISION,
        value_max DOUBLE PRECISION,
        unit TEXT NOT NULL,
        basis TEXT NOT NULL,
        provenance_tier TEXT NOT NULL,
        source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
        condition_label TEXT,
        product_form TEXT,
        size_range TEXT,
        temperature_c DOUBLE PRECISION,
        is_design_basis INTEGER NOT NULL DEFAULT 0,
        revision INTEGER NOT NULL DEFAULT 1,
        is_current INTEGER NOT NULL DEFAULT 1,
        superseded_by TEXT,
        notes TEXT,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_mat_props_material ON material_properties(material_id, is_current, property_key);
      CREATE INDEX IF NOT EXISTS idx_pg_mat_props_key ON material_properties(property_key, is_current);
      CREATE TABLE IF NOT EXISTS material_prices (
        id TEXT PRIMARY KEY,
        material_id TEXT NOT NULL REFERENCES materials_catalog(id) ON DELETE CASCADE,
        amount DOUBLE PRECISION NOT NULL,
        currency TEXT NOT NULL,
        price_unit TEXT NOT NULL,
        supplier TEXT,
        location TEXT,
        source_id TEXT REFERENCES resource_sources(id) ON DELETE SET NULL,
        quotation_date TEXT,
        product_form TEXT,
        availability_status TEXT NOT NULL DEFAULT 'unknown',
        notes TEXT,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pg_mat_prices_material ON material_prices(material_id, quotation_date DESC);
      ALTER TABLE materials_catalog ALTER COLUMN yield_strength DROP NOT NULL;
      ALTER TABLE materials_catalog ALTER COLUMN tensile_strength DROP NOT NULL;
      ALTER TABLE materials_catalog ALTER COLUMN elastic_modulus DROP NOT NULL;
      ALTER TABLE materials_catalog ALTER COLUMN density DROP NOT NULL;
      ALTER TABLE materials_catalog ADD COLUMN IF NOT EXISTS family TEXT;
      ALTER TABLE materials_catalog ADD COLUMN IF NOT EXISTS product_form TEXT;
      ALTER TABLE materials_catalog ADD COLUMN IF NOT EXISTS temper TEXT;
      ALTER TABLE materials_catalog ADD COLUMN IF NOT EXISTS property_version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS material_id TEXT;
      ALTER TABLE cad_models ADD COLUMN IF NOT EXISTS material_snapshot_json TEXT;
    `);

    // Legacy PG seed rows (mat-*) were marked 'verified' without sources;
    // downgrade them — verified status now requires sourced properties.
    await pool.query(
      `UPDATE materials_catalog SET verification_status = 'unverified', updated_at = $1
       WHERE id LIKE 'mat-%' AND verification_status = 'verified';`,
      [now]
    );

    for (const s of MATERIAL_SOURCES_SEED) {
      await pool.query(
        `INSERT INTO resource_sources (
           id, source_name, source_type, reference_url, document_id, publication_date,
           retrieval_date, conditions, verification_status, notes, created_by, created_at, updated_at,
           organization, title, standard_designation, table_section, grade, condition_label,
           product_form, access_date, applicability_notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'system',$11,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (id) DO NOTHING;`,
        [
          s.id, s.sourceName, s.sourceType, s.referenceUrl, s.documentId, s.publicationDate,
          s.accessDate, s.conditionLabel, s.verificationStatus, s.notes, now,
          s.organization, s.title, s.standardDesignation, s.tableSection, s.grade,
          s.conditionLabel, s.productForm, s.accessDate, s.notes,
        ]
      );
    }

    for (const m of MATERIALS_SEED) {
      const propsJson = {
        id: m.id, name: m.name, category: m.category, family: m.family, grade: m.grade,
        designation: m.designation, standardDesignation: m.standardDesignation,
        specification: m.specification, condition: m.condition,
        heatTreatmentConditions: m.heatTreatment, productForm: m.productForm, temper: m.temper ?? null,
        yieldStrength: m.design.yieldStrength, tensileStrength: m.design.tensileStrength,
        elasticModulus: m.design.elasticModulusGPa, density: m.design.density,
        poissonsRatio: m.design.poissonsRatio, shearModulus: m.design.shearModulusGPa,
        hardnessHB: m.design.hardnessHB, thermalExpansion: m.design.thermalExpansion,
        description: m.description, verificationStatus: m.verificationStatus, sourceId: m.primarySourceId,
        sourceCitation: MATERIAL_SOURCES_SEED.find((s) => s.id === m.primarySourceId)?.sourceName ?? null,
      };
      const thermalK = propertyDesignValue(m.properties.find((p) => p.propertyKey === 'thermal_conductivity' && p.isDesignBasis) ?? {});
      const specificHeat = propertyDesignValue(m.properties.find((p) => p.propertyKey === 'specific_heat' && p.isDesignBasis) ?? {});
      const sourceType = MATERIAL_SOURCES_SEED.find((s) => s.id === m.primarySourceId)?.sourceType ?? 'standard_derived';
      await pool.query(
        `INSERT INTO materials_catalog (
           id, name, category, designation, specification, yield_strength, tensile_strength,
           elastic_modulus, density, poissons_ratio, properties_json, resource_origin,
           created_by, created_at, updated_at, grade, standard_designation, hardness_hb,
           thermal_conductivity_w_mk, specific_heat_j_kgk, heat_treatment_conditions,
           source_id, source_type, verification_status, family, product_form, temper, property_version, iso_material_group
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'system','system',$12,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,1,$25)
         ON CONFLICT (id) DO NOTHING;`,
        [
          m.id, m.name, m.category, m.designation, m.specification,
          m.design.yieldStrength, m.design.tensileStrength, m.design.elasticModulusGPa,
          m.design.density, m.design.poissonsRatio, JSON.stringify(propsJson), now,
          m.grade, m.standardDesignation, m.design.hardnessHB, thermalK, specificHeat,
          m.heatTreatment, m.primarySourceId, sourceType, m.verificationStatus,
          m.family, m.productForm, m.temper ?? null, m.isoGroup ?? null,
        ]
      );
      // Sourced seed is authoritative for system records (applied once
      // under this version gate).
      {
        await pool.query(
          `UPDATE materials_catalog SET
             name = $2, category = $3, designation = $4, specification = $5,
             yield_strength = $6, tensile_strength = $7, elastic_modulus = $8, density = $9,
             poissons_ratio = $10, properties_json = $11, updated_at = $12,
             grade = $13, standard_designation = $14, hardness_hb = $15,
             thermal_conductivity_w_mk = $16, specific_heat_j_kgk = $17,
             heat_treatment_conditions = $18, source_id = $19, verification_status = $20,
             family = $21, product_form = $22, temper = $23, property_version = property_version + 1,
             iso_material_group = COALESCE($24, iso_material_group)
           WHERE id = $1;`,
          [
            m.id, m.name, m.category, m.designation, m.specification,
            m.design.yieldStrength, m.design.tensileStrength, m.design.elasticModulusGPa,
            m.design.density, m.design.poissonsRatio, JSON.stringify(propsJson), now,
            m.grade, m.standardDesignation, m.design.hardnessHB, thermalK, specificHeat,
            m.heatTreatment, m.primarySourceId, m.verificationStatus,
            m.family, m.productForm, m.temper ?? null, m.isoGroup ?? null,
          ]
        );
      }
      for (let idx = 0; idx < m.properties.length; idx++) {
        const p = m.properties[idx];
        await pool.query(
          `INSERT INTO material_properties (
             id, material_id, property_key, value, value_min, value_max, unit, basis,
             provenance_tier, source_id, condition_label, product_form, size_range,
             temperature_c, is_design_basis, revision, is_current, notes, created_by, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1,1,$16,'system',$17,$17)
           ON CONFLICT (id) DO NOTHING;`,
          [
            `mprop-${m.id}-${p.propertyKey}-${idx + 1}`, m.id, p.propertyKey,
            p.value ?? null, p.valueMin ?? null, p.valueMax ?? null, p.unit, p.basis,
            p.provenanceTier, p.sourceId, p.conditionLabel ?? m.condition,
            p.productForm ?? m.productForm, p.sizeRange ?? null, p.temperatureC ?? null,
            p.isDesignBasis ? 1 : 0, p.notes ?? null, now,
          ]
        );
      }
    }
    await pool.query('UPDATE materials_catalog SET family = category WHERE family IS NULL;');

    await pool.query(
      'INSERT INTO pg_schema_migrations (version, name, applied_at) VALUES (8, $1, $2) ON CONFLICT (version) DO NOTHING;',
      ['008_materials_intelligence', now]
    );
  }
}
