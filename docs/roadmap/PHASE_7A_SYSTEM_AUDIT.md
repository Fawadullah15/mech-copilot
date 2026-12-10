# Quantum MechAI: Phase 7A — Full System Architecture Audit and Project Lifecycle Verification

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Commit:** `0dbee71f749c15146e8de597f9c3d30f98f04c25`  
**Audit Date:** 2026-12-10  
**Mode:** Audit and planning only (no broad redesign or feature changes).

---

## 1. Current Architecture
Quantum MechAI is a React + Vite + TypeScript frontend paired with an Express + Node `node:sqlite` backend (`server/app.ts`) and an optional Python OpenCASCADE (`OCP`) CAD geometry worker (`server/workers/cad_geometry_worker.py`).

However, the system currently operates with **two parallel Copilot & calculation pipelines**:
1. **Verified MVP Shaft Static Pipeline (Phases 2–6):**
   - Frontend: `MvpShaftCopilotView.tsx` (inside `CopilotPanel.tsx` "Shaft MVP" tab) + `ShaftStaticCalculatorPanel.tsx` (in `CalculationsPage.tsx`) + `ReportsPage.tsx`.
   - Backend: `POST /api/chat/mvp` → `AgentOrchestrator` (`server/services/agent/agentOrchestrator.ts`) → `GeminiInteractionsProvider` (`store: false`) → `mvpShaftTools.ts` (8 tools) → `runSolidShaftStaticAnalysis` (`src/engineering/shaftStatic/engine.ts`, `v3.0.0-mvp`) → `analysisService.ts` → `reportService.ts`.
2. **Legacy Copilot & Client-Side Calculation Pipeline:**
   - Frontend: `CopilotPanel.tsx` default "Copilot" tab (`POST /api/chat`), `AppContext.tsx` / `DashboardPage.tsx` / `AnalysisPage.tsx` importing `computeAnalysis` from `src/data/analysisResults.ts`.
   - Backend: `server/services/llm.ts` → `server/tools/engineeringTools.ts` (`create_project`, `run_complete_shaft_analysis`, etc.).

---

## 2. Actual Database Schema and Relationships
Inspected live via `runMigrations` (Schema Version **27**, **144 tables** in SQLite):
- **Core Auth & Tenancy:** `users`, `user_sessions`, `workspaces`, `workspace_members`.
- **Project Lifecycle:** `projects` (`workspace_id`, `owner_id`, `parameters_json`, soft-delete flags) → `design_versions`, `project_components`, `component_revisions`.
- **Conversations & Agent State:** `conversations` (`project_id`), `messages` (`conversation_id`), `agent_conversation_state`, `shaft_requirement_drafts` (`fingerprint`, `confirmed_at`), `shaft_calculation_drafts` (`committed_analysis_id`), `tool_executions`, `agent_executions`.
- **Engineering & Persistence:** `engineering_inputs`, `analysis_runs`, `analysis_results`, `materials_catalog`, `resource_sources`.
- **CAD & Reports:** `cad_models` (`project_id`, `analysis_run_id`, `file_id`, `tessellation_file_id`, `validation_status`, `kernel_version`, `volume_mm3`), `reports`, `engineering_documents`, `files`, `file_versions`.

**Finding:** Foreign keys (`PRAGMA foreign_keys = ON`), `SAVEPOINT` transactions (`runInTransaction`), immutable snapshots (`inputs_snapshot`, `results_snapshot`, `material_snapshot`), and `VACUUM INTO` backups are implemented and verified. However, `analysis_runs` staleness tracking checks `projects.parameters_json` and `materials_catalog` (`analysisService.ts:755-772`), **not** `cad_models` revisions.

---

## 3. Project Creation Workflow Findings (Live Reproduction)
Reproduced against disposable SQLite DB (`POST /api/auth/setup` → Copilot call):
1. **Sending `"Create a new project for a 500 Nm transmission shaft running at 1450 RPM."` to `POST /api/chat/mvp` without `projectId`:**
   - **Result:** HTTP **`400`** (`{"error":"Invalid MVP chat request","details":{"projectId":{"_errors":["Invalid input: expected string, received undefined"]}}}`).
   - **UI (`MvpShaftCopilotView.tsx:143`):** Blocks sending when `!activeProject`.
   - **Root Cause:** `mvpChatSchema` (`server/routes/chat.ts:261-265`) requires `projectId` and `mvpShaftTools.ts` has no `create_project` tool.
