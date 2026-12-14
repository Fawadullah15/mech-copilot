# Quantum MechAI — MVP Audit (Phase 1)

**Repository:** `Fawadullah15/mech-copilot`
**Branch audited:** `mvp/industrial-pilot` at `06df0cf477a00d73a9b5a428f78e95425f917acf`
**Audit date:** 2026-12-14
**Status of this document:** Current. It supersedes status claims in
`docs/MVP_FINAL_COMPLETION_REPORT.md`, `docs/QUANTUM_MECHAI_PRODUCT_STATUS.md`,
and `docs/MVP_AUDIT_REPORT.md` (see banners in those files).

This audit was produced by direct inspection of the branch head and by
executing the test suites in an isolated workspace (no production keys,
no production database, test data only). Every claim below is tied to
executed evidence or is explicitly marked unverified.

---

## 1. What the product is

Quantum MechAI (Mechanical Engineering Design Copilot) is a project-based
mechanical design workstation: deterministic shaft/gear calculations, a
parametric OpenCASCADE CAD pipeline, an AI copilot constrained to
deterministic tools, a materials catalog, and PDF engineering reports.
Stack: React 18 + Vite frontend, Express 5 API, SQLite (local) or Neon
Postgres + Vercel Blob (deployed), Python OpenCASCADE worker
(`cadquery-ocp 8.0.1.1.0`), Gemini/OpenAI providers with a deterministic
offline fallback.

## 2. Completion estimate

Method: seven weighted areas scored 0–100 from executed evidence
(A = proven working, F = absent/broken), scored before and after the
Phase 1 fixes in this branch.

| Area | Weight | At head `06df0cf` | After Phase 1 fixes |
|---|---:|---:|---:|
| Projects & persistence | 15% | 70 | 85 |
| Calculation engine | 20% | 75 | 88 |
| Parametric CAD | 20% | 65 | 82 |
| AI copilot | 15% | 55 | 78 |
| Materials & data | 10% | 60 | 65 |
| Reports | 10% | 55 | 85 |
| UI / testing / deployment | 10% | 55 | 75 |
| **Weighted total** | 100% | **≈64%** | **≈81%** |

The post-fix score assumes the Postgres core slice behaves in CI as
designed; live Postgres integration is gated by the new CI job
(`pg-core`, postgres:16) and was not executable in the audit sandbox
(no local Postgres). That single unverified item is the largest
remaining risk to the deployed MVP.

## 3. Fully working (proven by execution)

- **Deterministic calculation core.** Torsion, bending, von Mises/Tresca,
  factor of safety, deflection, Marin/Goodman fatigue, ISO 281 bearing
  life, gear mesh forces, and ISO 6336 gear rating. Core formulas were
  independently recalculated against the reference case
  (Ø45 × 320 mm, 500 N·m, 1450 RPM: P = 75.92 kW, τ = 27.94 MPa,
  J = 402,578 mm⁴, φ = 0.288° at G = 79 GPa). Engineering suite:
  229/229 passing after fixes.
- **Shaft-static solver path** with `INPUT_INCOMPLETE` / `UNSUPPORTED`
  honesty, material provenance gating, and preliminary labelling.
- **Real B-rep CAD.** OpenCASCADE shaft generation (fused sections,
  fillets/chamfers, keyway cuts), STEP export, tessellation for the
  viewer, and — added in Phase 1 — binary STL export verified by
  round-trip volume/bounding-box checks. Python worker tests 9/9;
  CAD pipeline suites pass with OCP present and skip cleanly without it.
- **Project management on SQLite.** CRUD, duplicate/archive,
  soft-delete/restore, optimistic locking (409), components and
  revisions, design versions, immutable analysis history, audit logs.
  29 versioned migrations.
- **Auth core.** scrypt passwords, hashed sessions, RBAC, first-run
  setup gate, enforced login gate (`AuthGate`), project permission
  checks in both SQLite and Postgres modes.
