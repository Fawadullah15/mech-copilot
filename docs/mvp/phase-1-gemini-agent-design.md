# Phase 1: Gemini Agentic Copilot Design

**Baseline Reference:** `server/services/llm.ts`, `server/services/providers/geminiProvider.ts`, `server/services/toolExecutionService.ts`, `server/tools/engineeringTools.ts`

---

## 1. Agent Architecture & Component Responsibilities

```mermaid
sequenceDiagram
  actor Engineer
  participant UI as Frontend Copilot
  participant Orch as Agent Orchestrator (llm.ts)
  participant Gemini as Gemini API (@google/genai)
  participant Gate as Tool Registry & Gate
  participant Eng as Deterministic Shaft Engine
  participant DB as SQLite Persistence

  Engineer->>UI: "Design a shaft for 500 Nm at 1450 RPM"
  UI->>Orch: POST /api/chat
  Orch->>DB: Load project & engineering_inputs
  Orch->>Gemini: Messages + bounded context + MVP tool schemas
  Gemini-->>Orch: Tool call: validate_shaft_requirements
  Orch->>Gate: Validate args + RBAC + execute
  Gate-->>Orch: NEEDS_INPUT (missing bendingMoment, materialId, requiredSafetyFactor)
  Orch->>Gemini: Tool result (missing parameters)
  Gemini-->>Engineer: Asks engineer for missing values (no fabrication)
  Engineer->>UI: Supplies M = 300 Nm, AISI 4140, n_req = 2.0
  UI->>Orch: POST /api/chat
  Orch->>Gemini: Updated context
  Gemini-->>Orch: Tool calls: get_material_properties -> size_solid_shaft -> save_calculation_result
  Orch->>Gate: Execute guarded deterministic tools
  Gate->>Eng: Run solid-circular-shaft-static v3.0.0-mvp
  Eng-->>Gate: EngineeringResultContract (PASSED/FAILED)
  Gate->>DB: Persist analysis_runs + tool_executions
  Orch->>Gemini: Verified numerical results
  Gemini-->>Engineer: Traceable explanation + report offer
```

### Component Responsibilities
1. **Conversation Manager (`conversationService.ts`):** Persists threads/messages scoped to `projectId` and `userId`.
2. **Requirement Collector (Gemini + `projectContextService.ts`):** Extracts structured parameters from natural language and identifies missing fields.
3. **Requirement Validator (`inputPolicy.ts` + Zod):** Authoritative server-side check; rejects incomplete/invalid inputs before calculation.
4. **Tool Registry (`engineeringTools.ts` + `toolExecutionService.ts`):** Exposes only the approved MVP tools to Gemini; enforces RBAC and approval gates.
5. **Agent Orchestrator (`llm.ts` + `geminiProvider.ts`):** Manages provider interface, multi-turn tool loop (max 8 turns), 15s timeout, retries, and offline fallback.
6. **Engineering Engine (`src/engineering/`):** Performs all math deterministically.
7. **Result Interpreter (Gemini):** Explains returned `EngineeringResultContract` values, equations, and limitations without altering numbers.
8. **Project Manager & Report Generator (`analysisService.ts`, `reportService.ts`):** Saves snapshots and builds PDF/JSON reports.

**Strict Prohibitions on Gemini:** Never compute engineering values, never invent material properties or missing inputs, never mutate confirmed inputs without authorization, never execute arbitrary code/SQL/filesystem paths, never claim safety without a `PASSED` tool result.

---

## 2. MVP Agent Tool Contracts

All 8 tools are registered in `engineeringTools.ts` and guarded by `toolExecutionService.ts`:

