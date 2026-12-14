# Quantum MechAI — Principal Engineering Architecture Audit

**Document Path:** `docs/audits/quantum-mechai-foundation-architecture-audit.md`  
**Audit Date:** 2026-12-03  
**Scope:** Foundational Architecture, Agentic Copilot, Deterministic Engineering Core, CAD Kernel, 3D Workspace, Reporting, Database, and Verification Audit (Read-Only / Non-Destructive)

---

## 1. Executive Technical Summary

Quantum MechAI is a brownfield full-stack mechanical engineering and manufacturing workstation (`mech-copilot` v0.1.0) built with React 18 / TypeScript / Three.js on the frontend, Express 5 / Node.js (`v24.13.0` local, `22.x` target) / `node:sqlite` on the backend, and an isolated Python 3.12 + OpenCASCADE (`OCP`) worker for B-rep STEP/IGES inspection.

**Key Architectural Findings:**

1. **Deterministic Engineering Core is Substantial (`VERIFIED IMPLEMENTED` for 8 domains, `MISSING` for 10+ classical machine elements):** `src/engineering/` contains genuine, unit-normalized, independently tested deterministic modules for solid circular shafts (torsion, bending, combined Von Mises/Tresca bisection, deflection, power), ISO 281 / ISO 76 rolling bearings, ISO 21771-1 / DIN 3990-style spur/helical gear geometry & mesh forces, DIN 6885-1 parallel keys & DIN 7190-1 interference fits, Marin/Goodman/Soderberg fatigue & Neuber notch sensitivity, Euler-Bernoulli 1D beam modal/critical-speed/ISO 21940-11 balancing, ISO 286-1/286-2 limits & fits + 1D tolerance stack-up, and GD&T validation. However, **hollow shafts, bevel/worm gears, splines, couplings, springs, bolted joints, belt/chain drives, brakes, and flywheels are `MISSING`**.
2. **Agentic Copilot Uses Real Guarded Tools (`IMPLEMENTED, NOT VERIFIED` end-to-end with live LLMs):** `geminiProvider.ts`, `openaiProvider.ts`, and `offlineProvider.ts` route tool calls through `executeGuardedTool()` (`server/services/toolExecutionService.ts`) with Zod schema validation, RBAC (`READ_ONLY`, `REVERSIBLE`, `HIGH_IMPACT`), approval gates, and `EngineeringResultVerifier` (`server/services/engineeringResultVerifier.ts`). However, **140+ tools** exist across `engineeringTools.ts` and `domainToolsExtension.ts` with duplicated/aliased names (e.g. `run_full_shaft_analysis` vs `run_complete_shaft_analysis`), and **fallback/default parameter injection** (`diameter: 45` vs `47`, `force: 2500` vs `12000`) differs across `AppContext.tsx`, `analysisService.ts`, `engineeringAgent.ts`, and `offlineProvider.ts` (a **P0** silent-assumption risk).
3. **CAD Kernel Split (`VERIFIED IMPLEMENTED` for B-rep Ingestion/Inspection, `MISSING` for Parametric B-rep Generation & STEP Export):** An actual OpenCASCADE (`OCP`) kernel exists in `server/workers/.venv` and runs via `server/workers/cad_geometry_worker.py` + `server/services/cadProcessors/ocpBridge.ts`. **However, it is strictly a read-only ingestion/inspection/tessellation pipeline for uploaded STEP/IGES files.** The application **cannot** generate new parametric B-rep solids via OpenCASCADE, **cannot** export STEP/IGES files, and `EngineeringViewport3D.tsx` renders Three.js primitives (`CylinderGeometry`, etc.) directly from `designParams` in the browser rather than from persisted `cad_models` revisions.
4. **Reporting Recomputes Live Parameters Instead of Reading Immutable Calculation Snapshots (`PARTIALLY IMPLEMENTED`):** `ReportService.compileProjectReport()` (`server/services/reportService.ts`) does not read persisted `analysis_runs` / `analysis_results`. Instead, it recomputes `calculateFullShaftAnalysis()` from `project.parameters` (with silent defaults), hardcodes `failureCriterion: 'Von Mises (Maximum Distortion Energy)'` (line 250) and `fatigueLife: 1e7` (line 33), silently maps `'Not checked'` verification status to `'Warning'` (line 253), and lacks any `cad_models` revision link.
5. **Auth Gate Bypassed in Frontend (`BROKEN` / `P0` Security & UX Mismatch):** `src/App.tsx` (line 70) bypasses `<AuthGate />` (`// Login gate temporarily bypassed so the workstation opens directly`), while `server/app.ts` (lines 79–94) enforces `requireAuth` on all `/api/*` routes (returning HTTP 401 without a token).

---

## 2. Actual Repository Architecture

- **Runtime & Tooling:** Node.js `v24.13.0` (declared `engines.node: "22.x"` in `package.json`), npm `11.6.2`, TypeScript `^5.7.3`, Vite `^6.0.7`, `tsx` `^4.23.15` for server dev and `node:test` execution, `esbuild` for Vercel serverless bundling (`npm run build:vercel` -> `api/_bundle.mjs`).
- **Git State (at audit time):** Branch `main` (HEAD `0753104`), with uncommitted modifications in `package.json`, `server/db/migrations.ts`, `server/routes/production.ts`, `src/pages/ProductionPage.tsx`, `src/services/productionApi.ts`, and untracked files `api/index.mjs`, `server/db/migration024.ts`, `server/services/production/manufacturingHandoffPacketService.ts`, `server/__tests__/prompt23ManufacturingHandoffPacketAcceptance.test.ts`.
- **Entry Points:**
  - Frontend SPA: `index.html` -> `src/main.tsx` -> `src/App.tsx` (`AppProvider`, `ThemeProvider`).
  - Backend API: `server/index.ts` -> `server/app.ts` (Express 5 on `PORT=3001`).
  - Serverless API: `vercel.json` -> `api/index.js` / `api/_entry.ts` -> `server/app.ts`.
  - CAD Geometry Worker: `server/workers/cad_geometry_worker.py` invoked via `spawn`/`spawnSync` in `server/services/cadProcessors/ocpBridge.ts` using `server/workers/.venv/Scripts/python.exe`.
