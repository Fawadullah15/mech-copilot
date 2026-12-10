# Quantum MechAI — Prompt 03: Parametric OpenCASCADE CAD Generation Delivery Report

**Document Path:** `docs/audits/quantum-mechai-prompt-03-cad-generation-report.md`  
**Date:** 2026-12-03  
**Milestone:** Parametric OpenCASCADE B-Rep Shaft Generation, B-Rep Validation, STEP Export, Persistent CAD Revisions & 3D Workspace Integration

---

## 1. Starting Repository State

- **Branch:** `main` (HEAD `5d1ed4a`)
- **Pre-Existing Uncommitted Modifications & Untracked Files (Preserved):**
  - P0 hardening changes from Prompt 02 (`src/engineering/validation/inputPolicy.ts`, `server/services/analysisService.ts`, `server/services/reportService.ts`, `src/App.tsx`, `src/context/AppContext.tsx`, etc.)
  - User WIP modifications (`package.json`, `server/db/migrations.ts`, `server/routes/production.ts`, `src/pages/ProductionPage.tsx`, `src/services/productionApi.ts`, `server/db/migration024.ts`, `server/services/production/manufacturingHandoffPacketService.ts`, `server/__tests__/prompt23ManufacturingHandoffPacketAcceptance.test.ts`, `api/index.mjs`, `server/workers/index.py`).
- **Latest Migration at Start:** `migration024_manufacturing_handoff_packets` (`server/db/migration024.ts`).

---

## 2. Existing CAD Architecture

- **OpenCASCADE Kernel:** Python `OCP 8.0.1.1` installed in `server/workers/.venv/Scripts/python.exe`, verified via direct import of `BRepPrimAPI_MakeCylinder`, `BRepAlgoAPI_Fuse`, `BRepCheck_Analyzer`, `STEPControl_Writer`, `STEPControl_Reader`, `BRepMesh_IncrementalMesh`, `Interface_Static`, `gp_Ax2`, `gp_Pnt`, `gp_Dir`.
- **Worker & Bridge:** `server/workers/cad_geometry_worker.py` invoked via `spawn` / `spawnSync` (`-I` isolated mode, argument-array invocation, no shell) from `server/services/cadProcessors/ocpBridge.ts`.
- **Database:** SQLite (`node:sqlite`, WAL mode, `PRAGMA foreign_keys = ON`) with `cad_models` and `files` tables.

---

## 3. Engineering Input Integration (`VERIFIED IMPLEMENTED`)

- Implemented in `CadGenerationService.validateAndPrepareGeneration()` (`server/services/cadGenerationService.ts`):
  - Requires explicit `projectId`, `analysisRunId`, and `ShaftGeometrySpecification` (`geometryType: 'solid_shaft'`, `unit: 'mm'`, `sections[]`).
  - Verifies project existence, analysis run existence and ownership (`run.projectId === projectId`), and blocks generation on failed calculations (`run.status === 'fail' || run.status === 'error'` -> `400 CALCULATION_FAILED`).
  - Distinguishes calculated minimum diameter (`run.resultsSnapshot.minRequiredDiameterMm`) from confirmed nominal section dimensions: every section requires explicit `diameterMm > 0`, `lengthMm > 0`, and `provenance` (`USER_PROVIDED`, `IMPORTED`, `CONFIRMED_ASSUMPTION`, or `ENGINEERING_SELECTED`). Missing/unconfirmed fields return `400 INPUT_INCOMPLETE`. Emits a non-blocking warning if selected diameter is below `minRequiredDiameterMm`.

---

## 4. Parametric Geometry Implementation (`VERIFIED IMPLEMENTED`)

- Implemented in `generate_shaft(req)` (`server/workers/cad_geometry_worker.py`):
  - **Supported Geometry:**
    - Single solid cylindrical shaft (`BRepPrimAPI_MakeCylinder` along `+X` axis via `gp_Ax2(gp_Pnt(x_cursor, 0, 0), gp_Dir(1, 0, 0))`).
    - Multi-section stepped solid shaft via sequential `BRepAlgoAPI_Fuse` across ordered coaxial cylindrical sections.
  - **Strict Scope Enforcement:** Rejects `NaN`, `Infinity`, non-positive dimensions, empty `sections`, unsupported units (`!= 'mm'`), and unsupported `geometryType`. Does not generate unconfirmed keyways, fillets, chamfers, threads, splines, or bearing seats.

---

## 5. B-Rep Validation (`VERIFIED IMPLEMENTED`)

