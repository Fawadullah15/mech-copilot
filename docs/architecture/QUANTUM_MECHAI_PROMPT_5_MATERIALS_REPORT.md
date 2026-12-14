# Quantum MechAI — Prompt 5 Materials Report
## Materials Workspace, Verified Resource Data & Project Integration

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Base Commit:** `9a00b965eff51d755938504df830a55b8684b2b9`  
**Date:** 2026-12-11  

---

## 1. Initial Architecture and Audit Findings

- **Monolithic UI (`src/pages/MaterialsPage.tsx`, 928 lines):** Mixed catalog browsing, client-side suitability ranking, comparison drawer, and custom material creation in one file; displayed a hardcoded `Verified ASM / MMPDS` badge even for `unverified` handbook/user materials (`migration027`); linked to removed non-MVP route `resources` and legacy `sendCopilotMessage`.
- **Disconnected Project Material Selection:** Selecting a material in `MaterialsPage` only updated `designParams.materialId` via debounced `PUT /api/projects/:id/parameters` with no explicit server-verified project-material snapshot, no audit log event, and no no-project guard.
- **Backend Provenance & Revision Gaps:** `resourceService.createMaterial` trusted `input.sourceId` presence without checking whether the referenced `resource_sources` row had `verification_status = 'verified'`; `updateMaterial` allowed patching `verificationStatus: 'verified'` without a verified source; `resource_revision_history` lacked a `GET /api/resources/materials/:id/revisions` endpoint.

---

## 2. Files Created, Modified, and Removed

### Created
- `server/db/migration028.ts` (`migration028_project_material_selections`)
- `server/__tests__/materialsProjectIntegration.test.ts`
- `src/features/materials/types/materials.types.ts`
- `src/features/materials/services/materialsApi.ts`
- `src/features/materials/hooks/useMaterialsCatalog.ts`
- `src/features/materials/hooks/useProjectMaterial.ts`
- `src/features/materials/components/MaterialVerificationStatus.tsx`
- `src/features/materials/components/MaterialSearch.tsx`
- `src/features/materials/components/MaterialFilters.tsx`
- `src/features/materials/components/MaterialProperties.tsx`
- `src/features/materials/components/MaterialSourcePanel.tsx`
- `src/features/materials/components/MaterialRevisionHistory.tsx`
- `src/features/materials/components/MaterialSelectionDialog.tsx`
- `src/features/materials/components/MaterialCatalog.tsx`
- `src/features/materials/components/MaterialDetails.tsx`
- `src/features/materials/pages/MaterialsPage.tsx`
- `src/features/materials/tests/materialsFeature.test.ts`
- `docs/architecture/QUANTUM_MECHAI_PROMPT_5_MATERIALS_REPORT.md`

### Modified
- `server/db/migrations.ts` — Registered `028_project_material_selections`.
- `server/services/resourceService.ts` — Added `resolveServerVerificationStatus`, `getMaterialRevisions`, `getProjectMaterialSelection`, and transactional `selectProjectMaterial`.
- `server/routes/resources.ts` — Added `GET /api/resources/materials/:id/revisions`.
- `server/routes/projects.ts` — Added `GET /api/projects/:id/material` and `POST /api/projects/:id/material`.
- `src/app/AppRoutes.tsx` — Routed `/materials` to `src/features/materials/pages/MaterialsPage.tsx`.
- `package.json` — Registered `materialsProjectIntegration.test.ts` in `test:server` and `materialsFeature.test.ts` in `test:frontend`.
- `scripts/verify-phase5-browser-e2e.mjs` — Added browser E2E verification for `/materials` search, property/source inspection, `AISI 1045` project assignment, and reload persistence.

### Removed
- `src/pages/MaterialsPage.tsx` (replaced by `src/features/materials/pages/MaterialsPage.tsx`).

---

## 3. Final Feature Architecture

```text
src/features/materials/
├── components/
│   ├── MaterialCatalog.tsx
│   ├── MaterialDetails.tsx
│   ├── MaterialFilters.tsx
│   ├── MaterialProperties.tsx
│   ├── MaterialRevisionHistory.tsx
│   ├── MaterialSearch.tsx
│   ├── MaterialSelectionDialog.tsx
│   ├── MaterialSourcePanel.tsx
│   └── MaterialVerificationStatus.tsx
├── hooks/
│   ├── useMaterialsCatalog.ts
│   └── useProjectMaterial.ts
├── pages/
│   └── MaterialsPage.tsx
├── services/
│   └── materialsApi.ts
├── tests/
│   └── materialsFeature.test.ts
└── types/
    └── materials.types.ts
```

---

## 4. Database and Migration Changes

- Added `server/db/migration028.ts` creating `project_material_selections`:
  - Columns: `id`, `project_id` (FK `projects(id) ON DELETE CASCADE`), `material_id`, `material_name`, `verification_status`, `material_snapshot_json`, `selected_by`, `selected_at`.
  - Index: `idx_project_material_selections_proj_time` on `(project_id, selected_at DESC)`.
- Non-destructive, additive migration preserving all existing `materials_catalog`, `resource_revision_history`, `analysis_runs`, and `projects` rows.

---

## 5. API and Authorization Changes