- **Environment Configuration (`.env.example`):** `PORT`, `NODE_ENV`, `FRONTEND_URL`, `LLM_PROVIDER` (`gemini`/`openai`/`offline`), `GEMINI_API_KEY`, `GEMINI_MODEL`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `VITE_API_URL`.

---

## 3. Frontend and Backend Inventory

### A. Frontend (`src/`)
- **Routing (`src/App.tsx`):** State-switched `activePage` across **29 pages** (no URL router):
  - **Connected to Backend APIs (19 pages):** `DashboardPage`, `ProjectsPage`, `ProjectFilesPage`, `MaterialsPage`, `ManufacturingResourcesPage`, `ProcessPlanningPage`, `CncSimulationPage`, `ReportsPage`, `ProductsManagementPage`, `BOMWorkstationPage`, `IndustrialPilotPage`, `BenchmarkValidationPage`, `ProductionPage`, `QualityPage`, `InventoryPage`, `ProcurementPage`, `SalesOrdersPage`, `MaintenancePage`, `SettingsPage`.
  - **Client-Side / `AppContext` Only (10 pages — no direct backend API calls):** `DesignWorkspacePage`, `AnalysisPage`, `CalculationsPage`, `BearingsPage`, `ConnectionsPage`, `FatiguePage`, `GdtPage`, `GearsPage`, `TolerancesPage`, `VibrationPage`.
- **State Management:** `src/context/AppContext.tsx` (1,428 lines) holds `activeProject`, `designParams`, `selectedMaterial`, `analysisResults`, `copilotMessages`, `conversationThreads`, `projectComponents`, `persistedAnalyses`, and `designVersions`.
- **Client-Side Calculation Coupling:** `src/data/analysisResults.ts` (`computeAnalysis()`) runs `calculateFullShaftAnalysis()` and Marin/Goodman fatigue directly in the browser for `AppContext`, separate from backend `AnalysisService.executeAndSaveAnalysis()`.

### B. Backend (`server/`)
- **Routes (`server/app.ts`):** 18 route modules mounted under `/api/`:
  - Public: `/api/health`, `/api/auth` (rate-limited).
  - Protected (`requireAuth`): `/api/chat`, `/api/projects` (40+ sub-routes in `server/routes/projects.ts`), `/api/products`, `/api/boms`, `/api/reports`, `/api/files`, `/api/resources`, `/api/process-plans`, `/api/simulations`, `/api/agent`, `/api/audit-logs`, `/api/pilot`, `/api/benchmark`, `/api/admin`, `/api/production`, `/api/supply-chain`.
- **Services (`server/services/`):** 40+ service modules covering projects, versions, components, analyses, CAD ingestion/processors, CAM inspection, CNC simulation, process planning, BOMs, manufacturing resources, cost intelligence, pilot/benchmark, production, supply chain, reports/PDF, auth/RBAC, backups, and agentic orchestration.
- **Separation Assessment:** Business logic and engineering calculations are reasonably separated into `server/services/` and `src/engineering/`, **except** that:
  1. `src/engineering/` is imported across the client/server boundary (`server/services/analysisService.ts`, `server/services/reportService.ts`, `server/tools/engineeringTools.ts` all import from `../../src/engineering/...`).
  2. `server/tools/engineeringTools.ts` (5,813 lines) mixes Zod schemas, tool metadata, and direct service/calculation execution in one monolithic file.

---

## 4. Database Inventory

- **Engine & Persistence (`server/db/client.ts`):** Built-in `node:sqlite` (`DatabaseSync`), `PRAGMA foreign_keys = ON`, `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`. In test mode (`isTestEnvironment()`), defaults to `:memory:`. In workstation mode, stores at external `MechanicalCopilotData/database/mechanical_copilot.db` (importing legacy `data/mech-copilot.db` if present).
- **Migrations:** `server/db/migrations.ts` (migrations 001–007 + seeding) plus `server/db/migration008.ts` through `server/db/migration024.ts` (**24 migrations total**, creating **120+ tables**).
- **Key Engineering & CAD Tables (`server/db/migrations.ts`, `migration017.ts`, `migration010.ts`):**
  - `projects`, `conversations`, `messages`, `design_versions` (snapshots of `parameters`, `factorOfSafety`, `status`, `calculationSummary`).
  - `project_components`, `component_revisions`, `engineering_inputs`, `engineering_parameters`.
  - `analysis_runs`, `analysis_results` (persisted via `AnalysisService.executeAndSaveAnalysis()`).
  - `cad_models` (defined in `migrations.ts`, **unused by `DesignWorkspacePage` or any parametric CAD generator**).
  - `files`, `file_versions`, `file_processing_jobs`, `file_processing_results`, `cad_geometry_analyses`, `cad_recognized_features`, `dfm_inspections`, `dfm_findings`.
  - `reports`, `engineering_documents`, `audit_logs`.
  - `agent_executions`, `tool_executions`, `tool_approval_requests`, `engineering_workflows`, `agentic_workflows`, `agentic_workflow_steps`, `agentic_tool_executions`, `agentic_approvals`, `agentic_project_contexts`, `agentic_workflow_events`.
- **Persistence Gap:** Analyses run from `DesignWorkspacePage` via `AppContext.runAnalysis()` use `computeAnalysis()` in the browser; unless `runProjectAnalysisApi` is explicitly invoked and authenticated, specialty page calculations (gears, bearings, fatigue, vibration, tolerances, GD&T) are **not** persisted to `analysis_runs` by those pages.

---

## 5. Agentic Copilot Audit

**Request Path:** `POST /api/chat` (`server/routes/chat.ts`) -> `processChatRequest()` (`server/services/llm.ts`) -> `processGeminiChat()` / `processOpenAIChat()` / `tryExecuteWorkflowFromChat()` (`copilotWorkflowRouter.ts`) / `processOfflineChat()` (`offlineProvider.ts`) -> `executeGuardedTool()` (`toolExecutionService.ts`) -> `executeEngineeringTool()` (`engineeringTools.ts` / `domainToolsExtension.ts`).

