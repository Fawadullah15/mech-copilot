import type { DatabaseSync } from 'node:sqlite';

function addColumnIfMissing(database: DatabaseSync, table: string, column: string, definition: string): void {
  const columns = database.prepare(`PRAGMA table_info(${table});`).all() as { name: string }[];
  const colNames = new Set(columns.map((c) => c.name));
  if (!colNames.has(column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

/**
 * Migration 030: Project requirements + project-system indexes (Phase 2).
 *
 * Adds `projects.requirements` (JSON: summary, specifications, constraints)
 * so engineering requirements are a first-class, persisted project field
 * instead of free-text description only. Adds indexes supporting the
 * project listing (owner/workspace/status/last-modified) and the
 * per-project engineering record lookups.
 */
export function migration030_project_requirements(database: DatabaseSync): void {
  addColumnIfMissing(database, 'projects', 'requirements', "TEXT NOT NULL DEFAULT '{}'");

  database.exec(`
    CREATE INDEX IF NOT EXISTS idx_projects_owner ON projects(owner_id);
    CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
    CREATE INDEX IF NOT EXISTS idx_projects_last_modified ON projects(lastModified DESC);
    CREATE INDEX IF NOT EXISTS idx_analysis_runs_project_started ON analysis_runs(project_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cad_models_project_created ON cad_models(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reports_project ON reports(project_id, generated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_files_project ON files(project_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_design_versions_project ON design_versions(projectId, createdAt DESC);
    CREATE INDEX IF NOT EXISTS idx_project_components_project ON project_components(project_id, sort_order);
  `);
}
