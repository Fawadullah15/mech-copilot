import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 022: Industrial Pilot Deployment, Partner Onboarding, Data Intake & Guided Evaluation (Prompt 20)
 */
export function migration022_industrial_pilot_onboarding_and_intake(database: DatabaseSync): void {
  database.exec(`
    -- 1. Partner Onboarding Workflows
    CREATE TABLE IF NOT EXISTS pilot_onboarding_workflows (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      organization_id TEXT NOT NULL,
      company_name TEXT NOT NULL,
      factory_location TEXT,
      country_code TEXT NOT NULL DEFAULT 'PK',
      currency_code TEXT NOT NULL DEFAULT 'PKR',
      status TEXT NOT NULL DEFAULT 'DRAFT',
      pilot_authorized INTEGER NOT NULL DEFAULT 0,
      authorized_by TEXT,
      authorized_at TEXT,
      pilot_scope TEXT,
      data_sharing_terms TEXT,
      unit_system TEXT NOT NULL DEFAULT 'SI',
      measurement_standards_json TEXT NOT NULL DEFAULT '[]',
      capability_checklist_json TEXT NOT NULL DEFAULT '{}',
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES pilot_organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_pilot_onboarding_ws_status
      ON pilot_onboarding_workflows(workspace_id, status);
    CREATE INDEX IF NOT EXISTS idx_pilot_onboarding_org
      ON pilot_onboarding_workflows(organization_id);

    -- 2. Partner Data Intake Center Submissions
    CREATE TABLE IF NOT EXISTS pilot_intake_submissions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      organization_id TEXT NOT NULL,
      onboarding_id TEXT,
      component_id TEXT,
      project_id TEXT,
      file_id TEXT,
      original_filename TEXT NOT NULL,
      file_extension TEXT NOT NULL,
      sha256_checksum TEXT NOT NULL,
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      evidence_category TEXT NOT NULL,
      revision_code TEXT,
      units TEXT,
      coordinate_convention TEXT,
      source_origin TEXT NOT NULL DEFAULT 'GENUINE_PARTNER',
      provenance_status TEXT NOT NULL DEFAULT 'PARTNER_SUBMITTED',
      review_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      reviewer_user_id TEXT,
      reviewer_notes TEXT,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      submitted_by TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      reviewed_at TEXT,
      FOREIGN KEY (organization_id) REFERENCES pilot_organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_pilot_intake_ws_org
      ON pilot_intake_submissions(workspace_id, organization_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_intake_component
      ON pilot_intake_submissions(component_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_intake_checksum
      ON pilot_intake_submissions(workspace_id, organization_id, sha256_checksum);

    -- 3. Guided First Component Evaluation Workflows
    CREATE TABLE IF NOT EXISTS pilot_component_evaluations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      organization_id TEXT NOT NULL,
      onboarding_id TEXT,
      benchmark_component_id TEXT,
      validation_dataset_id TEXT,
      project_id TEXT,
      component_name TEXT NOT NULL,
      part_number TEXT,
      revision_code TEXT NOT NULL DEFAULT 'Rev A',
      source_origin TEXT NOT NULL DEFAULT 'GENUINE_PARTNER',
      overall_status TEXT NOT NULL DEFAULT 'NOT_STARTED',
      stages_json TEXT NOT NULL DEFAULT '[]',
      acceptance_criteria_json TEXT NOT NULL DEFAULT '{}',
      missing_evidence_json TEXT NOT NULL DEFAULT '[]',
      report_markdown TEXT,
      engineer_approved_by TEXT,
      engineer_approved_at TEXT,
      approval_notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (organization_id) REFERENCES pilot_organizations(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_pilot_eval_ws_org
      ON pilot_component_evaluations(workspace_id, organization_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_eval_benchmark_comp
      ON pilot_component_evaluations(benchmark_component_id);
    CREATE INDEX IF NOT EXISTS idx_pilot_eval_status
      ON pilot_component_evaluations(overall_status);
  `);
}
