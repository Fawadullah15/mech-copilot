# Quantum MechAI — Agent Security, RBAC & Governance Model

Verified across [authService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/authService.ts), [toolExecutionService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/toolExecutionService.ts), [agenticWorkflowOrchestrator.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticWorkflowOrchestrator.ts), [agentWorkflows.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/agentWorkflows.ts), [simulations.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/simulations.ts), and [projects.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/projects.ts).

---

## 1. Three-Tier Governance Model

| Tier | Policy | Covered Capabilities |
| :--- | :--- | :--- |
| **`READ_ONLY`** | Executes autonomously inside authorized workspace/project scope | `list_projects`, `get_project`, `list_project_components`, `get_component_details`, `retrieve_project_history`, `list_project_files`, `retrieve_project_reports`, `inspect_file_metadata`, `analyze_cad_geometry`, `recognize_cad_features`, `inspect_manufacturability`, `inspect_gcode_program`, resource & pricing queries, deterministic mechanics calculators (`shaft`, `bearings`, `keys`, `gears`, `fits`, `GD&T`, `fatigue`, `vibration`, `stability`). |
| **`REVERSIBLE`** | Executes or creates draft proposals within write-authorized sessions; preserves baseline revisions and supports rollback/undo | `create_project_component`, `create_component_revision` (`DRAFT`), `record_project_requirement`, `mark_dependent_artifacts_stale`, `generate_process_plan`, `configure_cnc_simulation`, `run_cnc_simulation`, `generate_complete_engineering_and_manufacturing_report`, draft workflow execution; mutating chat tools (`create_project`, `update_project`, `duplicate_project`, `archive_project`, `restore_project`) additionally require approval via `toolExecutionService` when invoked by LLM providers. |
| **`HIGH_IMPACT`** | **Mandatory Human Approval Gate** (`agentic_approvals` / `tool_approval_requests`). Workflow pauses in `WAITING_FOR_APPROVAL`. Self-approval by `copilot-agent` and approvals by `viewer` role are rejected (`403 Forbidden`). | `approve_manufacturing_handoff`, `submit_engineering_review`, `record_engineer_assessment`, permanent deletion (owner/admin REST confirmation only). |

---

## 2. Defense-in-Depth Enforcements Verified in Automated Tests

1. **Authentication & Workspace Isolation:** All `/api/chat`, `/api/projects`, `/api/simulations`, `/api/agent`, and `/api/admin` routes enforce `requireAuth` and `checkProjectPermission(actor, projectId, 'read' | 'write' | 'delete' | 'admin')`. Cross-workspace requests deterministically return HTTP `403`.
2. **No Unrestricted DB or Filesystem Access:** Tool execution resolves solely through parameterized SQLite service methods and validated Zod/path-guarded storage services (`fileStorageService`, `cadIngestionService`).
3. **Engineering Result vs Software Execution Separation:** `EngineeringResultVerifier` guarantees an API `200 OK` never implies engineering pass; incomplete CAD/NC/modal/pricing inputs explicitly surface `INPUT_INCOMPLETE` or `RESULT_WITH_WARNINGS`.
4. **Secret Redaction & Auditability:** `redactSecrets()` recursively masks `apiKey`, `token`, `password`, `secret`, `authorization`, `cookie`, and `privateKey` fields before persisting `agentic_tool_executions`, `tool_executions`, and `agentic_workflow_events`.
5. **Physical Machine Safety Boundary:** Quantum MechAI never connects to physical CNC machine controllers, PLCs, or shop-floor DNC hardware.
