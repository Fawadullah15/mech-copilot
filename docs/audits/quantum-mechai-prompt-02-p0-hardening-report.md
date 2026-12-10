# Quantum MechAI — Prompt 02: P0 Engineering Integrity & System Hardening Delivery Report

**Document Path:** `docs/audits/quantum-mechai-prompt-02-p0-hardening-report.md`  
**Date:** 2026-12-03  
**Milestone:** P0-A (Engineering Input Integrity), P0-B (Snapshot-Backed Report Integrity), P0-C (Authentication Alignment)

---

## 1. Starting Repository State

- **Branch:** `main` (HEAD `0753104`)
- **Pre-Existing Uncommitted Modifications & Untracked Files (Protected):**
  - Modified: `package.json`, `server/db/migrations.ts`, `server/routes/production.ts`, `server/services/cadIngestionService.ts`, `server/services/cadProcessors/ocpBridge.ts`, `server/services/cadProcessors/stepIgesProcessor.ts`, `server/workers/cad_geometry_worker.py`, `src/pages/ProductionPage.tsx`, `src/services/authApi.ts`, `src/services/productionApi.ts`, `vercel.json`
  - Untracked: `api/index.mjs`, `docs/audits/`, `server/__tests__/prompt23ManufacturingHandoffPacketAcceptance.test.ts`, `server/db/migration024.ts`, `server/services/production/manufacturingHandoffPacketService.ts`, `server/workers/index.py`
- All pre-existing user modifications were preserved untouched.

---

## 2. Root-Cause Analysis

1. **P0-A (Engineering Input Integrity):** Conflicting silent defaults existed across `server/services/analysisService.ts` (`force: 2500`, `diameter: 45`, `materialId: 'aisi-4140'`, plus `|| resourceService.getAllMaterials()[0]` fallback), `server/services/providers/offlineProvider.ts` (`diameter: 47`, `force: 12000`), `server/services/engineeringAgent.ts` (`diameter: 45`, `force: 12000`), and `server/services/reportService.ts`. Incomplete requests silently executed solvers with fabricated values.
2. **P0-B (Engineering Report Integrity):** `ReportService.compileProjectReport()` (`server/services/reportService.ts`) ignored `analysis_runs`, recomputed `calculateFullShaftAnalysis()` live from `project.parameters`, fell back to another project or created a synthetic project when `projectId` was missing, hardcoded `failureCriterion: 'Von Mises (Maximum Distortion Energy)'` and `fatigueLife: 1e7`, coerced `'Not checked'` verification status to `'Warning'`, and inserted `analysis_run_id = NULL` into `reports`.
3. **P0-C (Authentication Integrity):** `src/App.tsx` bypassed `<AuthGate />` and `src/context/AppContext.tsx` initialized `authUser` to a synthetic `GUEST_WORKSTATION_USER` (and fell back to it on 401/errors), creating a fake authenticated frontend state while `server/app.ts` strictly enforced `requireAuth`.

---

## 3. Engineering Input Corrections (P0-A)

- **Shared Input Policy & Method-Specific Validator (`src/engineering/validation/inputPolicy.ts`, exported via `src/engineering/index.ts`):**
  - Introduced `ParameterProvenance` (`USER_PROVIDED`, `IMPORTED`, `CONFIRMED_ASSUMPTION`, `ENGINEERING_CONSTANT`, `MISSING`), `EngineeringInputError` (`code: 'INPUT_INCOMPLETE'`, `statusCode: 400`), and `validateEngineeringInputsForMethod()`.
  - Enforces method-specific required fields (`shaft_structural`, `combined_shaft`, `pure_torsion`, `pure_bending`), distinguishing explicit `0` (valid for `torque`, `force`, `rpm` where physically applicable) from `MISSING`.
- **Application Service Enforcement (`server/services/analysisService.ts`, `server/routes/projects.ts`):**
  - Removed silent shaft parameter defaults and `|| resourceService.getAllMaterials()[0]` fallback in `AnalysisService.executeAndSaveAnalysis()`.
  - Incomplete or unrecognized-material requests now throw `EngineeringInputError` (`400 INPUT_INCOMPLETE`) before running `calculateFullShaftAnalysis()` or inserting into `analysis_runs`.
  - Records `_inputProvenance` inside `inputsSnapshot`.
  - `POST /api/projects/:id/analyses` (`server/routes/projects.ts`) accepts optional `inputProvenance` and returns `400` with structured `missingParameters` / `invalidParameters` on `EngineeringInputError`.
