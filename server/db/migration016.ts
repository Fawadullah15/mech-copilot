import { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 016: Five-Component Industrial Benchmark & Engineering Accuracy Validation
 * plus company/workspace isolation hardening for Pilot Organizations.
 */
export function migration016_five_component_benchmark(database: DatabaseSync): void {
  // Harden Phase 10 pilot_organizations with workspace_id for strict company isolation
  addColumnIfMissing(database, 'pilot_organizations', 'workspace_id', "TEXT NOT NULL DEFAULT 'ws-default'");

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_pilot_orgs_workspace ON pilot_organizations(workspace_id);

    -- 1. Benchmark Campaigns
    CREATE TABLE IF NOT EXISTS benchmark_campaigns (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      campaign_code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      target_component_count INTEGER NOT NULL DEFAULT 5,
      status TEXT NOT NULL CHECK(status IN ('DRAFT', 'ACTIVE', 'UNDER_REVIEW', 'COMPLETED', 'ARCHIVED')) DEFAULT 'DRAFT',
      acceptance_thresholds_json TEXT NOT NULL,
      threshold_approved_by TEXT,
      threshold_approved_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 2. Benchmark Components (Supports 5+ actual mechanical parts with incomplete-safe tracking)
    CREATE TABLE IF NOT EXISTS benchmark_components (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      component_code TEXT NOT NULL,
      component_category TEXT NOT NULL CHECK(component_category IN (
        'rotating_shaft', 'mounting_bracket', 'bearing_housing', 'gear_component', 'machined_plate', 'other'
      )),
      name TEXT NOT NULL,
      part_number TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT 'Rev A',
      cad_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      cad_file_checksum TEXT,
      drawing_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      drawing_file_checksum TEXT,
      cam_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      cam_file_checksum TEXT,
      material_id TEXT REFERENCES materials_catalog(id) ON DELETE SET NULL,
      material_spec TEXT,
      stock_dimensions_json TEXT,
      manufacturing_requirements_json TEXT,
      applicable_process TEXT,
      pilot_machine_id TEXT REFERENCES pilot_machines(id) ON DELETE SET NULL,
      pilot_tooling_ids_json TEXT,
      pilot_workholding_id TEXT REFERENCES pilot_workholding_profiles(id) ON DELETE SET NULL,
      pilot_quotation_id TEXT REFERENCES pilot_material_quotations(id) ON DELETE SET NULL,
      assigned_reviewer_id TEXT,
      evidence_sources_json TEXT,
      overall_status TEXT NOT NULL CHECK(overall_status IN (
        'NOT_STARTED',
        'DATA_COLLECTION',
        'READY_FOR_ANALYSIS',
        'ANALYSIS_COMPLETED',
        'REFERENCE_COMPARISON_PENDING',
        'UNDER_ENGINEER_REVIEW',
        'VALIDATED',
        'VALIDATED_WITH_LIMITATIONS',
        'FAILED',
        'INSUFFICIENT_DATA'
      )) DEFAULT 'NOT_STARTED',
      data_completeness_json TEXT,
      analysis_snapshot_json TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(campaign_id, component_code)
    );

    -- 3. Independent Reference Datasets (Header per component)
    CREATE TABLE IF NOT EXISTS benchmark_reference_datasets (
      id TEXT PRIMARY KEY,
      component_id TEXT NOT NULL REFERENCES benchmark_components(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      reference_source TEXT NOT NULL,
      reference_method TEXT NOT NULL,
      responsible_reviewer TEXT NOT NULL,
      reference_date TEXT NOT NULL,
      source_document TEXT,
      notes TEXT,
      is_locked INTEGER NOT NULL DEFAULT 1,
      checksum_sha256 TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 4. Independent Reference Evidence (Immutable append-only measurements & baselines)
    CREATE TABLE IF NOT EXISTS benchmark_reference_evidence (
      id TEXT PRIMARY KEY,
      reference_dataset_id TEXT NOT NULL REFERENCES benchmark_reference_datasets(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES benchmark_components(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      domain TEXT NOT NULL CHECK(domain IN (
        'CAD_GEOMETRY',
        'ENGINEERING_CALCULATION',
        'DFM_FINDINGS',
        'PROCESS_PLANNING',
        'CUTTING_PHYSICS',
        'CAM_VALIDATION',
        'CNC_SIMULATION',
        'MACHINING_STABILITY',
        'PRODUCTION_TIME_COST'
      )),
      metric_key TEXT NOT NULL,
      metric_label TEXT NOT NULL,
      reference_value REAL,
      reference_text TEXT,
      reference_json TEXT,
      unit TEXT NOT NULL,
      uncertainty REAL,
      uncertainty_unit TEXT,
      acceptance_tolerance_abs REAL,
      acceptance_tolerance_pct REAL,
      source_type TEXT NOT NULL,
      source_detail TEXT NOT NULL,
      measurement_method TEXT NOT NULL,
      responsible_reviewer TEXT NOT NULL,
      measurement_date TEXT NOT NULL,
      evidence_file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
      evidence_checksum_sha256 TEXT NOT NULL,
      revision_number INTEGER NOT NULL DEFAULT 1,
      supersedes_id TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Immutability triggers on reference evidence: original independent references cannot be altered or deleted in-place
    CREATE TRIGGER IF NOT EXISTS trg_bench_ref_evidence_no_update
    BEFORE UPDATE ON benchmark_reference_evidence
    BEGIN
      SELECT RAISE(ABORT, 'Immutable reference evidence cannot be modified in place; append a new revision via supersedes_id.');
    END;

    -- 5. Comparison Results (Append-only revisioned evaluations preserving failed results)
    CREATE TABLE IF NOT EXISTS benchmark_comparison_results (
      id TEXT PRIMARY KEY,
      component_id TEXT NOT NULL REFERENCES benchmark_components(id) ON DELETE CASCADE,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      reference_evidence_id TEXT REFERENCES benchmark_reference_evidence(id) ON DELETE SET NULL,
      domain TEXT NOT NULL,
      metric_key TEXT NOT NULL,
      metric_label TEXT NOT NULL,
      unit TEXT NOT NULL,
      predicted_value REAL,
      predicted_text TEXT,
      predicted_json TEXT,
      reference_value REAL,
      reference_text TEXT,
      reference_json TEXT,
      prediction_method TEXT NOT NULL,
      observation_type TEXT NOT NULL DEFAULT 'computed',
      absolute_error REAL,
      percentage_error REAL,
      percentage_error_status TEXT NOT NULL CHECK(percentage_error_status IN (
        'VALID',
        'ZERO_REFERENCE_EXACT_MATCH',
        'ZERO_REFERENCE_UNDEFINED',
        'NOT_APPLICABLE'
      )) DEFAULT 'NOT_APPLICABLE',
      measurement_uncertainty REAL,
      status TEXT NOT NULL CHECK(status IN (
        'PASS',
        'PASS_WITH_LIMITATIONS',
        'FAIL',
        'NEEDS_ENGINEER_REVIEW',
        'NOT_TESTED',
        'INSUFFICIENT_DATA'
      )),
      categorical_outcome TEXT CHECK(categorical_outcome IN (
        'AGREEMENT',
        'DISAGREEMENT',
        'FALSE_POSITIVE',
        'FALSE_NEGATIVE',
        'NOT_APPLICABLE'
      )) DEFAULT 'NOT_APPLICABLE',
      disagreement_investigation TEXT,
      run_version INTEGER NOT NULL DEFAULT 1,
      is_latest INTEGER NOT NULL DEFAULT 1,
      evaluated_by TEXT NOT NULL,
      evaluated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 6. Numerical Error Metrics (Strictly grouped by compatible unit and domain)
    CREATE TABLE IF NOT EXISTS benchmark_numerical_error_metrics (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      component_id TEXT REFERENCES benchmark_components(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      domain TEXT NOT NULL,
      unit TEXT NOT NULL,
      sample_count INTEGER NOT NULL,
      mae REAL,
      mape REAL,
      max_abs_error REAL,
      rmse REAL,
      error_distribution_json TEXT,
      mean_uncertainty REAL,
      categorical_summary_json TEXT,
      computed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 7. Engineering Assessments (Authorized Engineer Sign-Off & Disputed Findings)
    CREATE TABLE IF NOT EXISTS benchmark_engineer_assessments (
      id TEXT PRIMARY KEY,
      component_id TEXT NOT NULL REFERENCES benchmark_components(id) ON DELETE CASCADE,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      domain TEXT NOT NULL DEFAULT 'OVERALL',
      reviewer_id TEXT NOT NULL,
      reviewer_name TEXT NOT NULL,
      reviewer_role TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN (
        'Accepted',
        'Accepted with limitations',
        'Rejected',
        'Requires revision',
        'Requires additional evidence',
        'Disputed'
      )),
      accepted_findings_json TEXT,
      rejected_findings_json TEXT,
      disputed_findings_json TEXT,
      comments TEXT NOT NULL,
      supporting_evidence_refs_json TEXT,
      proposed_status TEXT,
      signature_sha256 TEXT NOT NULL,
      assessed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 8. Corrective Action Tracking (Triggered on discrepancy / comparison failure)
    CREATE TABLE IF NOT EXISTS benchmark_corrective_actions (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      component_id TEXT NOT NULL REFERENCES benchmark_components(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      comparison_result_id TEXT REFERENCES benchmark_comparison_results(id) ON DELETE SET NULL,
      affected_subsystem TEXT NOT NULL,
      issue_category TEXT NOT NULL CHECK(issue_category IN (
        'cad_import_tolerance',
        'unit_conversion',
        'tessellation_mesh',
        'coordinate_system',
        'geometry_healing',
        'physics_coefficient',
        'dfm_rule_threshold',
        'process_sequencing',
        'cam_post_kinematics',
        'simulation_voxel_error',
        'missing_modal_data',
        'pricing_or_time_model',
        'other'
      )),
      severity TEXT NOT NULL CHECK(severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL')) DEFAULT 'HIGH',
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      input_snapshot_json TEXT NOT NULL,
      reference_snapshot_json TEXT NOT NULL,
      observed_discrepancy TEXT NOT NULL,
      linked_code_module TEXT,
      status TEXT NOT NULL CHECK(status IN (
        'OPEN',
        'IN_PROGRESS',
        'RESOLVED_PENDING_REVALIDATION',
        'VERIFIED_CLOSED',
        'WONT_FIX'
      )) DEFAULT 'OPEN',
      assigned_to TEXT,
      created_by TEXT NOT NULL,
      resolution_notes TEXT,
      revalidation_comparison_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT
    );

    -- 9. Component & Consolidated Five-Component Campaign Reports
    CREATE TABLE IF NOT EXISTS benchmark_reports (
      id TEXT PRIMARY KEY,
      campaign_id TEXT NOT NULL REFERENCES benchmark_campaigns(id) ON DELETE CASCADE,
      component_id TEXT REFERENCES benchmark_components(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL,
      report_type TEXT NOT NULL CHECK(report_type IN ('COMPONENT_VALIDATION_REPORT', 'FIVE_COMPONENT_CAMPAIGN_REPORT')),
      report_title TEXT NOT NULL,
      decision_summary TEXT NOT NULL,
      report_markdown TEXT NOT NULL,
      report_json TEXT NOT NULL,
      report_checksum_sha256 TEXT NOT NULL,
      generated_by TEXT NOT NULL,
      generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Indexes for fast company-scoped queries
    CREATE INDEX IF NOT EXISTS idx_bench_campaigns_ws ON benchmark_campaigns(workspace_id, organization_id);
    CREATE INDEX IF NOT EXISTS idx_bench_components_campaign ON benchmark_components(campaign_id, workspace_id);
    CREATE INDEX IF NOT EXISTS idx_bench_ref_evidence_comp ON benchmark_reference_evidence(component_id, domain);
    CREATE INDEX IF NOT EXISTS idx_bench_comp_results_comp ON benchmark_comparison_results(component_id, domain, is_latest);
    CREATE INDEX IF NOT EXISTS idx_bench_metrics_camp ON benchmark_numerical_error_metrics(campaign_id, component_id);
    CREATE INDEX IF NOT EXISTS idx_bench_ca_comp ON benchmark_corrective_actions(component_id, status);
    CREATE INDEX IF NOT EXISTS idx_bench_reports_camp ON benchmark_reports(campaign_id, component_id);
  `);
}
