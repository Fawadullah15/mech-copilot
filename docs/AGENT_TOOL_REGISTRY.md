# Quantum MechAI — Unified Agentic Engineering Tool Registry

**Registry Total (Runtime):** `136` deterministic tools registered inside `EngineeringToolRegistry` ([agenticToolRegistry.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticToolRegistry.ts))  
**Source Composition:**
- `29` native Phase 9/10/11–12 CAD, DFM, CAM, Simulation, Pilot & Benchmark tools in [agenticToolRegistry.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticToolRegistry.ts)
- `104` additional unified project, component, revision, memory, file, resource, pricing, solid mechanics, bearing, key, gear, fit, GD&T, fatigue, vibration, CAD/viewport, and reporting tools bridged from `toolMetadataRegistry` ([engineeringTools.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/tools/engineeringTools.ts), `127` chat declarations including `26` Prompt 14 domain extensions in [domainToolsExtension.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/tools/domainToolsExtension.ts))
- `3` DAG meta-workflow tools registered by [agenticWorkflowOrchestrator.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/agenticWorkflowOrchestrator.ts) (`plan_engineering_workflow`, `execute_engineering_workflow`, `get_workflow_status`)

Every execution passes through `EngineeringResultVerifier` ([engineeringResultVerifier.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/engineeringResultVerifier.ts)) producing explicit verification statuses (`EXECUTION_SUCCESS`, `EXECUTION_FAILED`, `INPUT_INCOMPLETE`, `RESULT_WITH_WARNINGS`, `RESULT_UNVERIFIED`, `ENGINEER_REVIEW_REQUIRED`, `ENGINEER_APPROVED`).

---

## 1. Orchestrator Meta-Workflow Tools (`3`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `plan_engineering_workflow` | `REPORTING` | `READ_ONLY` | `false` | Builds a structured DAG execution plan and identifies missing inputs for Workflows A–G. |
| `execute_engineering_workflow` | `REPORTING` | `REVERSIBLE` | `false` | Creates and executes an autonomous DAG workflow (Workflows A–G) with checkpointing, verification, and approval gating. |
| `get_workflow_status` | `REPORTING` | `READ_ONLY` | `false` | Retrieves persisted workflow status, step DAG checkpoints, verification statuses, and pending approvals. |

---

## 2. Project Lifecycle, Components, Revisions, Memory & Files (`24`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `list_projects` | `CAD` | `READ_ONLY` | `false` | Lists or searches workspace projects. |
| `get_project` | `CAD` | `READ_ONLY` | `false` | Retrieves active or specified project record and components. |
| `create_project` | `CAD` | `REVERSIBLE` | `true` | Creates a persistent project with default hierarchy. |
| `update_project` | `CAD` | `REVERSIBLE` | `true` | Updates project metadata or engineering parameters. |
| `duplicate_project` | `CAD` | `REVERSIBLE` | `true` | Duplicates a project with components and revisions. |
| `archive_project` | `CAD` | `REVERSIBLE` | `true` | Archives a project preserving all files and history. |
| `restore_project` | `CAD` | `REVERSIBLE` | `true` | Restores an archived or deleted project. |
| `save_project` | `SIMULATION` | `REVERSIBLE` | `true` | Creates an immutable milestone checkpoint version snapshot in the project audit history. |
| `save_design_version` | `SIMULATION` | `REVERSIBLE` | `true` | Creates an immutable milestone checkpoint version snapshot in the project audit history. |
| `update_project_parameters` | `SIMULATION` | `REVERSIBLE` | `true` | Updates active project engineering parameters (diameter, length, torque, force, material, etc.). |
| `list_project_components` | `CAD` | `READ_ONLY` | `false` | Lists components and active revisions for a project. |
| `get_component_details` | `CAD` | `READ_ONLY` | `false` | Retrieves component revisions, files, and analyses. |
| `create_project_component` | `SIMULATION` | `REVERSIBLE` | `false` | Creates a new tracked mechanical component (with Rev A) under an existing project. |
| `create_component_revision` | `SIMULATION` | `REVERSIBLE` | `false` | Creates an immutable component revision (`DRAFT`, `RELEASED`, or `OBSOLETE`). |
| `compare_component_revisions` | `SIMULATION` | `READ_ONLY` | `false` | Compares parameters and statuses across component revisions. |
| `record_project_requirement` | `SIMULATION` | `REVERSIBLE` | `false` | Records an engineering requirement, constraint, or correction with explicit source provenance. |
| `record_design_decision` | `SIMULATION` | `REVERSIBLE` | `false` | Records a design decision linked to project and active component revision. |
| `mark_dependent_artifacts_stale` | `SIMULATION` | `REVERSIBLE` | `false` | Marks dependent analyses, DFM, process plans, CAM, and reports stale after a parameter/material change. |
| `retrieve_project_history` | `CAD` | `READ_ONLY` | `false` | Retrieves complete project engineering timeline and history. |
| `get_project_revision_history` | `REPORTING` | `READ_ONLY` | `false` | Retrieves immutable SQLite revision timeline, changed parameter deltas, and milestone notes. |
| `list_project_files` | `CAD` | `READ_ONLY` | `false` | Lists uploaded CAD, DXF, mesh, and G-code files. |
| `list_project_gcode_files` | `CAD` | `READ_ONLY` | `false` | Lists uploaded CNC G-code programs in the active project along with available CNC machines for CAM inspection. |
| `inspect_file_metadata` | `CAD` | `READ_ONLY` | `false` | Inspects uploaded file metadata, SHA-256 checksum, format capability, and duplicate detection. |
| `retrieve_project_reports` | `REPORTING` | `READ_ONLY` | `false` | Retrieves generated engineering reports for the project. |

