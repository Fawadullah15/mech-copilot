# Shaft Design Calculation Engine (Phase 3)

Deterministic solid circular shaft design and analysis. Calculation version: `shaft-design/1.0.0`.
The engine is independent of the AI model: Gemini/LLM output is never a source of engineering values.

## Module map

- `src/engineering/shaftDesign/` — pure calculation engine (types, mechanics, engine). No React, API, database or LLM dependencies.
- `server/services/shaftDesignService.ts` — project-scoped run/save/compare service.
- `server/services/analysisService.ts` — `shaft_design` branch of the shared analysis pipeline (SQLite + Postgres persistence, metrics, history).
- API: `POST /api/projects/:id/shaft-design/run`, `POST /api/projects/:id/shaft-design/compare`; saved runs are retrieved through the existing analyses endpoints.
- UI: `src/features/engineering/components/ShaftDesignPanel.tsx` in the Engineering workspace.

## Equations (internal units: mm, N, Nmm, MPa)

- Power: `P = 2*pi*N*T/60` (W, RPM, Nm); torque from power/speed: `T = 60*P/(2*pi*N)` (= `9550*P(kW)/N` with the rounded constant).
- Bending stress: `sigma_b = 32*M/(pi*d^3)`.
- Torsional shear stress: `tau = 16*T/(pi*d^3)`.
- Axial stress: `sigma_a = 4*F/(pi*d^2)`, combined at the worst outer fiber: `sigma_x = sigma_b + sigma_a`.
- von Mises: `sigma_vm = sqrt(sigma_x^2 + 3*tau^2)`. Tresca: `sigma_T = sqrt(sigma_x^2 + 4*tau^2)`. Criteria are never mixed; the selected criterion is recorded in every result.
- Factor of safety: `FoS = Sy / sigma_eq`, always checked against the specified target.
- Required diameter (no axial load): `d = { sqrt((32M)^2 + k*(16T)^2) / (pi*Sy/FoS) }^(1/3)` with k=3 (von Mises) or k=4 (Tresca). With axial load the diameter is solved by monotone bisection because the stress mixes `d^-2` and `d^-3` terms. The selected and standardized diameters are independently re-evaluated; rounding is never claimed to make an unsafe design acceptable.
- Bending moment from transverse force: simply supported central load `M = F*L/4`; cantilever end load `M = F*L`. The support model is an explicit input, recorded as an assumption when defaulted with a warning.

## Validation states

- `PASS` — static criterion met for the stated inputs and target FoS.
- `FAIL` — calculated FoS below target (saved as a failed record).
- `INCOMPLETE` — required data missing or material properties unverified (returned with structured missing inputs; not saved).
- `INVALID` — conflicting inputs (power/speed/torque or moment/force disagreement beyond tolerance), non-positive diameter/speed, target FoS < 1, incompatible units, Sut < Sy, or numerical overflow (returned structured; not saved).

Missing engineering inputs are never silently assumed. The only stated defaults are method choices (criterion, support model) and each is surfaced in warnings/assumptions.

## Materials

Catalog materials resolve through the material database with provenance (`DATABASE_VERIFIED` / `DATABASE_UNVERIFIED`); unverified properties cannot produce `PASS`. Manual properties are accepted with explicit `USER_SUPPLIED` provenance; missing Sut/E are recorded as unavailable, never invented.

## Persistence and reuse

PASS/FAIL runs persist as immutable `analysis_runs` records (`analysis_type = shaft_design`) with the full structured result (inputs, units, material snapshot, criterion, equations, intermediates, FoS, validation status, assumptions, limitations, warnings, timestamp). History is preserved across revisions; the compare endpoint reports field-by-field deltas. The same saved result feeds PDF report generation and CAD generation cross-checks (CAD warns when a section diameter is below the calculated required diameter from the linked run). No active project means no saved analysis: project existence and ownership are enforced on every endpoint.

## Limitations (stated in every result)

Static yield verification only. Fatigue, dynamic/shock loading, deflection, critical speed, buckling, misalignment, transverse shear, bearing reactions, and stress concentrations (keyways, shoulders, fillets) are not assessed. A PASS is not a comprehensive shaft safety certification.

## Tests

- `src/engineering/__tests__/shaft_design.test.ts` — benchmark case (75 kW, 1450 RPM, d=45 mm: T≈494 Nm, tau≈27.6 MPa), pure bending/torsion, combined von Mises/Tresca, axial, sizing vs independent formula, sections, validation, determinism, unit conversions.
- `server/__tests__/shaftDesignApi.test.ts` — run/save/retrieve, revision history + compare, INCOMPLETE/INVALID not saved, FAIL saved, ownership/isolation, PDF report from saved record.
- `server/__tests__/pgCoreWorkflow.test.ts` — Postgres persistence + compare (CI `pg-core` job).
- `src/features/engineering/__tests__/shaftDesignForm.test.ts` — UI input builder.