- `GET /api/resources/materials/:id/revisions` — Returns `resource_revision_history` entries for the material with workspace read access checks.
- `GET /api/projects/:id/material` — Enforces `validateProjectIdParam` + `authorizeProjectAccess('read')`; returns latest persisted `project_material_selections` record for the project.
- `POST /api/projects/:id/material` — Enforces `validateProjectIdParam` + `authorizeProjectAccess('write')`, validates `materialId`, rejects missing/archived/incomplete materials, persists an immutable snapshot in `project_material_selections`, updates `projects.parameters` + `lastModified` + `optimistic_version`, and logs `project_material_selected` in `audit_logs` inside `runInTransaction`.
- `resourceService.resolveServerVerificationStatus` — Prevents client `POST`/`PATCH` payloads from marking a material `verified` unless backed by a `verified` `resource_sources` record with `document_id` or `source_name`.

---

## 6. Material Provenance and Snapshot Behavior

- `MaterialVerificationStatus.tsx` distinguishes `VERIFIED SOURCE`, `HANDBOOK · UNVERIFIED`, `USER-ENTERED · UNVERIFIED`, and `ARCHIVED`.
- `MaterialProperties.tsx` renders SI units (`MPa`, `GPa`, `kg/m³`, `HBW`, `W/(m·K)`, `°C`) and displays `Not specified` for missing properties without inventing defaults.
- Catalog mutations (`PATCH /api/resources/materials/:id`) append to `resource_revision_history` while leaving historical `project_material_selections` and `analysis_runs` snapshots untouched (verified in `materialsProjectIntegration.test.ts`).

---

## 7. Engineering, Copilot, CAD, and Report Integrations

- **Engineering (`/engineering`):** Continues to resolve catalog materials server-side in `analysisService.ts` (`runSolidShaftStaticAnalysis`), preserving `UNVERIFIED` status for unverified catalog/manual materials and `NEEDS_INPUT` when properties are missing.
- **Copilot (`/copilot` & `CopilotDrawer`):** Uses `get_material_properties` and `validate_shaft_requirements` in `mvpShaftTools.ts`, returning server-resolved provenance and requiring draft confirmation before analysis execution.
- **Reports & CAD:** `reportService.ts` includes `materialSnapshot` properties, provenance, and `UNVERIFIED` warnings in generated PDF/JSON reports; CAD generation remains decoupled and material selection does not falsely claim CAD validation.

---

## 8. Tests Executed and Exact Results

| Command | Scope | Result |
|---|---|---|
| `npx tsc --noEmit` | Full TypeScript compilation | **Passed** (exit code 0) |
| `npx vite build` | Production frontend bundle (1,756 modules) | **Passed** (exit code 0) |
| `npx tsx --test server/__tests__/materialsProjectIntegration.test.ts` | Provenance guard, revisions, project-material RBAC, snapshots, isolation | **Passed** (2/2 passed, exit code 0) |
| `npm run test:frontend` | 18 suites / 50 tests including `materialsFeature.test.ts` | **Passed** (50/50 passed, exit code 0) |
| `npm test` | `test:engineering && test:server && test:frontend` (complete regression suite) | **Passed** (exit code 0) |
| `npx tsx scripts/verify-phase5-browser-e2e.mjs` | Live Express + SQLite + `dist/` + headless Chromium (including live Gemini) | **Passed** (`[E2E] ALL BROWSER E2E CHECKS PASSED!`, exit code 0) |

---

## 9. Browser E2E Evidence

- `scripts/verify-phase5-browser-e2e.mjs` verified in headless Chromium:
  1. Opening `/materials` from the 8-entry sidebar.
  2. Searching `AISI 1045`, opening its details, and inspecting `[data-testid="material-properties-table"]` and `[data-testid="material-source-panel"]`.
  3. Assigning `AISI 1045` to `E2E Shaft Project A` via `[data-testid="assign-project-material-btn"]` (`POST /api/projects/:id/material`) and observing `[data-testid="project-material-saved-banner"]`.
  4. Reloading the browser and verifying `[data-testid="material-card-aisi-1045"] [data-testid="active-project-material-pill"]` persisted.
  5. Live Gemini Copilot multi-turn + confirmation, Engineering, OpenCASCADE CAD, and PDF/JSON reports all passed in the same E2E run.

---

## 10. Remaining Defects, Risks, and Limitations

1. Remaining un-migrated pages (`DesignWorkspacePage.tsx`, `ProjectsPage.tsx`, `ReportsPage.tsx`, `DashboardPage.tsx`, `SettingsPage.tsx`) still reside in `src/pages/` awaiting their respective feature extraction prompts.
2. Seeded handbook materials (`aisi-4140`, `aisi-1045`, etc.) remain `unverified` per `migration027` until verified primary technical sources (`resource_sources`) are attached.

---

## 11. Git Branch, Current Commit, and Working-Tree Status

- **Branch:** `mvp/industrial-pilot`
- **HEAD Commit:** `9a00b965eff51d755938504df830a55b8684b2b9`
- **Working Tree:** Prompt 5 changes are left uncommitted on `mvp/industrial-pilot` per delivery rules (`Do not commit or push automatically`).

---

## 12. Recommended Next Implementation Phase

Proceed to **Prompt 6**: extract and modularize **3D CAD Workspace** (`/cad-workspace`) into `src/features/cad-workspace/` around `UploadedCadViewport3D`, OpenCASCADE generation/revisions, STEP download, and project CAD files.