- **Provider & Agent Alignment (`server/services/providers/offlineProvider.ts`, `server/services/engineeringAgent.ts`):**
  - Removed hardcoded default parameter bags (`diameter: 47`, `force: 12000`, `materialId: 'aisi-4140'`).
  - `offlineProvider.ts` extracts only explicitly stated values from user messages or `projectParams` and returns `operationState: 'Waiting for Information'` (`INPUT_INCOMPLETE`) when required inputs or material properties are absent.

---

## 4. Report Corrections (P0-B)

- **Snapshot-Backed Compilation (`server/services/reportService.ts`, `server/services/pdfService.ts`, `server/routes/projects.ts`):**
  - Removed `calculateFullShaftAnalysis()`, `resolveEngineeringMaterial()`, `getAllProjects()`, and `createProject()` fallbacks from `ReportService.compileProjectReport()`.
  - Added `ReportNotFoundError` (`404`) and `ReportInputError` (`400`).
  - `compileProjectReport(projectId, { analysisRunId })` requires an explicit `analysisRunId`, verifies the project exists and the run belongs to that project, and builds the report strictly from `inputsSnapshot`, `materialSnapshot`, and `resultsSnapshot`.
  - Removed hardcoded `'Von Mises (Maximum Distortion Energy)'` (now reads `resultsSnapshot.combinedStress?.result?.criterion || inputs.criterion || 'Unavailable (not recorded)'`).
  - Removed hardcoded `fatigueLife: 1e7` (now reads persisted fatigue cycles or `'NOT_COMPUTED'`).
  - Preserved `'Not checked'` and `'Incomplete'` verification statuses without coercion; `isApprovedForManufacture` is `true` only when `overallStatus === 'Passed'`.
  - `generateAndSaveReportDocuments()` now persists `analysis_run_id` and `calculation_engine_version` in `reports` and `traceability` in `results_snapshot`.
  - Updated `GET /api/projects/:id/report`, `POST /api/projects/:id/reports`, `GET /api/projects/:id/report/pdf` (`server/routes/projects.ts`), and internal tool callers (`server/tools/engineeringTools.ts`, `server/tools/domainToolsExtension.ts`, `server/services/workflowOrchestrator.ts`) to pass explicit `analysisRunId`.

---

## 5. Authentication Corrections (P0-C)

- **`src/context/AppContext.tsx`:** Removed `GUEST_WORKSTATION_USER`, initialized `authUser = null` and `authLoading = true`, and ensured `bootstrapAuth()` and `handleExpired()` set `authUser` to `null` and clear protected project/memory state on unauthenticated or expired sessions.
- **`src/App.tsx`:** Restored the `authLoading` screen and `if (!isAuthenticated) return <AuthGate />;` gate so unauthenticated users must authenticate via `/api/auth/setup`, `/api/auth/login`, or `/api/auth/register`.
- Backend `requireAuth` and RBAC in `server/app.ts` and `server/middleware/auth.ts` remain strictly enforced.

---

## 6. Files Changed

- **Created:**
  - `src/engineering/validation/inputPolicy.ts` — Method-specific input validation, provenance types, and `EngineeringInputError` (`INPUT_INCOMPLETE`).
  - `server/__tests__/prompt02P0Hardening.test.ts` — Dedicated P0-A/P0-B/P0-C cross-system integration test suite.
- **Modified:**
  - `src/engineering/index.ts` — Exported `inputPolicy.ts` symbols cleanly.
  - `server/services/analysisService.ts` — Enforced `validateEngineeringInputsForMethod()`, removed silent defaults and material fallback, persisted `_inputProvenance`.
  - `server/routes/projects.ts` — Handled `EngineeringInputError` (`400`), `ReportNotFoundError` (`404`), `ReportInputError` (`400`), and `analysisRunId` on report endpoints.
  - `server/services/reportService.ts` — Rebuilt `compileProjectReport()` around persisted `analysis_runs` snapshots; removed live recalculation, project fallbacks, and hardcoded fields.
  - `server/services/pdfService.ts` — Extended `EngineeringReportData` with `fatigueLife?: number | 'NOT_COMPUTED'`, `'Not checked' | 'Incomplete'` statuses, and `traceability.analysisRunId` / `solverVersion`.
  - `server/services/providers/offlineProvider.ts` — Removed silent defaults; added explicit `INPUT_INCOMPLETE` guards.
  - `server/services/engineeringAgent.ts` — Removed silent parameter/material fallbacks in `resolveMaterialForProject()` and `executeWorkflow()`.
  - `server/tools/engineeringTools.ts`, `server/tools/domainToolsExtension.ts`, `server/services/workflowOrchestrator.ts` — Wired `analysisRunId` into report generation calls.
  - `src/context/AppContext.tsx`, `src/App.tsx` — Removed `GUEST_WORKSTATION_USER` and restored `<AuthGate />`.
  - `server/__tests__/api.test.ts`, `server/__tests__/engineeringAgent.test.ts`, `server/__tests__/engineeringAccuracy.test.ts`, `server/__tests__/e2eWorkflows.test.ts`, `server/__tests__/prompt08Acceptance.test.ts`, `server/__tests__/reportsAndPdfStorage.test.ts` — Updated legacy test cases that previously relied on removed silent defaults or nonexistent-project report fallbacks.