2. **Sending the same prompt to legacy `POST /api/chat` (`provider: 'offline'`):**
   - **Result:** HTTP `200`, executed legacy `create_project` in `toolExecutionLogs`, but `createdProjectId` is `null` at top-level JSON and uses legacy `engineeringTools.ts` instead of `AgentOrchestrator` / `solid-circular-shaft-static v3.0.0-mvp`.
3. **Once a project IS created (e.g. via `ProblemInputModal` or `POST /api/projects`):**
   - Steps 4–12 and 14–15 of the canonical workflow **work end-to-end** in `Shaft MVP` + `ShaftStaticCalculatorPanel` + `ReportsPage` (verified in `scripts/verify-phase5-browser-e2e.mjs` with live Gemini + browser reload).

---

## 4. Copilot Integration Findings
- **`AgentOrchestrator` (`server/services/agent/agentOrchestrator.ts`):** Solid multi-turn tool loop (`store: false`), strict allowlist, explicit confirmation gate (`POST /api/chat/shaft-drafts/:draftId/confirm` with SHA fingerprint), idempotent `save_calculation_result` (`alreadySaved: true`), and conversation recovery (`GET /api/chat/conversations/:id/state`).
- **Gaps:**
  1. Cannot create a new project from scratch (`mvpChatSchema` requires `projectId`, no `create_project` tool in `mvpShaftTools.ts`).
  2. Cannot trigger CAD generation (`cadGenerationService.generateShaftCadModel`) from `mvpShaftTools.ts`.
  3. Dual Copilot tabs (`Copilot` vs `Shaft MVP`) confuse the canonical user path.

---

## 5. Engineering Calculation Findings & Shaft Coverage Matrix
- **Verified Solver (`src/engineering/shaftStatic/`):** `solid-circular-shaft-static v3.0.0-mvp` is independently verified (`shaft_static_benchmark_p6.test.ts` 8/8 pass, `< 1e-12` rel. error).
- **Material Provenance:** All 10 seeded handbook records (`src/data/materials.ts`, `migration027.ts`) carry typical values and are enforced as `unverified` (`UNVERIFIED` status) until certified minimum-specified / mill-cert evidence is attached.
- **Legacy Client Solver (`src/data/analysisResults.ts`):** `computeAnalysis` is still imported by `AppContext.tsx`, `AnalysisPage.tsx`, and `DashboardPage.tsx`, duplicating server calculations client-side.

### Shaft Coverage Matrix
| Case | Status in `shaftStatic` (`v3.0.0-mvp`) | Status Elsewhere in Repo | Required Reference / Gap |
|---|---|---|---|
| Solid circular shaft (static bending + torsion + von Mises) | **SUPPORTED & VERIFIED** | Legacy `shaft.ts` | Verified vs hand derivation (`< 1e-12`) |
| Power–torque–RPM (`P = 2πnT/60`, 1% check) | **SUPPORTED & VERIFIED** | `power.ts` | Verified |
| Hollow circular shafts | **UNSUPPORTED (Rejected)** | Partial in legacy | Needs $I = \pi(d_o^4 - d_i^4)/64$, $J = 2I$, wall/buckling checks |
| Stepped shafts & shoulders/fillets ($K_t, K_{ts}$) | **UNSUPPORTED** (CAD supports stepped sections; static solver is uniform `d`) | `stress_concentration_fatigue.ts` (unconnected to MVP) | Needs Peterson's $K_t/K_{ts}$ per step + multi-station evaluation |
| Keyed & splined shafts | **UNSUPPORTED** | `connections/` (DIN 6885-1) | Needs keyway $K_f$, bearing/shear area check |
| Gear & bearing shafts (support reactions & axial loads) | **UNSUPPORTED** (expects pre-resolved `M`) | `bearings/`, `gears/` | Needs 3D beam reaction solver (`R_A, R_B, M(x)`) + axial $\sigma_a = F_a/A$ |
| Fatigue (rotating bending / cyclic torsion) | **UNSUPPORTED (Rejected + Warning)** | `fatigue/` (unconnected to MVP) | Needs Marin $S_e$, $K_f/K_{fs}$, Goodman/ASME-Elliptic |
| Deflection, slope & angle of twist | **UNSUPPORTED** | `deflection.ts` | Needs Macaulay / beam integration + bearing slope limits |
| Critical speed & rotor dynamics | **UNSUPPORTED** | `vibration/` | Needs Rayleigh / Dunkerley / FEM lateral modes |

