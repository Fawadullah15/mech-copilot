# Quantum MechAI — Technical Architecture

Companion to `docs/MVP_AUDIT.md`. This document describes the system
as implemented on `mvp/industrial-pilot` after Phase 1, and the
target shape for the deployed industrial MVP.

## 1. System overview

```
Browser (React 18 + Vite, Three.js viewport)
  │  HTTPS, httpOnly session cookie
  ▼
Express 5 API (server/app.ts)
  ├─ Auth (scrypt, hashed sessions, RBAC, project permissions)
  ├─ Projects / components / versions / history
  ├─ Deterministic calculation engine (src/engineering)
  ├─ Copilot (Gemini/OpenAI providers → guarded tools → prose verifier)
  ├─ CAD generation service ──► Python OpenCASCADE worker
  ├─ Report service ──► hand-rolled PDF 1.4 generator
  └─ Persistence
       ├─ Local mode: SQLite (29 migrations) + local artifact disk
       └─ Postgres mode: Neon Postgres + Vercel Blob artifacts
```

## 2. Persistence modes

The API runs in exactly one persistence mode, chosen by environment:

- **SQLite mode** (local development, tests): `initDatabase()` runs
  29 versioned transactional migrations; artifacts live under the
  data root with SHA-256 verification on read.
- **Postgres mode** (`POSTGRES_URL` / `DATABASE_URL` set): SQLite is
  never initialised. Schema is managed by `pg_schema_migrations`
  (v1 initial schema, v2 core-workflow parity: analysis
  component/method columns, `engineering_parameters`, CAD validation
  + STL columns, `component_revisions`). Artifact bytes go to
  Vercel Blob via `pgArtifactStorage` (`BLOB_READ_WRITE_TOKEN`);
  metadata lives in the PG `files` table. Without Blob, artifact
  writes fail with `STORAGE_NOT_CONFIGURED` — there is no ephemeral
  fallback in production. In CI tests (`TEST_POSTGRES_URL` set),
  bytes use an isolated test-disk backend so the workflow is
  provable without a Blob account.

Core workflow coverage in Postgres mode: auth, projects (create with
initial version + shaft component, idempotency keys, optimistic
locking 409, duplicate/archive/soft-delete/permanent delete),
components and revisions, design versions, analyses, CAD models,
reports, files, history, materials, audit logs.

Explicitly not yet in Postgres mode (return
`501 NOT_AVAILABLE_IN_PG_MODE` rather than split-braining): copilot
chat, agentic workflows, project memory, CAD/CAM ingestion,
products/BOMs, process plans, simulations, pilot, benchmark, admin
backups, production, supply chain. These remain available in local
SQLite mode and are scheduled in `docs/MVP_ROADMAP.md`.

Shared computation, separate persistence: the deterministic engine is
backend-agnostic. `analysisService.computeAnalysisRun` computes once
and both persistence paths store the same immutable payload;
`cadGenerationService.prepareGeometrySpec` /
`buildValidatedCadArtifacts` and
`reportService.compileProjectReportFromSnapshot` are shared the same
way. Results are therefore identical across backends.

## 3. Calculation engine (`src/engineering`)

Pure TypeScript, no I/O. Modules: torsion, bending, combined stress,
safety factor, deflection, shaft sizing, fatigue (Marin/Goodman),
bearings (ISO 281), gear geometry + ISO 6336 rating, tolerances
(ISO 286 data), GD&T, drawing geometry/dimensions/verification,
materials constraints. Invariants enforced by tests:

- Missing or invalid engineering inputs refuse with
  `INPUT_INCOMPLETE` / `INPUT_INVALID`; no default material, load,
  modulus, or safety factor is ever substituted.
- Factor of safety is `number | null`; null means undefined (no
  load), rendered as "undefined (no load)".
- Angle of twist uses the material record's shear modulus with its
  source labelled; omitted when G is not recorded.
- Composite results carry `validationStatus: 'PRELIMINARY'`.

`server/services/analysisService.ts` orchestrates persisted runs:
`shaft_static_design` (solver `solid-circular-shaft-static`),
`gear_rating` (ISO 6336), and the legacy `shaft_structural` path.
Runs persist inputs/material/results snapshots, metric rows, and
parameter rows immutably; staleness is computed from solver version,
material changes, and project input changes.

## 4. CAD pipeline

