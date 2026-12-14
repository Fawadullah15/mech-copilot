# Quantum MechAI: Complete Application Architecture Audit, Sidebar Redesign & Code Restructuring Plan

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Audited Commit:** `c972b85cd6f363456362b7451488868b7ebaf3aa`  
**Mode:** Forensic Audit & Restructuring Blueprint (no large-scale refactor performed in this phase)

---

## Section 1: Existing Application Architecture

### 1.1 Frontend
- **Entry & Shell:** `index.html` -> `src/main.tsx` -> `src/App.tsx` (246 lines, lazy-loaded 29-case `switch (activePage)` with no URL router) -> `src/context/AppContext.tsx` (1,327 lines).
- **Navigation:** `src/components/Sidebar.tsx` (332 lines, 29 navigation entries across 5 groups + hardcoded `"FI"` / `"Fawadullah Imraj"` footer) and `src/components/TopBar.tsx`.
- **Copilot UI:** `src/components/CopilotPanel.tsx` (1,404 lines, 3-tab shell: `chat` [default, legacy `/api/chat`], `mvp` [`MvpShaftCopilotView.tsx`], `workflows` [`/api/agent`]).
- **3D & 2D Visualization:** `UploadedCadViewport3D.tsx` (984 lines, Three.js viewer for OpenCASCADE tessellations and uploaded meshes), `EngineeringDrawingWorkspace.tsx` (1,141 lines), and `EngineeringViewport3D.tsx` (1,483 lines, now detached from `DesignWorkspacePage.tsx`).
- **Pages:** 29 files in `src/pages/` totaling ~23,000+ lines.

### 1.2 Backend
- **Server Entry:** `server/index.ts` -> `server/app.ts` (Express 5.2.1, Helmet/CORS/rate-limiters, 18 mounted `/api/*` routers).
- **Core MVP Routes:** `/api/auth`, `/api/projects` (`server/routes/projects.ts`, 923 lines), `/api/chat` (`server/routes/chat.ts`, 370 lines: legacy `/` + `/mvp` + `/shaft-drafts/:draftId/confirm`), `/api/reports`, `/api/files`, `/api/resources`, `/api/audit-logs`.
- **Extended/Secondary Routes:** `/api/products`, `/api/boms`, `/api/process-plans`, `/api/simulations`, `/api/agent`, `/api/pilot`, `/api/benchmark`, `/api/admin`, `/api/production`, `/api/supply-chain`.
- **Deterministic Engineering Core:** `src/engineering/shaftStatic/` (`types.ts`, `units.ts`, `validation.ts`, `mechanics.ts`, `engine.ts`, `index.ts` — solver `solid-circular-shaft-static v3.0.0-mvp`).
- **AI Agent Core:** `server/services/agent/agentOrchestrator.ts` (576 lines), `mvpShaftTools.ts` (963 lines), `systemInstruction.ts`, `server/services/providers/geminiProvider.ts`.
- **CAD Kernel:** `server/services/cadGenerationService.ts`, `server/services/cadProcessors/ocpBridge.ts`, `server/workers/cad_geometry_worker.py` (1,347 lines, OpenCASCADE `OCP 8.0.1.1`).

### 1.3 Database & Infrastructure
- **Database:** Node built-in `node:sqlite` (`DatabaseSync`) in `server/db/client.ts` with `migration001`–`migration027+`.
- **CI/CD:** `.github/workflows/mvp-ci.yml` runs `npm test` (with Python 3.11 + `OCP` + `generateOcpFixtures.py`) and `npm run build` (`tsc && vite build`). Note: CI runs `48474065238` (`ae260b7`) and `48477828752` (`c972b85`) reported `Full test suite: failure` on `Run complete test suite` while local `npm test` passed; investigating the Linux CI failure log is included in Prompt 2/9.

---

## Section 2: Complete Sidebar Inventory (Current 29 Items)

