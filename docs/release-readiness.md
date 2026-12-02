# Quantum MechAI — Release Readiness & Deployment Guide

**Verification Date:** 2026-12-02 (Post-Prompt 19 Final Verification)  
**Schema Version:** SQLite `v21` (`136` user tables)  
**Runtime Tool Registry:** `162` unified tools (`EngineeringToolRegistry`)

---

## 1. Product Capabilities Verified
- **Engineering Core & Workstation:** Parametric shaft workspace, ISO/DIN solid mechanics (`197 / 197` engineering tests), bearings (ISO 281/76), parallel keys (DIN 6885-1), cylindrical involute gears (ISO 21771-1), ISO 286 fits, Marin/Basquin fatigue, Euler-Bernoulli critical speeds, 2D ISO 5457 orthographic SVG/PDF drawings, and immutable component revisions (`migration017`).
- **CAD / CAM & Simulation:** OpenCASCADE Python B-Rep geometry worker, DFM inspection, G-code parsing, CNC collision/material-removal simulation, 12-stage CNC process planning, and Altintas-Budak modal chatter engine (strictly gated on measured modal inputs).
- **Agentic Engineering OS & Decision System:** DAG planner (`Workflows A–G`), `162`-tool unified registry, `EngineeringResultVerifier` (`7` verification statuses), `ProjectMemoryService` + `EngineeringDependencyService` (`19`-domain stale propagation), resource property provenance, CSV/JSON import review/approval, machine suitability, Kienzle cutting parameters, and fixed/variable batch cost intelligence.
- **Production Operations & Supply Chain Fulfillment:** `11`-state manufacturing jobs, draft/approved routings & operation cards, immutable execution logs + audited corrections, FAI/In-Process/Final inspections (`MISSING_EVIDENCE` guard), NCR/CAPA closure, material batch & heat traceability, maintenance & tool-life logs, `10` production document types, customers/RFQs/quotations/`11`-state sales orders, suppliers/PRs/POs/GRNs/incoming QC, multi-warehouse inventory ledger (`10` movement types), MRP, and quality-gated order dispatch.

---

## 2. Environment Configuration & Startup Procedure
- **Required / Optional Environment Variables (`.env`):**
  - `PORT` (default `3001`)
  - `FRONTEND_URL` (default `http://localhost:5173`)
  - `JWT_SECRET` (required for production session signing)
  - `GEMINI_API_KEY` / `OPENAI_API_KEY` (optional LLM providers; system falls back cleanly to deterministic Offline Engineering OS when unconfigured or rate-limited)
  - `DATABASE_URL` (optional override; default local workstation path is `%LOCALAPPDATA%\MechanicalCopilotData\database\mechanical_copilot.db`)
- **Development Startup:** `npm run dev` (starts Vite on `:5173` + Express/tsx on `:3001`)
- **Production Build & Preview:** `npx tsc --noEmit && npm run build`

---

## 3. Database Location, Integrity & Backup Procedure
- **Live Workstation Database:** `C:\Users\Pc\AppData\Local\MechanicalCopilotData\database\mechanical_copilot.db` (`WAL` mode, `PRAGMA foreign_keys = ON`)
- **Backups:** Atomic `VACUUM INTO` snapshots with SHA-256 verification via `/api/admin/backups` (owner/admin only, implemented in [backupService.ts](file:///c:/Users/Pc/.gemini/antigravity/scratch/mech-copilot/server/services/backupService.ts)).
- **Latest Integrity Verification:** `schema_migrations max(version) = 21`, `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check = []`, `136` user tables.

---

## 4. Verification & Test Commands
- `npx tsc --noEmit` — Exit `0`
- `npm run build` — Exit `0` (`2357` modules; main entry chunk `index = 548.15 kB` / `92.87 kB gzip`, down from `3,950.51 kB` pre-optimization)
- `npm run test:engineering` — **`197 / 197`** (`52` suites, `0` failed, `0` skipped)
- `npm run test:frontend` — **`26 / 26`** (`10` suites, `0` failed, `0` skipped)
- `npm run test:server` — **`216 / 216`** (`87` suites, `0` failed, `0` skipped)
- **Combined Suite Total:** **`439 / 439` passed across `149` suites (`0` failed, `0` skipped)**
- `npm audit` — **`0` vulnerabilities** (`ws` updated safely `8.22.1 -> 8.23.1` to resolve `GHSA-37g9-w4hg-h9qr`)

---

## 5. Known Limitations & Explicit Non-Claims
- **No Physical CNC / PLC / ERP Hardware Links:** No direct CNC controller, DNC, MTConnect, OPC-UA, barcode scanner, or external ERP/EDI integration exists. All production execution, inspection, receiving, and dispatch events require authorized operator/API entry.
- **No Unconfigured Pricing or Modal Fabrication:** Costing returns `INPUT_INCOMPLETE` until regional `pricing_rates` are configured; chatter stability returns `INSUFFICIENT_DATA` without measured modal tap-test parameters.
- **Not Factory-Certified:** Automated software tests and synthetic acceptance workflows do not substitute for on-site ISO 9001 / AS9100 process qualification or physical single-block CNC dry-run prove-out.
