import { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 009: Industrial CAD/CAM File Ingestion, Processing Jobs & Geometry Results (Prompt 4).
 * Extends existing `files` table non-destructively and adds `file_processing_jobs` and
 * `file_processing_results` linked via foreign keys to `files` and `projects`.
 */
export function migration009_cad_cam_ingestion(database: DatabaseSync): void {
  addColumnIfMissing(database, 'files', 'format_code', 'TEXT');
  addColumnIfMissing(database, 'files', 'format_category', 'TEXT');
  addColumnIfMissing(database, 'files', 'processing_status', "TEXT NOT NULL DEFAULT 'PENDING'");
  addColumnIfMissing(database, 'files', 'processing_version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(database, 'files', 'conversion_guidance', 'TEXT');
  addColumnIfMissing(database, 'files', 'is_duplicate_of', 'TEXT');

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_files_format ON files(project_id, format_category, processing_status, deleted_at);

    CREATE TABLE IF NOT EXISTS file_processing_jobs (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      processor TEXT NOT NULL,
      processing_stage TEXT NOT NULL DEFAULT 'queued',
      status TEXT NOT NULL CHECK(status IN (
        'queued', 'running', 'completed', 'failed', 'cancelled', 'timed_out', 'requires_conversion', 'unsupported'
      )),
      progress_percent INTEGER NOT NULL DEFAULT 0 CHECK(progress_percent >= 0 AND progress_percent <= 100),
      attempt_count INTEGER NOT NULL DEFAULT 1 CHECK(attempt_count >= 1),
      max_attempts INTEGER NOT NULL DEFAULT 3 CHECK(max_attempts >= 1),
      idempotency_key TEXT,
      started_at TEXT,
      completed_at TEXT,
      error_code TEXT,
      error_details TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_proc_jobs_file ON file_processing_jobs(file_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_proc_jobs_project ON file_processing_jobs(project_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS file_processing_results (
      id TEXT PRIMARY KEY,
      file_id TEXT NOT NULL UNIQUE REFERENCES files(id) ON DELETE CASCADE,
      job_id TEXT REFERENCES file_processing_jobs(id) ON DELETE SET NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      format_code TEXT NOT NULL,
      support_status TEXT NOT NULL,
      processor_name TEXT NOT NULL,
      processor_version TEXT NOT NULL,
      measurement_basis TEXT NOT NULL CHECK(measurement_basis IN (
        'brep_exact', 'mesh_approximation', 'drawing_vector', 'toolpath_modal', 'container_metadata', 'none'
      )),
      units TEXT,
      units_assumed INTEGER NOT NULL DEFAULT 0 CHECK(units_assumed IN (0, 1)),
      document_name TEXT,
      author TEXT,
      creation_timestamp TEXT,
      bounding_box_json TEXT,
      extracted_metadata_json TEXT NOT NULL DEFAULT '{}',
      geometry_metadata_json TEXT NOT NULL DEFAULT '{}',
      assembly_hierarchy_json TEXT,
      viewer_payload_path TEXT,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      provenance_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_proc_results_project ON file_processing_results(project_id, format_code);
  `);
}
