# Quantum MechAI — MVP Roadmap

Companion to `docs/MVP_AUDIT.md` (evidence) and
`docs/MVP_ACCEPTANCE_CRITERIA.md` (gates). Effort estimates are
engineering days for one developer, including tests.

## Phase 1 — Audit, integrity fixes, Postgres core slice ✅ (this branch)

Delivered: calculation-integrity fixes with regression tests, tool
default removal, copilot prose verification, honest PDF reports with
embedded drawings, STL export with OCP test guards, Postgres
core-workflow persistence + Blob artifacts + fail-fast guards, auth
hardening, CI `build:vercel` + `pg-core` job, and these documents.

## Phase 2 — Architecture, database, project management (3–5 days)

Objective: the deployed product survives cold starts end to end.

- Run `pg-core` CI green; deploy Vercel + Neon + Blob; execute the
  core workflow across a cold start and record evidence.
- Postgres write paths for copilot chat conversations/messages
  (remove the chat 501 guard).
- Structured engineering requirements as a first-class project field
  (persisted via project memory; never fabricated when absent).
- UI: project-required empty states on Engineering/CAD/Reports
  routes; label unsaved drafts; stop auto-provisioning a default
  shaft case in the workspace.
- Shared Zod `validate` middleware → `400 VALIDATION_ERROR` on the
  routers that lack it.

Acceptance: cold-start workflow proof on the live deployment;
chat works in Postgres mode; no route writes to SQLite in PG mode.

## Phase 3 — Calculation engine depth (5–8 days)

- Segment-list shaft calculations (hollow, stepped, multi-section)
  feeding both stress checks and CAD sections from one model.
- Named `evaluateShaftFatigue` wrapper (rotating bending + steady
  torsion von Mises a/m conversion) with hand-calculation tests.
- Span-aware deflection criteria (absolute caps only with gear-mesh
  flag); unit-typed inputs (`ValueWithUnit`) at tool boundaries with
  sanity warnings outside physical ranges.
- Per-value provenance in core results; align report/tool criterion
  labelling (Tresca vs von Mises) everywhere.

Acceptance: stepped-shaft worked example matches hand calculation;
every result carries units, equation, assumptions, validation status.

## Phase 4 — Parametric CAD workspace (5–8 days) — DONE (roadmap scope + CAD workspace brief)

- DXF export from the existing drawing model with parser round-trip
  test; viewport two-pick measurement tool; section-dimension
  editing bound to `sections[]`.
- Unify 3D preview and 2D drawing geometry through
  `computeShaftGeometryModel`; ISO 286 deviations from lookup data,
  not constants.
- Worker hardening: shared-secret auth, body-size cap, inch-STEP
  unit fix, truncation flags surfaced to the UI, healthcheck.

Acceptance: DXF opens in a reference viewer and round-trips;
measurement matches model dimensions; inch STEP imports at correct
scale.

## Phase 5 — Gemini copilot (4–6 days)

- Remove default-parameter seeding from copilot `create_project`
  (create with only user-supplied values; report the rest missing).
- Postgres-backed conversations, project memory, and agentic
  workflows (remove remaining 501 guards for chat/agent/memory).
- Live-provider acceptance run with a test key: tool-round limits,
  timeout/retry behaviour, prose-verifier outcomes logged.

Acceptance: vague prompt creates an honest incomplete project;
live Gemini run produces only tool-verified numbers.

## Phase 6 — Materials and engineering data (3–5 days)

- Pin edition/table for every catalog value or downgrade status to
  draft; per-item manufacturer/edition for bearing catalog values.
- Fatigue S-N provenance relabelled (derived vs measured); Marin
  assumptions surfaced in results.
- ISO 6336 scope statement + worked-example tests in the registry.

Acceptance: every displayed material value traces to a named source
edition; no self-asserted "verified" without evidence.

## Phase 7 — PDF reports (2–4 days)

- Single report definition: HTML print view renders from the same
  persisted report JSON as the PDF (or is removed).
- Drawing page uses the real drawing layout (not schematic) once
  Phase 4 geometry unification lands.
- Report acceptance: hash chain verified end to end in CI.

## Phase 8 — UI/UX and workflow integration (4–6 days)

- Scope the navigation to the shaft workflow for the pilot (hide or
  clearly separate production/sales/inventory surfaces).
- Project-required states, loading/empty/error polish on the core
  path; consistent preliminary/verified labelling in every panel.

## Phase 9 — Testing, security, deployment, release (3–5 days)

- Playwright headless smoke in CI: login → project → analysis →
  CAD → PDF download asserting `%PDF` and checksum.
- Coverage reporting; dependency audit gate; backup/restore drill
  for Neon + Blob.
- Release checklist: env validation, migration runbook, rollback.

Acceptance: full CI green including browser smoke and `pg-core`;
release candidate deployed and cold-start verified.

## Sequencing notes

Phases 2 and 9 gate any "deployed industrial MVP" claim. Phases 3–4
deepen the engineering core and can proceed in parallel with Phase 5.
Nothing in Phases 3–8 should reintroduce invented inputs, unverified
numbers, or certification language — the Phase 1 regression suites
guard those invariants.
