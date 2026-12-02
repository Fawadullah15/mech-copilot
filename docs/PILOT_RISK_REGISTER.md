# Quantum MechAI — Industrial Pilot Risk Register

| ID | Risk Description | Severity | Likelihood | Mitigation in Quantum MechAI |
|---|---|---|---|---|
| R-01 | Partner submits incomplete CAD or missing revision/units | High | High | Intake Center detects missing `revisionCode`, `units`, and `coordinateConvention`, flags `INCOMPLETE`, and blocks full validation. |
| R-02 | Synthetic test data accidentally mixed into real partner accuracy scores | Critical | Medium | Strict `sourceOrigin` separation (`GENUINE_PARTNER` vs `SYNTHETIC_TEST`) enforced in database, readiness dashboard, and reports. |
| R-03 | AI Copilot attempts to self-approve engineering sign-off | Critical | Low | `pilotDeploymentService` enforces `403 ROLE_FORBIDDEN` for `copilot-agent` and `viewer` on authorization, intake review, and evaluation approval. |
| R-04 | Duplicate or corrupted CAD/CMM file overwrites verified evidence | Medium | Medium | SHA-256 checksum computation and duplicate rejection (`409 DUPLICATE_INTAKE_FILE`) preserve immutable audit trail. |
| R-05 | Cross-partner / cross-workspace data leakage | Critical | Low | Workspace isolation enforced at service and REST middleware layers (`403 WORKSPACE_ISOLATION_DENIED`). |
| R-06 | Regional pricing/cost figures assumed without partner rates | Medium | Medium | Cost engine flags missing regional rates as `INPUT_INCOMPLETE` instead of fabricating pricing. |
| R-07 | Unsafe or unverified G-code assumed production-ready | High | Medium | Digital simulation only; no physical CNC/PLC/DNC control; human engineer sign-off mandatory. |
