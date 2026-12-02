# Quantum MechAI — Engineering Resource Platform

**Scope:** Unified SQLite-backed Material, CNC Machine, Cutting Tool & Toolholder Catalogs with Governance, Comparison & Export (`migration008` + `migration019`)

---

## 1. Unified Resource Architecture
Rather than creating parallel catalogs, Prompt 15 extends the existing SQLite tables (`materials_catalog`, `material_machining_profiles`, `cnc_machines`, `machine_axes_limits`, `machine_spindle_curves`, `tool_holders`, `cutting_tools`, `tool_material_compatibility`, `cutting_parameter_recommendations`, `pricing_rates`, `resource_sources`, `resource_revision_history`) through:
- [resourceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/resourceService.ts)
- [manufacturingResourceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/manufacturingResourceService.ts)
- [resourceGovernanceService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/resourceGovernanceService.ts)
- [resources.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/resources.ts)

---

## 2. Core Resource Capabilities
1. **Materials Catalog:** Structured properties (`yieldStrength`, `tensileStrength`, `elasticModulus`, `density`, `poissonsRatio`, `shearModulus`, `hardnessHB/HRC/HV`, thermal conductivity, specific heat, ISO material group, machinability rating, heat treatment, `material_machining_profiles`).
2. **CNC Machine Profiles:** Manufacturer, model, category (`2_AXIS_LATHE`, `TURNING_CENTER`, `3_AXIS_VMC`, `3_AXIS_HMC`, `4_AXIS_MC`, `5_AXIS_MC`), axis travels, spindle speed/power/torque curves, feed/rapid rates, tool changer capacity, spindle taper/interface, controller, and verification status.
3. **Cutting Tools & Toolholder Assembly Compatibility:** Tool manufacturer/code, type, diameter, flutes, flute/overall length, shank diameter, holder interface, coating, substrate, plus `checkToolHolderCompatibility()` verifying shank clamping fit, spindle taper match, cantilever L/D ratio, and TIR runout.
4. **Comparison & Export:** `POST /api/resources/compare` (`compare_engineering_resources`) compares materials, machines, or cutting tools side-by-side with completeness metrics; `GET /api/resources/export/:entityType?format=csv|json` exports authorized workspace catalogs.
