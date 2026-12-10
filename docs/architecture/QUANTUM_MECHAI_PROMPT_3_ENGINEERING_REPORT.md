# Quantum MechAI — Prompt 3 Engineering Report
## Engineering Workspace: Feature Extraction, Server-Backed Calculations & Engineering Reliability

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Date:** 2026-12-10  

---

## 1. Starting Commit and Final Working Tree State

- **Starting Commit:** `c972b85cd6f363456362b7451488868b7ebaf3aa` (with Prompt 2 uncommitted foundation work preserved).
- **Final Working Tree State:** Uncommitted on `mvp/industrial-pilot` (all Prompt 2 + Prompt 3 changes present, plus pre-existing untracked `docs/architecture/QUANTUM_MECHAI_APPLICATION_ARCHITECTURE_AUDIT.md` and `server/workers/__pycache__/*.pyc` left untouched).

---

## 2. Files Created, Modified, Moved, and Removed

### Created
- `src/features/engineering/types/engineering.types.ts`
- `src/features/engineering/services/engineeringApi.ts`
- `src/features/engineering/hooks/useCalculationHistory.ts`
- `src/features/engineering/hooks/useEngineeringCalculations.ts`
- `src/features/engineering/components/EngineeringStatus.tsx`
- `src/features/engineering/components/EngineeringAssumptions.tsx`
- `src/features/engineering/components/CalculationHistory.tsx`
- `src/features/engineering/components/EngineeringResultPanel.tsx`
- `src/features/engineering/components/ShaftStaticCalculatorPanel.tsx`
- `src/features/engineering/pages/EngineeringPage.tsx`
- `src/features/engineering/__tests__/engineeringFeature.test.ts`
- `docs/architecture/QUANTUM_MECHAI_PROMPT_3_ENGINEERING_REPORT.md`

### Modified
- `src/app/AppRoutes.tsx` — Routed `/engineering` to `src/features/engineering/pages/EngineeringPage.tsx`.
- `src/context/AppContext.tsx` — Removed `computeAnalysis` import and all client-side authoritative calculation fallbacks; derived `analysisResults` from `persistedAnalyses`; updated `runAnalysis` to require `activeProject` and execute exclusively via `runProjectAnalysisApi`.
- `src/pages/DashboardPage.tsx` — Removed `computeAnalysis` import and fallback; displays explicit `unavailable` / `Run server analysis` health metrics when no persisted server analysis exists.
- `package.json` — Registered `src/features/engineering/__tests__/engineeringFeature.test.ts` in `test:frontend`.
- `scripts/verify-phase5-browser-e2e.mjs` — Added browser E2E checks for `engineering-no-project`, `NEEDS_INPUT` (`INPUT_INCOMPLETE`), `UNSUPPORTED` (`UNSUPPORTED_MODEL`), persisted `engineering-result-panel`, `calculation-history-panel`, `material-provenance-snapshot`, `engineering-assumptions-panel`, and cross-project isolation.

### Removed / Retired
- `src/pages/AnalysisPage.tsx` (deleted after migrating `/engineering` and verifying zero remaining imports).
- `src/pages/CalculationsPage.tsx` (deleted after migrating `/engineering` and verifying zero remaining imports).
- `src/components/ShaftStaticCalculatorPanel.tsx` (replaced by `src/features/engineering/components/ShaftStaticCalculatorPanel.tsx`).

*(Note: `src/data/analysisResults.ts` was retained only because `server/__tests__/engineeringAccuracy.test.ts` imports it; zero production UI files import or call `computeAnalysis`.)*

---

## 3. Final Engineering Feature Structure

```text
src/features/engineering/
├── __tests__/
│   └── engineeringFeature.test.ts
├── components/
│   ├── CalculationHistory.tsx
│   ├── EngineeringAssumptions.tsx
│   ├── EngineeringResultPanel.tsx
│   ├── EngineeringStatus.tsx
│   └── ShaftStaticCalculatorPanel.tsx
├── hooks/
│   ├── useCalculationHistory.ts
│   └── useEngineeringCalculations.ts
├── pages/
│   └── EngineeringPage.tsx
├── services/
│   └── engineeringApi.ts
└── types/
    └── engineering.types.ts
```

---

## 4. Every Removed Client-Side Calculation Path

1. `src/context/AppContext.tsx` (`analysisResults` memo): Removed `computeAnalysis(designParams)` and replaced with server-persisted `persistedAnalyses[0].resultsSnapshot` mapping (returns `null` when no persisted server run exists).
2. `src/context/AppContext.tsx` (`runAnalysis`): Removed `computeAnalysis(designParams)` and `projectMemory` client fallback; requires `activeProject` and executes `runProjectAnalysisApi` on the server, propagating errors without client fallback.
3. `src/context/AppContext.tsx` (`syncCopilotAction` x2): Removed `computeAnalysis(nextDraftParams)` and `computeAnalysis(syncedParams)` calls.
4. `src/pages/DashboardPage.tsx` (`healthMetrics` memo): Removed `analysisResults || computeAnalysis(designParams)` fallback; renders `unavailable` (`Run server analysis`) when no persisted server result exists.
5. `src/pages/AnalysisPage.tsx` & `src/pages/CalculationsPage.tsx`: Retired from routing and deleted so legacy browser-side equation/chart views cannot present client calculations as authoritative.

---

## 5. Server Calculation Endpoint and Service Flow