- **PDF reports.** A real hand-rolled PDF 1.4 generator (not HTML
  renamed), compiled strictly from persisted analysis snapshots, with
  SHA-256-verified downloads.
- **Copilot tool discipline.** Guarded tool executor with role/project
  checks, approval gate, audit logging with secret redaction, and
  honest degradation to the deterministic offline engine.

## 4. Defects found at head and fixed in Phase 1

### Calculation integrity
1. Bending compared stress against raw yield strength instead of
   Sy/n — a false-pass path. Fixed; regression-tested.
2. Minimum-diameter sizing ignored the torsion-only requirement and
   silently substituted Sy = 250 MPa / n = 2.0 when inputs were
   missing. Fixed: required diameter is the max of combined, torsion,
   and deflection criteria; missing inputs now refuse with
   `INPUT_INCOMPLETE`.
3. Torsion allowable silently defaulted to 50 MPa. Removed.
4. Safety-factor code substituted Sy = 655 MPa and returned a 999
   sentinel at zero load. FoS is now `null` ("undefined (no load)")
   with a warning status.
5. Negative torque/RPM were absolutised in power calculations. Now
   rejected.
6. Angle of twist was never computed. Now φ = TL/(GJ) with the shear
   modulus taken from the material record and its source labelled;
   omitted honestly when G is not recorded.

### Copilot and tool layer
7. Engineering tools carried Zod `.default()` values for torque, RPM,
   material, elastic modulus, and safety factor — the AI could
   "calculate" with invented inputs. All engineering defaults removed;
   handlers return structured `INPUT_INCOMPLETE` naming the missing
   fields. Workflow steps now treat honest `INPUT_INCOMPLETE` as a
   recorded terminal outcome instead of a failure.
8. Final LLM prose was never checked against tool outputs. A
   deterministic prose verifier now extracts claimed numbers, matches
   them to tool outputs/inputs/user values, and replaces unverifiable
   prose with a deterministic summary flagged `RESULT_UNVERIFIED`.

### Reports
9. PDFs printed "CERTIFIED" claims unconditionally. Status language
   is now conditional: passed reports read "STATIC VERIFICATION:
   PASSED (PRELIMINARY)" with responsible-engineer sign-off wording;
   everything else reads "NOT APPROVED FOR MANUFACTURE".
10. The printed SHA-256 could never match the delivered file
    (self-reference). PDFs now print a "Report Data SHA-256
    (pre-render)" over canonical report data, and the stored checksum
    is the SHA-256 of the final file.
11. The drawing page was text-only and calculations had no
    substituted steps. The PDF now embeds a schematic shaft elevation
    + section A–A (pitch circles for gear reports) and a
    substituted-values block. Gear reports use gear-correct labels.

### CAD
12. STL export did not exist. Implemented in the OCP worker with
    round-trip verification, persisted with checksum (SQLite
    migration 29), served at `/cad-models/:id/stl`, with UI download.
13. CAD test suites crashed with `spawnSync python ENOENT` on
    non-Windows machines. They now resolve the worker Python, probe
    OCP, and skip cleanly when unavailable.
14. OCCT STEP statistics could corrupt the worker's JSON stdout.
    Fixed by flushing C streams under redirection, exiting before
    static destructors run, and parsing the first balanced JSON
    object on the TypeScript side.

### Persistence and deployment (the critical gap)
15. **Split-brain persistence:** in Postgres mode only auth and some
    project routes used Postgres; analyses, CAD, reports, and files
    still wrote to SQLite + local disk, which on Vercel is ephemeral
    `/tmp` — the deployed workflow lost data across cold starts.
    Phase 1 implements the Postgres core slice: analyses, CAD models
    (incl. STL fields), reports, versions, components/revisions,
    files, and history read/write Postgres; artifact bytes go to
    Vercel Blob (test-disk in CI); non-core routers return explicit
    `501 NOT_AVAILABLE_IN_PG_MODE` instead of silently split-braining.