---

## 7. Database Changes

No schema changes or new migrations were required. Existing `analysis_runs`, `analysis_results`, `reports` (`analysis_run_id`, `inputs_snapshot`, `material_snapshot`, `results_snapshot`), and `user_sessions` tables already supported the hardened architecture.

---

## 8. Tests & Verification

All commands executed against `:memory:` test database after final edits:

| Command | Scope | Result | Exit Code |
|---|---|---|---|
| `npx tsc --noEmit` | Full TypeScript typecheck | 0 errors | `0` |
| `npm run test:engineering` | Engineering core & standards | **197 passed, 0 failed** (52 suites) | `0` |
| `npm run test:frontend` | Frontend API clients & kinematics | **35 passed, 0 failed** (13 suites) | `0` |
| `npm run build` | Production Vite + TS build | Built in 12.14s | `0` |
| `npm run test:server` | Full 39-file server suite | **226 passed, 0 failed** (90 suites, 697.5s) | `0` |
| `npx tsx --test server/__tests__/prompt02P0Hardening.test.ts` | P0-A/B/C E2E integration | **2 passed, 0 failed** (1 suite) | `0` |

---

## 9. Integration Verification

Verified end-to-end in `server/__tests__/prompt02P0Hardening.test.ts`:
1. Unauthenticated `GET /api/projects` returns `401`.
2. Authenticated user creates project with incomplete parameters; `POST /api/projects/:id/analyses` returns `400 INPUT_INCOMPLETE` and saves `0` rows in `analysis_runs`.
3. Unknown `materialId` returns `400 INPUT_INCOMPLETE` (no silent material fallback).
4. Complete parameters with `criterion: 'Tresca'` execute `calculateFullShaftAnalysis()` and persist `anl-*` with `_inputProvenance`.
5. `POST /api/projects/:id/reports` with `{ analysisRunId }` creates report preserving `failureCriterion: 'Tresca'` and `fatigueLife: 'NOT_COMPUTED'`.
6. Modifying `project.parameters` via `PATCH` does not alter `GET /api/projects/:id/report?analysisRunId=...`.
7. Nonexistent project, nonexistent `analysisRunId`, and cross-project `analysisRunId` all return `404`.
8. `POST /api/auth/logout` revokes the session (`401` on subsequent request).

---

## 10. Remaining Limitations

- **Frontend 10 Specialty Pages (`P1`):** `BearingsPage`, `GearsPage`, `ConnectionsPage`, `FatiguePage`, `VibrationPage`, `TolerancesPage`, `GdtPage`, `CalculationsPage`, `AnalysisPage`, and `DesignWorkspacePage` still compute client-side and are not yet wired to persist `analysis_runs` via `POST /api/projects/:id/analyses`.
- **Browser UI Verification:** Live browser Playwright walkthrough of `<AuthGate />` login flow was not executed in this milestone; frontend auth alignment was verified via TypeScript compilation, production `vite build`, and `AppContext.tsx` / `App.tsx` inspection.
- **Parametric B-Rep CAD Generation (`P1`):** Deferred per milestone directive until P0 acceptance criteria were satisfied.

---

## 11. Next Milestone

Proceed to **Milestone 2 (P1): Parametric B-Rep CAD Kernel Generation & 3D Workspace Binding** — extend `server/workers/cad_geometry_worker.py` with OpenCASCADE (`BRepPrimAPI`, `BRepCheck_Analyzer`, `STEPControl_Writer`) to generate and validate real parametric shaft/gear solids, persist revisions in `cad_models` linked to `analysis_runs`, and render kernel-validated geometry in `EngineeringViewport3D.tsx`.
