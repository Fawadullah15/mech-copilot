# Quantum MechAI — Prompt 4 Copilot Report
## AI Copilot: Single Canonical Experience, Feature Extraction & Agent Workflow Reliability

**Repository:** `Fawadullah15/mech-copilot`  
**Branch:** `mvp/industrial-pilot`  
**Date:** 2026-12-10  

---

## 1. Starting Commit and Final Working Tree State

- **Starting Commit:** `c972b85cd6f363456362b7451488868b7ebaf3aa` (with Prompt 2 and Prompt 3 uncommitted changes preserved).
- **Final Working Tree State:** Uncommitted on `mvp/industrial-pilot` (all Prompt 2, Prompt 3, and Prompt 4 changes present; pre-existing untracked `docs/architecture/QUANTUM_MECHAI_APPLICATION_ARCHITECTURE_AUDIT.md` and `server/workers/__pycache__/*.pyc` left untouched).

---

## 2. Files Created, Modified, Moved, and Removed

### Created
- `src/features/copilot/types/copilot.types.ts`
- `src/features/copilot/services/copilotApi.ts`
- `src/features/copilot/hooks/useCopilot.tsx` (`CopilotProvider` & `useCopilot`)
- `src/features/copilot/components/CopilotStatus.tsx`
- `src/features/copilot/components/CopilotMessage.tsx`
- `src/features/copilot/components/CopilotActionCard.tsx`
- `src/features/copilot/components/CopilotComposer.tsx`
- `src/features/copilot/components/CopilotConversation.tsx`
- `src/features/copilot/components/CopilotWorkspace.tsx`
- `src/features/copilot/components/CopilotDrawer.tsx`
- `src/features/copilot/pages/CopilotPage.tsx`
- `src/features/copilot/__tests__/copilotFeature.test.ts`
- `docs/architecture/QUANTUM_MECHAI_PROMPT_4_COPILOT_REPORT.md`

### Modified
- `src/app/AppProviders.tsx` — Wrapped application in `<CopilotProvider>`.
- `src/app/AppRoutes.tsx` — Routed `/copilot` to `src/features/copilot/pages/CopilotPage.tsx`.
- `src/layout/AppShell.tsx` — Replaced `CopilotPanel` with `CopilotDrawer` (mounted only when `activePage !== 'copilot'`).
- `package.json` — Added `src/features/copilot/__tests__/copilotFeature.test.ts` to `test:frontend`.
- `scripts/verify-phase5-browser-e2e.mjs` — Added assertions verifying single canonical `mvp-shaft-copilot` on `/copilot`, absence of `copilot-drawer` on `/copilot`, presence of `copilot-drawer` on `/dashboard`, and zero legacy `Shaft MVP` / `Agentic Workflows` tabs.

### Removed (Superseded)
- `src/app/CopilotPage.tsx` (replaced by `src/features/copilot/pages/CopilotPage.tsx`)
- `src/components/CopilotPanel.tsx` (1,483-line legacy 3-tab shell replaced by `CopilotDrawer.tsx`)
- `src/components/MvpShaftCopilotView.tsx` (modularized into `src/features/copilot/`)

*(Note: `EngineeringResultCard.tsx`, `ProposedChangeCard.tsx`, `AgentTelemetryCard.tsx`, and legacy `AppContext` `sendCopilotMessage` remain intact only for still-unmigrated modals/pages (`CommandPalette`, `ProblemInputModal`, `OptimizationModal`, `DashboardPage`, `MaterialsPage`, `TolerancesPage`). Backend routes `/api/chat` and `/api/agent` were preserved.)*

---

## 3. Final Copilot Feature Structure

```text
src/features/copilot/
├── __tests__/
│   └── copilotFeature.test.ts
├── components/
│   ├── CopilotActionCard.tsx
│   ├── CopilotComposer.tsx
│   ├── CopilotConversation.tsx
│   ├── CopilotDrawer.tsx
│   ├── CopilotMessage.tsx
│   ├── CopilotStatus.tsx
│   └── CopilotWorkspace.tsx
├── hooks/
│   └── useCopilot.tsx
├── pages/
│   └── CopilotPage.tsx
├── services/
│   └── copilotApi.ts
└── types/
    └── copilot.types.ts
```