---

## 6. CAD Pipeline Findings
- **Real OpenCASCADE Kernel:** `server/services/cadGenerationService.ts` + `ocpBridge.ts` + `cad_geometry_worker.py` genuinely invoke Python `OCP` (`server/workers/.venv/Scripts/python.exe` locally; `python3` in Docker) when `analysisRunId` is valid (`status !== 'fail' && status !== 'error'`).
- **Real Artifacts & Reload:** Stores validated `.step` and `.json` tessellation files via `fileStorageService`, persists metadata in `cad_models` (`isValidBrep`, `volumeMm3`, `boundingBox`), and `DesignWorkspacePage.tsx` reloads `activeCadModel.tessellationPayload` into `<UploadedCadViewport3D />`.
- **Gaps:**
  1. `DesignWorkspacePage.tsx:533` falls back to procedural `<EngineeringViewport3D />` when no `cad_models` row exists.
  2. `shaft_static_design` does not collect `lengthMm`, so `DesignWorkspacePage.tsx:193` uses `designParams.length` from `AppContext` (often a UI default `320` mm).
  3. `mvpShaftTools.ts` lacks a CAD generation tool.
  4. Generating/updating a `cad_models` revision does not mark prior `analysis_runs` as `STALE` in `analysisService.ts`.

---

## 7. Frontend & UX Findings
29 routes exist in `Sidebar.tsx` / `App.tsx`:
- **Required & Functional:** `projects` (`ProjectsPage`), `calculations` (`ShaftStaticCalculatorPanel`), `reports` (`ReportsPage`), `MvpShaftCopilotView` (when a project is selected), `workspace` (`DesignWorkspacePage` STEP generation/export).
- **Required but Incomplete:** `MvpShaftCopilotView` (cannot create a new project when none is selected; cannot generate CAD); `DesignWorkspacePage` (falls back to procedural 3D preview before CAD generation; uses `AppContext` default `length`).
- **Duplicate / Legacy:** Dual Copilot tabs (`Copilot` vs `Shaft MVP`); client-side `computeAnalysis` (`AppContext`, `AnalysisPage`, `DashboardPage`).
- **Secondary / Out-of-MVP-Scope (Retain per policy, keep out of MVP critical path):** `production`, `quality`, `maintenance`, `inventory`, `procurement`, `sales`, `boms`, `process-planning`, `cnc-simulation`, `industrial-pilot`, `benchmark-validation`, `tolerances`, `gdt`, `fatigue`, `bearings`, `connections`, `gears`, `vibration`.

**Smallest Clear Product Structure:** Center the MVP navigation around **Projects**, **Copilot** (unified), **3D Workspace** (`CAD / CAM Studio`), and **Reports**, while keeping secondary engineering modules accessible without polluting the primary flow.

---

## 8. Security & Data Integrity Findings
- `requireAuth`, `requireRole`, `authorizeProjectAccess`, server-side `GEMINI_API_KEY` (`store: false`), CORS allowlist, rate limiters, and `npm audit --omit=dev` (0 vulnerabilities) are intact.
- Cross-project `/api/chat/mvp` access returns HTTP `403`.
- No secrets or DB files are tracked in Git.

---

