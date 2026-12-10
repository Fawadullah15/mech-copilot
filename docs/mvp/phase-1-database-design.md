# Phase 1: MVP Database & Persistence Design

**Database Engine:** `node:sqlite` (`DatabaseSync`) — `server/db/client.ts`  
**Existing Schema:** `server/db/migrations.ts` (25 migrations; `:memory:` in tests, external WAL SQLite in runtime)

---

## 1. MVP Entity Relationship Diagram

```mermaid
erDiagram
  users ||--o{ projects : owns
  projects ||--o{ engineering_inputs : has
  projects ||--o{ analysis_runs : records
  projects ||--o{ conversations : contains
  projects ||--o{ reports : generates
  projects ||--o{ files : stores

  materials_catalog ||--o{ analysis_runs : "snapshotted into"
  analysis_runs ||--o{ analysis_results : details
  analysis_runs ||--o{ engineering_parameters : captures
  analysis_runs ||--o{ reports : backs

  conversations ||--o{ messages : contains
  conversations ||--o{ agent_executions : triggers
  agent_executions ||--o{ tool_executions : logs
  tool_executions ||--o| tool_approval_requests : gates
  files ||--o{ reports : "stores PDF/JSON"
```

---

## 2. Entity Mapping to Existing Schema (`server/db/migrations.ts`)

The existing SQLite schema already provides all 12 logical entities needed for the MVP—**no new table proliferation is required**:

| Logical Entity | Existing Table | Key Columns & Constraints | MVP Role |
| :--- | :--- | :--- | :--- |
| **Users** | `users`, `user_sessions` | `id` PK, `email` UNIQUE, `role` (`owner`/`administrator`/`engineer`/`viewer`) | Auth, RBAC, project ownership |
| **Projects** | `projects` | `id` PK, `name`, `description`, `type`, `parameters` (JSON), `deleted_at` | Top-level engineering container |
| **Engineering Requirements** | `engineering_inputs` | `id` PK, `project_id` FK, `input_type`, `parameter_name`, `parameter_value`, `unit`, `source`, `UNIQUE(project_id, input_type, parameter_name)` | **Authoritative** structured requirements (never conversation text) |
| **Materials & Sources** | `materials_catalog` | `id` PK, `name`, `category`, `designation`, `specification`, `yield_strength`, `tensile_strength`, `elastic_modulus`, `density`, `properties_json` | Single source of truth for material properties + source metadata |
| **Calculation Runs** | `analysis_runs` | `id` PK, `project_id` FK, `analysis_type`, `calculation_engine_version`, `material_snapshot`, `inputs_snapshot`, `results_snapshot`, `status`, `is_outdated` | Immutable, reproducible calculation record |
| **Calculation Results** | `analysis_results` | `id` PK, `analysis_run_id` FK, `result_type`, `result_value`, `numeric_value`, `unit`, `verification_status`, `result_details` | Individual stress/FoS/diameter metrics |
| **Calculation Inputs** | `engineering_parameters` | `id` PK, `analysis_run_id` FK, `parameter_name`, `parameter_value`, `unit`, `parameter_category` | Normalized & original inputs per run |
| **Conversations** | `conversations`, `messages` | `id` PK, `projectId` FK, `role`, `content`, `operation_state`, `tool_execution_logs`, `requirements` | Chat history & workflow state |
| **Tool Executions** | `agent_executions`, `tool_executions`, `tool_approval_requests` | `id` PK, `agent_execution_id` FK, `tool_name`, `input_summary`, `output_summary`, `execution_status` | Full audit trail of Gemini tool calls |
| **Reports** | `reports` | `id` PK, `project_id` FK, `analysis_run_id` FK, `report_type`, `file_id` FK, `json_file_id` FK, `inputs_snapshot`, `material_snapshot`, `results_snapshot`, `calculation_engine_version`, `checksum` | Reproducible PDF + JSON report metadata |
| **Files** | `files`, `file_versions` | `id` PK, `project_id` FK, `storage_path`, `checksum`, `mime_type` | Stores generated PDF & JSON report artifacts |

---

## 3. Reproducibility & Integrity Rules

1. **Snapshot Immutability:** `analysis_runs` and `reports` MUST store full `material_snapshot` (including `yieldStrengthMPa`, `sourceOrganization`, `sourceDocument`, `propertyBasis`), `inputs_snapshot`, `results_snapshot`, and `calculation_engine_version` at execution time. Modifying or deleting a material in `materials_catalog` later must never alter historical calculation results.
2. **Authoritative Input Separation:** Conversational extraction by Gemini writes to `engineering_inputs` (only after validation/confirmation), never treating raw `messages.content` as the calculation source of truth.
3. **Staleness Tracking:** When `engineering_inputs` or `projects.parameters` are updated, mark prior `analysis_runs.is_outdated = 1` within the same `runInTransaction` `SAVEPOINT`.
4. **Transactions:** All multi-table writes (e.g., saving `analysis_runs` + `analysis_results` + `engineering_parameters`, or generating `files` + `reports`) execute inside `runInTransaction()` (`server/db/client.ts`).
5. **Migration Strategy:** Keep existing migrations `001`–`025` intact; any MVP schema refinement (e.g., expanding `analysis_runs.status` CHECK if needed for `PASSED`/`FAILED`/`NEEDS_INPUT`/`UNSUPPORTED`/`UNVERIFIED`/`ERROR` or mapping them cleanly) must be an additive forward migration (`migration026`) tested by `server/__tests__/migrations.test.ts`.
