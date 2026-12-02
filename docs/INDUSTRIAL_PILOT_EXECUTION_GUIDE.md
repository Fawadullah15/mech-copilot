# Quantum MechAI — Industrial Pilot Execution Guide

## 1. Purpose & Scope
This guide defines the operational procedure for executing a controlled industrial pilot with a real manufacturing partner inside Quantum MechAI. It connects existing CAD/CAM ingestion, OpenCASCADE B-Rep analysis, DFM inspection, process planning, CNC simulation, engineering calculations, benchmark comparisons, and Copilot workflows into a traceable, engineer-reviewed pilot process.

## 2. Core Governance Principles
1. **No Fabricated Partner Data:** Never invent partner names, CAD/CMM measurements, material certificates, machine telemetry, or shop cycle times.
2. **Explicit Partner Authorization:** No partner data may be evaluated as an active pilot until `pilotAuthorized = true` is explicitly recorded on the partner onboarding workflow.
3. **Strict Synthetic-vs-Genuine Isolation:** Synthetic test fixtures (`sourceOrigin = 'SYNTHETIC_TEST'`) are permanently excluded from genuine industrial pilot accuracy metrics and readiness sign-offs.
4. **Human-in-the-Loop Validation:** Automated calculations never validate a component on their own. Every evaluation requires human engineer review (`engineer_signoff`) and `copilot-agent` / `viewer` roles are blocked from approving evidence or evaluations (`403 Forbidden`).
5. **No Physical Machine Control:** Quantum MechAI performs digital engineering analysis, process planning, and simulation only. It does not issue live CNC/PLC/DNC machine commands.

## 3. End-to-End Pilot Execution Phases
1. **Partner Onboarding (`DRAFT` → `ACTIVE`)**: Register organization, facility, currency/unit system (`PK`/`PKR` or partner locale), capability checklist, and obtain explicit `pilotAuthorized` consent.
2. **Partner Data Intake (`/api/pilot/intake`)**: Upload STEP/IGES/STL/OBJ/DXF, drawings, material certs, CMM reports, machine/tooling specs, NC/G-code, and independent reference calculations with SHA-256 checksums and duplicate detection.
3. **16-Stage Guided Component Evaluation (`/api/pilot/evaluations`)**: Execute CAD B-Rep geometry, feature recognition, DFM, machine/tooling suitability, process planning, CAM/G-code inspection, CNC simulation, engineering calculations, and independent reference comparison.
4. **Evidence Quality & Readiness Review (`/api/pilot/evidence-readiness`)**: Verify all blockers are cleared, missing evidence is resolved or documented as a limitation, and human engineer sign-off is recorded.
5. **Partner-Facing Component Evaluation Report**: Export structured + markdown report distinguishing software-generated results, partner measurements, independent references, estimates, and engineer-approved conclusions.
