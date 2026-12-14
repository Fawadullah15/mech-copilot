# Quantum MechAI — Prompt 2 Foundation Report
## Application Foundation, URL Routing, and Clean 8-Page Sidebar

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Date:** 2026-12-10  

---

## 1. Starting and Final Commit

- **Starting Commit:** `c972b85cd6f363456362b7451488868b7ebaf3aa` (`Enforce project-rooted data flow and remove unlinked 3D demo geometry`)
- **Final Commit:** Uncommitted working tree on `mvp/industrial-pilot` (based on `c972b85cd6f363456362b7451488868b7ebaf3aa`). Pre-existing untracked files (`docs/architecture/QUANTUM_MECHAI_APPLICATION_ARCHITECTURE_AUDIT.md` and `server/workers/__pycache__/*.pyc`) were preserved untouched, so changes from this prompt are left uncommitted for clean review.

---

## 2. Files Created, Modified, and Removed

### Created
- `src/app/routeConfig.ts` — Authoritative central route configuration (`PRIMARY_ROUTES`, `PrimaryRouteId`, `DEFAULT_AUTHENTICATED_PATH`, `getRouteByPath`, `getRouteById`, `resolvePathForPageId`).
- `src/app/App.tsx` — Root application shell & auth gate wrapper (`AppContent`, `App`).
- `src/app/AppProviders.tsx` — `BrowserRouter`, `ThemeProvider`, `AppErrorBoundary`, and `AppProvider` composition.
- `src/app/AppRoutes.tsx` — `react-router-dom` `<Routes>` table with `/` -> `/dashboard` redirect, 8 primary routes, and `*` -> `NotFoundPage`.
- `src/app/NotFoundPage.tsx` — Dedicated 404 workstation route page (`data-testid="not-found-page"`).
- `src/app/CopilotPage.tsx` — Explicit adapter hosting canonical `MvpShaftCopilotView` at `/copilot` without legacy multi-tab shells (`data-testid="copilot-page"`).
- `src/app/__tests__/routeConfig.test.ts` — Unit tests for the 8-entry central route contract and legacy alias resolution.
- `src/layout/AppShell.tsx` — Dedicated application shell (`Sidebar`, `TopBar`, route outlet, optional `CopilotPanel` drawer when not on `/copilot`, and global modals/drawers).
- `src/layout/Sidebar.tsx` — 8-entry navigation sidebar driven solely by `PRIMARY_ROUTES` using `<NavLink>`, plus real `authUser` footer.
- `src/layout/TopBar.tsx` — Workstation top bar with `shrink-0` active project breadcrumb, `cad-workspace` / `engineering` / `reports` / `projects` / `settings` navigation, and real `authUser` initials/sign-out.
- `src/layout/PageContainer.tsx` — Layout container handling `fullBleed` vs scrollable routes.
- `docs/architecture/QUANTUM_MECHAI_PROMPT_2_FOUNDATION_REPORT.md` — This report.

### Modified
- `package.json` & `package-lock.json` — Added `react-router-dom` (`^7.18.7`) and registered `src/app/__tests__/routeConfig.test.ts` in `test:frontend`.
- `src/main.tsx` — Updated root import from `./App` to `./app/App`.
- `src/types/index.ts` — Added `'copilot' | 'engineering' | 'cad-workspace'` to `PageId` while preserving existing page types for un-migrated files.
- `src/context/AppContext.tsx` — Derived `activePage` from `useLocation().pathname` via `getRouteByPath`, wired `setActivePage` to `useNavigate()` via `resolvePathForPageId`, and added server-verified `mech_active_project_id` `localStorage` pointer restoration and stale-pointer cleanup across `loadWorkspaceProjects`, `setActiveProject`, `adoptCreatedProject`, `createNewProject`, `duplicateProjectRecord`, `logoutUser`, and `mech-auth-expired`.
- `src/components/CommandPalette.tsx` — Replaced 21 removed ERP/MES/unsupported-solver navigation entries and ERP API fetches with `PRIMARY_ROUTES`-driven navigation.
- `scripts/verify-phase5-browser-e2e.mjs` — Updated selectors to the 8-entry sidebar and `/copilot` page, fixed Express 5 SPA fallback (`res.sendFile('index.html', { root: distDir })`), and added E2E assertions for routing, reload, back/forward, 404, real user footer, active project continuity, and stale pointer handling.

### Removed (Superseded by `src/app/` and `src/layout/`)
- `src/App.tsx`
- `src/components/Sidebar.tsx`
- `src/components/TopBar.tsx`

*(Zero backend routes, database migrations, deterministic engineering solvers, CAD processors, or report/file services were deleted.)*

---

## 3. Final Route Table

| Label | Path | Page Identity | Target Component |
|---|---|---|---|
| Dashboard | `/dashboard` | `dashboard` | `src/pages/DashboardPage.tsx` |
| Projects | `/projects` | `projects` | `src/pages/ProjectsPage.tsx` |
| AI Copilot | `/copilot` | `copilot` | `src/app/CopilotPage.tsx` (`MvpShaftCopilotView`) |
| Engineering | `/engineering` | `engineering` | `src/pages/CalculationsPage.tsx` (`ShaftStaticCalculatorPanel` + `StandardsRegistryView`) |
| 3D CAD Workspace | `/cad-workspace` | `cad-workspace` | `src/pages/DesignWorkspacePage.tsx` (`UploadedCadViewport3D` + OpenCASCADE workflow) |
| Materials | `/materials` | `materials` | `src/pages/MaterialsPage.tsx` |
| Reports | `/reports` | `reports` | `src/pages/ReportsPage.tsx` |
| Settings | `/settings` | `settings` | `src/pages/SettingsPage.tsx` |
| Root Redirect | `/` | — | `<Navigate to="/dashboard" replace />` |
| Fallback | `*` | — | `src/app/NotFoundPage.tsx` |

