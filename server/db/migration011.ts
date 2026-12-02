import { DatabaseSync } from 'node:sqlite';

export function migration011_cam_toolpath_inspections(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS cam_gcode_inspections (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      source_file_checksum TEXT NOT NULL,
      parser_version TEXT NOT NULL,
      dialect TEXT NOT NULL,
      machine_id TEXT,
      material_id TEXT,
      cad_file_id TEXT,
      overall_status TEXT NOT NULL,
      parse_summary_json TEXT NOT NULL,
      toolpath_summary_json TEXT NOT NULL,
      machine_compatibility_json TEXT NOT NULL,
      cutting_physics_json TEXT NOT NULL,
      stock_simulation_json TEXT NOT NULL,
      report_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cam_inspections_file_id ON cam_gcode_inspections(file_id);
    CREATE INDEX IF NOT EXISTS idx_cam_inspections_project_id ON cam_gcode_inspections(project_id);

    CREATE TABLE IF NOT EXISTS cam_inspection_findings (
      id TEXT PRIMARY KEY,
      inspection_id TEXT NOT NULL,
      category TEXT NOT NULL,
      severity TEXT NOT NULL,
      title TEXT NOT NULL,
      line_number INTEGER,
      affected_movement_id TEXT,
      measured_value TEXT,
      limit_value TEXT,
      unit TEXT,
      limit_source TEXT NOT NULL,
      calculation_method TEXT NOT NULL,
      confidence TEXT NOT NULL,
      explanation TEXT NOT NULL,
      recommendation TEXT,
      FOREIGN KEY (inspection_id) REFERENCES cam_gcode_inspections(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_cam_findings_inspection_id ON cam_inspection_findings(inspection_id);
  `);
}