| Group | Visible Label | `PageId` | Main Component (Lines) | Backend / DB Backing | Verdict |
|---|---|---|---|---|---|
| Workspace | Overview | `dashboard` | `DashboardPage.tsx` (531) | `/api/audit-logs`, `AppContext` (still calls `computeAnalysis` fallback on line 88) | **REBUILD / KEEP** |
| Workspace | Projects | `projects` | `ProjectsPage.tsx` (500) | `/api/projects`, `projects` table | **KEEP** |
| Workspace | CAD / CAM Studio | `workspace` | `DesignWorkspacePage.tsx` (1,524) | `/api/projects/:id/cad/*`, `cad_models` | **KEEP (Split)** |
| Workspace | CAD / CAM Files | `files` | `ProjectFilesPage.tsx` (1,293) | `/api/files`, `files` table | **MERGE** into CAD Workspace |
| Workspace | Components | `products` | `ProductsManagementPage.tsx` (975) | `/api/products`, `products` | **REMOVE** from primary nav (ERP scope) |
| Workspace | Engineering Analysis | `analysis` | `AnalysisPage.tsx` (408) | Client `computeAnalysis` (`AppContext`) | **MERGE / REBUILD** into Engineering |
| Production & Quality | Manufacturing Plans | `process-planning` | `ProcessPlanningPage.tsx` (490) | `/api/process-plans` | **REMOVE** from MVP nav (Phase 7+) |
| Production & Quality | CNC Simulation | `cnc-simulation` | `CncSimulationPage.tsx` (473) | `/api/simulations` | **REMOVE** from MVP nav (Phase 7+) |
| Production & Quality | Production Ops | `production` | `ProductionPage.tsx` (599) | `/api/production` | **REMOVE** from MVP nav (ERP/MES) |
| Production & Quality | Quality & NCR | `quality` | `QualityPage.tsx` (249) | `/api/production` | **REMOVE** from MVP nav (ERP/MES) |
| Production & Quality | Maintenance | `maintenance` | `MaintenancePage.tsx` (201) | `/api/resources` | **REMOVE** from MVP nav (ERP/MES) |
| Supply Chain & Sales | Materials & Inventory | `inventory` | `InventoryPage.tsx` (211) | `/api/supply-chain` | **REMOVE** from MVP nav (ERP) |
| Supply Chain & Sales | Procurement | `procurement` | `ProcurementPage.tsx` (207) | `/api/supply-chain` | **REMOVE** from MVP nav (ERP) |
| Supply Chain & Sales | Sales & Orders | `sales` | `SalesOrdersPage.tsx` (186) | `/api/supply-chain` | **REMOVE** from MVP nav (ERP) |
| Resources & Reports | Materials Catalog | `materials` | `MaterialsPage.tsx` (885) | `/api/resources/materials`, `materials_catalog` | **KEEP** |
| Resources & Reports | Resource Library | `resources` | `ManufacturingResourcesPage.tsx` (2,035) | `/api/resources` (machines/tools/pricing) | **REMOVE** from MVP nav (Phase 7+) |
| Resources & Reports | Reports & Analytics | `reports` | `ReportsPage.tsx` (375) | `/api/projects/:id/reports`, `reports` | **KEEP** |
| Resources & Reports | Industrial Pilot | `industrial-pilot` | `IndustrialPilotPage.tsx` (1,506) | `/api/pilot` | **REMOVE** from MVP nav (admin/eval) |
| Resources & Reports | 5-Part Benchmark | `benchmark-validation` | `BenchmarkValidationPage.tsx` (1,530) | `/api/benchmark` | **REMOVE** from MVP nav (internal QA) |
| Resources & Reports | Standards | `calculations` | `CalculationsPage.tsx` (503) | `ShaftStaticCalculatorPanel` + standards | **MERGE** into Engineering |
| Calculators & Fits | Bill of Materials | `boms` | `BOMWorkstationPage.tsx` (1,821) | `/api/boms` | **REMOVE** from MVP nav (ERP/PLM) |
| Calculators & Fits | Tolerances & Fits | `tolerances` | `TolerancesPage.tsx` (791) | Client `src/engineering/` | **MERGE** as Engineering sub-tab or hide |
| Calculators & Fits | GD&T Controls | `gdt` | `GdtPage.tsx` (834) | Client `src/engineering/` | **REMOVE** from MVP nav (Phase 7+) |
| Calculators & Fits | Fatigue & S-N Curves | `fatigue` | `FatiguePage.tsx` (855) | Client `src/engineering/` | **REMOVE** from MVP nav (unsupported in MVP) |
| Calculators & Fits | Bearings & Life | `bearings` | `BearingsPage.tsx` (1,182) | Client `src/engineering/` | **REMOVE** from MVP nav (unsupported in MVP) |
| Calculators & Fits | Shaft-Hub Keyways | `connections` | `ConnectionsPage.tsx` (1,283) | Client `src/engineering/` | **REMOVE** from MVP nav (unsupported in MVP) |
| Calculators & Fits | Cylindrical Gears | `gears` | `GearsPage.tsx` (1,460) | Client `src/engineering/` | **REMOVE** from MVP nav (unsupported in MVP) |
| Calculators & Fits | Vibration & Critical | `vibration` | `VibrationPage.tsx` (1,080) | Client `src/engineering/` | **REMOVE** from MVP nav (unsupported in MVP) |
| System | Settings | `settings` | `SettingsPage.tsx` (344) | `/api/auth`, `/api/chat/status`, user prefs | **KEEP** |