16. Postgres schema was unversioned and divergent. Added
    `pg_schema_migrations` with v2 core-workflow parity columns.
17. `createProjectPg` created no version or component and had no
    idempotency or optimistic-lock check. All three added.
18. Startup hid database failure and `/api/health` always said ok.
    Health now runs a real DB check (503 on failure, reports backend
    + schema version + storage backend); production fails fast;
    Vercel production without a Postgres URL refuses to start.

### Security and hygiene
19. Session cookie lacked `Secure` in production; the raw token was
    returned in JSON and stored in `sessionStorage`. Sessions are
    now cookie-only (httpOnly, Secure in production); the token is
    not returned in JSON.
20. Credentialed CORS accepted any `*.vercel.app` origin. Now an
    allowlist: `FRONTEND_URL`, the deployment URL, and
    `CORS_ALLOWED_ORIGINS` (localhost only outside production).
21. A 7 MB generated bundle (`api/index.mjs`) and a compiled `.pyc`
    were committed. Removed and gitignored.
22. `.env.example` omitted the Postgres/Blob/worker variables. Completed.

## 5. Partially working / known limitations

- **Postgres mode scope.** Core workflow (projects, analyses, CAD,
  reports, files, versions, components, history, materials, audit)
  is Postgres-backed. Copilot chat, agentic workflows, project
  memory, CAD/CAM file ingestion, products/BOMs, process plans,
  simulations, pilot/benchmark/production/supply-chain routers return
  explicit 501 in Postgres mode. They work in local SQLite mode.
- **Live Postgres + Blob integration** is implemented and unit/CI
  gated (`pg-core` CI job with postgres:16 and a restart leg) but
  was not executed against a live Neon/Blob deployment in this audit.
- **Copilot project creation** still seeds default shaft parameters
  when creating a project from a vague prompt (while also reporting
  missing requirements). Removing this changes several acceptance
  tests and needs a product decision — see roadmap Phase 5.
- **Calculation scope.** Hollow/stepped/multi-section stress
  calculations, a named rotating-bending fatigue wrapper, deflection
  span-aware caps, and unit-typed inputs remain Phase 3 work.
- **Materials traceability.** Catalog entries carry citations but
  "verified" statuses are self-asserted at book level; edition/table
  pinning is Phase 6 work.
- **CAD gaps.** No DXF export, no GLTF, no viewport measurement tool;
  worker hardening (auth, size caps, inch-unit labelling, truncation
  flags) remains.
- **HTML print report** is a second report definition alongside the
  PDF; unify in Phase 7.

## 6. Test evidence

Environment: Node v24.22.1 (engines declare 22.x; warning only),
Python 3.12.3 + OCP 8.0.1.1 locally (CI: Python 3.11), commit
`06df0cf` baseline in a disposable clone, `NODE_ENV=test`,
in-memory/test databases, no production keys.

Baseline at head: engineering 219/219, frontend 50/50, build pass;
server suite 235 pass / 5 failing suites / 13 cancelled (all OCP
environment or test-harness issues, since fixed).

After Phase 1 fixes: engineering 229/229, frontend 50/50,
server suite 270/270, Python worker 9/9, CAD suites pass with
OCP present, `tsc --noEmit` clean, production build and Vercel bundle
build pass. New regression suites: `shaft_integrity.test.ts` (10),
`copilotProseVerifier.test.ts` (6), `reportIntegrity.test.ts` (6),
`pgCoreWorkflow.test.ts` (CI-gated on `TEST_POSTGRES_URL`).

Not verified: live Gemini behaviour (all AI tests mock providers),
live Neon/Blob deployment, Playwright browser flows in CI.

## 7. Single highest-priority next task

**Prove the Postgres core slice against a live deployment**: run the
`pg-core` CI job green, then deploy to Vercel with Neon + Blob and
execute the project → analysis → CAD → report workflow across a cold
start. Until that passes, the deployed MVP claim rests on CI evidence
only. See `docs/MVP_ROADMAP.md` Phase 2.
