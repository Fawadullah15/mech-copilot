# Quantum MechAI — Engineering Dependency & Change-Impact Model

**Governing Modules:** [engineeringDependencyService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/engineeringDependencyService.ts), [projectMemoryService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/projectMemoryService.ts), [migration019.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration019.ts)

---

## 1. Connected Engineering Chain
`engineering_calculation_links` tracks dependencies across `19` lifecycle domains for every project and component revision:

`cad_geometry` -> `shaft_mechanics` -> `fatigue` -> `bearings` -> `keys` -> `gears` -> `iso_fits` -> `gdt` -> `vibration` -> `material` -> `dfm` -> `machine_selection` -> `tool_selection` -> `cutting_parameters` -> `process_plan` -> `cam_program` -> `cnc_simulation` -> `cost_estimate` -> `report`

Each node records `analysis_run_id`, `material_id`, `machine_id`, `tool_id`, `process_plan_id`, `cost_estimate_id`, `upstream_inputs_json`, `assumptions_json`, `source_refs_json`, `status` (`CURRENT`, `STALE`, `UNSUPPORTED`, `INPUT_INCOMPLETE`), and `stale_reason`.

---

## 2. Automated Change-Impact Propagation
`propagateChangeImpact()` (invoked directly or via Copilot `propagate_engineering_change_impact`):
- **Material Change:** Marks `shaft_mechanics`, `fatigue`, `keys`, `gears`, `vibration`, `dfm`, `cutting_parameters`, `process_plan`, `cnc_simulation`, `cost_estimate`, and `report` as `STALE`; sets `analysis_runs.is_outdated = 1`; updates `ProjectMemoryService` stale artifacts.
- **Geometry Change:** Invalidates CAD, solid mechanics, fits, GD&T, DFM, machine/tool/process/CAM/simulation, cost, and report.
- **Machine / Tool Change:** Invalidates cutting parameters, process plan, CAM, CNC simulation, cost, and report.
- **Pricing / Load Change:** Invalidates dependent cost/report or mechanics/drawing nodes respectively without deleting or overwriting historical runs.

Reports generated via `generate_complete_engineering_and_manufacturing_report` explicitly surface `staleDomains` and `staleArtifacts` alongside current outputs.
