# Quantum MechAI — Database Integrity & Persistence Report

**Inspection Date:** 2026-12-02  
**Live Database Path:** `C:\Users\Pc\AppData\Local\MechanicalCopilotData\database\mechanical_copilot.db`  
**File Size:** `2,699,264` bytes (~2.57 MB)  
**SQLite Engine Integrity Checks:**
- `schema_migrations`: `max(version) = 18`, `count = 18`
- `PRAGMA integrity_check`: `ok`
- `PRAGMA foreign_key_check`: `[]` (`0` violations)
- Total User Tables (`sqlite_master`): `99` tables
- Journal & Safety Configuration: `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`

---

## 1. Live Database Snapshot Row Counts (`2026-12-02`)

| Table Name | Row Count | Role |
| :--- | :--- | :--- |
| `workspaces` | `3` | Multi-tenant workspace isolation boundaries |
| `users` | `4` | Authenticated platform users & RBAC roles |
| `projects` | `16` | Persistent mechanical engineering projects |
| `project_components` | `49` | Multi-component project assemblies (`migration017`) |
| `component_revisions` | `50` | Immutable revision records (`DRAFT`, `RELEASED`, `OBSOLETE`) |
| `files` | `6` | SHA-256 checksummed CAD, DXF, mesh & G-code uploads |
| `analysis_runs` | `6` | Persisted calculation run snapshots (`is_outdated` stale flag) |
| `reports` | `0` | Persisted standalone reports in live local DB (tested in isolated `:memory:` suites) |
| `conversations` | `9` | Copilot chat sessions bound to project/component/revision |
| `messages` | `44` | Conversation message logs |
| `agentic_workflows` | `3` | Autonomous Agentic Engineering OS DAG workflows (`migration018`) |
| `agentic_workflow_steps` | `21` | Per-step execution checkpoints & verification statuses |
| `agentic_approvals` | `1` | Persisted `HIGH_IMPACT` human approval records |
| `agentic_project_contexts` | `4` | Structured persistent memory & stale artifact tracking (`migration018`) |
| `agentic_workflow_events` | `37` | Event stream history powering SSE live telemetry |
| `agentic_tool_executions` | `14` | Redacted tool execution audit ledger |
| `database_backups` | `0` | Backup catalog (`backupService.ts` verified in automated tests) |
| `pilot_organizations` | `1` | Industrial pilot partner organization |
| `benchmark_campaigns` | `1` | Five-component benchmark campaign |
| `benchmark_components` | `1` | Registered benchmark component |
| `engineering_workflows` | `1` | Phase 08 workflow record |
| `tool_executions` | `22` | Chat tool call logs with secret redaction |
| `tool_approval_requests` | `2` | Chat mutating-tool approval gate records |
| `audit_logs` | `73` | Application-wide security and mutation audit trail |

---

## 2. Schema Migrations Added (`017` & `018`)

- **Migration `017` ([migration017.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration017.ts)):**
  - Created `component_revisions` (`component_id`, `revision_code`, `status`, `parameters_json`, `notes`, `created_by`, timestamps, unique `(component_id, revision_code)`).
  - Linked `files`, `analysis_runs`, `engineering_reports`, `manufacturing_process_plans`, and `cnc_simulations` with `component_id` and `component_revision` (plus `is_outdated` on `analysis_runs`).
  - Extended `conversations` with `active_component_id`, `component_revision`, `last_agent_execution_id`, and `context_summary`.
  - Extended `projects` with `last_opened_at` and normalized existing projects cleanly to baseline `Rev A`.
- **Migration `018` ([migration018.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration018.ts)):**
  - Extended `agentic_workflows` with `workflow_template`, `agent_objective`, `component_id`, `component_revision`, `conversation_id`, `plan_graph_json`, `verification_summary_json`, `idempotency_key` (unique partial index), and `interrupted_at`.
  - Extended `agentic_workflow_steps` with `dependencies_json`, `parallel_group`, `retry_count`, `max_retries`, `timeout_ms`, `requires_approval`, `verification_status`, and `verification_notes_json`.
  - Created `agentic_project_contexts` (`requirements_json`, `constraints_json`, `design_decisions_json`, `engineering_corrections_json`, `outstanding_tasks_json`, `stale_artifacts_json`) and `agentic_workflow_events` (SSE stream persistence).

---

## 3. Transactional Integrity & Backup Verification

- **Nested Savepoints:** `transactions.test.ts` verifies SQLite `SAVEPOINT` rollback behavior during compound `restoreDesignVersion` + inner update failures without corrupting outer transactions.
- **Cross-Project & Workspace Isolation:** `prompt13LifecycleIntegrityCopilot.test.ts` and `prompt14AgenticOsAcceptance.test.ts` verify foreign-key enforcement, owner/admin-only `VACUUM INTO` backups with SHA-256 verification (`backupService.ts`), and `403` workspace boundaries across `/projects`, `/simulations`, `/agent/workflows`, and `/projects/:id/memory`.
- **Startup Crash Recovery:** `server/index.ts` invokes `agenticWorkflowOrchestrator.recoverInterruptedWorkflows()` on boot to cleanly transition interrupted `RUNNING` workflows to `PARTIALLY_COMPLETED` with resumable checkpoints.
