import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { db as defaultDb, runInTransaction } from './client.js';
import { ensureStorageLayout, isTestEnvironment } from '../config/storageConfig.js';
import { materials as systemMaterials } from '../../src/data/materials.ts';
import { STANDARDS_REGISTRY } from '../../src/standards/registry.ts';
import { migration008_manufacturing_resource_database } from './migration008.js';
import { migration009_cad_cam_ingestion } from './migration009.js';
import { migration010_cad_geometry_and_dfm } from './migration010.js';
import { migration011_cam_toolpath_inspections } from './migration011.js';
import { migration012_manufacturing_process_plans } from './migration012.js';
import { migration013_cnc_simulation_and_stability } from './migration013.js';
import { migration014_agentic_copilot_workflows } from './migration014.js';
import { migration015_industrial_pilot_validation } from './migration015.js';
import { migration016_five_component_benchmark } from './migration016.js';
import { migration017_project_lifecycle_and_copilot_context } from './migration017.js';
import { migration018_agentic_operating_system } from './migration018.js';
import { migration019_engineering_intelligence_and_decision_system } from './migration019.js';
import { migration020_industrial_production_operations } from './migration020.js';
import { migration021_supply_chain_and_fulfillment } from './migration021.js';
import { migration022_industrial_pilot_onboarding_and_intake } from './migration022.js';
import { migration023_cad_assembly_kinematics } from './migration023.js';
import { migration024_manufacturing_handoff_packets } from './migration024.js';
import { migration025_parametric_cad_models } from './migration025.js';
import { migration026_mvp_agent_drafts } from './migration026.js';
import { migration027_phase6_material_provenance_audit } from './migration027.js';
import { migration028_project_material_selections } from './migration028.js';
import { migration029_cad_stl_exports } from './migration029.js';
import { migration030_project_requirements } from './migration030.js';
import { migration031_cad_jobs } from './migration031.js';
import { migration032_message_prose_verification } from './migration032.js';
import { migration033_conversation_requirements } from './migration033.js';
import { migration034_materials_intelligence } from './migration034.js';

export interface Migration {
  version: number;
  name: string;
  up: (database: DatabaseSync) => void;
}

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 001: Initial schema baseline.
 */
function migration001_initial_schema(database: DatabaseSync): void {
  database.exec(`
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
      tags TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      title TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (projectId) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversationId TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      type TEXT,
      structuredData TEXT,
      actions TEXT,
      reasoningChain TEXT,
      saved INTEGER DEFAULT 0,
      engineeringResult TEXT,
      FOREIGN KEY (conversationId) REFERENCES conversations(id) ON DELETE CASCADE
    );
  `);
}

/**
 * Migration 002: Persistent Design Versions table.
 */
