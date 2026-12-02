# Quantum MechAI — Engineering Evaluation Protocol (16-Stage Guided Workflow)

## 1. Stage Lifecycle & Explicit Statuses
Every component evaluation in `pilot_component_evaluations` tracks 16 explicit stages, each holding one of:
`NOT_STARTED`, `AWAITING_INPUT`, `PROCESSING`, `COMPLETED`, `COMPLETED_WITH_WARNINGS`, `FAILED`, `REQUIRES_ENGINEER_REVIEW`.

## 2. The 16 Evaluation Stages
1. **Partner Component Registration** — Component metadata, part number, revision, and provenance origin (`GENUINE_PARTNER` vs `SYNTHETIC_TEST`).
2. **Engineering Requirements & Boundary Conditions** — Loads, RPM, safety factor targets, tolerances, and operating environment.
3. **CAD & Engineering Drawing Intake** — Verified STEP/IGES + 2D drawing intake with checksums.
4. **OpenCASCADE B-Rep Geometry Processing** — Volume, surface area, bounding box, watertightness, and B-Rep diagnostics.
5. **Manufacturing Feature Recognition** — Pockets, holes, fillets, threads, turned diameters, and critical faces.
6. **DFM & Manufacturability Inspection** — Thin walls, deep pockets, internal corner radii, tool accessibility warnings.
7. **Machine & Tooling Suitability Check** — Envelope fit, spindle power/RPM capability, and available tooling match.
8. **Process Plan & Setup Sequencing** — Operations, datum setups, workholding, and estimated setup/cycle times.
9. **CAM / G-Code Inspection** — Toolpath syntax, feed/speed sanity, rapid moves, and spindle commands.
10. **CNC Simulation & Collision Verification** — Digital-twin stock removal and collision/gouge checks.
11. **Engineering Calculations & Analytical Checks** — Shaft, bearing, gear, key, fatigue, tolerance, or structural calculations.
12. **Independent Reference Comparison** — Numerical error metrics comparing software results against partner/independent references.
13. **Deviation & Root-Cause Review** — Investigation of any metric exceeding acceptance thresholds.
14. **Human Engineer Sign-off** — Mandatory engineer or admin review (`copilot-agent` cannot self-approve).
15. **Corrective Action Tracking** — Open/closed engineering or software corrective actions.
16. **Partner Evaluation Report Generation** — Final structured + markdown report with provenance separation.