---

## Section 3: Final Recommended Sidebar (8 Entries)

1. **Dashboard** (`/dashboard`) — Project overview, active alerts, recent audit activity, quick resume.
2. **Projects** (`/projects`) — Create, search, open, archive/restore projects.
3. **AI Copilot** (`/copilot`, plus collapsible drawer) — Canonical `MvpShaftCopilotView` (project-first creation, requirement collection, deterministic tool calls, CAD & report triggers).
4. **Engineering** (`/engineering`) — `ShaftStaticCalculatorPanel` (sizing & verification), persisted calculation history, staleness indicators, equations & assumptions.
5. **3D CAD Workspace** (`/cad-workspace`) — Real OpenCASCADE B-Rep viewer (`UploadedCadViewport3D`), CAD generation, revision switcher, STEP download, and project CAD file uploads.
6. **Materials** (`/materials`) — Verified materials catalog, provenance, source citations, yield strength basis.
7. **Reports** (`/reports`) — Persisted PDF/JSON engineering reports, source analysis & model revision traceability.
8. **Settings** (`/settings`) — Account profile, Gemini API status, persisted preferences.

*(Footer user badge must read `authUser` from `useApp()` instead of hardcoded `"FI"` / `"Fawadullah Imraj"`.)*

---

## Section 4: Removal and Consolidation Plan

- **Remove from Primary Navigation (18 ERP/MES/Experimental/Unsupported-Solver Pages):** `production`, `quality`, `maintenance`, `inventory`, `procurement`, `sales`, `products`, `boms`, `process-planning`, `cnc-simulation`, `resources`, `industrial-pilot`, `benchmark-validation`, `gdt`, `fatigue`, `bearings`, `connections`, `gears`, `vibration`. Keep backend routes/tests intact where tested; do not expose unsupported engineering solvers as active MVP workflows.
- **Consolidate:**
  - `analysis` + `calculations` -> unified `features/engineering/pages/EngineeringPage.tsx` backed by `ShaftStaticCalculatorPanel` and `persistedAnalyses` (removing `DashboardPage.tsx:88` and `AnalysisPage.tsx` reliance on client-side `computeAnalysis`!).
  - `files` -> CAD file upload/inspection tab inside `features/cad-workspace/`.
  - `CopilotPanel.tsx` -> promote `MvpShaftCopilotView` as the single canonical Copilot experience; deprecate/remove legacy `/api/chat` `chat` tab and `workflows` tab from default MVP UI.