**Audit Findings against the 15 Questions:**
1. **Real tools vs text?** Uses real structured function-calling tools (`geminiFunctionDeclarations`, `engineeringTools`, 140+ tools) routed through `executeGuardedTool()`.
2. **Create real project?** Yes (`create_project` -> `projectService.createProject()`, creates DB row + default conversation thread in `chat.ts` lines 106–122).
3. **Retrieve saved project info?** Yes (`get_project`, `list_projects`, `get_project_inputs`, `get_project_results`, `retrieve_project_history`, `projectContextService.buildControlledProjectContext()`).
4. **Recognize missing inputs?** Partially. System prompts (`geminiProvider.ts` line 29, `openaiProvider.ts` line 27) instruct the LLM to ask; `EngineeringResultVerifier` (`engineeringResultVerifier.ts`) flags `INPUT_INCOMPLETE` when tools return missing inputs. However, **`analysisService.ts` (lines 74–87), `engineeringAgent.ts` (lines 154–166), and `offlineProvider.ts` (lines 69–80) silently inject default parameters** when fields are omitted.
5. **Distinguish unknown vs assumed values?** System prompt in `geminiProvider.ts` (line 35) instructs provenance tagging (`[USER_PROVIDED]`, `[UNVERIFIED_ASSUMPTION]`, etc.), and `projectContextService.ts` tags DB context, **but silent defaults in `analysisService.ts` / `offlineProvider.ts` blur this boundary**.
6. **Structured engineering input?** Yes, Zod schemas in `engineeringTools.ts` validate tool arguments.
7. **Call existing engineering services?** Yes (`analysisService`, `componentService`, `reportService`, `cadIngestionService`, `processPlanningService`, etc.).
8. **Identify correct component module?** `geminiProvider` / `openaiProvider` rely on LLM tool selection across 140+ tools (including duplicate/aliased tool names); `offlineProvider` / `EngineeringAgent` use keyword matching (`query.includes(...)`).
9. **Receive actual calculation results?** Yes, tool JSON outputs are returned to the model and attached as `primaryEngineeringResult` in `geminiProvider.ts` (lines 298–310).
10. **Access CAD generation services?** **NO (`MISSING`).** `regenerate_geometry` / `regenerate_model` only update shaft parameters/metadata; there is no OpenCASCADE parametric solid generator tool. `analyze_cad_geometry` and `recognize_cad_features` only inspect *uploaded* STEP/IGES files.
11. **Save actual results?** Yes when calling `run_complete_shaft_analysis` / `save_design_version` / `create_component_revision`, though many read-only calculation tools (`calculate_torsional_stress`, `calculate_bearing_life_and_loads`, etc.) do not persist `analysis_runs` unless explicitly saved.
12. **Request report from real reporting service?** Yes (`generate_engineering_report` -> `reportService.ts`), subject to the `ReportService` snapshot gap noted in Section 11.
13. **Can LLM invent calculation results?** Mitigated by `SYSTEM_PROMPT`, `EngineeringResultVerifier`, and `executeGuardedTool()`, **but not structurally impossible** in free-form prose when `geminiProvider` / `openaiProvider` summarize without a tool call.
14. **Can it bypass engineering validations?** Partially: `executeGuardedTool()` enforces RBAC and approval gates (`HIGH_IMPACT` requires human approval, Copilot self-approval is blocked), **but** silent defaults in `analysisService.ts` can bypass missing-input checks.
15. **Error recovery & execution state?** `toolExecutionService.ts`, `agenticWorkflowOrchestrator.ts`, and `server/index.ts` (`recoverInterruptedWorkflows()`) provide `agent_executions`, `tool_executions`, `tool_approval_requests`, and `PARTIALLY_COMPLETED` recovery.

---

## 6. Deterministic Engineering System Audit

The engineering core resides in `src/engineering/` and `src/standards/`, shared by both frontend and backend.
- **Unit System (`src/engineering/units.ts`):** Explicit `ValueWithUnit<T>` converters (`toMeters`, `toNewtonMeters`, `toPascals`, `toNewtons`, `toWatts`) normalizing to SI base units (`m`, `N·m`, `Pa`, `N`, `W`).
- **Input Validation (`src/engineering/validation/inputValidation.ts`):** `validateShaftInputs()` rejects `NaN`, `<= 0` for diameter/length/safetyFactor/Sy/E, `< 0` for torque/force/rpm, and emits slenderness (`L/d > 50`) and speed (`> 50000 RPM`) warnings.
- **Material Provenance (`src/data/materials.ts`, `server/services/resourceService.ts`):** Materials carry `sourceCitation` (ASM Handbook, ASTM standards), `verificationStatus`, `assumptions`, and `limitations`.
- **Standards Registry (`src/standards/registry.ts`):** Explicitly separates `verified` software implementations (e.g. DIN 6885-1, DIN 7190-1, ISO 281, ISO 76, ISO 286-1/2, ISO 21771-1) from `unverified`/reference-only standards (e.g. ISO 6336, ISO 16281, DIN 7190-2, withdrawn ASME B106.1M).

---

## 7. Component Formula Inventory