`server/workers/cad_geometry_worker.py` (OpenCASCADE via
`cadquery-ocp`): B-rep analysis of uploaded STEP/IGES/STL and
parametric shaft generation — fused section cylinders, fillets,
chamfers, keyway cuts — writing STEP (`STEPControl_Writer`) and
binary STL (`StlAPI_Writer`) with round-trip verification (volume
within 2%, bounding box within 0.15 mm). Worker stdout is hardened
so OCCT chatter cannot corrupt the JSON protocol; the TypeScript
bridge parses the first balanced JSON object.

`cadGenerationService` validates the geometry specification
(sections with provenance `USER_PROVIDED` / `IMPORTED` /
`CONFIRMED_ASSUMPTION` / `ENGINEERING_SELECTED`), requires a
non-failed analysis run, stores STEP/STL/mesh artifacts with
checksums, and records revision codes (`CAD-REV-n`). The frontend
renders the returned tessellation in the Three.js viewport and
offers STEP/STL downloads. Known gaps: DXF/GLTF export, viewport
measurement, worker auth/size hardening (roadmap Phase 4).

## 5. AI copilot

Providers: Gemini (`@google/genai`, timeout + retry, ≤8 tool
rounds), OpenAI fallback, and a deterministic offline engine used
when no provider is configured. All providers execute tools through
`executeGuardedTool` (role + project checks, approval gate, audit
log with secret redaction).

Truthfulness layers:

1. Tool schemas carry no engineering defaults; missing inputs return
   structured `INPUT_INCOMPLETE`.
2. Engineering tools call the deterministic engine; the LLM never
   computes results itself.
3. `copilotProseVerifier` checks every number in the final prose
   against tool outputs, tool inputs, user message, and project
   parameters. Unverifiable numbers replace the prose with a
   deterministic summary flagged `RESULT_UNVERIFIED`, and a
   requirements summary (identified / missing / assumptions) is
   attached deterministically.
4. Agentic workflows treat `INPUT_INCOMPLETE` steps as recorded
   terminal outcomes; downstream inputs are derived deterministically
   from upstream results with source labels (e.g. fatigue σa =
   bending stress, σm′ = √3·τ; kf is never assumed).

## 6. Reports

`reportService` compiles strictly from a persisted analysis snapshot
(explicit `analysisRunId` required) — never recomputes, never falls
back to another project. `pdfService` renders a real PDF 1.4:
conditional approval language (preliminary static verification vs
NOT APPROVED FOR MANUFACTURE; no certification claims), substituted
calculation values, embedded schematic drawing (shaft elevation +
section A–A; pitch circles for gear reports), gear-correct labels
for ISO 6336 reports, a pre-render data SHA-256 printed in the
document, and a stored checksum equal to the final file's SHA-256.
Downloads are permission-checked and checksum-verified.

## 7. Security

- Passwords: scrypt. Sessions: hashed tokens, httpOnly
  `mech_session` cookie (Secure in production); tokens are not
  returned in JSON or stored in web storage. Bearer tokens remain
  accepted for API clients and tests.
- Authorization: `requireAuth` + per-project permission checks
  (owner/workspace/RBAC) in both persistence modes.
- CORS: credentialed allowlist (`FRONTEND_URL`, deployment URL,
  `CORS_ALLOWED_ORIGINS`); localhost only outside production.
- Startup: production fails fast on database init failure; Vercel
  production without a Postgres URL refuses to start. `/api/health`
  performs a real DB check.
- Secrets: environment only; audit metadata redacts secret-shaped
  values; `.env.example` documents names, never values.

## 8. Deployment

Vercel three-service layout (`vercel.json`): Vite frontend, API
function (`api/index.js` → generated `_bundle.mjs`, built by
`npm run build:vercel` and verified in CI), Python workers
container. Required production environment: `POSTGRES_URL`
(Neon), `BLOB_READ_WRITE_TOKEN`, `GEMINI_API_KEY` (or OpenAI),
`FRONTEND_URL`. CI (`.github/workflows/mvp-ci.yml`): full test
suite with OCP, production + Vercel bundle builds, and a
`pg-core` job (postgres:16 service) proving the Postgres workflow
including a restart leg.

## 9. Testing

Node test runner suites: engineering (229), frontend (50), server
(270+), Python worker unittests (9), OCP fixture generation.
Isolation: in-memory/test databases, temp data roots, mocked LLM
providers, no production keys. OCP-dependent suites probe the
worker and skip cleanly when OpenCASCADE is unavailable.
`pgCoreWorkflow.test.ts` is gated on `TEST_POSTGRES_URL` and runs
in CI. Browser (Playwright) CI smoke is roadmap Phase 9.