---

## 3. OpenCASCADE CAD, Parametric Geometry & DFM Inspection (`26`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `analyze_cad_geometry` | `CAD` | `READ_ONLY` | `false` | Extracts exact B-rep topology, volumes, areas, and bounding boxes from uploaded CAD STEP/IGES files. |
| `recognize_cad_features` | `CAD` | `READ_ONLY` | `false` | Identifies manufacturing features (holes, planar faces, pockets, cylindrical steps) from B-rep solids. |
| `compare_geometry_revisions` | `CAD` | `READ_ONLY` | `false` | Compares two persisted CAD geometry analysis runs and computes volumetric/bounding deltas. |
| `inspect_manufacturability` | `DFM` | `READ_ONLY` | `false` | Runs design for manufacturability (DFM) rules: wall thickness, tool accessibility, internal corner radii. |
| `create_shaft` | `SIMULATION` | `REVERSIBLE` | `true` | Initializes a new parametric stepped shaft model with specified envelope dimensions and loads. |
| `update_shaft` | `SIMULATION` | `REVERSIBLE` | `true` | Updates shaft geometry and mechanical loads on active project. |
| `add_shaft_section` | `SIMULATION` | `REVERSIBLE` | `true` | Adds a stepped journal, shoulder, or hub seat section to the shaft model. |
| `remove_shaft_feature` | `SIMULATION` | `REVERSIBLE` | `true` | Removes or suppresses a feature (keyway, chamfer, fillet) from shaft geometry. |
| `update_shaft_dimensions` | `SIMULATION` | `REVERSIBLE` | `true` | Modifies diameter and length dimensions with parametric synchronization. |
| `get_shaft_geometry` | `SIMULATION` | `READ_ONLY` | `false` | Calculates exact parametric stepped shaft geometry model, journal sizes, fillets, keyway dimensions. |
| `create_shaft_geometry` | `CAD` | `REVERSIBLE` | `true` | Generates parametric 3D/2D shaft CAD model from input parameters, computing volume and bounding envelope. |
| `update_shaft_geometry` | `CAD` | `REVERSIBLE` | `true` | Modifies geometric envelope dimensions of the active CAD model. |
| `update_shaft_feature` | `CAD` | `REVERSIBLE` | `true` | Modifies dimension or location of an existing shaft geometric feature. |
| `get_model_geometry` | `CAD` | `READ_ONLY` | `false` | Returns current CAD geometry tree, section coordinates, volume, and mass properties. |
| `get_model_dimensions` | `CAD` | `READ_ONLY` | `false` | Returns bounding box dimensions and envelope coordinates of the CAD model. |
| `get_model_status` | `CAD` | `READ_ONLY` | `false` | Returns CAD mesh validity, generation status, and regeneration timestamp. |
| `regenerate_geometry` | `CAD` | `REVERSIBLE` | `true` | Regenerates 3D CAD mesh geometry and updates 2D orthographic bounds. |
| `regenerate_model` | `CAD` | `REVERSIBLE` | `true` | Forces complete CAD geometry recomputation and parametric mesh regeneration. |
| `select_component` | `CAD` | `READ_ONLY` | `false` | Highlights and inspects a specific CAD subcomponent (shaft body, bearings, gear, keyway). |
| `select_model_component` | `CAD` | `READ_ONLY` | `false` | Focuses and highlights a component (shaft, bearing, gear, keyway) in the 3D viewport. |
| `update_feature_visibility` | `CAD` | `REVERSIBLE` | `false` | Toggles visibility layers in 2D blueprint / 3D CAD workspace. |
| `update_component_visibility` | `CAD` | `READ_ONLY` | `false` | Toggles visibility of CAD components, drawing layers, or annotations. |
| `set_camera_view` | `CAD` | `READ_ONLY` | `false` | Adjusts CAD viewport camera angle (`Front`, `Top`, `Side`, `Isometric`) or workspace layout mode. |
| `set_shaft_length` | `SIMULATION` | `REVERSIBLE` | `true` | Updates shaft span length between bearing supports in millimeters. |
| `set_shaft_diameter` | `SIMULATION` | `REVERSIBLE` | `true` | Updates outer shaft diameter in millimeters. |
| `set_shaft_sections` | `SIMULATION` | `REVERSIBLE` | `true` | Configures stepped shaft sections array with individual diameters and lengths. |

