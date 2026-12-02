# CNC Manufacturing Process Planning & Optimization Engine

**Phase 5 — Quantum MechAI (`mech-copilot`)**

## 1. Architecture & Data Reuse

The Process Planning Engine (`server/services/processPlanning/`) orchestrates Phase 2 Manufacturing Resource Database records, Phase 3 OpenCASCADE CAD Geometry & DFM Inspections, and deterministic engineering physics without duplicating resource catalogs:

- `processPlanningService.ts`: Adaptive 12-stage plan generation (`material_prep`, `workholding_setup`, `facing`, `turning_rough`, `turning_finish`, `milling_rough`, `milling_finish`, `drilling`, `boring_reaming`, `chamfer_deburr`, `post_processing`, `inspection`), multi-objective optimization, alternative comparison, revisions, and approval.
- `dependencyEngine.ts`: Directed acyclic graph (DAG) dependency validation, DFS circular dependency detection, roughing-before-finishing and datum precedence checks, topological sorting, and setup grouping.
- `resourceSelectionEngine.ts`: Evaluates all accessible `cnc_machines` (process match, envelope utilization, ATC capacity, spindle RPM & power) and ranks `cutting_tools` + `tool_holders` by family, diameter, corner radius, reach, material compatibility, and cutting parameter availability.
- `cuttingPhysicsAndTimeEngine.ts`: Computes `conservative`, `balanced`, and `productivity` cutting parameter alternatives verified against `material_machining_profiles` (`kc1.1`, `vc`, `fz`) and `machine_spindle_curves`, plus batch production time estimation (`prototype` = 1, `small_batch` = 10, `medium_batch` = 50, `large_batch` = 250).

## 2. Production Time & Optimization Methodology

- **One-Time Setup**: `18.0 min` per fixture setup (fixture mounting, WCS probing, tool length offset verification).
- **Per-Part Time**: Sum of cutting time, rapid time, ATC tool-change transitions (`0.10 min` each), inter-setup repositioning (`1.50 min`), load/unload (`0.50 min`), deburring (`1.20 min`), and inspection (`3.0 min` for qty <= 5; `0.75 min` AQL sampling for larger batches).
- **Separate Optimization Objectives**: Evaluates `min_time`, `min_cost`, `min_tool_changes`, `min_setups`, and `min_waste` independently so engineers can inspect trade-offs without unexplained composite scores.

## 3. Database Migration 012 & APIs

Migration `012_manufacturing_process_plans` (`server/db/migration012.ts`) adds `process_plans`, `process_plan_revisions`, and `process_plan_approvals`.

Authenticated RBAC endpoints (`server/routes/processPlans.ts`):
- `POST /api/process-plans/generate`
- `GET /api/process-plans/project/:projectId`
- `GET /api/process-plans/:planId`
- `PATCH /api/process-plans/:planId/operations`
- `POST /api/process-plans/:planId/approve`
- `GET /api/process-plans/:planId/export?format=json|md`

Copilot tools (`server/tools/engineeringTools.ts`): `generate_manufacturing_process_plan` (`REVERSIBLE`) and `approve_manufacturing_process_plan` (`HIGH_IMPACT`, `requiresApproval: true`).
