# Quantum MechAI — Prompt 04: Engineering-Driven Shaft Feature Modeling Delivery Report

**Document Path:** `docs/audits/quantum-mechai-prompt-04-shaft-feature-engineering-report.md`  
**Date:** 2026-12-03  
**Milestone:** Stepped Shoulders, Bearing Mounting Seats, DIN 6885-1 Parallel Keyways, ISO 286 Fits, Deterministic Feature Constraints, Revision Control & 3D Feature Inspection

---

## 1. Starting Repository State

- **Branch:** `main` (HEAD `5d1ed4a`)
- **Pre-Existing Work Preserved:** Prompt 02 P0 hardening, Prompt 03 OpenCASCADE shaft generation (`migration025`, `cadGenerationService.ts`, `cadModelsApi.ts`), and pre-existing user WIP files (`package.json`, `migration024.ts`, `manufacturingHandoffPacketService.ts`, etc.).
- **Latest Migration at Start:** `migration025_parametric_cad_models` (`server/db/migration025.ts`).

---

## 2. Existing CAD Architecture

- Built on OpenCASCADE `OCP 8.0.1.1` (`server/workers/.venv/Scripts/python.exe`), `server/workers/cad_geometry_worker.py`, `server/services/cadProcessors/ocpBridge.ts`, `server/services/cadGenerationService.ts`, `cad_models` + `files` SQLite tables, `UploadedCadViewport3D.tsx`, and `DesignWorkspacePage.tsx`.

---

## 3. Shaft Feature Architecture (`VERIFIED IMPLEMENTED`)

- Defined strongly-typed `ShaftFeatureModel` (`schemaVersion: 1`, `geometryType: 'solid_shaft'`, `axis: 'X'`, `unit: 'mm'`) in `src/engineering/cad/shaftFeatureModel.ts` (exported from `src/engineering/index.ts`):
  - `ShaftSectionSpec`: `sectionId`, `role` (`bearing_seat | main_body | gear_seat | journal | overhang`), `diameterMm`, `lengthMm`, `provenance`, optional `tolerance` (`Iso286ToleranceMetadata`), and `bearingRef`.
  - Discriminated `ShaftFeature` union: `ShoulderTransitionFeature`, `BearingSeatFeature`, `KeywayFeature`, each carrying `featureId`, explicit units, axial coordinates, `provenance`, and `sourceReference`.

---

## 4. Shoulder Generation (`VERIFIED IMPLEMENTED`)

- **Model & Validation (`validateShaftFeatureModel`):** Validates adjacent section continuity (`left.endMm == right.startMm`), non-zero step height, and geometric feasibility of explicit `filletRadiusMm` / `chamferSizeMm` (`< stepHeight` and `< min(section lengths)`). Sharp transitions emit an explicit $K_t$ stress-concentration warning rather than guessing a fillet radius.
- **OpenCASCADE Construction (`generate_shaft` in `server/workers/cad_geometry_worker.py`):** Locates the exact circular concave shoulder edge at `x = axialPositionMm` and applies `BRepFilletAPI_MakeFillet` or `BRepFilletAPI_MakeChamfer` when explicitly specified, validating `BRepCheck_Analyzer` and `solid_count == 1` immediately after.

---

## 5. Bearing Seat Integration (`VERIFIED IMPLEMENTED`)

- Integrated with `STANDARD_BEARING_CATALOG` (`src/engineering/bearings/catalogData.ts`) inside `validateShaftFeatureModel()`:
  - Resolves `bearingId` / `designation` against the ISO 15 / ISO 355 catalog.
  - Enforces `section.diameterMm == bearing.d` (bore match) and `section.lengthMm >= bearing.B` (minimum seat width).
  - Requires explicit `fitDesignation` (never invents an interference/clearance fit).
  - Note: `STANDARD_BEARING_CATALOG` does not include manufacturer shoulder abutment diameter $d_a$; any adjacent shoulder diameter must be explicitly supplied.

---

## 6. Keyway Engineering Integration (`VERIFIED IMPLEMENTED`)

- Integrated with `STANDARD_DIN_6885_KEYS` (`src/engineering/connections/keyEngine.ts`) and OpenCASCADE Boolean subtraction (`BRepAlgoAPI_Cut`):
  - Supports explicit `endStyle`: `'square'` (`BRepPrimAPI_MakeBox`) and `'rounded'` (`BRepPrimAPI_MakeBox` + two `BRepPrimAPI_MakeCylinder` end cutters fused via `BRepAlgoAPI_Fuse`), rotated to `angleDeg` via `BRepBuilderAPI_Transform`.
  - Validates `widthMm > 0`, `depthMm > 0`, `lengthMm > 0`, `depthMm < diameterMm / 2`, `lengthMm > widthMm` (for rounded), parent section bounds (`KEYWAY_OUT_OF_SECTION_BOUNDS`), bearing-seat conflict (`KEYWAY_CONFLICTS_WITH_BEARING_SEAT`), and multi-keyway intersection (`KEYWAY_INTERSECTION`).