---

## 4. Canonical Page and Drawer Implementation

- Both `/copilot` (`CopilotPage.tsx`) and the collapsible right-hand drawer (`CopilotDrawer.tsx`) render the same `CopilotWorkspace.tsx` component backed by `useCopilot()`.
- The legacy three-tab interface (`Chat`, `Shaft MVP`, `Agentic Workflows`) has been completely removed from the user-facing Copilot UI.
- `AppShell.tsx` renders `<CopilotDrawer />` only when `activePage !== 'copilot'`, ensuring at most one `[data-testid="mvp-shaft-copilot"]` instance is mounted at any time.

---

## 5. Conversation State Ownership and Persistence

- `CopilotProvider` in `src/features/copilot/hooks/useCopilot.tsx` owns the single canonical in-memory state (`conversationId`, `messages`, `workflowState`, `activeDraft`, `calcResult`, `generatedReport`, `generatedCadModel`, `loading`, `confirming`, `error`).
- Opening/closing `CopilotDrawer` or navigating between routes (e.g., `/dashboard` <-> `/copilot`) preserves the exact conversation state without firing duplicate API requests.
- On project switch or browser reload, `useCopilot` clears previous project state immediately, resolves the active project's MVP conversation ID via `resolveProjectMvpConversationId` (`localStorage` pointer `mech_mvp_conv_<projectId>` verified against `fetchConversations`), and hydrates persisted state via `GET /api/chat/conversations/:id/state` with `requestSeqRef` + `activeProjectIdRef` stale-response protection.

---

## 6. Project Creation and Adoption Flow

- Starting without an active project displays `New Project Mode` and an explicit starter action in `CopilotConversation.tsx`.
- When the user asks Copilot to create a project, `POST /api/chat/mvp` executes `create_project` server-side with server-derived `workspaceId` and `ownerId`.
- `useCopilot` receives `resp.createdProject` and `resp.conversationId`, sets `justCreatedProjectIdRef` so the ongoing conversation is NOT reset, stores `mech_mvp_conv_<projectId>`, and calls `adoptCreatedProject(resp.createdProject)` in `AppContext` to select the persisted project across the entire app.

---

## 7. Tool Inventory and Verification Results

All 10 tools registered in `server/services/agent/mvpShaftTools.ts`:
1. `create_project` — Creates persisted project with server-derived ownership, idempotency (`getIdempotencyRecord`), and `recordAuditEvent`.
2. `get_project_context` — Read-only project & active parameter lookup scoped via `checkProjectPermission(..., 'read')`.
3. `get_material_properties` — Read-only catalog lookup from `resourceService` with provenance metadata.
4. `validate_shaft_requirements` — Validates inputs against `solid-circular-shaft-static v3.0.0-mvp` and creates a fingerprinted requirement draft (`AWAITING_USER_CONFIRMATION`).
5. `calculate_power_from_torque_and_speed` — Deterministic torque/speed/power consistency check.
6. `size_solid_shaft` — Deterministic sizing via `runSolidShaftStaticAnalysis`.
7. `verify_solid_shaft` — Deterministic verification via `runSolidShaftStaticAnalysis`.
8. `save_calculation_result` — Persists immutable `analysis_runs` row via `analysisService` (requires confirmed draft).
9. `generate_engineering_report` — Generates persisted PDF/JSON report via `reportService`.
10. `generate_cad_model` — Generates real OpenCASCADE STEP + tessellation via `cadGenerationService` with idempotency key and `recordAuditEvent`.

---

## 8. Mutation Confirmation and Idempotency Evidence

