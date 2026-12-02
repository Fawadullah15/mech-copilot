import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 015: Industrial Pilot Readiness, Validation Datasets,
 * Scorecards, Production Observations, and Review Governance.
 */
export function migration015_industrial_pilot_validation(database: DatabaseSync): void {
  database.exec(`
    -- 1. Pilot Organizations
    CREATE TABLE IF NOT EXISTS pilot_organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      company_code TEXT UNIQUE NOT NULL,
      site_location TEXT NOT NULL,
      headquarters TEXT,
      contact_email TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'completed', 'suspended')) DEFAULT 'active',
      confidentiality_level TEXT NOT NULL DEFAULT 'confidential',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 2. Pilot Factory Sites
    CREATE TABLE IF NOT EXISTS pilot_sites (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      facility_code TEXT NOT NULL,
      address TEXT NOT NULL,
      facility_lead TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 3. Participating Engineers
    CREATE TABLE IF NOT EXISTS pilot_engineers (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      site_id TEXT REFERENCES pilot_sites(id) ON DELETE SET NULL,
      user_id TEXT,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('lead_manufacturing_engineer', 'cnc_programmer', 'quality_engineer', 'plant_manager', 'reviewer')),
      credentials TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 4. Factory & Machine Profiles
    CREATE TABLE IF NOT EXISTS pilot_machines (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      site_id TEXT REFERENCES pilot_sites(id) ON DELETE SET NULL,
      machine_resource_id TEXT REFERENCES cnc_machines(id),
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      serial_number TEXT,
      cnc_controller TEXT NOT NULL,
      axis_count INTEGER NOT NULL DEFAULT 3,
      travel_x_mm REAL NOT NULL,
      travel_y_mm REAL NOT NULL,
      travel_z_mm REAL NOT NULL,
      max_spindle_rpm INTEGER NOT NULL,
      rated_power_kw REAL NOT NULL,
      rated_torque_nm REAL NOT NULL,
      tool_magazine_capacity INTEGER NOT NULL DEFAULT 24,
      kinematics_type TEXT NOT NULL DEFAULT '3_AXIS_VMC',
      machine_location TEXT,
      specification_source TEXT NOT NULL CHECK(specification_source IN ('oem_brochure', 'oem_manual', 'nameplate', 'laser_interferometer_calibrated', 'physical_inspection')),
      source_document TEXT,
      verification_status TEXT NOT NULL CHECK(verification_status IN ('unverified', 'manufacturer_spec_only', 'physically_inspected', 'calibrated_on_site', 'production_qualified')) DEFAULT 'unverified',
      measured_travels_json TEXT,
      measured_power_curve_json TEXT,
      calibration_date TEXT,
      calibrated_by TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 5. Tooling Profiles
    CREATE TABLE IF NOT EXISTS pilot_tooling_profiles (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      tool_resource_id TEXT REFERENCES cutting_tools(id),
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      tool_type TEXT NOT NULL,
      nominal_diameter_mm REAL NOT NULL,
      flute_count INTEGER NOT NULL,
      cutting_length_mm REAL NOT NULL,
      overall_length_mm REAL NOT NULL,
      tool_material TEXT NOT NULL,
      coating TEXT,
      holder_model TEXT NOT NULL,
      holder_gauge_length_mm REAL NOT NULL,
      clamping_type TEXT NOT NULL,
      physical_measured_runout_um REAL,
      physical_measured_diameter_mm REAL,
      physical_measured_gauge_length_mm REAL,
      measurement_instrument TEXT,
      measurement_date TEXT,
      inspector_id TEXT,
      verification_status TEXT NOT NULL CHECK(verification_status IN ('unverified', 'catalog_spec', 'physically_measured', 'tool_presetter_verified')) DEFAULT 'unverified',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 6. Workholding & Fixture Profiles
    CREATE TABLE IF NOT EXISTS pilot_workholding_profiles (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      manufacturer TEXT NOT NULL,
      model TEXT NOT NULL,
      fixture_type TEXT NOT NULL DEFAULT 'precision_vise',
      jaw_width_mm REAL NOT NULL,
      jaw_opening_mm REAL NOT NULL,
      jaw_height_mm REAL NOT NULL,
      clamping_force_kn REAL NOT NULL,
      datum_x_offset_mm REAL NOT NULL DEFAULT 0.0,
      datum_y_offset_mm REAL NOT NULL DEFAULT 0.0,
      datum_z_offset_mm REAL NOT NULL DEFAULT 0.0,
      verified_dimensions_json TEXT,
      inspection_certificate TEXT,
      verification_status TEXT NOT NULL CHECK(verification_status IN ('unverified', 'manufacturer_spec', 'cmm_verified', 'shop_measured')) DEFAULT 'unverified',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 7. Material & Pricing Quotations
    CREATE TABLE IF NOT EXISTS pilot_material_quotations (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      material_id TEXT REFERENCES materials_catalog(id),
      material_standard TEXT NOT NULL,
      material_grade TEXT NOT NULL,
      material_condition TEXT,
      mill_certificate_type TEXT,
      heat_lot_number TEXT,
      supplier_name TEXT NOT NULL,
      supplier_country TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      unit_price REAL NOT NULL,
      unit_measure TEXT NOT NULL DEFAULT 'kg',
      min_order_qty REAL,
      quotation_reference TEXT NOT NULL,
      quotation_date TEXT NOT NULL,
      validity_end_date TEXT NOT NULL,
      source_document_path TEXT,
      verification_status TEXT NOT NULL CHECK(verification_status IN ('active_verified', 'expired', 'unverified_estimate', 'cancelled')) DEFAULT 'unverified_estimate',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 8. Validation Datasets (Real Parts)
    CREATE TABLE IF NOT EXISTS pilot_validation_datasets (
      id TEXT PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      dataset_code TEXT NOT NULL,
      part_name TEXT NOT NULL,
      part_number TEXT NOT NULL,
      revision TEXT NOT NULL DEFAULT 'Rev A',
      cad_file_id TEXT REFERENCES files(id),
      cam_file_id TEXT REFERENCES files(id),
      pilot_machine_id TEXT REFERENCES pilot_machines(id),
      pilot_tooling_ids_json TEXT,
      pilot_workholding_id TEXT REFERENCES pilot_workholding_profiles(id),
      pilot_quotation_id TEXT REFERENCES pilot_material_quotations(id),
      stock_dimensions_json TEXT,
      cad_file_checksum TEXT,
      cam_file_checksum TEXT,
      status TEXT NOT NULL CHECK(status IN ('DRAFT', 'READY_FOR_EVALUATION', 'EVALUATION_IN_PROGRESS', 'EVALUATED', 'ARCHIVED')) DEFAULT 'DRAFT',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 9. Validation Records & Scorecard Comparison Entries
    CREATE TABLE IF NOT EXISTS pilot_validation_records (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES pilot_validation_datasets(id) ON DELETE CASCADE,
      discipline TEXT NOT NULL CHECK(discipline IN ('CAD_GEOMETRY', 'DFM_INSPECTION', 'CUTTING_PHYSICS', 'PROCESS_PLANNING', 'CAM_INSPECTION', 'CNC_SIMULATION', 'MACHINING_STABILITY')),
      parameter_key TEXT NOT NULL,
      parameter_name TEXT NOT NULL,
      unit TEXT NOT NULL,
      predicted_value REAL,
      predicted_text TEXT,
      reference_value REAL,
      reference_text TEXT,
      absolute_difference REAL,
      percentage_difference REAL,
      reference_source TEXT NOT NULL,
      reference_document TEXT,
      measurement_procedure TEXT,
      measurement_uncertainty REAL,
      tolerance_limit_min REAL,
      tolerance_limit_max REAL,
      status TEXT NOT NULL CHECK(status IN ('PASS', 'PASS_WITH_LIMITATIONS', 'FAIL', 'NEEDS_ENGINEER_REVIEW', 'NOT_TESTED', 'INSUFFICIENT_DATA')),
      engineer_assessment TEXT,
      evaluated_by TEXT NOT NULL,
      evaluated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 10. Actual Production Observation Records
    CREATE TABLE IF NOT EXISTS pilot_production_observations (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES pilot_validation_datasets(id) ON DELETE CASCADE,
      pilot_machine_id TEXT REFERENCES pilot_machines(id),
      observation_date TEXT NOT NULL,
      batch_quantity INTEGER NOT NULL DEFAULT 1,
      actual_setup_time_min REAL NOT NULL,
      actual_machining_time_min REAL NOT NULL,
      actual_cycle_time_min REAL NOT NULL,
      actual_tool_change_time_min REAL,
      actual_material_consumed_kg REAL,
      actual_setups_count INTEGER NOT NULL DEFAULT 1,
      actual_scrap_quantity INTEGER NOT NULL DEFAULT 0,
      actual_tooling_wear_notes TEXT,
      cmm_inspection_results_json TEXT,
      machine_utilization_pct REAL,
      recorded_by TEXT NOT NULL,
      observation_source TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 11. Industrial Engineer Reviews
    CREATE TABLE IF NOT EXISTS pilot_engineer_reviews (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES pilot_validation_datasets(id) ON DELETE CASCADE,
      reviewer_id TEXT NOT NULL,
      reviewer_name TEXT NOT NULL,
      review_role TEXT NOT NULL,
      decision TEXT NOT NULL CHECK(decision IN ('Accepted', 'Accepted with limitations', 'Rejected', 'Requires revision', 'Requires additional evidence')),
      comments TEXT NOT NULL,
      technical_findings_json TEXT,
      evidence_references_json TEXT,
      analysis_version INTEGER NOT NULL DEFAULT 1,
      reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 12. Safety & Controlled Release Gates
    CREATE TABLE IF NOT EXISTS pilot_safety_releases (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES pilot_validation_datasets(id) ON DELETE CASCADE,
      release_stage TEXT NOT NULL CHECK(release_stage IN ('simulation_review', 'engineering_review', 'manufacturing_review', 'authorized_release')),
      status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED')),
      safety_warnings_json TEXT NOT NULL,
      risk_mitigations_json TEXT NOT NULL,
      reviewer_id TEXT NOT NULL,
      decision_notes TEXT,
      digital_fingerprint TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- 13. Formal Pilot Evaluation Reports
    CREATE TABLE IF NOT EXISTS pilot_reports (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL REFERENCES pilot_validation_datasets(id) ON DELETE CASCADE,
      organization_id TEXT NOT NULL REFERENCES pilot_organizations(id) ON DELETE CASCADE,
      report_title TEXT NOT NULL,
      pilot_decision TEXT NOT NULL CHECK(pilot_decision IN ('READY_FOR_EXTENDED_PILOT', 'READY_WITH_LIMITATIONS', 'REQUIRES_ENGINEERING_CORRECTION', 'NOT_READY_FOR_PILOT', 'INSUFFICIENT_VALIDATION_DATA')),
      report_markdown TEXT NOT NULL,
      report_checksum_sha256 TEXT NOT NULL,
      generated_by TEXT NOT NULL,
      generated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    -- Indexes
    CREATE INDEX IF NOT EXISTS idx_pilot_orgs_code ON pilot_organizations(company_code);
    CREATE INDEX IF NOT EXISTS idx_pilot_sites_org ON pilot_sites(organization_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_machines_org ON pilot_machines(organization_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_datasets_proj ON pilot_validation_datasets(project_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_records_dataset ON pilot_validation_records(dataset_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_obs_dataset ON pilot_production_observations(dataset_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_reviews_dataset ON pilot_engineer_reviews(dataset_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_reports_dataset ON pilot_reports(dataset_id);
  `);
}