---

## 7. ISO 286 Tolerance Integration (`VERIFIED IMPLEMENTED`)

- Integrated with `calculateShaftLimits(nominalMm, shaftClass)` (`src/engineering/tolerances/iso286Engine.ts`).
- Nominal B-Rep geometry remains nominal; ISO 286-2 upper/lower deviations and `[minDimensionMm, maxDimensionMm]` are stored separately as `Iso286ToleranceMetadata` on both the `bearing_seat` feature and parent `ShaftSectionSpec`.

---

## 8. Feature-Level Validation (`VERIFIED IMPLEMENTED`)

- **Pre-Kernel Constraint Checker:** `validateShaftFeatureModel()` returns structured `FeatureConstraintViolation[]` (`featureId`, `constraintId`, `actualValue`, `expectedCondition`, `rationale`, `recommendedAction`) and raises `CadGenerationError('FEATURE_CONSTRAINT_VIOLATION', 400)` in `CadGenerationService`.
- **Kernel B-Rep Validation:** `cad_geometry_worker.py` validates intermediate and final solids with `BRepCheck_Analyzer`, `solid_count == 1`, positive bounded volume (`0 < V <= V_base` for cut/fillet models), bounding box dimensions, and per-feature `featureResults[]`.

---

## 9. Mechanical Verification Limitations

- Geometric B-Rep validity of a shoulder, bearing seat, or keyway does **not** establish mechanical safety.
- `validateShaftFeatureModel()` explicitly emits a verification boundary warning for keyways: DIN 6885-1 keyway cuts and key shear/crushing checks do **not** verify shaft notch fatigue or reduced-section bending/torsion stresses; independent notch fatigue analysis is required.
- Bearing seat geometry and ISO 286 fit metadata do **not** validate thermal expansion or operating preload/clearance without operating-condition review.

---

## 10. OpenCASCADE Implementation (`VERIFIED IMPLEMENTED`)

- `server/workers/cad_geometry_worker.py` (`generate_shaft`) uses `BRepPrimAPI_MakeCylinder`, `BRepAlgoAPI_Fuse`, `BRepFilletAPI_MakeFillet`, `BRepFilletAPI_MakeChamfer`, `BRepPrimAPI_MakeBox`, `BRepBuilderAPI_Transform`, `BRepAlgoAPI_Cut`, `BRepCheck_Analyzer`, `BRepGProp`, `Bnd_Box` / `BRepBndLib`, `BRepMesh_IncrementalMesh`, `STEPControl_Writer`, and `STEPControl_Reader` in `OCP 8.0.1.1`.

---

## 11. STEP Export and Round-Trip Tests (`VERIFIED IMPLEMENTED`)

- Final feature-enhanced B-Rep (after all fillets, chamfers, and keyway cuts) is exported via `STEPControl_Writer` in `MM`, re-imported via `STEPControl_Reader`, validated with `BRepCheck_Analyzer`, checked for `reimportedSolidCount == 1`, volume consistency (`<= 1e-3` relErr), and bounding-box consistency (`<= 0.05 mm`).

---

## 12. Persistence and Revision Handling (`VERIFIED IMPLEMENTED`)

- Existing `cad_models` table (`migration025`) stores the enriched `ShaftFeatureModel` in `geometry_spec`, `featureResults` in `validation_report`, sequential `revision_code` (`CAD-REV-1`, `CAD-REV-2`, ...), `analysis_run_id`, `file_id` (STEP), `tessellation_file_id`, and SHA-256 `checksum`. Prior revisions are never overwritten.

---

## 13. Backend APIs (`VERIFIED IMPLEMENTED`)

- `POST /api/projects/:id/cad/generate` (`server/routes/projects.ts`) accepts `ShaftFeatureModel` (`sections[]`, `features[]`, `engineeringReferences`) and returns `201` with enriched `geometrySpec` and `validationReport.featureResults`, or `400 FEATURE_CONSTRAINT_VIOLATION` / `INPUT_INCOMPLETE` / `CALCULATION_FAILED`.
- `GET /api/projects/:id/cad-models`, `GET /api/projects/:id/cad-models/:modelId`, and `GET /api/projects/:id/cad-models/:modelId/step` retain `requireAuth` + `authorizeProjectAccess`.

---

## 14. Copilot Integration (`VERIFIED IMPLEMENTED`)

- Extended `generate_shaft_cad_model` (`server/tools/engineeringTools.ts`, `REVERSIBLE`, `requiresApproval: true`) to accept `sectionId`, `role`, and `features[]` and execute `cadGenerationService.generateShaftCadModelSync()` through `executeGuardedTool()`.

---

## 15. 3D Workspace (`VERIFIED IMPLEMENTED`)