- Requirement drafts require explicit user confirmation (`POST /api/chat/shaft-drafts/:draftId/confirm` with `draftId`, `projectId`, and `fingerprint`), enforced in `CopilotActionCard.tsx` (`[data-testid="mvp-confirm-run-btn"]`) and `agentOrchestrator.ts` (`confirmDraft`).
- `useCopilot.tsx` guards against duplicate submissions (`inFlightSendRef`) and preserves `idempotencyKey` (`pendingSendRef`) across retries of the same message; `agentOrchestrator.ts` enforces `inFlightTurns` per conversation and `getIdempotencyRecord('mvp_chat_turn', ...)`.

---

## 9. Engineering, CAD, and Report Integration

- `CopilotActionCard.tsx` provides direct navigation to `/engineering` (`View in Engineering`), `/reports` (`Open Reports`), and `/cad-workspace` (`Open 3D CAD Workspace`), plus direct authenticated downloads for generated STEP, PDF, and JSON artifacts via `downloadSavedReportFile`.
- `useCopilot.tsx` calls `reloadActiveProjectFromServer()` whenever `savedAnalysisRunId` or `generatedCadModel` is returned so `EngineeringPage`, `DesignWorkspacePage`, and `ReportsPage` stay synchronized.

---

## 10. Security Review

- All `/api/chat/*` routes require authentication (`req.authUser!`).
- `GET /api/chat/conversations/:id/state` and `POST /api/chat/shaft-drafts/:id/confirm` enforce `checkProjectPermission`.
- `agentOrchestrator.ts` sanitizes errors with `redactSecrets` and enforces `MAX_MESSAGE_CHARS = 4000`.
- `geminiProvider.ts` uses `store: false` and keeps API keys strictly server-side.

---

## 11. Exact Test Commands and Results

| Command | Scope | Result |
|---|---|---|
| `npx tsc --noEmit` | Full TypeScript check | **Passed** (exit code 0) |
| `npx vite build` | Production frontend bundle | **Passed** (exit code 0, 1743 modules) |
| `npm run test:engineering` | Deterministic solvers & Prompt 4 acceptance | **Passed** (exit code 0) |
| `npm run test:server` | Server API, DB, auth, CAD, Copilot, shaft static | **Passed** (exit code 0) |
| `npm run test:frontend` | 17 suites / 48 tests including `copilotFeature.test.ts` | **Passed** (48/48 passed, exit code 0) |
| `npm test` | `test:engineering && test:server && test:frontend` | **Passed** (exit code 0) |
| `npx tsx scripts/verify-phase5-browser-e2e.mjs` | Live Express + SQLite + `dist/` + headless Chromium | **Passed** (`[E2E] ALL BROWSER E2E CHECKS PASSED!`, exit code 0) |

---

## 12. Live Gemini Test Status

- **Executed in `scripts/verify-phase5-browser-e2e.mjs` (Step 5):** Live Gemini multi-turn conversation (`POST /api/chat/mvp` x2) -> Requirement Review Card -> Confirmation (`POST /api/chat/shaft-drafts/.../confirm`) -> Deterministic Calculation Result (`[E2E] 5. Live Gemini multi-turn -> confirmation -> deterministic calculation passed.`) **Passed** against live Gemini API endpoints.

---

## 13. Remaining Risks

1. Legacy `sendCopilotMessage` / `copilotMessages` state in `AppContext.tsx` is still referenced by un-migrated modals/pages (`ProblemInputModal`, `OptimizationModal`, `CommandPalette`, `DashboardPage`, `MaterialsPage`, `TolerancesPage`).
2. `DesignWorkspacePage.tsx`, `ProjectsPage.tsx`, `MaterialsPage.tsx`, `ReportsPage.tsx`, `DashboardPage.tsx`, and `SettingsPage.tsx` remain in `src/pages/` awaiting their respective feature extraction prompts.

---

## 14. Recommended Next Implementation Step

Proceed to **Prompt 5**: extract and modularize **3D CAD Workspace** (`/cad-workspace`) into `src/features/cad-workspace/` around `UploadedCadViewport3D`, OpenCASCADE generation/revisions, STEP download, and project CAD files.
