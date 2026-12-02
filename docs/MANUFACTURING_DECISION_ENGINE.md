# Quantum MechAI — Manufacturing Decision Engine

**Governing Modules:** [manufacturingDecisionService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/manufacturingDecisionService.ts), [resourceSelectionEngine.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/processPlanning/resourceSelectionEngine.ts), [cuttingPhysicsAndTimeEngine.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/processPlanning/cuttingPhysicsAndTimeEngine.ts), [processPlanningService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/processPlanning/processPlanningService.ts)

---

## 1. Machine Suitability Evaluation (`evaluateMachineSuitability`)
`POST /api/resources/decision/machines` (`evaluate_machine_suitability`) evaluates every workspace CNC machine against:
- Component dimensions & work envelope utilization (`x/y/zTravelMm` or `maxTurningDiameterMm`/`maxTurningLengthMm`)
- Process & axis requirements (`2_axis_turning`, `3_axis_milling`, `turning_and_milling`)
- Spindle speed, continuous/max power, torque curve, tool changer capacity, spindle interface (`spindleTaper`)
- Resource completeness & verification status

Results are explicitly partitioned into `suitableMachines`, `unsuitableMachines` (with exact disqualifiers), and `insufficientDataMachines`. Machines with missing specifications are never ranked as `PASS`.

---

## 2. Cutting Parameter Intelligence (`selectToolAndCalculateCuttingParameters`)
`POST /api/resources/decision/cutting-params` (`calculate_cutting_parameters`):
- Evaluates tool, toolholder, and machine spindle compatibility.
- Separates **manufacturer-recommended cutting data** (`cutting_parameter_recommendations`) from **internally calculated starting parameters** (`conservative`, `balanced`, `productivity` alternatives).
- Computes cutting speed ($v_c$), spindle RPM, feed per tooth/rev, table feed rate, axial/radial depths, MRR ($\text{cm}^3/\text{min}$), Kienzle tangential cutting force ($F_c$), spindle power/torque utilization, radial engagement percentage, and cantilever tool deflection ($\delta = F_c L^3 / (3 E I)$).
- Always sets `provenProductionSetting: false` on calculated baselines and discloses missing inputs/feed-limit exceedances.

---

## 3. Manufacturing Route Comparison (`compareManufacturingRoutes`)
`POST /api/resources/decision/routes` (`compare_manufacturing_routes`) compares feasible `2_axis_turning`, `3_axis_milling`, and `turning_and_milling` routes on setup count, tool changes, recommended machine, cycle-time estimate, assumptions, and constraints.
