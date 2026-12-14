# Quantum MechAI — Project Stabilization & Release Report

**Repository:** `Fawadullah15/mech-copilot`  
**Target Branch:** `mvp/industrial-pilot`  
**Prior Remote HEAD:** `59329cfb991263a125bc5e61dfa8d1e3007c9af5`  
**Date:** 2026-12-10  
**Audit Decision:** **STABILIZED & READY FOR CONTROLLED PILOT EVALUATION** (Not certified for unattended production/safety-critical manufacturing sign-off).

---

## 1. Executive Audit Summary
Reproduced the CI failure on `origin/mvp/industrial-pilot` (`59329cf`): `npm run test:server` failed **54 / 255** tests (201 passed, 54 failed), including `server/__tests__/toolApprovalGate.test.ts:335` (`Expected: NOT_GENERATED`, `Actual: PREVIEW_SPEC_NOT_SAVED`), `ai.test.ts`, `benchmarkValidation.test.ts`, `e2eWorkflows.test.ts`, `engineeringAccuracy.test.ts`, `engineeringAgent.test.ts`, `llm.integration.test.ts`, `prompt07Acceptance.test.ts`, `prompt08Acceptance.test.ts`, `prompt09Acceptance.test.ts`, `prompt13LifecycleIntegrityCopilot.test.ts`, `prompt14AgenticOsAcceptance.test.ts`, and `reportsAndPdfStorage.test.ts`.

Integrating the verified Phase 0–6 implementation onto `mvp/industrial-pilot` (preserving `.github/workflows/mvp-ci.yml` and `docs/QUANTUM_MECHAI_MVP_MASTER_PLAN.md`, removing unreferenced `server/services/shaftAnalysisInputService.ts`, and adding Phase 2–6 test suites to `package.json`) resolved all **54** server test failures at their root cause and added full deterministic, provenance, agent-security, and browser E2E coverage.

---

## 2. Root Causes & Corrections Register

| Issue ID | File(s) | Severity | Root Cause | Correction | Regression Test |
|---|---|---|---|---|---|
| **STAB-01** | `server/tools/engineeringTools.ts`, `server/__tests__/toolApprovalGate.test.ts` | High | `59329cf` changed `get_model_status` `status` to `PREVIEW_SPEC_NOT_SAVED` and altered legacy tool contracts, breaking 54 tests across 13 files. | Restored verified Phase 0–6 tool & service contracts on `mvp/industrial-pilot` and removed broken `shaftAnalysisInputService.ts`. | `npm run test:server` (244/244 pass) |
| **STAB-02** | `src/data/materials.ts`, `server/db/migration027.ts`, `analysisService.ts`, `mvpShaftTools.ts`, `resourceService.ts` | Critical | Seeded handbook materials (including `aisi-4140` at 655 MPa) carried typical values marked `verified`, and `resourceOrigin === 'system'` bypassed `verificationStatus`. | Removed `resourceOrigin === 'system'` bypass, defaulted missing status to `unverified`, downgraded seeded system handbook materials via `migration027` while preserving historical snapshots. | `phase3ShaftPersistenceAndReports.test.ts`, `shaftStaticApi.test.ts`, `materials_constraints.test.ts` |
| **STAB-03** | `src/engineering/shaftStatic/engine.ts` | High | Rotating shafts under bending experience cyclic reversed stress, which static yield does not assess. | Added conditional rotating-shaft cyclic-bending fatigue warning whenever `rotationalSpeedRpm > 0`. | `shaft_static_mvp.test.ts`, `shaft_static_benchmark_p6.test.ts` |
| **STAB-04** | `server/services/agent/mvpShaftTools.ts`, `agentOrchestrator.ts` | High | Draft-creating tools were labeled `READ_ONLY`. | Introduced explicit `MVP_TOOL_PERMISSIONS` (`QUERY`, `DRAFT_MUTATION`, `COMMIT_MUTATION`, `REPORT_MUTATION`). | `phase4AgentOrchestrator.test.ts`, `phase6AgentAudit.test.ts` |
| **STAB-05** | `src/data/aiResponses.ts`, `src/context/AppContext.tsx` | Medium | Hardcoded mock `explanationResponse` with fabricated `42.27 mm` math existed in `aiResponses.ts`. | Removed `explanationResponse` and unused import from `AppContext.tsx`. | `npm run build`, `verify-phase5-browser-e2e.mjs` |
| **STAB-06** | `package.json` | Medium | Phase 2–6 test suites were not included in `npm test` (CI workflow). | Added `shaft_static_mvp.test.ts`, `shaft_static_benchmark_p6.test.ts`, `gear_rating.test.ts`, `shaftStaticApi.test.ts`, `phase3ShaftPersistenceAndReports.test.ts`, `phase4GeminiProvider.test.ts`, `phase4AgentOrchestrator.test.ts`, `phase6AgentAudit.test.ts`, `phase3WorkspaceApi.test.ts` to `package.json`. | `npm test` (499/499 pass) |

---

## 3. Verification Summary (Observed on `mvp/industrial-pilot`)
- **TypeScript (`npx tsc --noEmit`):** Exit 0
- **Production Build (`npm run build`):** Exit 0 (`2378` modules, `30.11s`)
- **Full Test Suite (`npm test`):** Exit 0 — **499 / 499 passed, 0 failed, 0 skipped**
  - `test:engineering`: **219 / 219** passed (`5236.36 ms`)
  - `test:server`: **244 / 244** passed across 95 suites (`630033.26 ms`)
  - `test:frontend`: **36 / 36** passed across 14 suites (`1543.45 ms`)
- **Playwright Browser E2E (`scripts/verify-phase5-browser-e2e.mjs`):** Exit 0 (all 6 scenarios passed with live Gemini API, disposable SQLite DB, PDF `%PDF-` & JSON downloads, and cross-project isolation)
- **Disposable DB Backup/Restore & Perf (`scripts/verify-phase6-ops-and-perf.ts`):** Exit 0 (`migrationVersion: 27`, `VACUUM INTO` backup + restore + `PRAGMA integrity_check` = `ok`, solver median `0.041 ms`)
- **Dependency Audit (`npm audit --omit=dev`):** 0 vulnerabilities (`total: 0`)

---

## 4. Remaining Limitations & Known Risks
- Supported MVP solver (`solid-circular-shaft-static v3.0.0-mvp`) covers **static nominal yielding** of uniform solid circular shafts only; fatigue, stress concentrations ($K_t, K_f$), deflection, critical speed, and hollow shafts are excluded.
- Seeded handbook materials remain `unverified` (`UNVERIFIED` calculation status) until mill-certified / standard-minimum section-size records are supplied.
- External Pilot 1 & Pilot 2 evaluations (`docs/industrial-validation/pilot-evaluation-protocol.md`) are **NOT YET CONDUCTED**.
- Free-tier Gemini API (`gemini-3.5-flash-lite`, 15 RPM) can trigger `429 RESOURCE_EXHAUSTED` under burst traffic.
