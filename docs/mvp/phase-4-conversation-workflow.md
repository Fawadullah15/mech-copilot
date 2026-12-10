# Phase 4: Conversation Workflow & State Machine

**Implementation:** `server/services/agent/agentOrchestrator.ts`, `server/db/migration026.ts`, `server/routes/chat.ts`, `src/components/MvpShaftCopilotView.tsx`

---

## 1. Workflow State Machine
Persisted per conversation in `agent_conversation_state.workflow_state`:
- `IDLE` → `COLLECTING_INPUTS` → `NEEDS_CLARIFICATION` (missing inputs) / `UNSUPPORTED` (e.g. fatigue, hollow shaft)
- `AWAITING_USER_CONFIRMATION` (when `validate_shaft_requirements` returns `VALID`)
- `CONFIRMED` (only via authenticated `POST /api/chat/shaft-drafts/:draftId/confirm` with matching SHA-256 `fingerprint`)
- `ANALYSIS_COMPLETED` (after `size_solid_shaft` or `verify_solid_shaft`)
- `RESULT_SAVED` (after idempotent `save_calculation_result`)
- `COMPLETED` (after `generate_engineering_report`)
- `ERROR` (provider or execution failure; `last_error` recorded, prior `provider_history_json` preserved for safe retry)

---

## 2. Database Tables Added (`migration026_mvp_agent_drafts`)
- `shaft_requirement_drafts`: Stores validated inputs, normalized inputs, material provenance, missing/invalid/unsupported diagnostics, SHA-256 `fingerprint`, `confirmed_at`, `confirmed_by`, and `expires_at`.
- `shaft_calculation_drafts`: Stores `solver_name`, `solver_version`, `result_json`, and `committed_analysis_id` (enforcing idempotent persistence).
- `agent_conversation_state`: Stores `workflow_state`, active draft IDs, and `provider_history_json` separately from visible `messages`.

---

## 3. Frontend Integration
- `src/components/CopilotPanel.tsx` adds a **Shaft MVP** tab rendering `src/components/MvpShaftCopilotView.tsx`.
- Displays project context, workflow state, executed tool badges, Requirement Review Card with **Confirm Requirements and Run Analysis**, calculation results, and working PDF/JSON download buttons.
