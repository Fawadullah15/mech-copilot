import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 010: CAD Geometry Intelligence, Recognized Features & DFM Inspection Engine (Prompt 5).
 */
export function migration010_cad_geometry_and_dfm(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cad_geometry_analyses (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_file_checksum TEXT NOT NULL,
      analysis_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL CHECK(status IN (
        'queued', 'running', 'completed', 'failed', 'cancelled', 'timed_out'
      )),
      kernel_name TEXT NOT NULL,
      kernel_version TEXT,
      measurement_basis TEXT NOT NULL,
      source_units TEXT,
      units_assumed INTEGER NOT NULL DEFAULT 0 CHECK(units_assumed IN (0, 1)),
      is_valid_brep INTEGER,
      summary_json TEXT NOT NULL DEFAULT '{}',
      wall_thickness_json TEXT,
      geometric_risks_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      error_details TEXT,
      viewer_payload_path TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_geom_analyses_file ON cad_geometry_analyses(file_id, analysis_version DESC);
    CREATE INDEX IF NOT EXISTS idx_geom_analyses_project ON cad_geometry_analyses(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS cad_recognized_features (
      id TEXT PRIMARY KEY,
      analysis_id TEXT NOT NULL REFERENCES cad_geometry_analyses(id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      feature_type TEXT NOT NULL,
      position_json TEXT NOT NULL,
      orientation_json TEXT NOT NULL,
      dimensions_json TEXT NOT NULL DEFAULT '{}',
      depth_mm REAL,
      diameter_mm REAL,
      radius_mm REAL,
      confidence REAL NOT NULL,
      recognition_method TEXT NOT NULL,
      supporting_faces_json TEXT NOT NULL DEFAULT '[]',
      uncertain_reason TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_rec_features_analysis ON cad_recognized_features(analysis_id, feature_type);

    CREATE TABLE IF NOT EXISTS dfm_inspections (
      id TEXT PRIMARY KEY,
      analysis_id TEXT NOT NULL REFERENCES cad_geometry_analyses(id) ON DELETE CASCADE,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      material_id TEXT REFERENCES materials_catalog(id) ON DELETE SET NULL,
      machine_id TEXT REFERENCES cnc_machines(id) ON DELETE SET NULL,
      target_process TEXT NOT NULL CHECK(target_process IN (
        '2_axis_turning', '3_axis_milling', 'turning_and_milling', 'auto'
      )),
      overall_outcome TEXT NOT NULL CHECK(overall_outcome IN (
        'Suitable for selected process',
        'Suitable with modifications',
        'Requires engineering review',
        'Not suitable for selected process',
        'Insufficient geometry or resource data'
      )),
      resource_versions_json TEXT NOT NULL DEFAULT '{}',
      turning_suitability_json TEXT NOT NULL DEFAULT '{}',
      milling_suitability_json TEXT NOT NULL DEFAULT '{}',
      machine_compatibility_json TEXT NOT NULL DEFAULT '{}',
      tool_accessibility_json TEXT NOT NULL DEFAULT '{}',
      report_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_dfm_inspections_file ON dfm_inspections(file_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dfm_inspections_project ON dfm_inspections(project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS dfm_findings (
      id TEXT PRIMARY KEY,
      inspection_id TEXT NOT NULL REFERENCES dfm_inspections(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      severity TEXT NOT NULL CHECK(severity IN ('PASS', 'WARNING', 'FAIL', 'INSUFFICIENT_DATA')),
      title TEXT NOT NULL,
      measured_value REAL,
      unit TEXT,
      location_json TEXT,
      affected_faces_json TEXT NOT NULL DEFAULT '[]',
      affected_feature_ids_json TEXT NOT NULL DEFAULT '[]',
      calculation_method TEXT NOT NULL,
      traceable_source TEXT NOT NULL,
      explanation TEXT NOT NULL,
      recommendation TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_dfm_findings_insp ON dfm_findings(inspection_id, severity);
  `);
}
