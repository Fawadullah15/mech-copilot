# PHASE 7C: Real CAD Engine, Persistent Model Revisions & Working 3D Workspace

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Base Commit (Phase 7B):** `6494cb4289e31b84a13aac60e56a19cd18fbe89a`  
**Kernel:** OpenCASCADE (`OCP 8.0.1.1`) via `server/workers/cad_geometry_worker.py`

## 1. Release Documentation Correction
- Corrected the Phase 7B commit SHA reference in release tracking: the actual 40-character Git object ID for Phase 7B on `mvp/industrial-pilot` is `6494cb4289e31b84a13aac60e56a19cd18fbe89a` (CI run `48470718499` passed).

## 2. Real CAD Pipeline Architecture
`Copilot / CAD Studio -> cadGenerationService -> ocpBridge -> cad_geometry_worker.py (OCP 8.0.1.1) -> BRepCheck + STEP Round-Trip Re-Import + Tessellation -> fileStorageService + cad_models (CAD-REV-N) -> UploadedCadViewport3D`

### Implemented Changes
1. **Standalone & Analysis-Linked Parametric Shaft CAD (`server/services/cadGenerationService.ts`):**
   - `validateAndPrepareGeneration`, `generateShaftCadModel`, and `generateShaftCadModelSync` now support optional `analysisRunId` (`string | null`) when explicit confirmed `diameterMm` and `lengthMm` with valid provenance (`USER_PROVIDED`, `ENGINEERING_SELECTED`, `CONFIRMED_ASSUMPTION`, `IMPORTED`) are supplied.
   - When no `analysisRunId` is linked, the service attaches an explicit warning that the model is geometrically validated (OpenCASCADE B-Rep) and **not** mechanically verified for strength, fatigue, or manufacturability.
   - Exported STEP artifacts undergo real `STEPControl_Reader` round-trip re-import, `BRepCheck_Analyzer` validity, solid count (`1`), volume tolerance (`0.1%`), and bounding-box tolerance (`0.05 mm`) verification inside `cad_geometry_worker.py`.

2. **CAD-to-Analysis Staleness Tracking (`server/services/analysisService.ts`):**
   - `mapRunRow` checks the latest active `cad_models` revision for the project. When a newer CAD revision (`analysis_run_id !== run.id` and `created_at > runTimestamp`) changes the nominal shaft diameter relative to `inputsSnapshot.selectedDiameter` / `diameterMm`, the prior `analysis_runs` record is marked `isStale: true` with `CAD_MODEL_CHANGED` in `staleReasons` without mutating historical snapshots.

3. **Copilot `generate_cad_model` Tool & UI Card (`server/services/agent/mvpShaftTools.ts`, `agentOrchestrator.ts`, `systemInstruction.ts`, `src/services/chatApi.ts`, `src/components/MvpShaftCopilotView.tsx`):**
   - Added `generate_cad_model` (`COMMIT_MUTATION`) to `MVP_TOOL_PERMISSIONS` and `mvpShaftToolDeclarations`.
   - Enforces explicit `diameterMm > 0` and `lengthMm > 0` (rejects missing/invalid values with `INPUT_INCOMPLETE` without inventing defaults).
   - Enforces explicit user confirmation (`CAD_GENERATION_NOT_CONFIRMED` when unconfirmed) and turn-scoped idempotency (`idempotency_keys` `scope: 'generate_cad_model'`) so retries return `alreadyGenerated: true` without creating duplicate revisions.
   - Added `generatedCadModel` to `OrchestratorTurnResult`, `MvpCopilotTurnResponse`, and a Copilot UI card (`mvp-generated-cad-card`) with `STEP` download and `Open 3D Studio` (`setActivePage('workspace')`) actions.

4. **3D Studio & Viewer Verification (`src/pages/DesignWorkspacePage.tsx`, `src/components/cad/UploadedCadViewport3D.tsx`):**
   - Verified `DesignWorkspacePage` renders `<UploadedCadViewport3D>` for persisted OpenCASCADE tessellations, distinguishes `VALIDATED B-REP` vs fallback preview, supports revision switching (`CAD-REV-1`, `CAD-REV-2`, ...), exports `.step`, and disposes Three.js geometries/materials/controls/renderer on cleanup.

## 3. Verification Results
- `npx tsx --test server/__tests__/phase7cRealCadPipeline.test.ts`: 4/4 passed against real `OCP 8.0.1.1` (STEP generation + download, confirmation gate + missing-dimension rejection, Copilot idempotent `CAD-REV-2` + `CAD_MODEL_CHANGED` staleness, cross-user isolation).
- `npm run build` (`tsc && vite build`): exited 0.
- `npm test` (`test:engineering`, `test:server` including `phase7cRealCadPipeline.test.ts`, `test:frontend`): exited 0.
- `npx tsx scripts/verify-phase5-browser-e2e.mjs`: passed end-to-end including Step 3b (`Generate CAD Model (OCP)` -> `VALIDATED B-REP` -> `Export STEP` with `ISO-10303-21;` -> browser reload persistence).