*(Additional parameter setters: `set_shaft_features`.)*

---

## 4. Solid Mechanics, Machine Elements, Fits, Fatigue & Vibration (`34`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `get_project_status` | `SIMULATION` | `READ_ONLY` | `false` | Returns current design status, validation state, completion percentage, and latest metrics. |
| `get_project_inputs` | `SIMULATION` | `READ_ONLY` | `false` | Returns all current engineering design inputs for the active or specified project. |
| `get_project_results` | `SIMULATION` | `READ_ONLY` | `false` | Returns latest calculated stresses, factor of safety, deflection, and pass/fail compliance states. |
| `get_current_engineering_inputs` | `SIMULATION` | `READ_ONLY` | `false` | Retrieves all active engineering input parameters in the current design workspace. |
| `validate_engineering_inputs` | `SIMULATION` | `READ_ONLY` | `false` | Validates all input parameters against physical boundaries and engineering limits before calculations. |
| `set_shaft_features` | `SIMULATION` | `REVERSIBLE` | `true` | Adds or updates geometric features (keyways, fillets, shoulders, chamfers). |
| `set_operating_speed` | `SIMULATION` | `REVERSIBLE` | `true` | Sets rotational operating speed in RPM and computes angular velocity. |
| `set_torque` | `SIMULATION` | `REVERSIBLE` | `true` | Sets transmitted torsional moment in N·m. |
| `set_applied_loads` | `SIMULATION` | `REVERSIBLE` | `true` | Sets radial bending loads, axial thrust loads, and direct bending moments. |
| `set_support_conditions` | `SIMULATION` | `REVERSIBLE` | `true` | Sets bearing support locations and support boundary conditions. |
| `set_design_factor` | `SIMULATION` | `REVERSIBLE` | `true` | Sets required target factor of safety for design sizing and compliance verification. |
| `calculate_power` | `SIMULATION` | `READ_ONLY` | `false` | Calculates transmitted mechanical power (kW, hp) and angular velocity from torque and speed. |
| `calculate_transmitted_power` | `SIMULATION` | `READ_ONLY` | `false` | Computes mechanical power (kW, HP) and angular velocity from applied torque and RPM. |
| `calculate_torsional_stress` | `SIMULATION` | `READ_ONLY` | `false` | Calculates pure torsional shear stress and polar section modulus. |
| `calculate_bending_stress` | `SIMULATION` | `READ_ONLY` | `false` | Calculates maximum bending moment and normal stress for simply supported span. |
| `calculate_combined_stress` | `SIMULATION` | `READ_ONLY` | `false` | Calculates combined multiaxial stresses, Mohr circle principal stresses, von Mises and Tresca equivalent stresses. |
| `calculate_failure_criteria` | `SIMULATION` | `READ_ONLY` | `false` | Evaluates yield failure criteria (Von Mises distortion energy vs Tresca maximum shear stress). |
| `calculate_factor_of_safety` | `SIMULATION` | `READ_ONLY` | `false` | Evaluates factor of safety (`Sy / sigma_eq`), reserve margin, and structural compliance. |
| `calculate_required_diameter` | `SIMULATION` | `READ_ONLY` | `false` | Calculates minimum required solid circular shaft diameter to satisfy target factor of safety via bounded bisection. |
| `calculate_required_shaft_diameter` | `SIMULATION` | `READ_ONLY` | `false` | Calculates minimum required shaft diameter (backward compatibility alias). |
| `calculate_deflection` | `SIMULATION` | `READ_ONLY` | `false` | Calculates Euler-Bernoulli flexural centerline deflection, support slope, and checks vs `L/1000` limit. |
| `calculate_shaft_deflection` | `SIMULATION` | `READ_ONLY` | `false` | Computes maximum centerline beam deflection, support slopes, and stiffness compliance. |
| `validate_design` | `SIMULATION` | `READ_ONLY` | `false` | Executes the 9-point deterministic engineering verification matrix. |
| `validate_design_results` | `SIMULATION` | `READ_ONLY` | `false` | Verifies all calculated stresses, FoS, deflection, and slopes against standard mechanical engineering limits. |
| `run_full_shaft_analysis` | `SIMULATION` | `READ_ONLY` | `false` | Executes full synthesis analysis aggregating torsion, bending, combined stress, deflection, and safety factor. |
| `run_complete_shaft_analysis` | `SIMULATION` | `READ_ONLY` | `false` | Executes complete end-to-end deterministic solid mechanics pipeline and persists immutable `analysis_runs` snapshot. |
| `compare_shaft_designs` | `SIMULATION` | `READ_ONLY` | `false` | Compares two shaft configurations and outputs comparative deltas for stress, mass, and factor of safety. |
| `calculate_bearing_life_and_loads` | `SIMULATION` | `READ_ONLY` | `false` | Computes deterministic shaft support reactions, equivalent dynamic load, ISO 281 L10 life, and ISO 76 static safety. |
| `calculate_shaft_hub_connection` | `SIMULATION` | `READ_ONLY` | `false` | Evaluates DIN 6885-1 parallel key shear and bearing pressure for a shaft-hub torque connection. |
| `calculate_gear_geometry` | `SIMULATION` | `READ_ONLY` | `false` | Computes ISO 21771-1 cylindrical involute gear geometry from module, teeth, pressure angle, and helix angle. |
| `calculate_tolerances_and_fits` | `SIMULATION` | `READ_ONLY` | `false` | Computes ISO 286 hole/shaft fit limits and clearance/interference band. |
| `calculate_fatigue_and_stress_concentration` | `SIMULATION` | `READ_ONLY` | `false` | Computes Marin endurance modification factors and Basquin S-N fatigue life with notch sensitivity. |
| `calculate_vibration_critical_speed` | `SIMULATION` | `READ_ONLY` | `false` | Computes Euler-Bernoulli finite-element rotor natural frequencies and critical speed margins. |
| `run_machining_stability` | `SIMULATION` | `READ_ONLY` | `false` | Runs Altintas-Budak chatter stability calculation strictly when measured modal parameters exist; returns `INSUFFICIENT_DATA` otherwise. |