- Updated `src/pages/DesignWorkspacePage.tsx`:
  - Added **CAD Feature Tree** in the `Components & History` dock tab displaying sections, roles, ISO 286 limits, shoulders, bearing seats, and keyways.
  - Selecting a section or feature inspects its `featureId`, `provenance`, `sourceReference`, ISO 286 min/max limits, OCP geometry operation status (`validationReport.featureResults`), and keyway fatigue boundary notice.
  - Added CAD revision selector (`CAD-REV-1`, `CAD-REV-2`, ...) and authenticated **Export STEP** download.

---

## 16. Exact Files Changed

- **Created:**
  - `src/engineering/cad/shaftFeatureModel.ts` — Typed `ShaftFeatureModel` & `validateShaftFeatureModel()`.
  - `server/__tests__/prompt04ShaftFeatures.test.ts` — Feature constraint, bearing/ISO 286/keyway E2E & STEP tests.
- **Modified:**
  - `src/engineering/index.ts` — Exported `shaftFeatureModel`.
  - `server/workers/cad_geometry_worker.py` — Added `bearing_seat`, `shoulder_transition` (`fillet`/`chamfer`), and `keyway` (`square`/`rounded` `BRepAlgoAPI_Cut`) + `featureResults`.
  - `server/services/cadProcessors/ocpBridge.ts` — Added `sectionId`, `features[]`, and `featureResults` to sync/async bridge.
  - `server/services/cadGenerationService.ts` — Integrated `validateShaftFeatureModel()` and `FEATURE_CONSTRAINT_VIOLATION`.
  - `server/routes/projects.ts` — Extended `generateCadSchema` for `features[]`, `sectionId`, `role`, `engineeringReferences`.
  - `server/tools/engineeringTools.ts` — Extended `generate_shaft_cad_model` schema.
  - `src/services/cadModelsApi.ts` — Extended `ShaftSectionSpecification` and `ShaftGeometrySpecification`.
  - `src/pages/DesignWorkspacePage.tsx` — Added CAD Feature Tree, feature inspector, and revision selector.
  - `server/workers/test_cad_geometry_worker.py` — Added Tests 07–09 for fillets, chamfers, bearing seats, square/rounded keyways, and invalid feature rejection.

---

## 17. Database Migrations

No new migration was required; `cad_models.geometry_spec` and `cad_models.validation_report` (from `migration025`) store the versioned `ShaftFeatureModel` (`schemaVersion: 1`) and `featureResults` JSON cleanly.

---

## 18. Test Results and Exit Codes

| Command | Scope | Result | Exit Code |
|---|---|---|---|
| `server\workers\.venv\Scripts\python.exe -m unittest server\workers\test_cad_geometry_worker.py` | Python OCP shafts, fillets, chamfers, bearing seats, square/rounded keyways, STEP round-trip | **9 passed, 0 failed** (1.319s) | `0` |
| `npx tsx --test server/__tests__/prompt04ShaftFeatures.test.ts` | Bearing catalog, ISO 286 `k6`, DIN 6885-1 keyways, E2E CAD API & constraint violations | **2 passed, 0 failed** (6.80s) | `0` |
| `npx tsc --noEmit` | Full TypeScript typecheck | **0 errors** | `0` |
| `npm run test:engineering` | Engineering core & standards | **197 passed, 0 failed** (52 suites, 2.68s) | `0` |
| `npm run test:frontend` | Frontend API clients & kinematics | **35 passed, 0 failed** (13 suites, 1.88s) | `0` |
| `npm run build` | Production Vite + TS build | **Built in 22.32s** | `0` |
| `npm run test:server` | Full 39-file server suite | **226 passed, 0 failed** (90 suites, 540.07s) | `0` |

---

## 19. Unsupported Capabilities (`MISSING`)

- Gear-tooth solid generation, splines, cross-holes, threads, snap-ring grooves, and keyway-crossing-shoulder configurations are not implemented in this milestone.
- Automated 3D mesh face-to-feature color highlighting in `UploadedCadViewport3D` for newly cut keyway faces is `PARTIALLY IMPLEMENTED` (feature tree selection inspects metadata/validation status; face index mapping for cut faces is not yet emitted).

---

## 20. Remaining Engineering Risks

- **Combined Keyway Notch Fatigue:** `analysisService.ts` evaluates smooth-shaft combined stress; notched shaft fatigue at keyways/shoulders requires integrating `stressConcentration.ts` / `fatigueEvaluation.ts` into the shaft analysis pipeline.
- **Browser Interactive E2E (`UNVERIFIED`):** `DesignWorkspacePage.tsx` feature tree was verified via `tsc --noEmit` and `vite build`; live Playwright browser click-through was not run.

---

## 21. Recommended Next Milestone

**Milestone 5 (P1): Specialty Engineering Persistence & Notch-Aware Shaft Verification** — Connect `BearingsPage`, `ConnectionsPage`, `FatiguePage`, `TolerancesPage`, `GearsPage`, and `VibrationPage` to persist `analysis_runs` via `AnalysisService`, and feed keyway/shoulder $K_t$ stress-concentration factors into combined shaft fatigue verification before CAD release.