- **Remove Dead/Demo Code (in Prompt 8):** `EngineeringViewport3D.tsx` (1,483 lines, already detached from `DesignWorkspacePage.tsx`), `Sidebar.tsx` hardcoded user profile, and legacy client-side `computeAnalysis` fallbacks.

---

## Section 5 & 6: Page-to-File Mapping & Proposed Folder Structure

```text
src/
├── app/
│   ├── App.tsx                  # Shell + AuthGate + Route outlet
│   ├── AppRoutes.tsx            # History/BrowserRouter route table + NotFoundPage
│   ├── routeConfig.ts           # Single source of truth for routes & Sidebar items
│   └── AppProviders.tsx         # ThemeProvider + AppProvider
├── layout/
│   ├── AppShell.tsx             # Sidebar + TopBar + main + Copilot drawer
│   ├── Sidebar.tsx              # Driven by routeConfig.ts + authUser
│   ├── Topbar.tsx
│   └── PageContainer.tsx
├── features/
│   ├── dashboard/               # DashboardPage.tsx + activity/status widgets
│   ├── projects/                # ProjectsPage.tsx + projectApi + hooks
│   ├── copilot/                 # CopilotPage.tsx + MvpShaftCopilotView + chatApi
│   ├── engineering/             # EngineeringPage.tsx + ShaftStaticCalculatorPanel + history
│   ├── cad-workspace/           # CadWorkspacePage.tsx + UploadedCadViewport3D + cadModelsApi
│   ├── materials/               # MaterialsPage.tsx + material provenance components
│   ├── reports/                 # ReportsPage.tsx + workspaceApi
│   └── settings/                # SettingsPage.tsx
├── shared/
│   ├── components/              # Modals, StatusPill, DataTable
│   └── utils/
├── context/
│   └── AppContext.tsx           # Slimmed to Auth + Active Project pointer + Workspace UI state
└── engineering/                 # Deterministic solvers (unchanged location)
```

---

## Section 7: Routing Plan

- Replace `useState<PageId>('dashboard')` switch-case in `App.tsx` with URL-synced routing (`routeConfig.ts` mapping `/dashboard`, `/projects`, `/copilot`, `/engineering`, `/cad-workspace`, `/materials`, `/reports`, `/settings`, plus `/404` fallback).
- Direct URL navigation and browser reload preserve both the route and active project (synced via server `/api/projects/:id` + URL/session pointer).

---

## Section 8 & 9: Service Boundaries & Connected Project State

- **Single Project Root:** `AppContext` holds `authUser`, `activeProject` (server-verified pointer), `allProjects`, `persistedAnalyses`, `reloadActiveProjectFromServer`, and `adoptCreatedProject`.
- **Strict Boundary:** Pages/hooks never compute authoritative engineering results in the browser (`computeAnalysis` removed from `DashboardPage.tsx:88` and `AppContext.tsx`). All calculations, CAD models, and reports resolve from server endpoints scoped to `activeProject.id`.

---

## Section 10: Oversized File Decomposition Priority

| Priority | File | Lines | Problem | Target Split |
|---|---|---|---|---|
| 1 | `src/pages/DesignWorkspacePage.tsx` | 1,524 | Mixes 3D CAD viewer, 2D drawing, client math, components, versions | `CadWorkspacePage` + `useCadModels` + `CadInspector` |
| 2 | `src/components/CopilotPanel.tsx` | 1,404 | 3 competing Copilot UIs (`chat`, `mvp`, `workflows`) | Single `CopilotWorkspace` wrapping `MvpShaftCopilotView` |
| 3 | `src/context/AppContext.tsx` | 1,327 | Mixes Auth, Projects, client `computeAnalysis`, legacy `copilotMessages`, 10+ modal flags | Split `AuthContext`, `ProjectContext`, `UiShellContext` |
| 4 | `src/pages/ProjectFilesPage.tsx` | 1,293 | File upload + DFM + CAM + G-code | Move CAD upload/viewer tab into `cad-workspace` |
| 5 | `server/services/agent/mvpShaftTools.ts` | 963 | All 10 tool schemas + handlers in one file | Group by domain (`projectTools`, `shaftTools`, `cadTools`, `reportTools`) |
| 6 | `server/routes/projects.ts` | 923 | Projects + versions + components + analyses + CAD + reports in one router | Mount sub-routers (`projectCadRouter`, `projectAnalysisRouter`, `projectReportRouter`) |

