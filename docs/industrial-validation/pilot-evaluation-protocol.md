# Controlled Industrial Pilot Evaluation Protocol

**Current Evaluation Status:** **NOT YET CONDUCTED** (Prepared for external review; no external evaluations have been executed or fabricated).

## 1. Pilot 1: Mechanical Design Engineer Evaluation
- **Participant Eligibility:** Qualified mechanical design engineer with rotating/transmission shaft design experience.
- **Scope:** Solid circular shaft static strength design & verification (`solid-circular-shaft-static v3.0.0-mvp`) only.
- **Instructions:**
  1. Supply a real or anonymized shaft problem (torque, resultant bending moment, speed if rotating, diameter, required safety factor).
  2. Specify material grade, heat-treatment condition, and supporting standard/mill-cert documentation.
  3. Independently calculate `σ_b`, `τ_max`, `σ_vm`, `n_actual`, and `d_min` outside Quantum MechAI.
  4. Run the same case in both the direct Shaft Calculator and the Gemini Copilot (`Shaft MVP` tab).
  5. Generate and inspect both PDF and JSON reports.
  6. Record any numerical discrepancies, missing assumptions, or unclear warnings in `pilot-feedback-template.md`.

## 2. Pilot 2: Manufacturing / Machine-Building Team Evaluation
- **Participant Eligibility:** Manufacturing engineering or machine-building team evaluating workflow fit.
- **Instructions:**
  1. Select a representative solid shaft assembly from current/past shop work.
  2. Enter engineering requirements and material condition; review `UNVERIFIED` vs verified provenance behavior.
  3. Review model limitations (explicitly noting fatigue, stress concentrations, keyways, tolerances, CAD/CAM optimization, and manufacturing sign-off are NOT in MVP scope).
  4. Evaluate report readability, traceability, and what additional pre-manufacturing data (Phase 7) is needed.

## 3. Acceptance Separation Rule
Engineering correctness (numerical match, provenance honesty, explicit limitations) MUST be evaluated separately from UI/UX satisfaction.