- Executed in `generate_shaft(req)` (`server/workers/cad_geometry_worker.py`) before any STEP export or persistence:
  - `BRepCheck_Analyzer(shape).IsValid()` topology check.
  - `TopTools_IndexedMapOfShape` solid count check (`solid_count == 1`; rejects disconnected or multi-solid results).
  - `BRepGProp.VolumeProperties_s` volume vs analytical sum $V = \sum \frac{\pi d_i^2 L_i}{4}$ (documented tolerance: relative error $\le 10^{-4}$ or absolute $\le 0.05\text{ mm}^3$; observed `relErr = 0.0` on test shafts).
  - `Bnd_Box` / `BRepBndLib.Add_s` bounding-box dimensions vs `[total_length, max_diameter, max_diameter]` within `0.05 mm`.

---

## 6. STEP Export (`VERIFIED IMPLEMENTED`)

- Executed via `STEPControl_Writer` with `Interface_Static.SetCVal_s("write.step.unit", "MM")` inside `_suppress_c_stdout()` (preventing OCCT C++ stdout banner pollution of JSON framing).
- **Round-Trip Verification:** Every exported STEP file is immediately re-imported via `STEPControl_Reader`, checked with `BRepCheck_Analyzer`, verified to have `reimportedSolidCount == 1`, and checked for volume (`<= 1e-3` relErr) and bounding-box (`<= 0.05 mm`) consistency before returning `stepBase64`.
- Stored atomically via `fileStorageService.storeProjectFile()` with SHA-256 checksum (`X-Content-Checksum` header on download).

---

## 7. Persistence (`VERIFIED IMPLEMENTED`)

- **Migration 025 (`server/db/migration025.ts`, registered in `server/db/migrations.ts`):**
  - Additive columns on `cad_models`: `component_id`, `analysis_run_id`, `revision_code`, `geometry_type`, `validation_status`, `validation_report`, `kernel_version`, `volume_mm3`, `bounding_box`, `tessellation_file_id`, `status`, `created_by`, plus indexes `idx_cad_models_analysis_run` and `idx_cad_models_project_rev`.
- **Revision Management (`CadGenerationService.persistValidatedOcpOutput()`):**
  - Python worker executes **outside** any SQLite transaction.
  - Inside `runInTransaction()`, generates sequential `CAD-REV-1`, `CAD-REV-2`, ... without overwriting prior revisions, stores STEP and tessellation JSON via `fileStorageService`, inserts `cad_models`, and records an `audit_logs` event (`cad.model_generated`).

---

## 8. Backend API (`VERIFIED IMPLEMENTED`)

Added to `server/routes/projects.ts` (all protected by `requireAuth` + `authorizeProjectAccess`):
- `POST /api/projects/:id/cad/generate` (`write`) — Zod-validated `generateCadSchema`, returns `201` with `CadModelRecord` or `400`/`404`/`422`/`503`.
- `GET /api/projects/:id/cad-models` (`read`) — Lists persisted CAD revisions for the project.
- `GET /api/projects/:id/cad-models/:modelId` (`read`) — Returns CAD model metadata + verified `tessellationPayload`.
- `GET /api/projects/:id/cad-models/:modelId/step` (`read`) — Streams verified `application/step` binary with `X-Content-Checksum` (never exposes host filesystem paths).

---

## 9. Agentic Integration (`VERIFIED IMPLEMENTED`)

- Registered canonical guarded tool `generate_shaft_cad_model` in `server/tools/engineeringTools.ts` (`category: 'CAD'`, `permission: 'REVERSIBLE'`, `requiresApproval: true`).
- Routed through `executeGuardedTool()` (`toolExecutionService.ts`), invoking `cadGenerationService.generateShaftCadModelSync()` (`generateShaftViaOcpWorkerSync()` in `ocpBridge.ts`) only after human approval.

---

## 10. 3D Workspace (`VERIFIED IMPLEMENTED`)

- **Frontend Client (`src/services/cadModelsApi.ts`):** `generateShaftCadModelApi`, `fetchProjectCadModelsApi`, `fetchCadModelByIdApi`, `downloadCadModelStepApi`.
- **Workspace Integration (`src/pages/DesignWorkspacePage.tsx`):**
  - Loads persisted `cad_models` on project selection.
  - Provides **"Generate CAD Model (OCP)"** button linked to the latest valid `persistedAnalyses` run and confirmed dimensions, plus **"Export STEP"** download button.
  - Renders kernel-generated `tessellationPayload` via `<UploadedCadViewport3D />` with a status bar showing `VALIDATED B-REP`, `revisionCode`, `analysisRunId`, `volumeMm3`, and `kernelVersion`.
  - When no persisted CAD model exists, `<EngineeringViewport3D />` is explicitly badged **`DEMONSTRATION PREVIEW — No persisted OpenCASCADE CAD model generated yet`**.