| Component / Domain | Implementation Files | Implemented Equations & Methods | Units | Validation & Limits | Status |
|---|---|---|---|---|---|
| **Solid Circular Shaft** | `src/engineering/calculations/shaft.ts`, `torsion.ts`, `bending.ts`, `combinedStress.ts`, `deflection.ts`, `power.ts`, `safetyFactor.ts` | $\tau = 16T/(\pi d^3)$, $\sigma_b = 32M/(\pi d^3)$ ($M_{max}=FL/4$), Von Mises $\sqrt{\sigma_b^2+3\tau^2}$, Tresca $\sqrt{\sigma_b^2+4\tau^2}$, $\delta = FL^3/(48EI)$, bounded bisection $d_{min}$ ($10^{-8}$ m tol) | SI (`mm`, `N·m`, `N`, `MPa`, `GPa`, `kW`) | `validateShaftInputs()`; simply-supported midspan point load only; no axial load or shear deflection | **VERIFIED IMPLEMENTED** |
| **Hollow Shafts** | — | None found | — | — | **MISSING** |
| **Rolling Bearings** | `src/engineering/bearings/ratingLife.ts`, `equivalentLoad.ts`, `reactions.ts`, `staticRating.ts`, `catalogData.ts` | ISO 281:2007 $L_{10}=(C/P)^p$ ($p=3$ ball, $10/3$ roller), $L_{10h}=10^6/(60n)\cdot(C/P)^p$, $P=XF_r+YF_a$, ISO 76:2006 $s_0=C_0/P_0$, 3D statics reactions | `N`, `RPM`, `hours`, `mm` | Rejects $C \le 0$; handles $P=0$; explicitly excludes ISO 16281 modified life & $a_{ISO}$ lubrication factor | **VERIFIED IMPLEMENTED** |
| **Spur & Helical Gears** | `src/engineering/gears/gearPair.ts`, `geometry.ts`, `kinematics.ts`, `meshForces.ts`, `shaftIntegration.ts` | ISO 21771-1:2024 involute geometry, Newton-Raphson `solveInv`, contact ratio, center distance, mesh forces ($F_t, F_r, F_a$) | `mm`, `deg`, `N`, `N·m`, `RPM` | Checks module, pressure angle, helix angle & opposite hand; ISO 6336 tooth bending/contact rating explicitly unverified/deferred | **VERIFIED IMPLEMENTED** (Geometry/Loads); **MISSING** (ISO 6336 Strength) |
| **Bevel & Worm Gears** | — | None found | — | — | **MISSING** |
| **Keys & Interference Fits** | `src/engineering/connections/keyEngine.ts`, `interferenceFit.ts`, `thermalAssembly.ts` | DIN 6885-1 parallel key table + shear/bearing crushing; DIN 7190-1 Lamé thick-walled shrink/press fit + thermal assembly | `mm`, `N·m`, `MPa`, `°C` | Finite/positive checks; provisional fallback for out-of-range shaft diameters ($<10$ or $>130$ mm) | **VERIFIED IMPLEMENTED** |
| **Splines & Couplings** | — | None found | — | — | **MISSING** |
| **Fatigue & Stress Conc.** | `src/engineering/fatigue/fatigueEvaluation.ts`, `marinFactors.ts`, `notchSensitivity.ts`, `stressConcentration.ts` | Shigley Marin factors ($k_a, k_b, k_c, k_d, k_e$), Peterson/Neuber $K_f = 1 + q(K_t - 1)$, Goodman/Soderberg/Gerber, Basquin S-N | `MPa`, `mm`, `cycles` | Explicit empirical vs catalog S-N provenance (`dataSource`); assumes rotating bending + steady torsion in `analysisResults.ts` | **VERIFIED IMPLEMENTED** |
| **Vibration / Critical Speed** | `src/engineering/vibration/criticalSpeed.ts`, `eigensolver.ts`, `matrixAssembly.ts`, `balancing.ts`, `imbalanceResponse.ts` | 1D Euler-Bernoulli FEM modal eigensolver, Rayleigh/Dunkerley bounds, Jeffcott unbalance response, ISO 21940-11 rigid-rotor balancing | `RPM`, `Hz`, `mm`, `g·mm` | Rejects non-positive speed/invalid range; explicitly omits gyroscopic coupling & hydrodynamic oil-film coefficients | **VERIFIED IMPLEMENTED** |
| **Tolerances & GD&T** | `src/engineering/tolerances/iso286Engine.ts`, `stackUpEngine.ts`, `src/engineering/gdt/validator.ts` | ISO 286-1/286-2 IT grades & fundamental deviations, 1D worst-case & RSS stack-up, ASME Y14.5 / ISO 1101 GD&T datum/frame rules | `mm`, `μm` | Rejects empty chains; validates datum precedence & material condition modifiers | **VERIFIED IMPLEMENTED** |
| **Springs, Bolts, Belts, Chains, Brakes, Flywheels** | — | None found | — | — | **MISSING** |

---

## 8. Engineering Validation Assessment

- **Level 1 (Software Correctness):** Strong. `npx tsc --noEmit` passes with 0 errors; `npm run test:engineering` passes 197/197 tests across 52 suites.
- **Level 2 (Engineering Correctness):** Strong for the 8 implemented domains. `src/engineering/__tests__/verification.test.ts` (14 benchmarks A–N), `bearings.test.ts`, `vibration.test.ts` (14 Euler-Bernoulli/Jeffcott/ISO 21940-11 benchmarks), `gear_geometry.test.ts`, `shaft_hub_connections.test.ts`, `stress_concentration_fatigue.test.ts`, `tolerances_fits.test.ts`, and `standards.test.ts` verify analytical closed-form solutions, unit conversions, boundary conditions, and explicitly document omissions.
- **Level 3 (Geometry Correctness):** **Split.** Uploaded STEP/IGES B-rep files are checked via `BRepCheck_Analyzer` in `cad_geometry_worker.py` (`isValidBrep`, open/closed shells). Generated shaft models (`EngineeringViewport3D.tsx`, `drawingGeometry.ts`) use heuristic proportions (`journalDia = mainDia * 0.9`, `keywayWidth = mainDia * 0.25`) and **have no B-rep solid validation**.
- **Level 4 (System Integration):** `server/__tests__/` exercises API, DB, auth, workflows, CAD ingestion, CAM, simulation, and reporting.
- **Level 5 (Industrial Verification):** Framework tables exist (`pilot_validation_*`, `benchmark_*` in migrations 015–016), **UNVERIFIED** against real external customer/test-rig data in this audit.

---

## 9. CAD Kernel and Geometry Audit

| Capability | Actual Implementation | Status |
|---|---|---|
| **CAD File Reading (STEP/IGES)** | `server/services/cadIngestionService.ts` + `stepIgesProcessor.ts` + `ocpBridge.ts` + `server/workers/cad_geometry_worker.py` (Python `OCP`: `STEPControl_Reader`, `IGESControl_Reader`) | **VERIFIED IMPLEMENTED** |
| **Mesh / DXF / G-code Reading** | `meshProcessor.ts` (STL/OBJ), `dxfProcessor.ts`, `gcodeProcessor.ts` | **VERIFIED IMPLEMENTED** |
| **B-rep Geometry Inspection & Validation** | `cad_geometry_worker.py`: `BRepCheck_Analyzer`, `BRepGProp`, `BRepMesh_IncrementalMesh`, wall thickness ray-casting, feature recognition | **VERIFIED IMPLEMENTED** (for uploaded files) |
| **Parametric B-rep Model Generation** | `cad_geometry_worker.py` has **no** `BRepPrimAPI` / solid creation; `cad_models` table is unused by generation | **MISSING** |
| **STEP / IGES CAD Export** | No `STEPControl_Writer` or `IGESControl_Writer` in `cad_geometry_worker.py` (only `generateOcpFixtures.py` test fixture generator uses `STEPControl_Writer`) | **MISSING** |
| **2D Orthographic Drawing & SVG/DXF Export** | `src/engineering/drawing/drawingGeometry.ts`, `dimensionGenerator.ts`, `exportDrawing.ts`, `server/services/drawingExportService.ts` | **VERIFIED IMPLEMENTED** (heuristic shaft proportions) |
| **FEA Analysis** | No 3D FEA solver; only 1D analytical beam/torsion & 1D Euler-Bernoulli modal FEM (`eigensolver.ts`) | **MISSING** (3D FEA) |

