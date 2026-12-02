import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 013: High-Fidelity CNC Simulation, Collision Detection & Machining Stability (Phase 6).
 *
 * Implements:
 * 1. simulation_fixtures (vice, soft/hard jaws, chucks, collets, fixture plates, clamps, custom STEP geometry)
 * 2. simulation_configurations (setup, WCS, machine, stock, target CAD registration, safety clearance)
 * 3. simulation_jobs (lifecycle: queued, running, completed, failed, cancelled; worker metadata & timeouts)
 * 4. simulation_collisions (detailed tool/holder/fixture/machine collision records with location, depth, G-code line)
 * 5. simulation_material_removals (volume metrics, excess/undercut/overcut data, method & tolerance metadata)
 * 6. simulation_cad_deviations (comparison against target B-rep CAD geometry: min/max/mean deviation, distribution)
 * 7. simulation_stability_analyses (measured FRF, modal parameters, stability lobe calculations, or INSUFFICIENT_DATA status)
 * 8. simulation_reports (complete structured engineering simulation report with audit trail)
 */
export function migration013_cnc_simulation_and_stability(database: DatabaseSync): void {
  // 1. Fixture & Workholding Resources
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_fixtures (
      id TEXT PRIMARY KEY,
      workspace_id TEXT,
      project_id TEXT,
      name TEXT NOT NULL,
      fixture_type TEXT NOT NULL CHECK(fixture_type IN (
        'machine_vise', 'soft_jaws', 'hard_jaws', 'three_jaw_chuck', 'four_jaw_chuck',
        'collet_chuck', 'fixture_plate', 'toe_clamp', 'step_clamp', 'custom_fixture', 'imported_step'
      )),
      cad_file_id TEXT,
      dimensions_json TEXT NOT NULL,
      clamping_regions_json TEXT NOT NULL DEFAULT '[]',
      clearance_zone_mm REAL NOT NULL DEFAULT 10.0,
      verification_status TEXT NOT NULL DEFAULT 'verified' CHECK(verification_status IN (
        'verified', 'engineer_entered', 'demonstration', 'estimated', 'unconfigured', 'insufficient_data'
      )),
      provenance TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (cad_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sim_fixtures_project ON simulation_fixtures(project_id);
    CREATE INDEX IF NOT EXISTS idx_sim_fixtures_type ON simulation_fixtures(fixture_type);
  `);

  // 2. Simulation Configurations
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_configurations (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      cad_file_id TEXT,
      gcode_file_id TEXT,
      process_plan_id TEXT,
      machine_id TEXT NOT NULL,
      wcs_name TEXT NOT NULL DEFAULT 'G54',
      wcs_origin_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"z":0}',
      wcs_rotation_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"z":0}',
      stock_type TEXT NOT NULL CHECK(stock_type IN ('box', 'cylinder', 'imported_step', 'cast_preform')),
      stock_dimensions_json TEXT NOT NULL,
      stock_origin_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"z":0}',
      cad_registration_offset_json TEXT NOT NULL DEFAULT '{"x":0,"y":0,"z":0}',
      fixtures_json TEXT NOT NULL DEFAULT '[]',
      tools_override_json TEXT NOT NULL DEFAULT '[]',
      safety_clearance_mm REAL NOT NULL DEFAULT 2.0,
      resolution_mode TEXT NOT NULL DEFAULT 'balanced' CHECK(resolution_mode IN ('coarse', 'balanced', 'fine', 'exact_brep')),
      active_revision INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (cad_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (gcode_file_id) REFERENCES files(id) ON DELETE SET NULL,
      FOREIGN KEY (process_plan_id) REFERENCES process_plans(id) ON DELETE SET NULL,
      FOREIGN KEY (machine_id) REFERENCES cnc_machines(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_sim_configs_project ON simulation_configurations(project_id);
  `);

  // 3. Simulation Execution Jobs
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_jobs (
      id TEXT PRIMARY KEY,
      config_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      overall_verdict TEXT CHECK(overall_verdict IN (
        'SIMULATION_PASSED', 'SIMULATION_PASSED_WITH_WARNINGS', 'COLLISION_DETECTED',
        'GEOMETRY_MISMATCH', 'INCOMPLETE_SIMULATION', 'INSUFFICIENT_DATA'
      )),
      worker_pid INTEGER,
      worker_type TEXT NOT NULL DEFAULT 'native_node',
      progress_pct REAL NOT NULL DEFAULT 0.0,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      error_message TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (config_id) REFERENCES simulation_configurations(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sim_jobs_config ON simulation_jobs(config_id);
    CREATE INDEX IF NOT EXISTS idx_sim_jobs_status ON simulation_jobs(status);
  `);

  // 4. Collision Findings
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_collisions (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      collision_category TEXT NOT NULL CHECK(collision_category IN (
        'tool_stock_rapid', 'tool_body_finished_surface', 'tool_fixture', 'tool_clamp',
        'holder_stock', 'holder_part', 'holder_fixture', 'holder_clamp',
        'machine_table', 'spindle_housing', 'overtravel', 'unmodeled_boundary'
      )),
      severity TEXT NOT NULL CHECK(severity IN ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'WARNING')),
      status TEXT NOT NULL CHECK(status IN ('COLLISION', 'POTENTIAL_COLLISION', 'NO_COLLISION_DETECTED', 'INCOMPLETE_GEOMETRY', 'INSUFFICIENT_DATA')),
      gcode_line_number INTEGER,
      source_block TEXT,
      tool_id TEXT,
      holder_id TEXT,
      fixture_id TEXT,
      affected_component TEXT NOT NULL,
      collision_point_json TEXT NOT NULL,
      penetration_depth_mm REAL,
      detection_method TEXT NOT NULL,
      confidence_score REAL NOT NULL DEFAULT 1.0,
      explanation TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_id) REFERENCES simulation_jobs(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sim_collisions_job ON simulation_collisions(job_id);
    CREATE INDEX IF NOT EXISTS idx_sim_collisions_severity ON simulation_collisions(severity);
  `);

  // 5. Material Removal Results
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_material_removals (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL UNIQUE,
      method TEXT NOT NULL CHECK(method IN ('hybrid_voxel_brep', 'adaptive_spatial_subdivision', 'exact_brep_subtraction')),
      resolution_mm REAL NOT NULL,
      initial_stock_volume_mm3 REAL NOT NULL,
      final_stock_volume_mm3 REAL NOT NULL,
      removed_volume_mm3 REAL NOT NULL,
      volume_removal_pct REAL NOT NULL,
      per_operation_metrics_json TEXT NOT NULL DEFAULT '[]',
      per_tool_metrics_json TEXT NOT NULL DEFAULT '[]',
      unmachined_regions_count INTEGER NOT NULL DEFAULT 0,
      excess_volume_mm3 REAL NOT NULL DEFAULT 0.0,
      overcut_volume_mm3 REAL NOT NULL DEFAULT 0.0,
      accuracy_metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_id) REFERENCES simulation_jobs(id) ON DELETE CASCADE
    );
  `);

  // 6. CAD Geometric Deviation Results
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_cad_deviations (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL UNIQUE,
      target_cad_file_id TEXT,
      comparison_method TEXT NOT NULL DEFAULT 'point_cloud_signed_distance',
      sample_points_count INTEGER NOT NULL,
      tolerance_plus_mm REAL NOT NULL DEFAULT 0.05,
      tolerance_minus_mm REAL NOT NULL DEFAULT 0.05,
      max_overcut_mm REAL NOT NULL DEFAULT 0.0,
      max_undercut_mm REAL NOT NULL DEFAULT 0.0,
      mean_deviation_mm REAL NOT NULL DEFAULT 0.0,
      std_deviation_mm REAL NOT NULL DEFAULT 0.0,
      in_tolerance_pct REAL NOT NULL DEFAULT 100.0,
      deviation_distribution_json TEXT NOT NULL DEFAULT '[]',
      regions_of_concern_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_id) REFERENCES simulation_jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (target_cad_file_id) REFERENCES files(id) ON DELETE SET NULL
    );
  `);

  // 7. Cutting Stability Analysis & FRF Dynamic Data
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_stability_records (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      holder_id TEXT,
      workpiece_material_id TEXT NOT NULL,
      data_provenance TEXT NOT NULL CHECK(data_provenance IN ('measured_frf', 'modal_parameters', 'engineer_entered', 'insufficient_data')),
      verification_status TEXT NOT NULL CHECK(verification_status IN ('verified', 'engineer_entered', 'demonstration', 'estimated', 'unconfigured', 'insufficient_data')),
      natural_frequency_hz REAL,
      modal_stiffness_n_m REAL,
      damping_ratio REAL,
      tool_overhang_mm REAL,
      spindle_speed_rpm REAL,
      axial_depth_cut_mm REAL,
      radial_width_cut_mm REAL,
      stability_limit_depth_mm REAL,
      is_chatter_predicted INTEGER,
      stability_lobes_json TEXT,
      missing_inputs_json TEXT,
      engineer_notes TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (machine_id) REFERENCES cnc_machines(id) ON DELETE RESTRICT,
      FOREIGN KEY (tool_id) REFERENCES cutting_tools(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_sim_stability_project ON simulation_stability_records(project_id);
  `);

  // 8. Simulation Reports
  database.exec(`
    CREATE TABLE IF NOT EXISTS simulation_reports (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      report_title TEXT NOT NULL,
      overall_verdict TEXT NOT NULL,
      executive_summary TEXT NOT NULL,
      report_markdown TEXT NOT NULL,
      report_data_json TEXT NOT NULL,
      requires_engineering_action INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (job_id) REFERENCES simulation_jobs(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sim_reports_project ON simulation_reports(project_id);
  `);
}
