import { DatabaseSync } from 'node:sqlite';

/**
 * Migration 014: Agentic Manufacturing Copilot & Persistent Workflows (Phase 9).
 *
 * Implements:
 * 1. agentic_workflows (tracks workflow execution state, parameters, progress, and results)
 * 2. agentic_workflow_steps (individual multi-stage execution steps, tool references, statuses, and durations)
 * 3. agentic_tool_executions (detailed tool execution logs with inputs, deterministic outputs, timings, and error states)
 * 4. agentic_approvals (human-in-the-loop engineering governance gating high impact operations)
 * 5. agentic_project_contexts (cached/indexed project engineering context for fast LLM agent retrieval)
 */
export function migration014_agentic_copilot_workflows(database: DatabaseSync): void {
  // 1. Agentic Workflows
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_workflows (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      workflow_type TEXT NOT NULL CHECK(workflow_type IN (
        'cad_to_manufacturing_plan',
        'cam_program_inspection',
        'complete_manufacturing_simulation',
        'cost_and_process_optimization',
        'custom_engineering_query'
      )),
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN (
        'QUEUED', 'PLANNING', 'WAITING_FOR_INPUT', 'RUNNING',
        'WAITING_FOR_APPROVAL', 'COMPLETED', 'PARTIALLY_COMPLETED', 'FAILED', 'CANCELLED'
      )),
      current_step_index INTEGER NOT NULL DEFAULT 0,
      total_steps INTEGER NOT NULL DEFAULT 0,
      input_parameters_json TEXT NOT NULL DEFAULT '{}',
      context_snapshot_json TEXT NOT NULL DEFAULT '{}',
      final_result_json TEXT,
      report_markdown TEXT,
      error_message TEXT,
      cancellation_reason TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_wf_project ON agentic_workflows(project_id);
    CREATE INDEX IF NOT EXISTS idx_agent_wf_status ON agentic_workflows(status);
  `);

  // 2. Agentic Workflow Steps
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_workflow_steps (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      step_order INTEGER NOT NULL,
      step_key TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT,
      tool_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN (
        'PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED', 'WAITING_FOR_APPROVAL'
      )),
      input_data_json TEXT NOT NULL DEFAULT '{}',
      output_data_json TEXT,
      error_message TEXT,
      duration_ms INTEGER,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (workflow_id) REFERENCES agentic_workflows(id) ON DELETE CASCADE,
      UNIQUE(workflow_id, step_order)
    );
    CREATE INDEX IF NOT EXISTS idx_agent_wf_steps_wf ON agentic_workflow_steps(workflow_id);
  `);

  // 3. Agentic Tool Executions
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_tool_executions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT,
      step_id TEXT,
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      tool_category TEXT NOT NULL,
      input_payload_json TEXT NOT NULL,
      output_payload_json TEXT,
      is_success INTEGER NOT NULL,
      execution_duration_ms INTEGER NOT NULL,
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (workflow_id) REFERENCES agentic_workflows(id) ON DELETE SET NULL,
      FOREIGN KEY (step_id) REFERENCES agentic_workflow_steps(id) ON DELETE SET NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_tool_exec_wf ON agentic_tool_executions(workflow_id);
    CREATE INDEX IF NOT EXISTS idx_agent_tool_exec_project ON agentic_tool_executions(project_id);
  `);

  // 4. Agentic Approvals (Human Governance Gate)
  database.exec(`
    CREATE TABLE IF NOT EXISTS agentic_approvals (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      action_type TEXT NOT NULL,
      description TEXT NOT NULL,
      previous_state_json TEXT,
      proposed_state_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
      approved_by TEXT,
      approver_role TEXT,
      decision_notes TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (workflow_id) REFERENCES agentic_workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (step_id) REFERENCES agentic_workflow_steps(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_agent_appr_wf ON agentic_approvals(workflow_id);
    CREATE INDEX IF NOT EXISTS idx_agent_appr_status ON agentic_approvals(status);
  `);
}