---

## 11. Tests & Verification

| Command | Scope | Result | Exit Code |
|---|---|---|---|
| `server\workers\.venv\Scripts\python.exe -m unittest server\workers\test_cad_geometry_worker.py` | Python OCP solid/stepped shaft, validation, STEP round-trip, tessellation, error cases | **6 passed, 0 failed** (0.952s) | `0` |
| `npx tsx --test server/__tests__/prompt03CadGeneration.test.ts` | Backend CAD generation, revisions, STEP download, failed-calc block, RBAC, guarded tool | **1 passed, 0 failed** (5.42s) | `0` |
| `npx tsx --test src/services/__tests__/cadModelsApi.test.ts` | Frontend CAD API client & `INPUT_INCOMPLETE` handling | **1 passed, 0 failed** (0.30s) | `0` |
| `npx tsc --noEmit` | Full TypeScript typecheck | **0 errors** | `0` |
| `npm run test:engineering` | Engineering core & standards | **197 passed, 0 failed** (52 suites, 2.03s) | `0` |
| `npm run test:frontend` | Frontend API clients & kinematics | **35 passed, 0 failed** (13 suites, 0.67s) | `0` |
| `npm run build` | Production Vite + TS build | **Built in 12.06s** | `0` |
| `npm run test:server` | Full 39-file server suite | **226 passed, 0 failed** (90 suites, 427.80s) | `0` |

---

## 12. Files Changed

- **Created:**
  - `server/db/migration025.ts` — Additive `cad_models` columns & indexes.
  - `server/services/cadGenerationService.ts` — Parametric CAD orchestration, validation, and persistence.
  - `src/services/cadModelsApi.ts` — Authenticated frontend CAD API client.
  - `server/workers/test_cad_geometry_worker.py` — Independent Python OCP unit tests.
  - `server/__tests__/prompt03CadGeneration.test.ts` — Backend integration & RBAC tests.
  - `src/services/__tests__/cadModelsApi.test.ts` — Frontend API client tests.
- **Modified:**
  - `server/db/migrations.ts` — Registered `migration025_parametric_cad_models`.
  - `server/workers/cad_geometry_worker.py` — Added `generate_shaft(req)` with `_suppress_c_stdout()`, `BRepCheck_Analyzer`, `STEPControl_Writer`, round-trip `STEPControl_Reader`, and `BRepMesh_IncrementalMesh`.
  - `server/services/cadProcessors/ocpBridge.ts` — Added `generateShaftViaOcpWorker` and `generateShaftViaOcpWorkerSync`.
  - `server/routes/projects.ts` — Added `POST /:id/cad/generate`, `GET /:id/cad-models`, `GET /:id/cad-models/:modelId`, `GET /:id/cad-models/:modelId/step`.
  - `server/tools/engineeringTools.ts` — Added guarded `generate_shaft_cad_model` tool.
  - `src/pages/DesignWorkspacePage.tsx` — Integrated CAD generation, kernel tessellation rendering via `UploadedCadViewport3D`, demonstration preview badge, and STEP export.

---

## 13. Known Limitations

- **Supported Geometry Scope (`MISSING` for advanced features):** Only single-section and stepped coaxial solid cylindrical shafts are supported in this milestone; keyways, fillets, chamfers, threads, splines, cross holes, and gear teeth remain deferred.
- **IGES Export (`MISSING`):** Only STEP (`ISO-10303-21`) export is implemented.
- **Browser UI E2E (`UNVERIFIED`):** Interactive browser click-through of `DesignWorkspacePage.tsx` was not executed in Playwright; verified via `tsc`, `vite build`, and `cadModelsApi.test.ts`.
- **Prompt 03 Test Registration in `package.json`:** `prompt03CadGeneration.test.ts` and `cadModelsApi.test.ts` were run directly via `tsx --test` rather than modifying `package.json` (which has pre-existing user changes).

---

## 14. Next Milestone

**Milestone 3 (P1): Specialty Engineering Module Persistence & Component-Driven CAD Features** — Wire the 10 client-side engineering pages (`BearingsPage`, `GearsPage`, `ConnectionsPage`, `FatiguePage`, `VibrationPage`, etc.) to persist `analysis_runs` via `AnalysisService`, and extend the OCP shaft generator with explicit, standard-backed `DIN 6885-1` keyway and shoulder fillet geometry specifications.