## 9. Reproduced Defects with File References
1. **DEF-7A-01:** `POST /api/chat/mvp` returns HTTP `400` when no `projectId` is supplied (`server/routes/chat.ts:261-271`, `src/components/MvpShaftCopilotView.tsx:143`), preventing Copilot-initiated new-project creation.
2. **DEF-7A-02:** `CopilotPanel.tsx` splits legacy `/api/chat` (`engineeringTools.ts`) and `/api/chat/mvp` (`mvpShaftTools.ts`), and legacy `create_project` returns `createdProjectId: null` at top-level response.
3. **DEF-7A-03:** `mvpShaftTools.ts` has no CAD generation tool, disconnecting `Shaft MVP` from `cadGenerationService.ts`.
4. **DEF-7A-04:** `analysisService.ts:755-772` does not check `cad_models` revisions for staleness when CAD geometry changes.
5. **DEF-7A-05:** `AppContext.tsx:10`, `AnalysisPage.tsx:31`, and `DashboardPage.tsx:3` still invoke client-side `computeAnalysis` (`src/data/analysisResults.ts`).

---

## 10. Mock Data & Disconnected Features
- `src/data/analysisResults.ts` (`computeAnalysis` legacy client-side shaft math).
- `src/utils/defaultDemoAssembly.ts` (used for 2-gear demo playback when no real CAD model is loaded).
- `EngineeringViewport3D.tsx` procedural cylinder/gear preview shown when `activeCadModel` is null.

---

## 11. Recommended Architecture Changes
1. **Unified Project-First Copilot Entry:** Allow `POST /api/chat/mvp` (`mvpChatSchema`) to accept optional `projectId`, add a `create_project` tool to `mvpShaftTools.ts`, and auto-bind the newly created `projectId` + `conversationId` in `MvpShaftCopilotView.tsx` and `AppContext`.
2. **Connect CAD Generation to MVP Copilot & Staleness:** Add a confirmation-gated `generate_shaft_cad_model` tool in `mvpShaftTools.ts` calling `cadGenerationService.generateShaftCadModel`, require explicit `lengthMm` before CAD generation, and add `CAD_MODEL_CHANGED` staleness detection in `analysisService.ts`.
3. **Retire Client-Side `computeAnalysis`:** Replace `computeAnalysis` calls in `AppContext.tsx`, `DashboardPage.tsx`, and `AnalysisPage.tsx` with persisted backend `analysis_runs` snapshots.

---

## 12. Prioritized Implementation Plan
- **Phase 7B (Next):** Enable Copilot-initiated project creation in `/api/chat/mvp` + `MvpShaftCopilotView.tsx` (`create_project` tool, optional `projectId`, auto-select project in `AppContext`, single-project duplicate guard).
- **Phase 7C:** Connect `generate_shaft_cad_model` tool + explicit `lengthMm` + `CAD_MODEL_CHANGED` staleness in `analysisService.ts`.
- **Phase 7D:** Retire `computeAnalysis` from `AppContext`/`DashboardPage`/`AnalysisPage` and unify Copilot UX around Projects, Copilot, 3D Workspace, and Reports.
- **Phase 7E:** Expand deterministic solver scope (stepped shafts + $K_t$, rotating-shaft fatigue, deflection) with independent benchmarks.

---

## 13. Acceptance Tests for Every Proposed Change
- **7B Acceptance:** Authenticated user with no active project sends `"Create a new project for a 500 Nm transmission shaft running at 1450 RPM."` to `POST /api/chat/mvp` → creates exactly 1 `projects` row, links `conversationId` to `projectId`, persists initial requirements, updates the same project on turn 2, survives browser reload, and rejects duplicate/concurrent creation.
- **7C Acceptance:** Confirmed shaft calculation + explicit `lengthMm` triggers `cadGenerationService` → produces valid OpenCASCADE `.step` + tessellation mesh → renders in `<UploadedCadViewport3D />` → modifying CAD geometry marks prior `analysis_runs` as `STALE`.
- **7D Acceptance:** `DashboardPage` and `AnalysisPage` display zero client-computed `computeAnalysis` results; all displayed metrics trace to `analysis_runs`.
