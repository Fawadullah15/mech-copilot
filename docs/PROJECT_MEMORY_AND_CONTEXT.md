# Quantum MechAI — Project Memory & Controlled AI Context

Implemented across [projectMemoryService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/projectMemoryService.ts), [projectContextService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/projectContextService.ts), [conversationService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/conversationService.ts), and migrations [migration017.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration017.ts) & [migration018.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration018.ts).

---

## 1. Two-Tier Persistent Architecture

### A. Active Session Context (`conversations` & `agent_executions`)
- Tracks `projectId`, `workspace_id`, `active_component_id`, `component_revision`, `last_agent_execution_id`, and `context_summary` per conversation thread.
- Automatically binds new or resumed threads to the active component revision so follow-up commands (*"Use the same component"*, *"Continue the previous analysis"*) execute against the saved component ID.

### B. Persistent Project & Component Memory (`agentic_project_contexts`)
Stored in SQLite (`migration018`), indexed uniquely by `(project_id, COALESCE(component_id, ''))`:
- **`requirements_json`**: Operating loads, speed, target FoS, objective statements.
- **`constraints_json`**: Envelope, deflection ratio, temperature, shop boundaries.
- **`design_decisions_json`**: Recorded design selections (`[ENGINEER_APPROVED]` vs `[USER_PROVIDED]`).
- **`engineering_corrections_json`**: Logged design fixes and Workflow F impact runs.
- **`outstanding_tasks_json`**: Unresolved engineering items.
- **`stale_artifacts_json`**: Explicit records (`analysis`, `dfm`, `process_plan`, `cam`, `simulation`, `report`, `drawing`) invalidated when upstream material or geometry changes occur.

REST access is exposed on `/api/projects/:id/memory` (`GET` read-authorized, `POST` write-authorized).

---

## 2. Source Provenance & Strict Fact Separation

Every prompt built by `ProjectContextService.formatContextForPrompt()` labels facts strictly with:
- `[USER_PROVIDED]`: Direct instructions and inputs supplied by the engineer.
- `[UPLOADED_DOCUMENT]`: Uploaded STEP, IGES, STL, OBJ, DXF, or G-code metadata (sanitized before prompt insertion).
- `[DATABASE_RECORD]`: Authoritative project, component, revision, resource, and report records from SQLite.
- `[CALCULATED_RESULT]`: Outputs from persisted `analysis_runs` and verified engineering engines.
- `[ENGINEER_APPROVED]`: Human-signed decisions in `design_decisions` / `agentic_approvals` / `tool_approval_requests`.
- `[MODEL_EXPLANATION]`: Generative narrative only (never stored as verified engineering ground truth).
- `[UNVERIFIED_ASSUMPTION]`: Open assumptions, stale artifact warnings, and missing-data advisories.

---

## 3. Context Budgets & Prompt-Injection Mitigation

- **Bounded Retrieval:** Queries are sliced deterministically (`12` components, `5` design versions, `4` latest analyses, `8` files, `5` reports, `5` recent failures) rather than dumping the entire database into prompts.
- **Untrusted Metadata Sanitization:** `sanitizeUntrustedText()` strips control characters/newlines and redacts prompt-override directives (`ignore previous instructions`, `system prompt`, `override permissions`, `assistant:`) from uploaded filenames and free-text metadata before constructing LLM prompts.