---

## Section 11: Dependency & Risk Map

- `package.json` `test:frontend`, `test:server`, and `scripts/verify-phase5-browser-e2e.mjs` click specific sidebar labels (`"Projects"`, `"CAD / CAM Studio"`, `"Reports & Analytics"`, `"Shaft MVP"`) and testids (`mvp-shaft-copilot`, `workspace-empty-no-project`, `workspace-empty-no-cad`).
- **Mitigation:** Update `routeConfig.ts` labels/testids and E2E selectors atomically in each prompt so tests never drift.

---

## Section 12: Testing Plan

- **Per-prompt checks:** `npx tsc --noEmit`, `npx vite build`, `npm test` (`test:engineering`, `test:server`, `test:frontend`), and `npx tsx scripts/verify-phase5-browser-e2e.mjs`.
- **CI alignment:** Investigate and fix the Linux `mvp-ci.yml` `Run complete test suite` failure on `48477828752` so remote CI returns to green.

---

## Section 13: Multi-Prompt Implementation Roadmap

- **Prompt 2 (Application Foundation):** Create `src/app/` (`routeConfig.ts`, `AppRoutes.tsx`, `AppProviders.tsx`, `NotFoundPage.tsx`), `src/layout/` (`AppShell.tsx`, `Sidebar.tsx` with 8 items + real `authUser`, `Topbar.tsx`), and URL-synced routing.
- **Prompt 3 (Projects & Dashboard):** Extract `features/projects/` and `features/dashboard/`; remove `DashboardPage.tsx:88` `computeAnalysis` fallback.
- **Prompt 4 (Copilot):** Extract `features/copilot/` with `MvpShaftCopilotView` as the single canonical Copilot UI; retire legacy `chat`/`workflows` tabs from default UI.
- **Prompt 5 (Engineering & Materials):** Extract `features/engineering/` (merging `AnalysisPage` + `CalculationsPage` around `ShaftStaticCalculatorPanel` + persisted history) and `features/materials/`.
- **Prompt 6 (CAD Workspace):** Extract `features/cad-workspace/` (`DesignWorkspacePage` -> `CadWorkspacePage` + `UploadedCadViewport3D` + project CAD file upload tab), preserving OpenCASCADE B-Rep + STEP export.
- **Prompt 7 (Reports & Settings):** Extract `features/reports/` and `features/settings/`; remove non-functional settings controls.
- **Prompt 8 (Final Cleanup):** Remove `EngineeringViewport3D.tsx`, unused ERP/unsupported-calculator pages from `AppRoutes`, and dead imports.
- **Prompt 9 (Full Regression & Release):** Run full `npm test`, real OpenCASCADE tests, Playwright E2E, `tsc --noEmit`, `vite build`, verify Linux CI green, and push to `origin/mvp/industrial-pilot`.

---

## Section 14: Completion Criteria

1. Sidebar contains only the 8 justified entries driven by `routeConfig.ts`.
2. Every retained page lives in its own `src/features/<domain>/` module with clear separation of page, components, hooks, services, and types.
3. Direct URL navigation and browser reload work for every route.
4. Zero demo 3D geometry or client-side `computeAnalysis` fallbacks remain in production views.
5. `npx tsc --noEmit`, `npm run build`, `npm test`, `verify-phase5-browser-e2e.mjs`, and GitHub Actions `MVP CI` all pass with zero failures.
