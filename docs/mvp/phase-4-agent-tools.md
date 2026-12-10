# Phase 4: MVP Agent Tool Registry (`mvpShaftTools.ts`)

**Implementation:** `server/services/agent/mvpShaftTools.ts`  
**Allowlist:** Exactly 8 approved MVP tools (`MVP_TOOL_NAMES`). Unknown tools return `UNKNOWN_TOOL`.

| # | Tool Name | Permission | Backing Service / Function | Key Guards |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `get_project_context` | `READ_ONLY` | `projectService.getProjectById`, `analysisService.getAnalysisRunsByProject` | Server-scoped `ctx.projectId`; rejects cross-project args (`PROJECT_ISOLATION_VIOLATION`) |
| 2 | `get_material_properties` | `READ_ONLY` | `resourceService.getMaterialById`, `resourceService.getAllMaterials` | Workspace-scoped; never upgrades unverified to verified |
| 3 | `validate_shaft_requirements` | `READ_ONLY` | `validateShaftStaticInputs` (`src/engineering/shaftStatic/validation.ts`) | Creates `shaft_requirement_drafts` with SHA-256 `fingerprint`; never confirms itself |
| 4 | `calculate_power_from_torque_and_speed` | `READ_ONLY` | `calculatePowerTorqueRelationship` (`src/engineering/shaftStatic/mechanics.ts`) | Zod-validated finite non-negative inputs; unit normalization |
| 5 | `size_solid_shaft` | `READ_ONLY` | `sizeSolidCircularShaft` (`src/engineering/shaftStatic/engine.ts`) | Requires `confirmed_at !== null` on `requirementDraftId` matching project/conv/user; creates `shaft_calculation_drafts` |
| 6 | `verify_solid_shaft` | `READ_ONLY` | `verifySolidCircularShaft` (`src/engineering/shaftStatic/engine.ts`) | Requires `confirmed_at !== null`, explicit diameter, static loading; creates `shaft_calculation_drafts` |
| 7 | `save_calculation_result` | `REVERSIBLE` | `analysisService.executeAndSaveAnalysis` (`shaft_static_design`) | Idempotent via `committed_analysis_id`; never accepts raw numbers from Gemini |
| 8 | `generate_engineering_report` | `REVERSIBLE` | `reportService.generateAndSaveReportDocuments` | Requires `userConfirmedReportRequest` and persisted `analysisRunId` belonging to `ctx.projectId` |
