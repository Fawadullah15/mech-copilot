import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 020: Complete Industrial Production Operations & Manufacturing Lifecycle (Prompt 16)
 * Adds manufacturing jobs & state history, production routings & operation cards,
 * immutable execution logs & corrections, quality inspection plans/records & NCRs,
 * material batch traceability, machine maintenance & tool-life history, and production documents.
 */
export function migration020_industrial_production_operations(database: DatabaseSync): void {
  database.exec(`
    -- 1. Manufacturing Job Management
    CREATE TABLE IF NOT EXISTS manufacturing_jobs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      job_number TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL DEFAULT 1,
      project_id TEXT NOT NULL,
      component_id TEXT,
      component_revision TEXT,
      process_plan_id TEXT,
      cad_file_id TEXT,
      cam_file_id TEXT,
      material_id TEXT,
      route_type TEXT,
      machine_id TEXT,
      cost_estimate_id TEXT,
      batch_quantity INTEGER NOT NULL DEFAULT 1,
      priority TEXT NOT NULL DEFAULT 'NORMAL',
      status TEXT NOT NULL DEFAULT 'DRAFT',
      planned_start_date TEXT,
      planned_completion_date TEXT,
      actual_start_at TEXT,
      actual_completed_at TEXT,
      responsible_user_id TEXT,
      approved_by TEXT,
      approved_at TEXT,
      estimated_cycle_time_min REAL,
      estimated_cost_total REAL,
      inspection_requirements_json TEXT NOT NULL DEFAULT '[]',
      acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      optimistic_version INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT,
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_mj_idempotency
      ON manufacturing_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_mj_workspace_status
      ON manufacturing_jobs(workspace_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_mj_project_comp
      ON manufacturing_jobs(project_id, component_id);

    CREATE TABLE IF NOT EXISTS manufacturing_job_history (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      revision INTEGER NOT NULL,
      change_summary TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mjh_job ON manufacturing_job_history(job_id, created_at);

    -- 2. Production Routing & Operation Cards
    CREATE TABLE IF NOT EXISTS production_routings (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      routing_number TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      stale_flag INTEGER NOT NULL DEFAULT 0,
      stale_reason TEXT,
      approved_by TEXT,
      approved_at TEXT,
      notes TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pr_job ON production_routings(job_id, revision);

    CREATE TABLE IF NOT EXISTS production_operation_cards (
      id TEXT PRIMARY KEY,
      routing_id TEXT NOT NULL REFERENCES production_routings(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      operation_number TEXT NOT NULL,
      sequence_order INTEGER NOT NULL,
      operation_type TEXT NOT NULL,
      title TEXT NOT NULL,
      machine_id TEXT,
      tool_id TEXT,
      holder_id TEXT,
      fixture_spec TEXT,
      material_id TEXT,
      setup_instructions TEXT,
      workholding_info TEXT,
      cutting_params_json TEXT NOT NULL DEFAULT '{}',
      cutting_params_provenance TEXT NOT NULL DEFAULT 'UNVERIFIED',
      expected_setup_time_min REAL,
      expected_cycle_time_min REAL,
      expected_batch_time_min REAL,
      predecessor_op_ids_json TEXT NOT NULL DEFAULT '[]',
      successor_op_ids_json TEXT NOT NULL DEFAULT '[]',
      inspection_checkpoints_json TEXT NOT NULL DEFAULT '[]',
      technical_notes TEXT,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      revision INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      stale_flag INTEGER NOT NULL DEFAULT 0,
      stale_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_poc_routing_seq ON production_operation_cards(routing_id, sequence_order);
    CREATE INDEX IF NOT EXISTS idx_poc_job ON production_operation_cards(job_id);

    -- 3. Production Execution Records & Corrections
    CREATE TABLE IF NOT EXISTS production_execution_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      operation_card_id TEXT NOT NULL REFERENCES production_operation_cards(id) ON DELETE CASCADE,
      machine_id TEXT,
      operator_user_id TEXT NOT NULL,
      supervisor_user_id TEXT,
      shift_code TEXT,
      status TEXT NOT NULL DEFAULT 'STARTED',
      actual_start_at TEXT NOT NULL,
      actual_finish_at TEXT,
      qty_started INTEGER NOT NULL DEFAULT 0,
      qty_completed INTEGER NOT NULL DEFAULT 0,
      qty_rejected INTEGER NOT NULL DEFAULT 0,
      qty_reworked INTEGER NOT NULL DEFAULT 0,
      recorded_setup_time_min REAL NOT NULL DEFAULT 0,
      recorded_cycle_time_min REAL NOT NULL DEFAULT 0,
      downtime_min REAL NOT NULL DEFAULT 0,
      downtime_reason TEXT,
      tool_changes_count INTEGER NOT NULL DEFAULT 0,
      reported_tool_wear TEXT,
      material_batch_id TEXT,
      heat_number TEXT,
      parameter_deviations_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      idempotency_key TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_pel_idempotency
      ON production_execution_logs(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_pel_job_op ON production_execution_logs(job_id, operation_card_id);

    CREATE TABLE IF NOT EXISTS production_execution_corrections (
      id TEXT PRIMARY KEY,
      execution_log_id TEXT NOT NULL REFERENCES production_execution_logs(id) ON DELETE CASCADE,
      field_name TEXT NOT NULL,
      previous_value TEXT,
      new_value TEXT,
      reason TEXT NOT NULL,
      corrected_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- 4. Quality Inspection & Nonconformance Management
    CREATE TABLE IF NOT EXISTS quality_inspection_plans (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      project_id TEXT NOT NULL,
      component_id TEXT,
      component_revision TEXT,
      job_id TEXT REFERENCES manufacturing_jobs(id) ON DELETE SET NULL,
      inspection_type TEXT NOT NULL DEFAULT 'FAI',
      sampling_plan TEXT,
      characteristics_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'DRAFT',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quality_inspection_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      plan_id TEXT REFERENCES quality_inspection_plans(id) ON DELETE SET NULL,
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      operation_card_id TEXT REFERENCES production_operation_cards(id) ON DELETE SET NULL,
      component_id TEXT,
      component_revision TEXT,
      inspection_type TEXT NOT NULL,
      characteristic_name TEXT NOT NULL,
      gdt_symbol TEXT,
      nominal_value REAL,
      tolerance_plus REAL,
      tolerance_minus REAL,
      measured_value REAL,
      unit TEXT NOT NULL DEFAULT 'mm',
      measurement_uncertainty REAL,
      measurement_method TEXT,
      instrument_id TEXT,
      instrument_calibration_status TEXT NOT NULL DEFAULT 'UNKNOWN',
      result_status TEXT NOT NULL DEFAULT 'MISSING_EVIDENCE',
      inspector_user_id TEXT NOT NULL,
      inspected_at TEXT NOT NULL,
      certificates_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_qir_job ON quality_inspection_records(job_id, inspection_type);

    CREATE TABLE IF NOT EXISTS nonconformance_reports (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      ncr_number TEXT NOT NULL UNIQUE,
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      component_id TEXT,
      component_revision TEXT,
      inspection_record_id TEXT REFERENCES quality_inspection_records(id) ON DELETE SET NULL,
      material_batch_id TEXT,
      failed_characteristic TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'MAJOR',
      risk_summary TEXT,
      containment_action TEXT,
      root_cause TEXT,
      corrective_action TEXT,
      preventive_action TEXT,
      benchmark_corrective_action_id TEXT,
      responsible_user_id TEXT,
      disposition TEXT NOT NULL DEFAULT 'PENDING',
      status TEXT NOT NULL DEFAULT 'OPEN',
      verified_by TEXT,
      closed_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ncr_job_status ON nonconformance_reports(job_id, status);

    -- 5. Material Batch & Component Traceability
    CREATE TABLE IF NOT EXISTS material_batches (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      material_id TEXT NOT NULL,
      supplier_name TEXT NOT NULL,
      grade_specification TEXT NOT NULL,
      heat_number TEXT NOT NULL,
      certificate_ref TEXT,
      received_qty REAL NOT NULL,
      unit TEXT NOT NULL DEFAULT 'kg',
      remaining_qty REAL NOT NULL,
      consumed_qty REAL NOT NULL DEFAULT 0,
      scrapped_qty REAL NOT NULL DEFAULT 0,
      inspection_status TEXT NOT NULL DEFAULT 'PENDING',
      storage_location TEXT,
      provenance_status TEXT NOT NULL DEFAULT 'USER_PROVIDED',
      received_by TEXT NOT NULL,
      received_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mb_ws_mat_heat ON material_batches(workspace_id, material_id, heat_number);

    CREATE TABLE IF NOT EXISTS material_batch_allocations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      batch_id TEXT NOT NULL REFERENCES material_batches(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      component_id TEXT,
      component_revision TEXT,
      issued_qty REAL NOT NULL,
      consumed_qty REAL NOT NULL DEFAULT 0,
      scrapped_qty REAL NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'kg',
      issued_by TEXT NOT NULL,
      issued_at TEXT NOT NULL,
      notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_mba_job_batch ON material_batch_allocations(job_id, batch_id);

    -- 6. Machine Maintenance & Tool-Life Records
    CREATE TABLE IF NOT EXISTS machine_maintenance_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      machine_id TEXT NOT NULL,
      record_type TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      scheduled_date TEXT,
      completed_at TEXT,
      downtime_min REAL NOT NULL DEFAULT 0,
      reported_condition TEXT,
      calibration_status TEXT,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'SCHEDULED',
      performed_by TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_mmr_machine ON machine_maintenance_records(workspace_id, machine_id, status);

    CREATE TABLE IF NOT EXISTS tool_usage_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      tool_id TEXT NOT NULL,
      holder_id TEXT,
      machine_id TEXT,
      job_id TEXT,
      operation_card_id TEXT,
      event_type TEXT NOT NULL,
      usage_minutes REAL NOT NULL DEFAULT 0,
      estimated_tool_life_min REAL,
      wear_flank_mm REAL,
      failure_mode TEXT,
      notes TEXT,
      recorded_by TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tur_tool_job ON tool_usage_records(workspace_id, tool_id, job_id);

    -- 7. Production Documents & Reports
    CREATE TABLE IF NOT EXISTS production_documents (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL DEFAULT 'ws-default',
      job_id TEXT NOT NULL REFERENCES manufacturing_jobs(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL,
      title TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'DRAFT',
      content_markdown TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      missing_evidence_json TEXT NOT NULL DEFAULT '[]',
      approved_by TEXT,
      approved_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pdoc_job_type ON production_documents(job_id, document_type, version);
  `);
}
