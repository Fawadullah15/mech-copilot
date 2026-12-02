import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 019: Complete Engineering Intelligence & Manufacturing Decision System (Prompt 15)
 * Adds property-level resource provenance, structured import staging/review/approval tables,
 * industrial workspace onboarding profiles, calculation dependency lineage links, and
 * persisted manufacturing cost intelligence snapshots.
 */
export function migration019_engineering_intelligence_and_decision_system(database: DatabaseSync): void {
  database.exec(`
    -- 1. Property-level Resource Provenance
    CREATE TABLE IF NOT EXISTS resource_property_provenance (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      property_key TEXT NOT NULL,
      property_value TEXT,
      unit TEXT,
      source_type TEXT NOT NULL DEFAULT 'user_entered',
      source_reference TEXT,
      source_date TEXT,
      verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
      reviewer_user_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      imported_at TEXT,
      expires_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_rpp_entity_prop_rev
      ON resource_property_provenance(entity_type, entity_id, property_key, revision);
    CREATE INDEX IF NOT EXISTS idx_rpp_workspace_entity
      ON resource_property_provenance(workspace_id, entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_rpp_status
      ON resource_property_provenance(verification_status);

    -- 2. Structured Resource Import Pipeline
    CREATE TABLE IF NOT EXISTS resource_import_batches (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      resource_type TEXT NOT NULL,
      source_name TEXT NOT NULL,
      source_reference TEXT,
      source_format TEXT NOT NULL DEFAULT 'csv',
      status TEXT NOT NULL DEFAULT 'PREVIEWED',
      total_rows INTEGER NOT NULL DEFAULT 0,
      valid_rows INTEGER NOT NULL DEFAULT 0,
      error_rows INTEGER NOT NULL DEFAULT 0,
      conflict_rows INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL DEFAULT '{}',
      errors_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL,
      reviewed_by TEXT,
      reviewed_at TEXT,
      applied_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rib_workspace_status
      ON resource_import_batches(workspace_id, status, created_at);

    CREATE TABLE IF NOT EXISTS resource_import_rows (
      id TEXT PRIMARY KEY,
      batch_id TEXT NOT NULL REFERENCES resource_import_batches(id) ON DELETE CASCADE,
      row_index INTEGER NOT NULL,
      raw_json TEXT NOT NULL,
      normalized_json TEXT NOT NULL DEFAULT '{}',
      validation_errors_json TEXT NOT NULL DEFAULT '[]',
      duplicate_entity_id TEXT,
      conflicts_json TEXT NOT NULL DEFAULT '[]',
      missing_fields_json TEXT NOT NULL DEFAULT '[]',
      row_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      resolution_action TEXT,
      applied_entity_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rir_batch_status
      ON resource_import_rows(batch_id, row_status);

    -- 3. Industrial Workspace Data Onboarding Profiles
    CREATE TABLE IF NOT EXISTS industrial_workspace_profiles (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL UNIQUE,
      company_name TEXT NOT NULL,
      factory_location TEXT NOT NULL,
      country_code TEXT NOT NULL DEFAULT 'US',
      currency_code TEXT NOT NULL DEFAULT 'USD',
      calibration_standard TEXT,
      inspection_equipment_json TEXT NOT NULL DEFAULT '[]',
      supported_processes_json TEXT NOT NULL DEFAULT '[]',
      is_production_workspace INTEGER NOT NULL DEFAULT 0,
      onboarded_by TEXT NOT NULL,
      verified_by TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- 4. Engineering Calculation Dependency & Change-Impact Lineage
    CREATE TABLE IF NOT EXISTS engineering_calculation_links (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      component_id TEXT,
      component_revision TEXT,
      domain TEXT NOT NULL,
      analysis_run_id TEXT,
      material_id TEXT,
      machine_id TEXT,
      tool_id TEXT,
      process_plan_id TEXT,
      cost_estimate_id TEXT,
      upstream_inputs_json TEXT NOT NULL DEFAULT '{}',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      source_refs_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'CURRENT',
      stale_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ecl_proj_comp_domain
      ON engineering_calculation_links(project_id, component_id, domain, status);

    -- 5. Persisted Manufacturing Cost Intelligence Estimates
    CREATE TABLE IF NOT EXISTS cost_estimates (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      project_id TEXT NOT NULL,
      component_id TEXT,
      component_revision TEXT,
      process_plan_id TEXT,
      material_id TEXT,
      machine_id TEXT,
      country_code TEXT NOT NULL,
      currency_code TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      is_complete INTEGER NOT NULL DEFAULT 0,
      missing_rates_json TEXT NOT NULL DEFAULT '[]',
      expired_rates_json TEXT NOT NULL DEFAULT '[]',
      breakdown_json TEXT NOT NULL DEFAULT '{}',
      assumptions_json TEXT NOT NULL DEFAULT '[]',
      verification_status TEXT NOT NULL DEFAULT 'INPUT_INCOMPLETE',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ce_proj_comp
      ON cost_estimates(project_id, component_id, created_at);
  `);
}