---

## 10. Three.js Workspace Audit

- **`src/components/cad/EngineeringViewport3D.tsx` (1,612 lines):** Renders a parametric stepped shaft, left/right journals, gear hub, left/right bearings, and keyway slot using Three.js `CylinderGeometry` / `ExtrudeGeometry` / `MeshStandardMaterial` directly from `designParams` (`diameter`, `length`), plus SVG projected dimensions and view presets (`Iso`, `Front`, `Top`, `Side`, `Back`, `Bottom`).
  - **Limitation:** Displayed geometry is **purely frontend-synthesized demonstration/parametric Three.js meshes**, NOT tessellated from an OpenCASCADE B-rep solid and NOT linked to a `cad_models` revision ID or `analysis_runs` snapshot ID.
- **`src/components/cad/UploadedCadViewport3D.tsx`:** Renders tessellated meshes (`viewerPayload`) produced by `cad_geometry_worker.py` / `meshProcessor.ts` for uploaded STEP/IGES/STL/OBJ files, supporting face selection and feature highlighting.
- **Assembly Kinematics (`src/utils/assemblyKinematicsEngine.ts`, `defaultDemoAssembly.ts`, `AssemblyJointEditor.tsx`):** Deterministic kinematic playback with revolute/prismatic joint limits and gear tooth-ratio coupling (tested in `assemblyKinematicsEngine.test.ts`).

---

## 11. Engineering Report Audit

Inspected `server/services/reportService.ts` (476 lines) and `server/services/pdfService.ts` (509 lines):
- **Persistence & Format:** `ReportService` persists reports to the `reports` table with `file_id`, `json_file_id`, SHA-256 `checksum`, `version`, and `results_snapshot`. `PDFWriter` (`pdfService.ts`) builds a deterministic PDF 1.4 byte-stream without LLM text generation.
- **Critical Defects Identified:**
  1. **Not Snapshot-Backed (`P0`):** `compileProjectReport(projectId)` (lines 114–189) **ignores persisted `analysis_runs` / `analysis_results`** and recomputes `calculateFullShaftAnalysis()` live from `project.parameters`.
  2. **Silent Project Fallback (`P0`):** If `projectId` is not found, `compileProjectReport()` (lines 116–136) silently falls back to `all[all.length - 1]` or creates a synthetic project!
  3. **Hardcoded / Overridden Fields (`P0`):** `failureCriterion` is hardcoded to `'Von Mises (Maximum Distortion Energy)'` (line 250) regardless of `params.criterion`; `fatigueLife` is hardcoded to `1e7` in `toVerificationAnalysisResult()` (line 33); `'Not checked'` verification status is silently coerced to `'Warning'` (line 253).
  4. **Missing Traceability Links:** No `cad_models` revision ID, no solver version in `traceability`, and no human engineer approval signature record.

---

## 12. Existing Data Contracts

- **Frontend / Shared (`src/types/index.ts`, `src/engineering/types/engineering.ts`):** `DesignParameters`, `Material`, `AnalysisResult`, `CompositeShaftAnalysisInputs`, `CompositeShaftAnalysisResult`, `ValueWithUnit<U>`.
- **Backend (`server/schemas/manufacturingSchemas.ts`, `server/tools/engineeringTools.ts`, `server/services/providers/types.ts`):** Zod schemas per tool, `LLMProviderResult`, `ToolExecutionLogEntry`, `ProposedEngineeringChange`, `ToolVerificationReport` (`engineeringResultVerifier.ts`).
- **Gap:** `DesignParameters` is a shaft-centric flat bag (`diameter`, `length`, `torque`, `force`, `rpm`, `safetyFactor`, `temperature`, `criterion`, `deflectionLimitRatio`) with no explicit unit metadata per field, no provenance tag (`user_provided` vs `assumed`), and no generic component-type discriminator.

---

## 13. Architecture Separation Assessment

| Layer | Existing Modules | Duplication / Boundary Violations |
|---|---|---|
| **1. Agentic Copilot** | `routes/chat.ts`, `services/llm.ts`, `providers/*`, `engineeringAgent.ts`, `copilotWorkflowRouter.ts`, `toolExecutionService.ts` | `offlineProvider.ts` and `engineeringAgent.ts` duplicate intent routing; `engineeringTools.ts` (5,813 lines) mixes schemas + execution; silent defaults in `offlineProvider` & `engineeringAgent`. |
| **2. Engineering App Services** | `analysisService.ts`, `componentService.ts`, `projectService.ts`, `versionService.ts`, `resourceService.ts` | `AppContext.tsx` + `src/data/analysisResults.ts` bypass Layer 2 for 10 frontend engineering pages; `analysisService.ts` silently injects defaults (`force: 2500`). |
| **3. Deterministic Engineering Core** | `src/engineering/*`, `src/standards/*` | Lives under `src/` (frontend root) and is imported via relative `../../src/engineering/...` by backend services. Should be treated as a shared workspace package/module without UI dependencies. |
| **4. CAD Geometry System** | `cadIngestionService.ts`, `cadProcessors/ocpBridge.ts`, `server/workers/cad_geometry_worker.py` | Handles ingestion/inspection only. `cad_models` table is orphaned from parametric generation; no STEP export. |
| **5. 3D Engineering Workspace** | `EngineeringViewport3D.tsx`, `UploadedCadViewport3D.tsx`, `AssemblyJointEditor.tsx` | `EngineeringViewport3D` generates its own Three.js meshes from `designParams` instead of consuming Layer 4 B-rep tessellations. |
| **6. Engineering Reporting** | `reportService.ts`, `pdfService.ts`, `documentService.ts` | Recomputes Layer 3 directly instead of reading immutable `analysis_runs` snapshots; lacks CAD revision & approval links. |
| **Shared Data Foundation** | `server/db/client.ts`, `migrations.ts`, `migration008–024.ts` | 120+ tables; solid transactional/WAL/FK foundation, but `cad_models` and `engineering_inputs` are under-integrated with the UI. |

