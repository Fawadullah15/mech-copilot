# Phase 1: Product Requirements Document (MVP)

**Project:** Quantum MechAI  
**Phase:** 1 — Product Definition & System Design  
**Status:** Specification Only (Pre-Implementation)  
**Baseline:** Phase 0 Audit (`HEAD` `c2f77ae`)

---

## 1. Product Objective & Core Boundary

Quantum MechAI's first industrial MVP delivers **one complete, independently verifiable engineering vertical slice**:

> **Solid Circular Shaft Design and Static Strength Verification**

The product separates three responsibilities strictly:
1. **Deterministic Engineering Engine (Core 01):** Executes all physics, unit conversions, constraint checks, and safety factor evaluations using deterministic TypeScript algorithms.
2. **Agentic Engineering Copilot (Core 02):** Server-side Gemini API orchestrates requirement gathering, detects missing inputs, invokes registered backend tools, explains returned results, and triggers report generation. **Gemini never performs engineering calculations or invents missing inputs.**
3. **Engineering Application (Core 03):** Persistent project workspace, structured requirements, material selection, calculation history, and reproducible PDF/JSON engineering reports.

---

## 2. Frozen First MVP Scope

### 2.1 In-Scope Capabilities
- Create, open, and manage an engineering project (`shaft` component type).
- Submit or conversationally gather shaft requirements (torque, resultant bending moment, rotational speed/power, material, required factor of safety, and optional candidate diameter).
- Detect missing required inputs and ask clarifying questions rather than assuming defaults.
- Resolve material yield strength and metadata from a traceable material catalog (or explicit user-supplied verified values).
- Run deterministic calculations:
  - Geometry properties ($I$, $J$)
  - Power–torque–speed consistency ($P = 2\pi n T / 60$)
  - Torsional shear stress ($\tau_{\max}$)
  - Bending normal stress ($\sigma_b$)
  - Plane-stress von Mises equivalent stress ($\sigma_{\text{vm}}$)
  - Actual factor of safety ($n_{\text{actual}} = S_y / \sigma_{\text{vm}}$)
  - Theoretical minimum shaft diameter ($d_{\min}$)
  - Verification of a user-selected shaft diameter ($d_{\text{selected}}$)
- Persist immutable calculation snapshots (inputs, normalized SI/internal values, material snapshot + source, solver version, equations, warnings, assumptions, limitations).
- Generate and download a reproducible engineering report (PDF + JSON) linked to the saved calculation run.

### 2.2 Explicitly Out-of-Scope for MVP (Deferred to Post-MVP / Phase 7)
- Fatigue / cyclic / variable loading, shock & impact factors.
- Stress concentrations ($K_t$), keyways, shoulders, fillets.
- Axial combined loading, transverse shear, shaft deflection, angle of twist.
- Critical speed, rotor dynamics, buckling, thermal stresses, nonlinear/plastic behavior, composites, hollow shafts.
- Gears, bearings, shaft-hub connections, tolerances/fits, GD&T, CAD/CAM/DFM, CNC simulation, BOM/ERP/supply-chain workflows.

---

## 3. End-to-End User Workflow & Acceptance Criteria

```mermaid
flowchart LR
  A["1. Create Project"] --> B["2. Submit Requirements / Chat"]
  B --> C{"3. All Required Inputs?"}
  C -- "No" --> D["Gemini Asks Clarifying Questions"]
  D --> B
  C -- "Yes" --> E["4. Validate & Run Deterministic Engine"]
  E --> F["5. Review Equations, Units, FoS, Limits"]
  F --> G["6. Save Immutable Analysis Snapshot"]
  G --> H["7. Generate Reproducible PDF/JSON Report"]
```

| Step | User Action | System Behavior | Acceptance Criterion |
| :--- | :--- | :--- | :--- |
| 1 | Create project (name, description, type=`shaft`) | Persists project in SQLite (`projects`) owned by authenticated user | Project appears in dashboard and loads with empty/explicit requirements (no silent `45 mm` / `aisi-4140` pre-fill claiming verified status) |
| 2 | Enter requirements in form or Gemini chat | Extracts structured parameters; marks missing required fields | Missing fields trigger `NEEDS_INPUT` / clarifying question; zero fabricated values |
| 3 | Select material | Resolves `materials_catalog` record with source citation & condition | Material yield strength and source are displayed and snapshotted |
| 4 | Run sizing or verification | Executes server-side deterministic shaft engine | Returns `EngineeringResultContract` with status `PASSED`/`FAILED`/`NEEDS_INPUT`/`UNSUPPORTED`/`ERROR` |
| 5 | Review calculation | Displays governing equations, inputs, units, assumptions, limitations | A mechanical engineer can hand-verify every number from the displayed inputs |
| 6 | Save calculation | Persists `analysis_runs` + `analysis_results` + `engineering_parameters` | Re-opening the project reproduces identical values from saved snapshots |
| 7 | Generate report | Produces PDF + JSON tied to `analysis_run_id` | Report includes inputs, material source, equations, assumptions, limitations, disclaimer, and checksum |

---

## 4. Non-Negotiable Engineering Rules

1. **No fabricated inputs:** Missing values trigger questions or `NEEDS_INPUT`.
2. **No silent defaults:** Yield strength, required factor of safety, loads, and geometry must be explicitly supplied or sourced.
3. **No LLM calculations:** All numerical engineering outputs come exclusively from the deterministic backend engine.
4. **Full traceability:** Inputs, units, equations, material source, assumptions, limitations, and solver version are recorded per run.
5. **Independent verification:** Every solver module is tested against hand-derived analytical reference cases.
6. **No fake UI:** Every visible button, status pill, and export in the MVP workspace must execute real backend logic.
7. **Clear disclaimer:** Outputs state they are subject to stated model assumptions and require professional engineering review; never claim certification or guaranteed safety.
