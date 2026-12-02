# Quantum MechAI — Prompt 14 Agentic Acceptance & Regression Test Report

**Verification Date:** 2026-12-02  
**Codebase State:** Post-final edit (verified cleanly across compiler, bundler, unit/integration suites, security audit, and live Playwright browser verification)

---

## 1. Automated Verification Summary

| Check Command | Scope | Result | Passed / Total | Suites | Duration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `npx tsc --noEmit` | Full TypeScript type check (client + server) | Exit `0` | Clean (`0` errors) | — | — |
| `npm run build` | `tsc && vite build` (`2345` modules) | Exit `0` | `dist/index.html`, JS & CSS bundles | — | `39.62s` |
| `npm run test:engineering` | Core mechanics, bearings, keys, gears, fits, GD&T, fatigue, vibration, drawings, standards, Prompt 04 acceptance | **PASS** | `197 / 197` (`0` failed, `0` skipped) | `52` | `4.87s` |
| `npm run test:frontend` | `chatApi`, `versionApi`, `manufacturingApi`, `resourceApi`, `cadFilesApi`, `benchmarkApi` | **PASS** | `26 / 26` (`0` failed, `0` skipped) | `10` | `1.22s` |
| `npm run test:server` | Full backend API, DB migrations (`v1`–`v18`), RBAC, transactions, OpenCASCADE B-Rep/DFM, CAM, Process Plan, Simulation, Pilot, Benchmark, Prompt 13 & Prompt 14 acceptance | **PASS** | `212 / 212` (`0` failed, `0` skipped) | `84` | `431.51s` |
| **Combined Suite Total** | **All Automated Engineering, Frontend & Backend Tests** | **PASS** | **`435 / 435` (`0` failed, `0` skipped)** | **`146`** | — |
| `npm audit` | Dependency vulnerability scan | Advisory | `1` high vulnerability (`ws 8.0.0–8.22.2`, `GHSA-37g9-w4hg-h9qr`, fix available via `npm audit fix`) | — | — |

---

## 2. Prompt 14 Dedicated Acceptance Tests (`prompt14AgenticOsAcceptance.test.ts`)

Executed cleanly inside `npm run test:server` ([prompt14AgenticOsAcceptance.test.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/__tests__/prompt14AgenticOsAcceptance.test.ts), `12554.22ms` total):

1. **End-to-End Lifecycle Across Workflows A–G (`8196.73ms`) — PASS:**
   - **Workflow A (`new_engineering_project`):** Creates persistent shaft project via Copilot NL command, records requirements in `agentic_project_contexts`, verifies default component + `calculate_required_diameter`, transitions cleanly to `Waiting for Information` (`WAITING_FOR_INPUT`).
   - **Workflow B (`component_engineering_analysis`):** Runs material lookup, input validation, complete shaft analysis (persisting `analysis_runs`), fatigue check, bearing check, design validation, and unified report generation.
   - **Workflow C (`cad_to_manufacturing`):** Uploads real STEP CAD geometry (`stepped_shaft.step`), runs OpenCASCADE B-Rep geometry + feature recognition + DFM + CNC machine compatibility + cutting tools + process planning + conditional pricing (`INPUT_INCOMPLETE` reported honestly when shop rates are unconfigured).
   - **Workflow D (`cam_program_inspection`):** Uploads real G-code program, parses NC blocks, checks machine envelope compatibility, executes CNC simulation, and emits production dry-run prove-out safety notice.
   - **Workflow E (`manufacturing_optimization`):** Evaluates strategies, pauses cleanly at `WAITING_FOR_APPROVAL` for `HIGH_IMPACT` `approve_manufacturing_handoff`, rejects self/viewer approvals with `403`, resumes upon authorized engineer `decideApproval(APPROVED)`, and completes.
   - **Workflow F (`change_impact_analysis`):** Switches material, calls `mark_dependent_artifacts_stale` (updating `agentic_project_contexts` & `analysis_runs.is_outdated = 1`), creates non-destructive `DRAFT` component revision, and recalculates mechanics + pricing impact.
   - **Workflow G (`complete_manufacturing_report`):** Compiles complete engineering & manufacturing report explicitly separating verified values from missing evidence without fabrication.
   - **Continuity Prompt Test:** Verifies *"Analyze the same component again..."* and *"What is missing from manufacturing readiness?"* resolve accurately against active project memory.
2. **Boundary, Verification, Recovery, Idempotency, SSE & Isolation (`1627.17ms`) — PASS:**
   - Confirms `run_machining_stability` returns `INSUFFICIENT_DATA` / `INPUT_INCOMPLETE` when modal tap-test parameters are omitted.
   - Confirms `Workflow C` without uploaded CAD returns `INPUT_INCOMPLETE` rather than fabricating dimensions.
   - Verifies idempotency key deduplication on `POST /api/agent/workflows`.
   - Verifies checkpoint recovery via `agenticWorkflowOrchestrator.recoverInterruptedWorkflows()` transitioning interrupted `RUNNING` workflows to `PARTIALLY_COMPLETED`, followed by `/resume` completion without re-running completed nodes.
   - Verifies SSE progress stream (`GET /api/agent/workflows/:id/stream`) HTTP `200` delivery for authorized owner and HTTP `403` isolation across workspaces (`/memory`, `/workflows/plan`, `/workflows/:id/stream`).

---

## 3. Live Provider Smoke Check & Browser Verification

- **Gemini Provider Check:** Controlled smoke check verified live connectivity (`provider: 'gemini'`, `status: 'connected'`, `model: 'gemini-3.5-flash-lite'`, `verified: true`, `displayStatus: 'Gemini Connected'`).
- **Live Browser End-to-End Run (`http://localhost:5173/`, `1440x900` desktop):**
  - **Console & Network Health:** `0` console errors, `0` HTTP `>= 400` responses during live workflow run.
  - **Workflow C (`cad_to_manufacturing`) Live OpenCASCADE Execution:** Uploaded `stepped_shaft.step`, triggered `Workflow C`, verified live OpenCASCADE `analyze_cad_geometry` (`8/8` steps completed, explicit verification badges `EXECUTION_SUCCESS` / `INPUT_INCOMPLETE` shown per step, and `"← All Workflows"` navigation verified).
  - **Workflow E (`manufacturing_optimization`) Governance Pause & Approval:** Verified live pause at `WAITING_FOR_APPROVAL`, clicked inline `Approve & Continue` control inside [AgentTelemetryCard.tsx](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/src/components/AgentTelemetryCard.tsx), verified transition to `COMPLETED`.
  - **Copilot Chat & Reload Persistence:** Executed bearing life inquiry inside `Copilot Chat`, reloaded browser session, and confirmed Workflows C & E persisted intact in SQLite.

### Visual Verification Evidence
![Prompt 14 Agentic OS Workspace & Workflows](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/docs/screenshots/prompt14-agentic-os-workspace.png)
![Prompt 14 Workflow C Completed 8 of 8 Steps](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/docs/screenshots/prompt14-workflow-c-completed.png)
