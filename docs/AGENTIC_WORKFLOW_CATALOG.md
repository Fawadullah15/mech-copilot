# Quantum MechAI — Agentic Workflow Catalog (Workflows A–G & Phase 9 Templates)

All templates are planned through [agentPlannerService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agentPlannerService.ts) and executed with dependency ordering, bounded parallel waves (`MAX_CONCURRENT_STEPS = 4`), checkpointing, verification, and SQLite persistence via [agenticWorkflowOrchestrator.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticWorkflowOrchestrator.ts).

---

## 1. Prompt 14 Engineering OS Workflows (A–G)

### Workflow A — `new_engineering_project`
- **Trigger Example:** *"Create a new project for a power transmission shaft."*
- **DAG Steps:**
  1. `resolve_project` (`get_project`)
  2. `record_requirements` (`record_project_requirement`, parallel group `init`)
  3. `ensure_component` (`list_project_components`, parallel group `init`)
  4. `preliminary_sizing` (`calculate_required_diameter`)
- **Behavior:** Creates/verifies the project and baseline `Rev A` component, persists initial requirements with `[USER_PROVIDED]` provenance, and transitions to `Waiting for Information` prompting for essential missing operating specs (`torqueNm`, `rpm`, `radialForceN`, `lengthMm`).

### Workflow B — `component_engineering_analysis`
- **Trigger Example:** *"Analyze this shaft for the required operating conditions."* / *"Continue the previous analysis."*
- **DAG Steps:**
  1. `get_project_context` (`get_project`, parallel `intake`)
  2. `get_material_specs` (`get_material_details`, parallel `intake`)
  3. `validate_inputs` (`validate_engineering_inputs`)
  4. `run_shaft_analysis` (`run_complete_shaft_analysis`, parallel `mechanics_suite` — persists immutable `analysis_runs` row)
  5. `run_fatigue_check` (`calculate_fatigue_and_stress_concentration`, parallel `mechanics_suite`)
  6. `run_bearing_check` (`calculate_bearing_life_and_loads`, parallel `mechanics_suite`)
  7. `validate_design` (`validate_design_results`)
  8. `generate_report` (`generate_complete_engineering_and_manufacturing_report`)

### Workflow C — `cad_to_manufacturing`
- **Trigger Example:** *"Analyze this STEP file and prepare a manufacturing plan."*
- **DAG Steps:**
  1. `inspect_cad_file` (`inspect_file_metadata` — prefers `cad_part`, excludes `.pdf`/`.json`/`.nc`)
  2. `cad_geometry` (`analyze_cad_geometry` — waits for OpenCASCADE B-Rep analysis)
  3. `cad_features` (`recognize_cad_features`, parallel `cad_downstream`)
  4. `dfm_inspection` (`inspect_manufacturability`, parallel `cad_downstream`)
  5. `machine_compatibility` (`check_machine_compatibility`, parallel `resource_matching`)
  6. `cutting_tools` (`list_cutting_tools`, parallel `resource_matching`)
  7. `process_planning` (`generate_process_plan`)
  8. `pricing_check` (`estimate_manufacturing_cost` — reports `INPUT_INCOMPLETE` when shop rates are unconfigured)

### Workflow D — `cam_program_inspection`
- **Trigger Example:** *"Inspect this CNC program and tell me whether it is safe to review for production."*
- **DAG Steps:**
  1. `inspect_cam_file` (`inspect_file_metadata` — prefers `cam_gcode`)
  2. `gcode_parsing` (`inspect_gcode_program`, parallel `cam_checks`)
  3. `machine_compatibility` (`check_machine_compatibility`, parallel `cam_checks`)
  4. `simulation_run` (`run_cnc_simulation`)
- **Safety Rule:** Always appends production review advisory stating that digital syntax/clearance checks do not replace single-block dry-run prove-out on the physical CNC controller.

### Workflow E — `manufacturing_optimization`
- **Trigger Example:** *"Find a better manufacturing strategy for this component."*
- **DAG Steps:**
  1. `get_project_context` (`get_project`, parallel `opt_intake`)
  2. `list_machines` (`list_cnc_machines`, parallel `opt_intake`)
  3. `pricing_check` (`check_pricing_completeness`, parallel `opt_intake`)
  4. `compare_strategies` (`compare_manufacturing_strategies`)
  5. `process_planning` (`generate_process_plan`)
  6. `handoff_approval` (`approve_manufacturing_handoff`, **`HIGH_IMPACT` · pauses at `WAITING_FOR_APPROVAL`**)
- **Governance:** Execution halts after step 5, creating an `agentic_approvals` row until an authorized engineer/owner approves or rejects via REST `/approvals/:id/decide` or inline Copilot UI controls.

### Workflow F — `change_impact_analysis`
- **Trigger Example:** *"Change the material to stainless steel and update everything affected by it."*
- **DAG Steps:**
  1. `get_project_context` (`get_project`)
  2. `mark_stale` (`mark_dependent_artifacts_stale` — updates `agentic_project_contexts` & `analysis_runs.is_outdated = 1`)
  3. `update_material` (`select_material`)
  4. `create_draft_revision` (`create_component_revision` — creates non-destructive `DRAFT` revision preserving earlier baseline)
  5. `recalc_shaft` (`run_complete_shaft_analysis`, parallel `impact_recalc`)
  6. `recalc_fatigue` (`calculate_fatigue_and_stress_concentration`, parallel `impact_recalc`)
  7. `recheck_pricing` (`check_pricing_completeness`)

### Workflow G — `complete_manufacturing_report`
- **Trigger Example:** *"Prepare the complete engineering and manufacturing report."* / *"Generate the report again."*
- **DAG Steps:**
  1. `retrieve_history` (`retrieve_project_history`, parallel `report_gather`)
  2. `list_files` (`list_project_files`, parallel `report_gather`)
  3. `pricing_check` (`check_pricing_completeness`, parallel `report_gather`)
  4. `check_gdt` (`check_gdt_and_drawing`)
  5. `compile_report` (`generate_complete_engineering_and_manufacturing_report` — lists missing evidence explicitly without fabrication)

---

## 2. Preserved Legacy Phase 9 Templates
- `cad_to_manufacturing_plan` (7 steps, backward-compatible with synthetic envelope fallback explicitly flagged `RESULT_UNVERIFIED` when no CAD file is uploaded and `strictVerification !== true`)
- `complete_manufacturing_simulation` (setup -> collision/material removal -> chatter stability)
- `cost_and_process_optimization`
- `custom_engineering_query`