---

## 14. Engineering and Software Test Results

Executed safe, non-destructive verification commands on 2026-12-03:

1. **TypeScript Typecheck:**
   - Command: `npx tsc --noEmit`
   - Exit Code: `0` (0 errors)
2. **Engineering Core Unit & Benchmark Suite:**
   - Command: `npm run test:engineering`
   - Exit Code: `0`
   - Summary: **197 tests passed, 0 failed, 0 skipped** across **52 suites** (2,452.8 ms). Covers Prompt 04 acceptance, shaft statics/combined stress/bisection, ISO 281/76 bearings, ISO 21771-1 gears, DIN 6885-1/7190-1 connections, Marin/Goodman fatigue, Euler-Bernoulli vibration/ISO 21940-11 balancing, ISO 286 tolerances, GD&T, 2D drawing geometry/dimensions/verification, and standards registry integrity.
3. **Frontend Service & Kinematics Suite:**
   - Command: `npm run test:frontend`
   - Exit Code: `0`
   - Summary: **35 tests passed, 0 failed, 0 skipped** across **13 suites** (1,005.9 ms). Covers API clients (`chatApi`, `versionApi`, `manufacturingApi`, `resourceApi`, `cadFilesApi`, `benchmarkApi`), `simulationPlaybackEngine`, `defaultDemoAssembly`, and `assemblyKinematicsEngine`.
4. **Server Integration Suite (`npm run test:server`):**
   - Command: `npm run test:server` (`tsx --test --test-concurrency=1` across 39 server test files using `:memory:` SQLite)
   - Exit Code: `1`
   - Summary: **224 tests passed, 2 failed, 0 skipped** across **90 suites** (443,709.1 ms).
   - **Failure Details:** Both failures occurred in the untracked WIP test file `server/__tests__/prompt23ManufacturingHandoffPacketAcceptance.test.ts`:
     - Test 2 (`line 128` / `149`): Expected HTTP `403` on unauthorized/cross-workspace access check, received `200`.
     - Test 3 (`line 152` / `211`): Expected HTTP `201` when linking analysis/CAD/process plan to handoff packet, received `500`.

---

## 15. P0 to P3 Risk Register

| ID | Priority | Problem & Actual Evidence | Affected Modules | Risk / Consequence | Recommended Correction |
|---|---|---|---|---|---|
| **R-01** | **P0** | **Silent default parameter injection with conflicting values:** `AppContext.tsx:63-74` (`force: 12000`), `analysisService.ts:74-87` (`force: 2500`), `offlineProvider.ts:69-80` (`diameter: 47`). | `AppContext.tsx`, `analysisService.ts`, `offlineProvider.ts`, `engineeringAgent.ts`, `reportService.ts` | Different subsystems produce different stresses/FoS for the same incomplete project; violates deterministic reproducibility. | Remove silent defaults from backend calculation/report services; require explicit inputs or return `INPUT_INCOMPLETE` with missing field list. |
| **R-02** | **P0** | **Report generator recomputes live params & hardcodes verification fields:** `reportService.ts:33,115-189,250,253` ignores `analysis_runs`, falls back to another project if `projectId` missing, hardcodes `fatigueLife: 1e7` and `Von Mises`, coerces `'Not checked'` to `'Warning'`. | `server/services/reportService.ts` | Official PDF/JSON engineering reports can misstate failure criterion, fatigue life, verification status, or even report on the wrong project. | Bind `ReportService` to an immutable `analysis_runs` snapshot + explicit `projectId` (404 if missing); never coerce `'Not checked'` to `'Warning'`. |
| **R-03** | **P0** | **AuthGate bypassed in frontend while backend enforces `requireAuth`:** `src/App.tsx:70` comments out `AuthGate`, while `server/app.ts:79-94` requires valid bearer/cookie session. | `src/App.tsx`, `server/app.ts`, `server/middleware/auth.ts` | Unauthenticated workstation users hit HTTP 401 on all API routes, silently falling back to browser-only state without persistence. | Restore `AuthGate` or implement explicit `local_workstation` session bootstrap in `/api/auth`. |
| **R-03b** | **P0** | **Uncommitted Manufacturing Handoff Packet WIP fails RBAC (`200 !== 403`) and packet creation (`500 !== 201`):** Observed in `npm run test:server` (`prompt23ManufacturingHandoffPacketAcceptance.test.ts`). | `server/routes/production.ts`, `server/services/production/manufacturingHandoffPacketService.ts`, `server/db/migration024.ts` | Unauthorized/cross-workspace access returns 200 instead of 403 and packet creation throws 500. | Fix workspace/RBAC guard and 500 error in `manufacturingHandoffPacketService.ts` / `production.ts` before committing WIP. |
| **R-04** | **P1** | **No parametric B-rep CAD generation or STEP/IGES export:** `cad_geometry_worker.py` only reads/inspects uploaded files; `EngineeringViewport3D.tsx` synthesizes browser Three.js primitives; `cad_models` table unused for generation. | `cad_geometry_worker.py`, `ocpBridge.ts`, `EngineeringViewport3D.tsx` | Calculated designs cannot be exported as valid B-rep STEP/IGES solids or verified with `BRepCheck_Analyzer`. | Add parametric OCP solid builder + `STEPControl_Writer` commands to `cad_geometry_worker.py`, persist in `cad_models`, and stream tessellation to `EngineeringViewport3D`. |
| **R-05** | **P1** | **10 specialty engineering pages run client-side only without backend persistence:** `BearingsPage`, `GearsPage`, `ConnectionsPage`, `FatiguePage`, `VibrationPage`, `TolerancesPage`, `GdtPage`, `CalculationsPage`, `AnalysisPage`, `DesignWorkspacePage`. | `src/pages/*`, `src/context/AppContext.tsx` | Specialty calculations are not persisted to `analysis_runs` or traceable in reports/audit logs. | Route specialty calculations through `AnalysisService` endpoints (`POST /api/projects/:id/analyses`) and persist snapshots. |
| **R-06** | **P1** | **Heuristic 2D/3D shaft proportions disconnected from component engines:** `drawingGeometry.ts:34-47` uses `mainDia * 0.9`, `mainDia * 0.25` instead of `DIN 6885-1` (`keyEngine.ts`) or selected bearing/gear dimensions. | `src/engineering/drawing/drawingGeometry.ts`, `EngineeringViewport3D.tsx` | Drawing/3D keyway and journal geometry may disagree with `ConnectionsPage` / `BearingsPage` calculations. | Drive `ShaftGeometryModel` from validated component calculation outputs. |
| **R-07** | **P2** | **Monolithic `engineeringTools.ts` (5,813 lines) & duplicated tool aliases:** e.g., `run_full_shaft_analysis` vs `run_complete_shaft_analysis`, `calculate_required_diameter` vs `calculate_required_shaft_diameter`. | `server/tools/engineeringTools.ts`, `domainToolsExtension.ts` | Increases LLM tool-selection ambiguity and maintenance burden. | Consolidate canonical tool names and split `engineeringTools.ts` by domain. |
| **R-08** | **P2** | **Node engine mismatch:** `package.json` specifies `node: "22.x"`, local environment runs `v24.13.0` (`ExperimentalWarning: SQLite`). | `package.json` | Potential subtle behavior differences in `node:sqlite` between Node 22 and 24. | Align CI/local Node version or test explicitly on Node 22.x. |
| **R-09** | **P3** | **Missing classical mechanical element modules:** Hollow shafts, bevel/worm gears, splines, couplings, springs, bolted joints, belts, chains, brakes, flywheels, ISO 6336 gear rating. | `src/engineering/*` | Limits product scope to solid shafts, spur/helical gear geometry, parallel keys/fits, bearings, and 1D rotor dynamics. | Implement incrementally in Layer 3 following existing `src/engineering/` pattern with independent benchmarks. |