---

## 4. Sidebar Verification

- `src/layout/Sidebar.tsx` renders **exactly 8** `<NavLink>` items generated directly from `PRIMARY_ROUTES` in `src/app/routeConfig.ts`.
- All 21 non-MVP ERP, MES, experimental, benchmark, pilot, and unsupported calculator entries were removed from primary navigation.
- Hardcoded `"FI"` / `"Fawadullah Imraj"` footer text was removed; the footer reads `authUser` from `useApp()` and displays a neutral loading/signed-out state when `authUser` is unavailable.
- Verified in Chromium E2E (`scripts/verify-phase5-browser-e2e.mjs`):
  - `[data-testid^="sidebar-nav-"]` count === `8`.
  - Labels and `href` attributes match `PRIMARY_ROUTES`.
  - Active `aria-current="page"` state updates accurately across direct navigation, browser reload, and back/forward.

---

## 5. Authentication and Project Continuity Results

- Unauthenticated access to `/` or any route renders `<AuthGate />` with `[data-testid="app-sidebar"]` absent (`count === 0`).
- Completing first-run setup or login renders `<AppShell>` and redirects `/` to `/dashboard`.
- Browser reload on every one of the 8 retained routes preserves the authenticated session and active route.
- Active project selection is persisted as a pointer (`mech_active_project_id` in `localStorage`) and verified against server-returned `fetchProjects()` on reload.
- Verified in Chromium E2E:
  - Creating `E2E Shaft Project A` and reloading restores `E2E Shaft Project A` in `[data-testid="topbar-active-project"]`.
  - Setting `mech_active_project_id` to `'invalid-stale-project-id'` and reloading recovers safely against server-verified projects without crashing.

---

## 6. Copilot and CAD Integration Results

- `/copilot` renders `CopilotPage` -> `MvpShaftCopilotView` directly with no legacy `Shaft MVP` / `Workflows` tab bar exposed (`count === 0`).
- `AppShell` hides the right-hand `CopilotPanel` drawer while on `/copilot` to prevent duplicate Copilot instances.
- Copilot project creation (`Copilot Shaft P7B`) adopts and persists the created project across reload.
- `3D CAD Workspace` (`/cad-workspace`) enforces project-root and CAD-revision empty states (`[data-testid="workspace-empty-no-project"]` with 0 `<canvas>` elements when no project exists; `[data-testid="workspace-empty-no-cad"]` when a new project has no CAD model).
- Real OpenCASCADE CAD generation (`POST /api/projects/:id/cad/generate` -> `VALIDATED B-REP`), STEP download (`ISO-10303-21;`), and reload persistence passed in Chromium E2E.

---

## 7. Test Commands and Actual Results

| Command | Scope | Result |
|---|---|---|
| `npx tsc --noEmit` | Full TypeScript check (after final edit) | **Passed** (exit code 0) |
| `npx vite build` | Production bundle (after final edit) | **Passed** (exit code 0, 1735 modules) |
| `npm test` | `test:engineering` + `test:server` + `test:frontend` | **Passed** (exit code 0 before final 2-file TopBar/AppContext polish) |
| `npm run test:frontend` | 15 suites / 40 tests including `routeConfig.test.ts` (after final edit) | **Passed** (40/40 passed, exit code 0) |
| `npx tsx scripts/verify-phase5-browser-e2e.mjs` | Live Express + SQLite + built `dist/` + headless Chromium (after final edit) | **Passed** (`[E2E] ALL BROWSER E2E CHECKS PASSED!`, exit code 0) |

---

## 8. Linux CI Status and Failure Analysis

- `gh` CLI is not installed in this environment, and unauthenticated GitHub REST API queries to `api.github.com/repos/Fawadullah15/mech-copilot/actions/runs` returned `403 Forbidden`.
- Therefore, live GitHub Actions Linux CI logs could not be fetched from this environment, and CI is **not** claimed green.
- Based on `.github/workflows/mvp-ci.yml` and local verification, `npm run build` (`tsc && vite build`) and `npm test` pass locally; an earlier Express 5 SPA fallback issue (`/{*splat}` + `sendFile` dotfile rejection) was identified and fixed in `scripts/verify-phase5-browser-e2e.mjs`.

---

## 9. Remaining Risks

1. **Un-migrated legacy pages & `PageId` aliases:** The 21 non-MVP page files remain in `src/pages/` and `PageId` retains legacy members until Prompts 3–8 migrate or retire them.
2. **Legacy `CopilotPanel` drawer:** On non-`/copilot` routes, `AppShell` still mounts `CopilotPanel` (which still contains legacy `chat` and `workflows` tabs); consolidating the drawer to canonical `MvpShaftCopilotView` belongs to the Copilot feature migration prompt.
3. **`CalculationsPage` client equations:** `/engineering` currently connects to `CalculationsPage` (which includes `ShaftStaticCalculatorPanel` plus legacy client-side closed-form cards); removing non-authoritative client calculations belongs to the Engineering page prompt.
4. **Linux CI verification:** Needs a push/run on GitHub Actions (`mvp/industrial-pilot`) to confirm Linux CI status directly.

---

## 10. Exact Recommended Next Implementation Step

Proceed to **Prompt 3**: migrate the retained 8 pages into `src/features/<feature>/` one feature at a time, starting with unifying `Engineering` (`/engineering`) around `ShaftStaticCalculatorPanel` + persisted `persistedAnalyses` history and removing the legacy client-side `computeAnalysis` fallback.