function migration002_design_versions(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS design_versions (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      version TEXT NOT NULL,
      label TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      createdAt TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT 'Current User',
      schemaVersion INTEGER NOT NULL DEFAULT 1,
      parameters TEXT NOT NULL,
      materialId TEXT NOT NULL,
      materialName TEXT NOT NULL,
      factorOfSafety REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pass',
      calculationSummary TEXT,
      calculationEngineVersion TEXT NOT NULL DEFAULT '0.1.0',
      FOREIGN KEY (projectId) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_design_versions_project
    ON design_versions (projectId, createdAt DESC);
  `);
}

/**
 * Migration 003: Manufacturing Product Master & Multi-Level BOM engine.
 */
function migration003_manufacturing_bom(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      item_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      item_type TEXT NOT NULL CHECK(item_type IN ('FINISHED_PRODUCT', 'SUBASSEMBLY', 'COMPONENT', 'RAW_MATERIAL', 'CONSUMABLE')),
      base_unit TEXT NOT NULL,
      lifecycle_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(lifecycle_status IN ('DRAFT', 'ACTIVE', 'PHASED_OUT', 'ARCHIVED')),
      is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_item_code ON products(item_code);
    CREATE INDEX IF NOT EXISTS idx_products_type_status ON products(item_type, lifecycle_status);
    CREATE INDEX IF NOT EXISTS idx_products_archived ON products(is_archived);

    CREATE TABLE IF NOT EXISTS product_revisions (
      id TEXT PRIMARY KEY,
      product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      revision_code TEXT NOT NULL,
      revision_status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(revision_status IN ('DRAFT', 'RELEASED', 'OBSOLETE')),
      notes TEXT NOT NULL DEFAULT '',
      effective_date TEXT,
      released_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(product_id, revision_code)
    );

    CREATE INDEX IF NOT EXISTS idx_product_revisions_product ON product_revisions(product_id, revision_code);
    CREATE INDEX IF NOT EXISTS idx_product_revisions_status ON product_revisions(revision_status);

    CREATE TABLE IF NOT EXISTS bom_headers (
      id TEXT PRIMARY KEY,
      parent_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      parent_revision_id TEXT REFERENCES product_revisions(id) ON DELETE RESTRICT,
      bom_code TEXT NOT NULL,
      alt_code TEXT NOT NULL DEFAULT 'PRIMARY',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT', 'RELEASED', 'OBSOLETE')),
      base_quantity REAL NOT NULL DEFAULT 1.0 CHECK(base_quantity > 0),
      unit TEXT NOT NULL DEFAULT 'EA',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      released_at TEXT,
      UNIQUE(parent_product_id, bom_code, alt_code)
    );

    CREATE INDEX IF NOT EXISTS idx_bom_headers_parent ON bom_headers(parent_product_id);
    CREATE INDEX IF NOT EXISTS idx_bom_headers_status ON bom_headers(status);

    CREATE TABLE IF NOT EXISTS bom_lines (
      id TEXT PRIMARY KEY,
      bom_id TEXT NOT NULL REFERENCES bom_headers(id) ON DELETE CASCADE,
      line_number INTEGER NOT NULL CHECK(line_number > 0),
      component_product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
      component_revision_id TEXT REFERENCES product_revisions(id) ON DELETE RESTRICT,
      quantity REAL NOT NULL CHECK(quantity > 0),
      unit TEXT NOT NULL,
      scrap_percentage REAL NOT NULL DEFAULT 0.0 CHECK(scrap_percentage >= 0 AND scrap_percentage < 100),
      supply_classification TEXT NOT NULL CHECK(supply_classification IN ('MAKE', 'BUY')),
      preferred_sourcing TEXT NOT NULL CHECK(preferred_sourcing IN ('INTERNAL', 'LOCAL', 'IMPORTED', 'ANY')),
      notes TEXT NOT NULL DEFAULT '',
      UNIQUE(bom_id, line_number)
    );

    CREATE INDEX IF NOT EXISTS idx_bom_lines_bom ON bom_lines(bom_id);
    CREATE INDEX IF NOT EXISTS idx_bom_lines_component ON bom_lines(component_product_id);
  `);
}

/**
 * Migration 004: Drawing Status & Non-Destructive Delta Tracking.
 */
function migration004_drawing_and_delta_tracking(database: DatabaseSync): void {
  addColumnIfMissing(database, 'design_versions', 'drawingStatus', "TEXT NOT NULL DEFAULT 'DRAFT'");
  addColumnIfMissing(database, 'design_versions', 'changedParameters', 'TEXT');
  addColumnIfMissing(database, 'design_versions', 'restoredFromVersion', 'TEXT');
}

/**
 * Migration 005: Engineering Workflow State Machine & Document Traceability.
 */