---

## 5. Materials, Manufacturing Resources, CAM, Process Planning & CNC Simulation (`25`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `search_materials` | `MANUFACTURING` | `READ_ONLY` | `false` | Searches certified engineering materials catalog by keyword, alloy family, or minimum yield strength. |
| `get_material_properties` | `MANUFACTURING` | `READ_ONLY` | `false` | Retrieves certified metallurgical properties from database. |
| `get_material_details` | `MANUFACTURING` | `READ_ONLY` | `false` | Returns complete certified mechanical, physical, and thermal properties for a material. |
| `compare_materials` | `MANUFACTURING` | `READ_ONLY` | `false` | Compares multiple certified materials side-by-side with property deltas and strength-to-weight ratios. |
| `select_material` | `MANUFACTURING` | `REVERSIBLE` | `false` | Selects optimal verified industrial material from catalog matching strength, hardness, and machinability. |
| `update_material_selection` | `MANUFACTURING` | `REVERSIBLE` | `true` | Selects and assigns a certified material alloy to the active shaft design project. |
| `set_material` | `SIMULATION` | `REVERSIBLE` | `true` | Assigns certified material from materials database to the current project. |
| `list_cnc_machines` | `MANUFACTURING` | `READ_ONLY` | `false` | Searches CNC machine records in the manufacturing resource database. |
| `select_cnc_machine` | `MANUFACTURING` | `REVERSIBLE` | `false` | Evaluates machine envelope, spindle power, RPM limits, and kinematic suitability. |
| `check_machine_compatibility` | `MANUFACTURING` | `READ_ONLY` | `false` | Evaluates workpiece dimensions and power/RPM requirements against CNC machine work envelopes. |
| `list_cutting_tools` | `MANUFACTURING` | `READ_ONLY` | `false` | Lists compatible cutting tools and toolholders from the resource database. |
| `select_cutting_tools` | `MANUFACTURING` | `REVERSIBLE` | `false` | Selects verified cutting tools, holders, and inserts from catalog matching required operations. |
| `inspect_gcode_program` | `CAM` | `READ_ONLY` | `false` | Parses CNC G-code programs, identifies modal states, and detects syntax or rapid plunge violations. |
| `compare_manufacturing_strategies` | `CAD` | `READ_ONLY` | `false` | Compares 3-axis milling, 2-axis turning, and multi-axis strategies for setup count, cycle time, and tooling overhead. |
| `generate_process_plan` | `MANUFACTURING` | `REVERSIBLE` | `false` | Generates complete 12-stage CNC manufacturing routing, dependency DAG, parameters, and time estimates. |
| `generate_manufacturing_process_plan` | `CAD` | `REVERSIBLE` | `false` | Generates a traceable manufacturing process plan from an inspected CAD part, selecting compatible machines and tools. |
| `approve_manufacturing_handoff` | `MANUFACTURING` | `HIGH_IMPACT` | `true` | Locks the process plan and authorizes manufacturing release. Requires explicit human confirmation. |
| `approve_manufacturing_process_plan` | `CAD` | `HIGH_IMPACT` | `true` | Approves and locks a manufacturing process plan revision for production. Requires explicit user confirmation. |
| `configure_cnc_simulation` | `SIMULATION` | `REVERSIBLE` | `false` | Configures virtual setup: machine envelope, workholding vise, workpiece stock, and WCS datum. |
| `run_cnc_simulation` | `SIMULATION` | `REVERSIBLE` | `false` | Executes high-fidelity kinematic simulation, collision detection, swept-volume material removal, and CAD deviation. |
| `evaluate_machining_stability` | `SIMULATION` | `READ_ONLY` | `false` | Computes analytical chatter stability lobes using Altintas-Budak modal formulation when valid modal inputs exist. |
| `check_pricing_completeness` | `REPORTING` | `READ_ONLY` | `false` | Checks configured regional material and machine pricing records and explicitly lists missing pricing rates. |
| `estimate_manufacturing_cost` | `REPORTING` | `REPORTING` (`READ_ONLY`) | `false` | Calculates conditional machining and material cost strictly from configured pricing profiles without fabricating missing prices. |

