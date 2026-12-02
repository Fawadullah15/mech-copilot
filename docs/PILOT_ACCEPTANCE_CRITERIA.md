# Quantum MechAI — Industrial Pilot Acceptance Criteria

## 1. Default Quantitative Thresholds (Configurable per Domain)
| Domain / Metric | Default Threshold | Escalation Rule |
|---|---|---|
| B-Rep Mass / Volume Error | `<= 2.0%` | Exceedance flags `COMPLETED_WITH_WARNINGS` or `FAILED` |
| Critical Dimensional Deviation | `<= 1.0%` (or drawing tolerance) | Requires CMM/drawing verification |
| Engineering Calculation Error | `<= 5.0%` | Requires independent calculation reconciliation |
| Cycle Time Estimate Deviation | `<= 15.0%` | Shop floor calibration review required |
| CNC Simulation Collision Check | `0` unresolved collisions | Hard blocker for validation |

## 2. Evidence & Governance Gates
1. **No Validation by Execution Alone:** A component cannot be marked `VALIDATED` merely because automated calculations or simulations finished.
2. **Missing Evidence Rule:** If any of the 6 required evidence categories (`CAD_MODEL`, `ENGINEERING_DRAWING`, `MATERIAL_CERTIFICATE`, `CMM_INSPECTION_REPORT`, `INDEPENDENT_CALCULATION`, `MACHINE_SPECIFICATION`) is missing, full `VALIDATED` approval is blocked (`400 MISSING_REQUIRED_EVIDENCE`) unless an engineer explicitly approves `VALIDATED_WITH_LIMITATIONS` with documented notes.
3. **Human Sign-Off Mandatory:** `approveComponentEvaluation` rejects `viewer` and `copilot-agent` actors with `403 ROLE_FORBIDDEN`.
4. **Synthetic Isolation:** Only `sourceOrigin = 'GENUINE_PARTNER'` evaluations count toward real industrial pilot readiness and accuracy metrics.