function migration005_engineering_workflows_and_documents(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS engineering_workflows (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      userRequest TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN (
        'Created',
        'Planning',
        'Awaiting information',
        'Awaiting approval',
        'Executing',
        'Validating',
        'Generating documentation',
        'Saving',
        'Completed',
        'Failed',
        'Cancelled'
      )),
      plannedOperations TEXT NOT NULL DEFAULT '[]',
      executedTools TEXT NOT NULL DEFAULT '[]',
      operationInputs TEXT NOT NULL DEFAULT '{}',
      operationResults TEXT NOT NULL DEFAULT '{}',
      failedOperations TEXT NOT NULL DEFAULT '[]',
      recoveryAttempts INTEGER NOT NULL DEFAULT 0,
      outputReferences TEXT NOT NULL DEFAULT '{}',
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      FOREIGN KEY (projectId) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_workflows_project ON engineering_workflows(projectId);
    CREATE INDEX IF NOT EXISTS idx_workflows_state ON engineering_workflows(state);

    CREATE TABLE IF NOT EXISTS engineering_documents (
      id TEXT PRIMARY KEY,
      projectId TEXT NOT NULL,
      revisionId TEXT,
      documentType TEXT NOT NULL CHECK(documentType IN (
        'DRAWING_SVG',
        'DRAWING_PNG',
        'REPORT_JSON',
        'REPORT_PDF',
        'MANUFACTURING_SPEC'
      )),
      title TEXT NOT NULL,
      sourceRevision TEXT NOT NULL,
      isStale INTEGER NOT NULL DEFAULT 0 CHECK(isStale IN (0, 1)),
      status TEXT NOT NULL DEFAULT 'CURRENT' CHECK(status IN ('CURRENT', 'OUTDATED', 'SUPERSEDED', 'DRAFT')),
      fileLocation TEXT,
      metadata TEXT NOT NULL DEFAULT '{}',
      content TEXT,
      createdAt TEXT NOT NULL,
      FOREIGN KEY (projectId) REFERENCES projects(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_documents_project ON engineering_documents(projectId);
    CREATE INDEX IF NOT EXISTS idx_documents_type ON engineering_documents(documentType);
    CREATE INDEX IF NOT EXISTS idx_documents_stale ON engineering_documents(isStale);
  `);
}

/**
 * Migration 006: Complete Relational Data Management, Persistence, Security, Backup & Lifecycle Schema.
 * Safely extends existing tables without deleting, resetting, or overwriting any user data.
 */
function migration006_complete_data_management_and_lifecycle(database: DatabaseSync): void {
  const now = new Date().toISOString();

  // ── A. Users, Sessions & Workspaces ──────────────────────────────────────
  database.exec(`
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

    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);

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

    CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
  `);

  // Non-destructive default workstation Owner & Workspace
  database.prepare(`
    INSERT OR IGNORE INTO users (id, name, email, role, status, job_title, avatar_initials, created_at, updated_at)
    VALUES (?, ?, ?, 'owner', 'active', 'CEO & Lead Mechanical Engineer', 'FI', ?, ?);
  `).run('user-default-owner', 'Fawadullah Imraj', 'owner@mech-copilot.local', now, now);

  database.prepare(`
    INSERT OR IGNORE INTO workspaces (id, name, owner_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?);
  `).run('ws-default', 'Quantum MechAI Engineering Workspace', 'user-default-owner', now, now);

  database.prepare(`
    INSERT OR IGNORE INTO workspace_members (id, workspace_id, user_id, role, joined_at)
    VALUES (?, ?, ?, 'owner', ?);
  `).run('wm-default-owner', 'ws-default', 'user-default-owner', now);

  // ── B. Extend Projects Table Without Mutating Existing Rows ──────────────
  addColumnIfMissing(database, 'projects', 'workspace_id', "TEXT DEFAULT 'ws-default'");
  addColumnIfMissing(database, 'projects', 'owner_id', "TEXT DEFAULT 'user-default-owner'");
  addColumnIfMissing(database, 'projects', 'project_code', 'TEXT');
  addColumnIfMissing(database, 'projects', 'engineering_category', "TEXT DEFAULT 'Shaft Design'");
  addColumnIfMissing(database, 'projects', 'current_version', "TEXT DEFAULT 'v1.0'");
  addColumnIfMissing(database, 'projects', 'last_opened_at', 'TEXT');
  addColumnIfMissing(database, 'projects', 'deleted_at', 'TEXT');
  addColumnIfMissing(database, 'projects', 'deleted_by', 'TEXT');
  addColumnIfMissing(database, 'projects', 'optimistic_version', 'INTEGER NOT NULL DEFAULT 1');

  // Backfill nullable columns on pre-existing project records safely
  database.exec(`
    UPDATE projects SET workspace_id = 'ws-default' WHERE workspace_id IS NULL OR workspace_id = '';
    UPDATE projects SET owner_id = 'user-default-owner' WHERE owner_id IS NULL OR owner_id = '';
    UPDATE projects SET engineering_category = COALESCE(NULLIF(type, ''), 'Shaft Design') WHERE engineering_category IS NULL;
    UPDATE projects SET current_version = 'v1.0' WHERE current_version IS NULL OR current_version = '';
    UPDATE projects SET last_opened_at = lastModified WHERE last_opened_at IS NULL;
    UPDATE projects SET project_code = 'MC-' || UPPER(substr(replace(id, 'proj-', ''), 1, 8)) WHERE project_code IS NULL;

    CREATE INDEX IF NOT EXISTS idx_projects_workspace_deleted ON projects(workspace_id, deleted_at, lastModified DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);
    CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status, deleted_at);
  `);

  // ── C. Project Structure, Inputs & CAD Models ────────────────────────────
  database.exec(`
    CREATE TABLE IF NOT EXISTS project_components (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_component_id TEXT REFERENCES project_components(id) ON DELETE SET NULL,
      component_type TEXT NOT NULL,
      component_name TEXT NOT NULL,
      geometry_data TEXT NOT NULL DEFAULT '{}',
      material_id TEXT,
      dimensions TEXT NOT NULL DEFAULT '{}',
      configuration TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_visible INTEGER NOT NULL DEFAULT 1 CHECK(is_visible IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_project_components_project ON project_components(project_id, sort_order ASC);

    CREATE TABLE IF NOT EXISTS engineering_inputs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      project_version_id TEXT,
      input_type TEXT NOT NULL,
      parameter_name TEXT NOT NULL,
      parameter_value TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, input_type, parameter_name)
    );

    CREATE INDEX IF NOT EXISTS idx_engineering_inputs_project ON engineering_inputs(project_id, input_type);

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

    CREATE INDEX IF NOT EXISTS idx_cad_models_project ON cad_models(project_id, updated_at DESC);
  `);

  // ── D. Immutable Historical Analysis Runs & Results ──────────────────────
  database.exec(`
    CREATE TABLE IF NOT EXISTS analysis_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      project_version_id TEXT,
      analysis_type TEXT NOT NULL,
      calculation_engine_version TEXT NOT NULL DEFAULT '2.4.0',
      material_snapshot TEXT NOT NULL DEFAULT '{}',
      inputs_snapshot TEXT NOT NULL DEFAULT '{}',
      results_snapshot TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL CHECK(status IN ('running', 'pass', 'warning', 'fail', 'error')),
      is_outdated INTEGER NOT NULL DEFAULT 0 CHECK(is_outdated IN (0, 1)),
      overall_summary TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      requested_by TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_analysis_runs_project ON analysis_runs(project_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS analysis_results (
      id TEXT PRIMARY KEY,
      analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
      result_type TEXT NOT NULL,
      result_value TEXT NOT NULL,
      numeric_value REAL,
      unit TEXT NOT NULL DEFAULT '',
      verification_status TEXT NOT NULL,
      result_details TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_analysis_results_run ON analysis_results(analysis_run_id);

    CREATE TABLE IF NOT EXISTS engineering_parameters (
      id TEXT PRIMARY KEY,
      analysis_run_id TEXT NOT NULL REFERENCES analysis_runs(id) ON DELETE CASCADE,
      parameter_name TEXT NOT NULL,
      parameter_value TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT '',
      parameter_category TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_engineering_params_run ON engineering_parameters(analysis_run_id);
  `);

  // ── E & F. File Storage, File Versions & Report History ──────────────────
  database.exec(`
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      original_filename TEXT NOT NULL,
      stored_filename TEXT NOT NULL,
      file_type TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL CHECK(file_size >= 0),
      storage_path TEXT NOT NULL,
      checksum TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'attachments',
      uploaded_by TEXT NOT NULL DEFAULT 'user-default-owner',
      deleted_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id, deleted_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_files_checksum ON files(checksum);

    CREATE TABLE IF NOT EXISTS file_versions (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL CHECK(version_number >= 1),
      storage_path TEXT NOT NULL,
      checksum TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(file_id, version_number)
    );

    CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(file_id, version_number DESC);

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      analysis_run_id TEXT REFERENCES analysis_runs(id) ON DELETE SET NULL,
      project_version_id TEXT,
      report_name TEXT NOT NULL,
      report_type TEXT NOT NULL CHECK(report_type IN (
        'PDF_ENGINEERING', 'CALCULATION', 'MATERIAL', 'VERIFICATION',
        'MANUFACTURING', 'DESIGN_REVISION', 'AI_ASSISTED'
      )),
      report_number TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      json_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      inputs_snapshot TEXT NOT NULL DEFAULT '{}',
      material_snapshot TEXT NOT NULL DEFAULT '{}',
      results_snapshot TEXT NOT NULL DEFAULT '{}',
      standards_snapshot TEXT NOT NULL DEFAULT '[]',
      calculation_engine_version TEXT NOT NULL DEFAULT '2.4.0',
      generation_status TEXT NOT NULL DEFAULT 'completed' CHECK(generation_status IN ('pending', 'completed', 'failed')),
      ai_assisted INTEGER NOT NULL DEFAULT 0 CHECK(ai_assisted IN (0, 1)),
      checksum TEXT,
      generated_by TEXT NOT NULL DEFAULT 'user-default-owner',
      generated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, generated_at DESC);
  `);

  // ── G. AI Copilot Persistence & Execution Traceability ───────────────────
  addColumnIfMissing(database, 'conversations', 'user_id', "TEXT DEFAULT 'user-default-owner'");
  addColumnIfMissing(database, 'conversations', 'updated_at', 'TEXT');
  addColumnIfMissing(database, 'conversations', 'deleted_at', 'TEXT');
  database.exec(`UPDATE conversations SET updated_at = createdAt WHERE updated_at IS NULL;`);

  addColumnIfMissing(database, 'messages', 'message_type', 'TEXT');
  addColumnIfMissing(database, 'messages', 'operation_state', 'TEXT');
  addColumnIfMissing(database, 'messages', 'tool_execution_logs', 'TEXT');
  addColumnIfMissing(database, 'messages', 'requirements', 'TEXT');
  addColumnIfMissing(database, 'messages', 'proposed_change', 'TEXT');

  database.exec(`
    CREATE TABLE IF NOT EXISTS agent_executions (
      id TEXT PRIMARY KEY,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT,
      operation_name TEXT NOT NULL,
      execution_status TEXT NOT NULL CHECK(execution_status IN ('suggested', 'attempted', 'completed', 'failed', 'interrupted')),
      started_at TEXT NOT NULL,
      completed_at TEXT,
      execution_summary TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_agent_executions_project ON agent_executions(project_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_executions_conv ON agent_executions(conversation_id);

    CREATE TABLE IF NOT EXISTS tool_executions (
      id TEXT PRIMARY KEY,
      agent_execution_id TEXT NOT NULL REFERENCES agent_executions(id) ON DELETE CASCADE,
      tool_name TEXT NOT NULL,
      category TEXT,
      permission TEXT,
      input_summary TEXT NOT NULL DEFAULT '{}',
      output_summary TEXT NOT NULL DEFAULT '{}',
      execution_status TEXT NOT NULL CHECK(execution_status IN ('attempted', 'success', 'failed', 'skipped')),
      started_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_tool_executions_agent ON tool_executions(agent_execution_id);
  `);

  // ── H. Resources, Preferences, Settings, Audit & Backups ─────────────────
  database.exec(`
    CREATE TABLE IF NOT EXISTS materials_catalog (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      designation TEXT,
      specification TEXT,
      yield_strength REAL NOT NULL,
      tensile_strength REAL NOT NULL,
      elastic_modulus REAL NOT NULL,
      density REAL NOT NULL,
      poissons_ratio REAL DEFAULT 0.29,
      max_operating_temp_c REAL,
      properties_json TEXT NOT NULL,
      resource_origin TEXT NOT NULL DEFAULT 'system' CHECK(resource_origin IN ('system', 'user')),
      created_by TEXT DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS standards_catalog (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      title TEXT NOT NULL,
      organization TEXT NOT NULL,
      category TEXT NOT NULL,
      metadata_json TEXT NOT NULL,
      resource_origin TEXT NOT NULL DEFAULT 'system' CHECK(resource_origin IN ('system', 'user')),
      created_at TEXT NOT NULL
    );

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
      is_sensitive INTEGER NOT NULL DEFAULT 0 CHECK(is_sensitive IN (0, 1)),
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

    CREATE INDEX IF NOT EXISTS idx_audit_logs_project ON audit_logs(project_id, timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action_type, timestamp DESC);

    -- Immutability safeguard for audit records
    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit logs are append-only and cannot be modified');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit logs are protected and cannot be deleted');
    END;

    CREATE TABLE IF NOT EXISTS database_backups (
      id TEXT PRIMARY KEY,
      backup_type TEXT NOT NULL CHECK(backup_type IN ('manual', 'daily', 'weekly', 'pre_migration', 'pre_restore', 'project', 'full_system')),
      project_id TEXT,
      backup_location TEXT NOT NULL,
      secondary_location TEXT,
      backup_size INTEGER NOT NULL DEFAULT 0,
      checksum TEXT NOT NULL,
      encrypted INTEGER NOT NULL DEFAULT 0 CHECK(encrypted IN (0, 1)),
      encryption_alg TEXT,
      schema_version INTEGER NOT NULL,
      backup_status TEXT NOT NULL CHECK(backup_status IN ('in_progress', 'completed', 'failed')),
      verification_status TEXT NOT NULL CHECK(verification_status IN ('pending', 'verified', 'failed')),
      error_message TEXT,
      created_by TEXT,
      created_at TEXT NOT NULL,
      verified_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_database_backups_type_date ON database_backups(backup_type, created_at DESC);

    CREATE TABLE IF NOT EXISTS backup_settings (
      id TEXT PRIMARY KEY DEFAULT 'default',
      auto_backup_enabled INTEGER NOT NULL DEFAULT 1,
      frequency TEXT NOT NULL DEFAULT 'daily' CHECK(frequency IN ('daily', 'weekly', 'manual')),
      retain_daily INTEGER NOT NULL DEFAULT 7,
      retain_weekly INTEGER NOT NULL DEFAULT 4,
      retain_monthly INTEGER NOT NULL DEFAULT 12,
      secondary_backup_dir TEXT,
      encrypt_backups INTEGER NOT NULL DEFAULT 0,
      last_backup_at TEXT,
      next_backup_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS integrity_checks (
      id TEXT PRIMARY KEY,
      check_type TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('passed', 'failed')),
      sqlite_integrity TEXT NOT NULL,
      foreign_key_ok INTEGER NOT NULL,
      missing_files_count INTEGER NOT NULL DEFAULT 0,
      corrupted_files_count INTEGER NOT NULL DEFAULT 0,
      details_json TEXT NOT NULL DEFAULT '{}',
      checked_at TEXT NOT NULL
    );
  `);

  // Seed default preferences, backup settings & non-destructive system resources
  database.prepare(`
    INSERT OR IGNORE INTO user_preferences (user_id, theme, unit_system, numerical_precision, show_datum_grid, show_3d_dimensions, default_fit, updated_at)
    VALUES ('user-default-owner', 'light', 'SI', 2, 1, 1, 'H7/h6', ?);
  `).run(now);

  const nextDaily = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  database.prepare(`
    INSERT OR IGNORE INTO backup_settings (id, auto_backup_enabled, frequency, retain_daily, retain_weekly, retain_monthly, encrypt_backups, next_backup_at, updated_at)
    VALUES ('default', 1, 'daily', 7, 4, 12, 0, ?, ?);
  `).run(nextDaily, now);

  database.prepare(`
    INSERT OR IGNORE INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
    VALUES ('deleted_retention_days', '30', 0, 'system', ?);
  `).run(now);

  database.prepare(`
    INSERT OR IGNORE INTO application_settings (key, value_json, is_sensitive, updated_by, updated_at)
    VALUES ('auth_mode', '"local_workstation"', 0, 'system', ?);
  `).run(now);

  const insertMat = database.prepare(`
    INSERT OR IGNORE INTO materials_catalog (
      id, name, category, designation, specification, yield_strength, tensile_strength,
      elastic_modulus, density, poissons_ratio, max_operating_temp_c, properties_json,
      resource_origin, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'system', 'system', ?, ?);
  `);
  for (const mat of systemMaterials) {
    insertMat.run(
      mat.id,
      mat.name,
      mat.category,
      mat.designation || null,
      mat.specification || null,
      mat.yieldStrength,
      mat.tensileStrength,
      mat.elasticModulus,
      mat.density,
      mat.poissonsRatio ?? 0.29,
      mat.maxOperatingTempC ?? null,
      JSON.stringify(mat),
      now,
      now
    );
  }

  const insertStd = database.prepare(`
    INSERT OR IGNORE INTO standards_catalog (id, code, title, organization, category, metadata_json, resource_origin, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'system', ?);
  `);
  for (const std of STANDARDS_REGISTRY) {
    insertStd.run(
      std.id,
      std.code || std.id,
      std.title || std.code || std.id,
      std.organization || 'ISO/DIN',
      std.verificationStatus || std.status || 'Engineering',
      JSON.stringify(std),
      now
    );
  }
}

export function migration007_tool_approval_and_execution_states(database: DatabaseSync): void {
  database.exec(`
    CREATE TEMP TABLE IF NOT EXISTS _tmp_agent_exec AS SELECT * FROM agent_executions;
    CREATE TEMP TABLE IF NOT EXISTS _tmp_tool_exec AS SELECT * FROM tool_executions;

    DROP TABLE IF EXISTS tool_executions;
    DROP TABLE IF EXISTS agent_executions;

    CREATE TABLE agent_executions (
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

    INSERT INTO agent_executions (
      id, conversation_id, project_id, user_id, operation_name, execution_status, started_at, completed_at, execution_summary
    )
    SELECT id, conversation_id, project_id, user_id, operation_name, execution_status, started_at, completed_at, execution_summary
    FROM _tmp_agent_exec;

    CREATE INDEX IF NOT EXISTS idx_agent_executions_project ON agent_executions(project_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_executions_conv ON agent_executions(conversation_id);

    CREATE TABLE tool_executions (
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

    INSERT INTO tool_executions (
      id, agent_execution_id, tool_name, category, permission, input_summary, output_summary, execution_status, started_at, completed_at
    )
    SELECT id, agent_execution_id, tool_name, category, permission, input_summary, output_summary, execution_status, started_at, completed_at
    FROM _tmp_tool_exec;

    CREATE INDEX IF NOT EXISTS idx_tool_executions_agent ON tool_executions(agent_execution_id);

    DROP TABLE IF EXISTS _tmp_tool_exec;
    DROP TABLE IF EXISTS _tmp_agent_exec;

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

    CREATE INDEX IF NOT EXISTS idx_tool_approvals_project ON tool_approval_requests(project_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tool_approvals_status ON tool_approval_requests(status, created_at DESC);
  `);
}

export const migrations: Migration[] = [
  { version: 1, name: '001_initial_schema', up: migration001_initial_schema },
  { version: 2, name: '002_design_versions', up: migration002_design_versions },
  { version: 3, name: '003_manufacturing_bom', up: migration003_manufacturing_bom },
  { version: 4, name: '004_drawing_and_delta_tracking', up: migration004_drawing_and_delta_tracking },
  { version: 5, name: '005_engineering_workflows_and_documents', up: migration005_engineering_workflows_and_documents },
  { version: 6, name: '006_complete_data_management_and_lifecycle', up: migration006_complete_data_management_and_lifecycle },
  { version: 7, name: '007_tool_approval_and_execution_states', up: migration007_tool_approval_and_execution_states },
  { version: 8, name: '008_manufacturing_resource_database', up: migration008_manufacturing_resource_database },
  { version: 9, name: '009_cad_cam_ingestion', up: migration009_cad_cam_ingestion },
  { version: 10, name: '010_cad_geometry_and_dfm', up: migration010_cad_geometry_and_dfm },
  { version: 11, name: '011_cam_toolpath_inspections', up: migration011_cam_toolpath_inspections },
  { version: 12, name: '012_manufacturing_process_plans', up: migration012_manufacturing_process_plans },
  { version: 13, name: '013_cnc_simulation_and_stability', up: migration013_cnc_simulation_and_stability },
  { version: 14, name: '014_agentic_copilot_workflows', up: migration014_agentic_copilot_workflows },
  { version: 15, name: '015_industrial_pilot_validation', up: migration015_industrial_pilot_validation },
  { version: 16, name: '016_five_component_benchmark', up: migration016_five_component_benchmark },
  { version: 17, name: '017_project_lifecycle_and_copilot_context', up: migration017_project_lifecycle_and_copilot_context },
  { version: 18, name: '018_agentic_operating_system', up: migration018_agentic_operating_system },
  { version: 19, name: '019_engineering_intelligence_and_decision_system', up: migration019_engineering_intelligence_and_decision_system },
  { version: 20, name: '020_industrial_production_operations', up: migration020_industrial_production_operations },
  { version: 21, name: '021_supply_chain_and_fulfillment', up: migration021_supply_chain_and_fulfillment },
  { version: 22, name: '022_industrial_pilot_onboarding_and_intake', up: migration022_industrial_pilot_onboarding_and_intake },
  { version: 23, name: '023_cad_assembly_kinematics', up: migration023_cad_assembly_kinematics },
  { version: 24, name: '024_manufacturing_handoff_packets', up: migration024_manufacturing_handoff_packets },
  { version: 25, name: '025_parametric_cad_models', up: migration025_parametric_cad_models },
  { version: 26, name: '026_mvp_agent_drafts', up: migration026_mvp_agent_drafts },
  { version: 27, name: '027_phase6_material_provenance_audit', up: migration027_phase6_material_provenance_audit },
  { version: 28, name: '028_project_material_selections', up: migration028_project_material_selections },
  { version: 29, name: '029_cad_stl_exports', up: migration029_cad_stl_exports },
  { version: 30, name: '030_project_requirements', up: migration030_project_requirements },
  { version: 31, name: '031_cad_jobs', up: migration031_cad_jobs },
  { version: 32, name: '032_message_prose_verification', up: migration032_message_prose_verification },
  { version: 33, name: '033_conversation_requirements', up: migration033_conversation_requirements },
  { version: 34, name: '034_materials_intelligence', up: migration034_materials_intelligence },
];

export function ensureMigrationTable(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version INTEGER NOT NULL UNIQUE,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

export function getCurrentSchemaVersion(database: DatabaseSync = defaultDb): number {
  ensureMigrationTable(database);
  const row = database
    .prepare('SELECT MAX(version) as maxVersion FROM schema_migrations;')
    .get() as { maxVersion: number | null } | undefined;
  return row?.maxVersion ?? 0;
}

export function getAppliedMigrations(database: DatabaseSync = defaultDb): { version: number; name: string; applied_at: string }[] {
  ensureMigrationTable(database);
  return database
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC;')
    .all() as { version: number; name: string; applied_at: string }[];
}

export function getPendingMigrations(database: DatabaseSync = defaultDb): Migration[] {
  ensureMigrationTable(database);
  const appliedVersions = new Set(getAppliedMigrations(database).map((m) => m.version));
  return migrations.filter((m) => !appliedVersions.has(m.version));
}

function createPreMigrationBackupIfNeeded(database: DatabaseSync, dbFilePath: string | undefined, fromVersion: number): string | null {
  if (!dbFilePath || dbFilePath === ':memory:' || !fs.existsSync(dbFilePath)) {
    return null;
  }
  const existingTables = database
    .prepare("SELECT COUNT(*) as cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';")
    .get() as { cnt: number };
  if (!existingTables || existingTables.cnt === 0) {
    return null;
  }
  try {
    const paths = ensureStorageLayout();
    const destDir = isTestEnvironment() ? path.dirname(dbFilePath) : paths.migrationsDir;
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const backupName = `pre-migration-v${fromVersion}-${Date.now()}.db`;
    const backupPath = path.join(destDir, backupName);
    const escapedPath = backupPath.replace(/'/g, "''");
    database.exec(`VACUUM INTO '${escapedPath}';`);
    return backupPath;
  } catch (err: any) {
    console.warn('[Migrations] Pre-migration snapshot skipped:', err?.message);
    return null;
  }
}

/**
 * Executes all pending migrations in order, each within a discrete transaction.
 * Takes a recoverable pre-migration backup automatically on file-backed DBs before modifying schema.
 */
export function runMigrations(
  database: DatabaseSync = defaultDb,
  dbFilePath?: string
): { appliedCount: number; currentVersion: number; preMigrationBackupPath: string | null } {
  database.exec('PRAGMA foreign_keys = ON;');
  ensureMigrationTable(database);

  const appliedList = getAppliedMigrations(database);
  const appliedVersions = new Set(appliedList.map((m) => m.version));
  const pending = migrations.filter((m) => !appliedVersions.has(m.version));
  const startingVersion = getCurrentSchemaVersion(database);

  let preMigrationBackupPath: string | null = null;
  if (pending.length > 0) {
    preMigrationBackupPath = createPreMigrationBackupIfNeeded(database, dbFilePath, startingVersion);
  }

  let appliedCount = 0;

  for (const migration of migrations) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    try {
      runInTransaction(database, () => {
        migration.up(database);

        const insertStmt = database.prepare(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);'
        );
        insertStmt.run(migration.version, migration.name, new Date().toISOString());
      });
      appliedCount++;
    } catch (err) {
      throw new Error(`Migration ${migration.version} (${migration.name}) failed: ${(err as Error).message}`);
    }
  }

  const currentVersion = getCurrentSchemaVersion(database);
  return { appliedCount, currentVersion, preMigrationBackupPath };
}