| Tool Name | Permission | Input Schema (Summary) | Output / Error Codes | Idempotency |
| :--- | :--- | :--- | :--- | :--- |
| `get_project_context` | `READ_ONLY` | `{ projectId: string }` | Project metadata, `engineering_inputs`, latest `analysis_runs` / `PROJECT_NOT_FOUND` | Idempotent |
| `get_material_properties` | `READ_ONLY` | `{ materialId?: string, query?: string }` | `materials_catalog` record(s) with `sourceDocument` & `dataQualityStatus` / `MATERIAL_NOT_FOUND` | Idempotent |
| `validate_shaft_requirements` | `READ_ONLY` | `{ mode: 'size'\|'verify', torque, bendingMoment, diameter?, rotationalSpeedRpm?, power?, materialId, requiredSafetyFactor, loadingCondition }` | `{ valid, status: 'OK'\|'NEEDS_INPUT'\|'UNSUPPORTED'\|'ERROR', missingParameters, invalidParameters }` | Idempotent |
| `calculate_power_from_torque_and_speed` | `READ_ONLY` | `{ torque: ValueWithUnit, rotationalSpeedRpm: number }` | `{ powerW, powerKW, angularVelocityRadS, formula }` / `INVALID_INPUT` | Idempotent |
| `size_solid_shaft` | `READ_ONLY` | Validated sizing inputs (all mandatory fields present) | `EngineeringResultContract` with `theoreticalMinDiameterMm` / `INPUT_INCOMPLETE`, `UNSUPPORTED_MODEL` | Idempotent |
| `verify_solid_shaft` | `READ_ONLY` | Validated sizing inputs + `diameter: ValueWithUnit` | `EngineeringResultContract` with `PASSED`\|`FAILED`, `actualSafetyFactor`, `verifiedDiameterMm` | Idempotent |
| `save_calculation_result` | `REVERSIBLE` | `{ projectId, calculationId, analysisRunPayload }` | Persisted `AnalysisRunRecord` / `PROJECT_NOT_FOUND`, `FORBIDDEN`, `DB_ERROR` | Idempotent by `calculationId` |
| `generate_engineering_report` | `REVERSIBLE` | `{ projectId, analysisRunId, reportType? }` | `SavedReportRecord` + `downloadUrl` / `ANALYSIS_NOT_FOUND`, `REPORT_INPUT_INVALID` | Creates versioned report |

*Rule:* `size_solid_shaft` and `verify_solid_shaft` reject any call with missing/invalid required parameters (`INPUT_INCOMPLETE`), preventing Gemini from forcing partial calculations.

---

## 3. Agent Workflow State Machine & Recovery Paths

```mermaid
stateDiagram-v2
  [*] --> PROJECT_CREATED
  PROJECT_CREATED --> REQUIREMENT_COLLECTION
  REQUIREMENT_COLLECTION --> MISSING_INFORMATION_CHECK
  MISSING_INFORMATION_CHECK --> REQUIREMENT_COLLECTION : Missing inputs (ask user)
  MISSING_INFORMATION_CHECK --> REQUIREMENT_VALIDATION : All inputs present
  REQUIREMENT_VALIDATION --> REQUIREMENT_COLLECTION : Invalid / inconsistent
  REQUIREMENT_VALIDATION --> UNSUPPORTED_ABORT : Unsupported physics (e.g. fatigue)
  REQUIREMENT_VALIDATION --> USER_CONFIRMATION : Validated
  USER_CONFIRMATION --> ENGINEERING_TOOL_EXECUTION : Confirmed
  ENGINEERING_TOOL_EXECUTION --> RESULT_VALIDATION
  RESULT_VALIDATION --> RESULT_EXPLANATION
  RESULT_EXPLANATION --> SAVE_TO_PROJECT
  SAVE_TO_PROJECT --> REPORT_GENERATION
  REPORT_GENERATION --> COMPLETED
  UNSUPPORTED_ABORT --> [*]
  COMPLETED --> [*]
```

### Failure & Recovery Paths
- **Missing Information:** Transition to `Waiting for Information`; return structured `missingParameters` list and ask concise questions.
- **Unsupported Request (e.g., fatigue, keyway, hollow shaft):** Explain exact model boundary; never approximate with static equations.
- **Material Lookup Failure:** Ask user to pick a catalog material or supply verified `yieldStrengthMPa` + source.
- **Gemini API Failure (401/403/429/503/Timeout):** Log sanitized error, fall back to `offlineProvider` deterministic parser or return explicit retryable error—never fabricate an AI response.
- **Tool / DB / Report Failure:** Return `Failed` state with error code; transaction rolls back cleanly; conversation can resume from persisted `engineering_inputs` and `messages`.
