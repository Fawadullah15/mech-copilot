# Quantum MechAI — Master Engineering Roadmap

**Baseline As Of:** 2026-12-02 (Phases 1–12 + Prompts 13–19 Complete & Release-Verified)

---

## 1. Completed Milestones

| Milestone | Scope Completed | Verification Status |
| :--- | :--- | :--- |
| **Phases 1–4** | Parametric shaft workspace, ISO/DIN solid mechanics, bearings (ISO 281/76), parallel keys (DIN 6885-1), cylindrical involute gears (ISO 21771-1), ISO 286 fits, Marin/Basquin fatigue, Euler-Bernoulli critical speeds, 2D ISO 5457 orthographic SVG/PDF drawings & design versions. | `197 / 197` engineering unit/benchmark tests passing. |
| **Phases 5–8** | OpenCASCADE Python B-Rep geometry worker, DFM inspection, G-code CAM parser & collision simulation, 12-stage CNC process planning, manufacturing resource database, and Altintas-Budak modal chatter engine (with strict `INSUFFICIENT_DATA` guard). | Covered in `test:server` (`212 / 212`). |
| **Phases 9–12** | Governed tool registry (`EngineeringToolRegistry`), workflow orchestrator, Industrial Pilot workspace & scorecard, and Five-Component Benchmark Validation framework. | Covered in `test:server` (`industrialPilot.test.ts`, `benchmarkValidation.test.ts`, `agenticWorkflows.test.ts`). |
| **Prompt 13** | Full project lifecycle (duplicate, archive/unarchive, search/filter, `expectedVersion` `409` concurrency), `migration017` multi-component + immutable revisions (`DRAFT`/`RELEASED`/`OBSOLETE`), persisted `analysis_runs`, unified `GET /api/projects/:id/history`, `backupService.ts` (`VACUUM INTO`), cross-route RBAC isolation, and bounded `ProjectContextService`. | Verified in `prompt13LifecycleIntegrityCopilot.test.ts` + 12-step live browser verification. |
| **Prompt 14** | `migration018` schema, `AgentPlannerService` DAG planner (`Workflows A–G`), unified `EngineeringToolRegistry`, `EngineeringResultVerifier` (`7` statuses), `ProjectMemoryService` (`agentic_project_contexts` + stale artifact propagation), restart checkpoint recovery (`recoverInterruptedWorkflows()`), SSE streaming (`/stream`), inline `CopilotPanel` / `AgentTelemetryCard` approvals & UI deep-links. | Verified in `prompt14AgenticOsAcceptance.test.ts`, live Gemini smoke test, and live OpenCASCADE + approval browser verification. |
| **Prompt 15** | `migration019` (`105` tables), `ResourceGovernanceService` (property-level provenance, CSV/JSON import review/approval, completeness audit, tool-holder compatibility), `ManufacturingDecisionService` (machine suitability, Kienzle cutting parameters, route comparison), `CostIntelligenceService` (fixed/variable batch costing with strict `INPUT_INCOMPLETE` handling), `EngineeringDependencyService` (`19`-domain change-impact chain), `IndustrialOnboardingService`, and `148` unified tools. | Verified in `prompt15EngineeringDecisionAcceptance.test.ts` and `437 / 437` full regression suite (`0` failures). |
| **Prompt 16** | `migration020` (`119` tables), `ManufacturingJobService` (11-state job lifecycle, draft/approved routings & operation cards, immutable execution logs + corrections, material batch & heat traceability), `QualityAndNcrService` (FAI/in-process/final inspections, `MISSING_EVIDENCE` guard, NCR & CAPA closure), `ActualPerformanceCostService`, `MaintenanceAndToolingService`, `ProductionDocumentService` (10 production/quality report types), `/api/production` REST endpoints, and `156` unified Copilot tools. | Verified via `npx tsc --noEmit`, `migrations.test.ts`, `db.test.ts`, and `prompt16ProductionOperationsAcceptance.test.ts`. |
| **Prompt 17** | `migration021` (`136` tables), `CommercialOrderService` (customers, RFQs, cost-backed quotations, 11-state sales orders), `ProcurementAndMrpService` (suppliers, quotes, PRs, POs, GRN incoming QC, MRP shortage calculation), `InventoryLedgerService` (warehouses, locations, 10 immutable movement types, reservations, cycle counts), `FulfillmentAndPerformanceService` (quality-gated finished goods, picking/dispatch, delivery acceptance, supplier & order KPIs), `/api/supply-chain` routes, and `162` runtime tools. | Verified via `npx tsc --noEmit`, `migrations.test.ts`, `db.test.ts`, and `prompt17SupplyChainFulfillmentAcceptance.test.ts`. |
| **Prompt 18** | Unified industrial workstation shell (`Sidebar`, `TopBar`, `CommandPalette` live search across Jobs/SKUs/Customers), reusable primitives (`DataTable`, `PageHeader`, `StatusPill`), typed API clients (`productionApi`, `supplyChainApi`), and dedicated views for `ProductionPage`, `QualityPage`, `InventoryPage`, `ProcurementPage`, `SalesOrdersPage`, and `MaintenancePage`. | Verified via `npx tsc --noEmit`, `npm run build` (`2356` modules), and `npm run test:frontend` (`26 / 26`). |
| **Prompt 19** | Safe `ws` patch (`8.22.1 -> 8.23.1`, `npm audit` = `0` vulns), `React.lazy` route splitting + Vite `manualChunks` (`index` `3,950.51 kB -> 548.15 kB`, `92.87 kB` gzip), secret-leak check, full regression (`439 / 439` tests across `149` suites), live Playwright browser verification (`0` console errors, `0` HTTP `>= 400`), and `release-readiness.md`. | Verified end-to-end across all Engineering, Production, Quality, Supply Chain & Fulfillment screens. |

---

## 2. Recommended Next Engineering Milestones

### Near-Term (Hardening & Dependency Hygiene)
1. **Resolve `ws` Advisory (`npm audit fix`)**: Upgrade `ws` beyond `8.22.2` to remediate `GHSA-37g9-w4hg-h9qr` and verify WebSocket/Vite dev & SSE tests remain green.
2. **Code-Split Large Frontend Bundle (`3.81 MB` chunk warning in Vite build)**: Introduce dynamic imports for heavy Three.js 3D viewport, benchmark charts, and PDF export modules to speed initial workstation load.
3. **Shop-Floor Pricing Seed Wizard**: Provide guided operator setup templates so first-time factories can configure local machine hourly rates, material stock rates, and tooling overhead cleanly (replacing `INPUT_INCOMPLETE` warnings with verified local pricing).

### Medium-Term (Real Industrial Partner Pilot Execution)
4. **Partner Benchmark Execution (`5` Real Components)**: Complete the Five-Component Industrial Benchmark with partner-supplied STEP models, verified OEM/CMM inspection reports, shop-floor tap-test modal parameters (`naturalFrequencyHz`, `modalStiffnessNm`), and actual CNC cycle-time observations.
5. **ISO 6336 Gear Tooth Rating & FEA Shell Integration**: Expand beyond ISO 21771-1 involute geometry into full pitting/bending contact rating and thin-wall structural stress verification.
6. **Scheduled Encrypted Backup Policies**: Enable automated periodic `VACUUM INTO` snapshots in `backupService.ts` with retention pruning and operator notifications.