1. Client submits explicit form inputs via `executeShaftStaticCalculation(projectId, parameters)` (`POST /api/projects/:id/analyses` with `analysisType: 'shaft_static_design'`).
2. `server/routes/projects.ts` validates `:id` (`validateProjectIdParam`), enforces write authorization (`authorizeProjectAccess('write')`), validates request body (`executeAnalysisSchema`), and invokes `analysisService.executeAndSaveAnalysis(...)`.
3. `server/services/analysisService.ts` resolves material provenance from `resourceService.getMaterialById(matId)` and invokes `runSolidShaftStaticAnalysis(...)` (`solid-circular-shaft-static v3.0.0-mvp` in `src/engineering/shaftStatic/`).
4. Unsupported models return HTTP `422` (`UNSUPPORTED_MODEL`), incomplete/invalid inputs return HTTP `400` (`INPUT_INCOMPLETE`), and valid runs persist an immutable record in `analysis_runs` and return HTTP `201`.

---

## 6. Project Scoping and Authorization Evidence

- All `/api/projects/:id/analyses` endpoints enforce `validateProjectIdParam` and `authorizeProjectAccess('read' | 'write')` in `server/routes/projects.ts`.
- `useCalculationHistory(activeProjectId)` clears `runs`, `selectedRunId`, `cadModels`, `reports`, and `error` immediately on project switch and uses a monotonic `requestSeqRef` + `activeProjectIdRef` guard to discard late responses from previous projects.
- Verified in headless Chromium (`scripts/verify-phase5-browser-e2e.mjs`): switching from `E2E Shaft Project A` to `E2E Shaft Project B` shows `[data-testid="engineering-result-empty"]` with zero leaked runs from Project A.

---

## 7. Calculation Persistence and History Behavior

- `GET /api/projects/:id/analyses` loads persisted `analysis_runs` rows from SQLite (`analysisService.getAnalysisRunsByProject`), filtered to `shaft_static_design` in `useCalculationHistory`.
- Each historical run is immutable (`POST` creates a new `anl-*` row; `CalculationHistory.tsx` displays run ID, status, staleness badge, input summary, timestamp, and solver version, and lets the user inspect any historical snapshot).
- Report generation from `EngineeringResultPanel.tsx` invokes `generateProjectReportApi(projectId, activeRun.id)` (`POST /api/projects/:id/reports`).

---

## 8. Material Provenance and Snapshot Behavior

- `analysisService.ts` resolves catalog materials server-side and marks `DATABASE_VERIFIED` only when `verificationStatus === 'verified'`, source citation/specification exists, and `designation` + `condition` are present; otherwise `DATABASE_UNVERIFIED`.
- User-supplied manual yield strength is explicitly marked `dataQualityStatus: 'unverified'` (`USER_PROVIDED_UNVERIFIED`).
- `EngineeringResultPanel.tsx` renders `activeRun.materialSnapshot` (`name`, `yieldStrengthMPa`, `provenance`, `propertyBasis`, `sourceDocument` / `sourceIdentifier`) captured at calculation time, preserving historical immutability.

---

## 9. Engineering Limitations Shown in the UI

- `EngineeringAssumptions.tsx` explicitly displays:
  - Solver scope: `solid-circular-shaft-static v3.0.0-mvp` (static combined torsion and bending on solid circular shafts only).
  - Static yielding pass does NOT validate fatigue endurance life, lateral deflection limits, critical speed / resonance, keyway stress concentrations, or general machine safety.
  - Unsupported conditions (cyclic/reversed bending, hollow/stepped shafts, axial/thermal loads, FEA) return `UNSUPPORTED`.
  - Any server-returned `resultsSnapshot.warnings` (including cyclic-bending warnings).

---

## 10. Test Commands and Exact Results

| Command | Scope | Result |
|---|---|---|
| `npx tsc --noEmit` | Full TypeScript check | **Passed** (exit code 0) |
| `npx vite build` | Production frontend bundle | **Passed** (exit code 0, 1740 modules) |
| `npm run test:engineering` | Deterministic solvers & Prompt 4 acceptance | **Passed** (exit code 0) |
| `npm run test:server` | Server API, DB, auth, CAD, Copilot, shaft static | **Passed** (exit code 0) |
| `npm run test:frontend` | 16 suites / 45 tests including `engineeringFeature.test.ts` | **Passed** (45/45 passed, exit code 0) |
| `npm test` | `test:engineering && test:server && test:frontend` | **Passed** (exit code 0) |
| `npx tsx scripts/verify-phase5-browser-e2e.mjs` | Live Express + SQLite + `dist/` + headless Chromium | **Passed** (`[E2E] ALL BROWSER E2E CHECKS PASSED!`, exit code 0) |

---

## 11. Known Failures and Unresolved Risks

- **No local test failures** (`tsc`, `vite build`, `npm test`, and `verify-phase5-browser-e2e.mjs` all passed with exit code 0).
- **Remaining risks for subsequent prompts:**
  - `CopilotPanel` drawer on non-`/copilot` routes still contains legacy `chat` and `workflows` tabs (scheduled for Copilot migration).
  - `DesignWorkspacePage.tsx` (`/cad-workspace`) has not yet been extracted into `src/features/cad-workspace/`.
  - GitHub Actions Linux CI has not been re-run from this local environment.

---

## 12. Recommended Next Implementation Step

Proceed to **Prompt 4**: extract and modularize the **3D CAD Workspace** (`/cad-workspace`) or **AI Copilot** (`/copilot`) feature into `src/features/` following the same server-authoritative, project-rooted pattern.