---

## 16. Verified Capability Matrix

| Capability | Status | Evidence |
|---|---|---|
| Solid circular shaft stress, deflection & bisection sizing | **VERIFIED IMPLEMENTED** | `src/engineering/calculations/shaft.ts`, `verification.test.ts` (14 benchmarks pass) |
| Rolling bearing ISO 281 / ISO 76 analysis | **VERIFIED IMPLEMENTED** | `src/engineering/bearings/*`, `bearings.test.ts` |
| Spur/helical gear ISO 21771-1 geometry & mesh loads | **VERIFIED IMPLEMENTED** | `src/engineering/gears/*`, `gear_geometry.test.ts` |
| ISO 6336 gear tooth strength / pitting rating | **MISSING** | Explicitly deferred in `src/standards/registry.ts` |
| DIN 6885-1 keys & DIN 7190-1 interference fits | **VERIFIED IMPLEMENTED** | `src/engineering/connections/*`, `shaft_hub_connections.test.ts` |
| Marin / Goodman fatigue & Neuber notch sensitivity | **VERIFIED IMPLEMENTED** | `src/engineering/fatigue/*`, `stress_concentration_fatigue.test.ts` |
| 1D Euler-Bernoulli critical speed & ISO 21940-11 balancing | **VERIFIED IMPLEMENTED** | `src/engineering/vibration/*`, `vibration.test.ts` |
| ISO 286 tolerances & ASME Y14.5 / ISO 1101 GD&T | **VERIFIED IMPLEMENTED** | `src/engineering/tolerances/*`, `src/engineering/gdt/*` |
| Hollow shafts, bevel/worm gears, springs, bolts, belts, brakes | **MISSING** | Absent from `src/engineering/` |
| Guarded Agentic Copilot tool execution & RBAC | **IMPLEMENTED, NOT VERIFIED** (live LLM) | `geminiProvider.ts`, `openaiProvider.ts`, `toolExecutionService.ts` |
| STEP/IGES B-rep ingestion, inspection & tessellation (OCP) | **VERIFIED IMPLEMENTED** | `cad_geometry_worker.py`, `ocpBridge.ts`, `cadIngestion.test.ts` |
| Parametric B-rep CAD generation & STEP/IGES export | **MISSING** | No `BRepPrimAPI` / `STEPControl_Writer` in `cad_geometry_worker.py` |
| 3D Three.js Workspace (Parametric Shaft) | **PARTIALLY IMPLEMENTED** (UI mesh only) | `EngineeringViewport3D.tsx` renders local Three.js primitives, not OCP B-rep |
| 2D Orthographic SVG/DXF Drawing & 9-pt Verification | **VERIFIED IMPLEMENTED** | `src/engineering/drawing/*`, `verify-prompt4-acceptance.ts` |
| Engineering PDF/JSON Report from immutable snapshots | **PARTIALLY IMPLEMENTED** | `reportService.ts` recomputes live params & hardcodes fields |
| Workstation AuthGate + Backend `requireAuth` integration | **BROKEN** | `AuthGate` bypassed in `src/App.tsx:70` while `server/app.ts` enforces `requireAuth` |

---

## 17. Proposed Target Architecture

Retain the existing modular monolith (Express + SQLite + shared TypeScript Engineering Core + Python OCP worker) without adding microservices, enforcing strict boundaries:

1. **Layer 1 — Agentic Copilot (`server/services/providers/`, `engineeringAgent.ts`, `copilotWorkflowRouter.ts`):** Natural language understanding, missing-input questioning, canonical tool orchestration, and result explanation. Never computes authoritative engineering values or invents defaults.
2. **Layer 2 — Engineering Application Services (`server/services/analysisService.ts`, `componentService.ts`, `projectService.ts`, `versionService.ts`):** Typed Zod validation, explicit missing-input rejection (`INPUT_INCOMPLETE`), material lookup without silent fallback, orchestration of Layer 3, and persistence of immutable `analysis_runs`.
3. **Layer 3 — Deterministic Engineering Core (`packages/engineering-core` or `src/engineering/` + `src/standards/`):** Pure, side-effect-free TypeScript physics/standards modules with SI normalization and explicit assumptions/limitations. Zero UI or DB dependencies.
4. **Layer 4 — CAD Geometry System (`server/services/cadProcessors/ocpBridge.ts`, `server/workers/cad_geometry_worker.py`, `cad_models`):** Owns both B-rep ingestion *and* parametric B-rep solid generation (`BRepPrimAPI`), `BRepCheck_Analyzer` validation, tessellation export, STEP/IGES export (`STEPControl_Writer`), and `cad_models` revision persistence.
5. **Layer 5 — 3D Engineering Workspace (`EngineeringViewport3D.tsx`, `UploadedCadViewport3D.tsx`):** Consumes Layer 4 tessellated B-rep geometry + `cad_models` revision metadata and `analysis_runs` overlay data.
6. **Layer 6 — Engineering Reporting (`reportService.ts`, `pdfService.ts`):** Reads **only** persisted `analysis_runs`, `cad_models` revisions, `engineering_inputs`, and human approval records (`tool_approval_requests` / `pilot_engineer_reviews`). Never recomputes or coerces missing verification.
7. **Shared Data Foundation (`server/db/`):** Single source of truth linking `projects` -> `project_components` -> `component_revisions` -> `engineering_inputs` -> `analysis_runs` -> `cad_models` -> `reports` -> `audit_logs`.

