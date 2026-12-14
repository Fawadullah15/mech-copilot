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