*(Note: `estimate_manufacturing_cost` has category `REPORTING`, tier `READ_ONLY`, `requiresApproval = false`.)*

---

## 6. Drawings, Verification, Reporting, Industrial Pilot & Benchmark (`24`)

| Tool Name | Category | Tier | Requires Approval | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `generate_orthographic_drawing` | `REPORTING` | `REVERSIBLE` | `false` | Generates ISO 5457 technical drawing layout, orthographic views, and associative dimensions. |
| `validate_drawing_dimensions` | `REPORTING` | `READ_ONLY` | `false` | Verifies drawing dimensional closure, keyway span fitting, and ISO 2768 tolerances. |
| `check_gdt_and_drawing` | `REPORTING` | `READ_ONLY` | `false` | Evaluates GD&T datums, feature control frames, and drawing readiness on current shaft parameters. |
| `export_drawing` | `REPORTING` | `REVERSIBLE` | `false` | Exports engineering drawing as SVG, PNG raster, or JSON audit spec. |
| `run_design_verification` | `REPORTING` | `READ_ONLY` | `false` | Runs comprehensive 11-point engineering verification matrix. |
| `generate_engineering_report` | `REPORTING` | `REVERSIBLE` | `false` | Compiles formal 18-section mechanical engineering calculation and verification audit report. |
| `generate_complete_engineering_and_manufacturing_report` | `REPORTING` | `REVERSIBLE` | `false` | Generates and persists a unified engineering & manufacturing report stating verified results and explicit missing evidence. |
| `export_pdf_report` | `REPORTING` | `REVERSIBLE` | `false` | Generates and downloads 10-section PDF engineering calculation and verification audit report. |
| `prepare_print_document` | `REPORTING` | `REVERSIBLE` | `false` | Prepares print-ready document layout and triggers browser print dialog. |
| `create_pilot_project` | `MANUFACTURING` | `REVERSIBLE` | `false` | Registers an industrial pilot partner organization and primary manufacturing site profile. |
| `register_pilot_machine` | `MANUFACTURING` | `REVERSIBLE` | `false` | Registers a physical on-site CNC machine profile with calibrated travels, spindle envelope, and provenance. |
| `register_pilot_tooling` | `MANUFACTURING` | `REVERSIBLE` | `false` | Registers physical cutting tool and toolholder assembly measurements including TIR and gauge length. |
| `import_validation_dataset` | `MANUFACTURING` | `REVERSIBLE` | `false` | Bundles CAD model, CAM program, machine profile, tooling, and quotation into a traceable validation dataset with SHA-256 fingerprints. |
| `compare_engineering_results` | `REPORTING` | `READ_ONLY` | `false` | Evaluates engineering predictions against empirical/CMM measurements across 7 disciplines. |
| `record_production_observation` | `MANUFACTURING` | `REVERSIBLE` | `false` | Records actual shop-floor observations for a validation dataset. |
| `submit_engineering_review` | `REPORTING` | `HIGH_IMPACT` | `true` | Records licensed manufacturing engineer formal review and disposition while keeping engine results immutable. |
| `generate_pilot_report` | `REPORTING` | `HIGH_IMPACT` | `false` | Compiles formal 22-section markdown validation report with SHA-256 fingerprint and pilot readiness decision. |
| `create_benchmark_campaign` | `REPORTING` | `REVERSIBLE` | `false` | Creates a five-component industrial benchmark validation campaign with company workspace isolation. |
| `register_benchmark_component` | `CAD` | `REVERSIBLE` | `false` | Registers a real mechanical component in a benchmark campaign. |
| `import_reference_evidence` | `REPORTING` | `REVERSIBLE` | `false` | Organizes and records immutable independent reference measurements supplied by an engineer/CMM/OEM source. |
| `run_component_validation` | `SIMULATION` | `REVERSIBLE` | `false` | Executes Quantum MechAI deterministic engines on genuine component inputs. |
| `compare_engineering_reference` | `REPORTING` | `READ_ONLY` | `false` | Compares Quantum MechAI predictions against immutable independent reference evidence, preserving all failed revisions. |
| `calculate_validation_metrics` | `REPORTING` | `READ_ONLY` | `false` | Retrieves unit-segregated numerical error metrics (MAE, MAPE, Max Error, RMSE, zero-ref flags, DFM agreement counts). |
| `record_engineer_assessment` | `REPORTING` | `HIGH_IMPACT` | `true` | Records an authorized human engineer assessment (`Accepted`/`Disputed`/`Rejected`). Copilot cannot self-approve. |

*(Additional benchmark tools registered directly: `create_corrective_action` (`REPORTING`, `REVERSIBLE`), `regenerate_validation_report` (`REPORTING`, `READ_ONLY`) — included in the 136 runtime total.)*