---

## 18. Proposed Interface Contracts

*(Conceptual contracts aligned to existing repository naming; fields marked `[PROPOSED]` do not yet exist.)*

- **EngineeringCalculationRequest (`POST /api/projects/:id/analyses`):**
  - Existing: `projectId`, `componentId`, `componentRevision`, `projectVersionId`, `analysisType`, `calculationMethod`, `parameters`
  - `[PROPOSED]`: `solverVersion: string`, `units: Record<string, string>`, `inputProvenance: Record<string, 'user_provided' | 'imported' | 'confirmed_assumption'>`, `strictValidation: boolean` (reject missing required inputs instead of defaulting).
- **EngineeringCalculationResult (`AnalysisRunRecord`):**
  - Existing: `id`, `projectId`, `componentId`, `calculationEngineVersion`, `calculationMethod`, `assumptions`, `materialSnapshot`, `inputsSnapshot`, `resultsSnapshot`, `status`, `overallSummary`
  - `[PROPOSED]`: `equationsUsed: string[]`, `intermediateValues: Record<string, { value: number; unit: string }>`, `failedChecks: string[]`, `verificationStatus: 'PASS' | 'WARNING' | 'FAIL' | 'INCOMPLETE'`, `missingInputs: string[]`.
- **CadGenerationRequest (`[PROPOSED]` `POST /api/projects/:id/cad/generate`):**
  - `[PROPOSED]`: `projectId`, `componentId`, `analysisRunId`, `geometryType: 'stepped_shaft' | 'gear' | 'assembly'`, `parametricDimensions: Record<string, number>`, `unit: 'mm'`, `exportFormats: Array<'STEP' | 'IGES' | 'GLTF' | 'MESH_JSON'>`.
- **CadGenerationResult (`cad_models` row):**
  - Existing: `id`, `project_id`, `component_id`, `version_id`, `model_type`, `geometry_data`, `file_path`, `metadata`
  - `[PROPOSED]`: `analysis_run_id: string`, `brep_valid: boolean`, `brep_issues: string[]`, `step_file_id: string | null`, `tessellation_file_id: string | null`, `kernel_version: string`.
- **EngineeringReportRequest (`POST /api/projects/:id/reports`):**
  - Existing: `projectId`, `analysisRunId`, `projectVersionId`
  - `[PROPOSED]`: `cadModelId: string | null`, `verificationRecordIds: string[]`, `templateVersion: string`, `requireVerifiedSnapshot: boolean`.

---

## 19. Recommended Development Roadmap

1. **Milestone 1 (Foundation Integrity & Contracts — P0 Fixes):**
   - Restore auth flow (`AuthGate` / local workstation bootstrap).
   - Eliminate conflicting silent defaults in `analysisService.ts`, `offlineProvider.ts`, `engineeringAgent.ts`, and `reportService.ts`; enforce `INPUT_INCOMPLETE` when required inputs are absent.
   - Refactor `ReportService.compileProjectReport()` to read immutable `analysis_runs` snapshots, remove hardcoded `fatigueLife`/`Von Mises` overrides, remove silent project fallback, and preserve `'Not checked'` status.
2. **Milestone 2 (CAD Kernel Generation & 3D Workspace Binding — P1):**
   - Extend `cad_geometry_worker.py` with parametric OCP shaft/gear solid builders (`BRepPrimAPI`), `BRepCheck_Analyzer` validation, and `STEPControl_Writer` export.
   - Persist generated models in `cad_models` linked to `analysis_runs`, and update `EngineeringViewport3D.tsx` to display kernel-validated geometry + revision metadata.
3. **Milestone 3 (Full Engineering Persistence & Copilot Consolidation — P1/P2):**
   - Wire all 10 specialty engineering pages (`BearingsPage`, `GearsPage`, `ConnectionsPage`, `FatiguePage`, `VibrationPage`, etc.) to persist `analysis_runs` via `AnalysisService`.
   - Drive `drawingGeometry.ts` from `keyEngine.ts` / bearing / gear outputs instead of heuristic multipliers.
   - Consolidate duplicate tool names and split `engineeringTools.ts` by domain.
4. **Milestone 4 (Extended Mechanical Element Library — P3):**
   - Add hollow shafts, ISO 6336 gear rating, splines, couplings, bolted joints, springs, belt/chain drives, brakes, and flywheels with Level 2 independent benchmarks.

---

## 20. Exact Next Development Milestone

**Milestone 1: Deterministic Data Contracts, Snapshot-Backed Reporting & Auth Alignment**
- **Goal:** Guarantee that no calculation, report, or UI screen silently invents inputs, reports unverified/hardcoded results, or operates unauthenticated against a locked API.
- **Concrete Scope:**
  1. Fix `src/App.tsx` / `server/middleware/auth.ts` workstation auth alignment.
  2. Remove silent parameter defaults and material fallbacks in `server/services/analysisService.ts` and `server/services/reportService.ts`; introduce strict `INPUT_INCOMPLETE` validation.
  3. Rewire `ReportService.compileProjectReport()` to consume persisted `analysis_runs` + `analysis_results` snapshots, remove hardcoded `fatigueLife: 1e7` and `'Von Mises'` strings, and link `cad_models` revision IDs when present.
  4. Add regression tests in `server/__tests__/` verifying that missing inputs return `INPUT_INCOMPLETE`, reports match persisted `analysis_runs` byte-for-byte, and `'Not checked'` verification is never coerced to `'Warning'`.
