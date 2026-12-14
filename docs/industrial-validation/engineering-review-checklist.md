# Independent Engineering Review Checklist

**Status:** **NOT YET REVIEWED / NOT SIGNED BY EXTERNAL ENGINEER**

Use this checklist when a qualified mechanical design engineer independently reviews Quantum MechAI (`solid-circular-shaft-static v3.0.0-mvp`).

- [ ] **1. Governing Equations:** Verify `I = πd⁴/64`, `J = πd⁴/32`, `P = 2πnT/60`, `σ_b = 32M/(πd³)`, `τ_max = 16T/(πd³)`, `σ_vm = √(σ_b² + 3τ²)`, `n_actual = Sy/σ_vm`, and `d_min = [16·n_req/(π·Sy)·√(4M² + 3T²)]^(1/3)`.
- [ ] **2. Unit Consistency:** Confirm SI normalization (`N·mm`, `mm`, `MPa`, `W`, `RPM`) and imperial conversions (`lb-ft`, `inch`, `psi`, `hp`, `rad/s`).
- [ ] **3. Independent Hand Reproduction:** Independently compute Case A (`500 Nm`, `300 Nm`, `40 mm`, `250 MPa`, `FoS=2`) and verify agreement with application output (`σ_vm = 83.84007 MPa`, `n_actual = 2.98187`, `d_min = 35.01390 mm`).
- [ ] **4. Material Provenance:** Confirm unverified handbook materials produce `UNVERIFIED` (never `PASSED`), and only certified/sourced records with grade, condition, and source produce `PASSED`.
- [ ] **5. Rotating Shaft / Fatigue Warning:** Confirm rotating shafts under bending display the cyclic-bending / non-fatigue warning.
- [ ] **6. Unsupported Cases:** Confirm fatigue, hollow shafts, and shock loading are rejected (`UNSUPPORTED`).
- [ ] **7. Report Traceability:** Download PDF and JSON reports and verify inputs, equations, material snapshot, solver version, assumptions, and limitations match the saved calculation.

**Reviewer Name & Credentials:** ___________________________  
**Date:** _______________  **Signature:** ___________________________
