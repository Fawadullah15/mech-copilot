import { DatabaseSync } from 'node:sqlite';

export function migration012_manufacturing_process_plans(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS process_plans (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      analysis_id TEXT NOT NULL,
      material_id TEXT,
      machine_id TEXT,
      target_process TEXT NOT NULL,
      batch_profile TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      revision_number INTEGER NOT NULL DEFAULT 1,
      approval_status TEXT NOT NULL DEFAULT 'draft',
      plan_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_process_plans_project_id ON process_plans(project_id);
    CREATE INDEX IF NOT EXISTS idx_process_plans_file_id ON process_plans(file_id);

    CREATE TABLE IF NOT EXISTS process_plan_revisions (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      revision_number INTEGER NOT NULL,
      change_summary TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (plan_id) REFERENCES process_plans(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_process_plan_revisions_plan_id ON process_plan_revisions(plan_id);

    CREATE TABLE IF NOT EXISTS process_plan_approvals (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      revision_number INTEGER NOT NULL,
      decision TEXT NOT NULL,
      notes TEXT,
      decided_by TEXT NOT NULL,
      decided_at TEXT NOT NULL,
      FOREIGN KEY (plan_id) REFERENCES process_plans(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_process_plan_approvals_plan_id ON process_plan_approvals(plan_id);
  `);
}
