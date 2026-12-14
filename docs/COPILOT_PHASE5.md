# Phase 5 — AI Copilot Truthfulness, Tools, and Postgres Parity

## Honesty fixes

- `create_project` no longer seeds default engineering parameters
  (previously aisi-4140 / Ø45×320 / 500 Nm / 1450 RPM / FoS 2.0). Projects
  are created as Draft with only explicitly provided, valid values;
  invalid values return `INPUT_INVALID` and create nothing. Results report
  `identifiedInputs` and `missingInputs`.
- No most-recent-project substitution anywhere: `get_project`,
  `update_project`, and the offline agent return structured
  `NO_ACTIVE_PROJECT` instead of silently using another project.
- The offline engineering agent no longer falls back to invented values
  (`|| 45`, `|| 500`, …). Missing inputs produce Waiting-for-Information
  responses naming what is missing; sizing failures surface explicitly.
- `get_project_status` reports FoS `null` / INCOMPLETE unless all inputs
  exist.

## `run_shaft_design` tool

The copilot can run the Phase 3 deterministic shaft-design engine
(`shaft-design/1.0.0`): power+speed or torque, bending/axial, von Mises or
Tresca, multi-section, standardized diameters. PASS/FAIL results persist
as `shaft_design` analysis runs on the correct project; INCOMPLETE/INVALID
save nothing and name the missing/invalid inputs. Available on the Gemini
tool surface, the agentic registry, and the MVP orchestrator (SQLite sync
and Postgres async paths). Final LLM prose is verified against tool
outputs; unverified numbers are replaced with a deterministic summary and
the outcome is persisted (`messages.prose_verification`, SQLite 032 / PG v6).

## Provider resilience

Transient provider failures (429/5xx/network/timeout) retry up to 3
attempts with bounded backoff; auth/quota/safety failures never retry.
Cross-provider fallback happens once, only for transient/unavailable
failures, and is labelled (`servedBy`, `fallbackFrom`). Tool-round limits
end with a structured `limitReached` outcome and a deterministic summary
claiming no final engineering conclusion.

## Postgres parity

PG migration v4 mirrors conversations, messages, agent state, drafts,
project memory (`agentic_project_contexts`), and the full agentic
workflow schema. Chat, agent workflows, and project memory run in
Postgres mode (the `/api/chat` and `/api/agent` 501 guards are removed).
PG-capable tools execute for real; tools without a PG path record a
structured `NOT_AVAILABLE_IN_PG_MODE` step failure — never fabricated
success. Chat tool-approval execution after approval remains SQLite-only
in PG mode (decisions persist; execution outcome is structured).

## Tests

`ai.test.ts` (honest create, benchmark `run_shaft_design` PASS saved with
exact torque 60P/2πN, INCOMPLETE unsaved), `providerResilience.test.ts`
(retry/classification/prose replacement/round limit), PG Phase 5 block in
`pgCoreWorkflow.test.ts` (copilot turn, memory, workflow, restart).
Prompt acceptance suites were rewritten where they codified fabricated
defaults; complete-input workflows pass unchanged.

## Limits

Live Gemini behaviour is untested (mock providers only, per the isolated
testing conditions). Live Neon/Blob deployment proof remains outstanding.

## Formal Phase 5 brief completion (2026-12-14)

### Requirements engine

`server/services/requirementsEngine.ts` deterministically extracts
structured shaft-design requirements from user text with per-field
provenance (user-provided, project, verified material DB, calculated,
unspecified, assumption). It detects missing essentials and
power/speed/torque conflicts, applies corrections, and invalidates
dependent results when inputs change — stale calculations are never
silently retained. State persists in `agent_conversation_state.requirements_json`
(SQLite migration 033, Postgres v7) on both storage paths.

### Additional tools

`list_project_calculations`, `list_cad_models`, `get_cad_job_status`,
`generate_cad_from_analysis`, `compare_design_revisions`, and
`get_project_history` are implemented on the MVP orchestrator (SQLite and
Postgres executors), the agentic registry, and the legacy engineering-tool
bridge, each schema-validated server-side with project scoping and
idempotency where mutating.

### Provider-unavailable fallback

When the AI provider is unavailable (`AI_NOT_CONFIGURED`, `AUTH_ERROR`,
`RATE_LIMIT`, `AI_QUOTA_EXCEEDED`, `TIMEOUT`, `NETWORK_ERROR`,
`INVALID_MODEL`), the Copilot continues deterministically: it collects
requirements, asks only for missing essentials, validates complete input
into a confirmable draft, and executes `run_shaft_design` /
`generate_cad_from_analysis` through the same tool layer. Safety blocks
still stop the turn. No engineering numbers are invented in fallback mode.

### Copilot workspace UI

The Copilot workspace shows a requirements panel with field provenance,
shaft result cards (FoS, diameters, limitations), CAD job status with
polling, an actions bar with a real compare-revisions picker, and
conversation history. Project switches reset conversational state; retries
reuse idempotency keys.

### Tests

New suites: `requirementsEngine.test.ts`, `copilotE2E.test.ts`,
`copilotSecurity.test.ts`, `copilotTools.test.ts`,
`copilotFallback.test.ts`, `copilotUiHelpers.test.ts`. Full regression at
completion: engineering 265/265, frontend 92/92, server 343/343,
CAD worker 15/15, `tsc --noEmit` clean, Vite and Vercel builds pass.
Postgres v7 is exercised by the CI pg-core job.
