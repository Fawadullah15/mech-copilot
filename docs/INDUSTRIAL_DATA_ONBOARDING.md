# Quantum MechAI — Industrial Data Onboarding & Workspace Isolation

**Governing Modules:** [industrialOnboardingService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/industrialOnboardingService.ts), [migration019.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/db/migration019.ts), [resources.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/routes/resources.ts)

---

## 1. Company Workspace Onboarding (`industrial_workspace_profiles`)
`POST /api/resources/onboarding` captures structured company production profiles per workspace:
- `companyName`, `factoryLocation`, `countryCode`, `currencyCode`
- `calibrationStandard` (e.g., `ISO 9001:2015 / VDI 3441`)
- `inspectionEquipment` (CMM, surface profilometer, micrometers, etc.)
- `supportedProcesses` (`2_axis_turning`, `3_axis_milling`, etc.)
- `isProductionWorkspace` flag strictly separating production company catalogs from demonstration workspaces

---

## 2. Production Readiness & Cross-Workspace Isolation
`GET /api/resources/onboarding/:workspaceId` verifies workspace membership (`403 Forbidden` for cross-company requests) and aggregates:
- Workspace CNC machine count & verified machine count
- Workspace cutting tool inventory count
- Configured pricing rate count
- Pending resource import batches awaiting review
- Explicit `missingChecklist` & `isReadyForProduction` boolean

No synthetic/demo factory data is fabricated; production readiness requires real company machines, tools, pricing rates, and `isProductionWorkspace = true`.
