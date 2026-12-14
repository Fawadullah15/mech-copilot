# Phase 5: Integration Architecture

## 1. End-to-End Authoritative Data Flow
- **Frontend (`src/`):** `ProjectsPage` -> `ShaftStaticCalculatorPanel` / `MvpShaftCopilotView` -> `ReportsPage` all share `activeProject`, `persistedAnalyses`, and `allMaterials` from `AppContext`.
- **Backend (`server/`):**
  - Direct calculation path: `POST /api/projects/:id/analyses` (`analysisType: 'shaft_static_design'`) -> `analysisService.executeAndSaveAnalysis` -> `runSolidShaftStaticAnalysis` -> `analysis_runs` / `analysis_results` / `engineering_parameters`.
  - Gemini agentic path: `POST /api/chat/mvp` -> `AgentOrchestrator` -> `GeminiInteractionsProvider` (`store: false`) -> `mvpShaftTools` (`validate_shaft_requirements` -> `POST /api/chat/shaft-drafts/:draftId/confirm` -> `size_solid_shaft` / `verify_solid_shaft` -> `save_calculation_result` -> `generate_engineering_report`).
  - Reporting path: `POST /api/projects/:id/reports` -> `reportService.compileShaftStaticReport` -> `pdfService` + `fileStorageService` -> `GET /api/projects/:id/reports/:reportId/download` (`?format=pdf` / `?format=json`).

## 2. Tool Side-Effect Taxonomy (`server/services/agent/mvpShaftTools.ts`)
- `QUERY`: `get_project_context`, `get_material_properties`, `calculate_power_from_torque_and_speed`
- `DRAFT_MUTATION`: `validate_shaft_requirements`, `size_solid_shaft`, `verify_solid_shaft`
- `CONFIRMATION_MUTATION`: `confirmRequirementDraft` (`POST /api/chat/shaft-drafts/:draftId/confirm`)
- `COMMIT_MUTATION`: `save_calculation_result`
- `REPORT_MUTATION`: `generate_engineering_report`
