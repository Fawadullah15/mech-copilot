# Phase 1: MVP Implementation Roadmap

**Baseline:** Phase 0 Audit (`HEAD` `c2f77ae`) + Phase 1 Specifications (`docs/mvp/phase-1-*.md`)

---

## 1. Ordered Implementation Phases (Strict Sequencing)

### Phase 1.5 (Pre-Phase 2 Hygiene): Git Baseline & Cleanup Triage
- **Scope:** Inspect uncommitted working tree changes (`src/App.tsx`, `src/context/AppContext.tsx`, `server/db/migrations.ts`, etc.), commit/stash clean baseline, archive/clean root `*.png` and `capture_*.cjs` per Phase 0 cleanup table.
- **Acceptance:** Clean working tree; `npm run build` and existing test suites pass.

### Phase 2: Deterministic Shaft Engineering Engine
- **Scope:**
  - Remove silent defaults in `src/engineering/calculations/{shaft,torsion,combinedStress,safetyFactor}.ts`.
  - Standardize `units.ts` (add `rad/s` -> `RPM` and explicit dimensional rejection).
  - Implement `solid-circular-shaft-static` (`v3.0.0-mvp`) with `EngineeringResultContract` (`PASSED` | `FAILED` | `NEEDS_INPUT` | `UNSUPPORTED` | `UNVERIFIED` | `ERROR`), 1% power–torque consistency check, and zero-stress `null`/unloaded handling (removing `999` magic number).
  - Retire hardcoded `explanationResponse` in `src/data/aiResponses.ts`.
- **Tests:** Independent reference suite covering Test Case A, Test Case B, and all 12 boundary/error cases in `phase-1-test-and-verification-plan.md`.

### Phase 3: Projects, Materials & Calculation Persistence
- **Scope:**
  - Unify `materials_catalog` (DB) and `src/data/materials.ts` so `materials_catalog` is the single runtime source of truth with `propertyBasis` and `sourceDocument`.
  - Update `analysisService.ts` and `reportService.ts` to store and return `EngineeringResultContract` snapshots, mark outdated runs on input change, and enforce `analysisRunId` backing for reports.
- **Tests:** Reproducibility test (mutate catalog after run -> reload run/report -> values unchanged).

### Phase 4: Gemini Agentic Copilot
- **Scope:**
  - Formalize `LLMProvider` interface in `server/services/providers/types.ts`.
  - Register the 8 MVP shaft tools in `server/tools/engineeringTools.ts` with strict Zod + `inputPolicy.ts` validation.
  - Verify `geminiProvider.ts` multi-turn flow (missing input -> clarification -> tool execution -> explanation -> save -> report) and `GEMINI_MODEL` validity.
- **Tests:** Automated mocked `@google/genai` SDK test + optional live Gemini smoke test when `GEMINI_API_KEY` is configured.

### Phase 5: Complete Engineering Workspace (Frontend ↔ Backend)
- **Scope:**
  - Re-enable/verify `AuthGate` in `src/App.tsx`.
  - Remove client-side `computeAnalysis` authority from `AppContext.tsx`, `CalculationsPage.tsx`, and `ReportsPage.tsx`; wire UI to `POST /api/projects/:id/analyses`, `POST /api/chat`, and `POST /api/projects/:id/reports`.
  - Ensure project creation starts with explicit/empty requirements (no silent `45 mm` / `aisi-4140` pre-fill).
- **Tests:** End-to-end API + UI workflow test.

### Phase 6: Independent Verification & Pilot Readiness
- **Scope:** Full regression (`test:engineering`, `test:server`, `test:frontend`, `npm run build`), `npm audit`, failure-mode testing, and mechanical engineer report review.
- **Acceptance:** 100% passing tests, zero unverified calculation claims, reproducible PDF/JSON report verified against hand calculations.
