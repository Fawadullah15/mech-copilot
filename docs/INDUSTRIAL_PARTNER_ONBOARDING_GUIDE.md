# Quantum MechAI — Industrial Partner Onboarding Guide

## 1. Onboarding Workflow States
Every industrial partner passes through an audited 8-state lifecycle in `pilot_onboarding_workflows`:
1. `DRAFT` — Initial partner record created with workspace isolation (`workspace_id`).
2. `DATA_REQUESTED` — Component data checklist and intake package requested from partner.
3. `DATA_RECEIVED` — Partner files received in the Partner Data Intake Center.
4. `UNDER_REVIEW` — Engineering lead reviews file completeness, units, coordinate conventions, and capability checklist.
5. `READY_FOR_EVALUATION` — Requires `pilotAuthorized = true` and verified data-sharing terms.
6. `ACTIVE` — Live pilot component evaluation in progress.
7. `SUSPENDED` — Temporarily paused due to missing evidence, NDA/consent hold, or scope change.
8. `COMPLETED` — Pilot evaluation concluded and final partner report delivered.

## 2. Workspace & Access Isolation
- Each partner organization is bound to a dedicated `workspace_id`.
- Cross-workspace reads/writes return `403 WORKSPACE_ISOLATION_DENIED`.
- Partner engineers, reviewers, and admins are scoped to their workspace; `viewer` roles are read-only and `copilot-agent` cannot self-authorize or self-approve.

## 3. Capability & Readiness Checklist
Before transitioning to `READY_FOR_EVALUATION`, confirm:
- Machine specifications provided (travels, spindle RPM/power/torque, controller).
- Inspection equipment & calibration certificates documented (CMM, micrometers, bore gauges).
- Tooling inventory & workholding constraints recorded.
- Material specifications / MTR availability confirmed.
- Currency, unit system (`SI` / `IMPERIAL`), and measurement standards (`ISO 2768-m`, `ASME Y14.5`) configured.
- Explicit partner authorization (`pilotAuthorized = true`) signed off.
