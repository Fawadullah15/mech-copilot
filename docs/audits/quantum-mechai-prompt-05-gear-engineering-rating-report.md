# Quantum MechAI — Prompt 05 Delivery Report
## ISO 6336 Spur & Helical Gear Strength Calculation Engine

**Status:** Completed and Verified  
**Engine Version:** `1.0.0-iso6336`  
**Standards Implemented:** `ISO 6336-1:2019`, `ISO 6336-2:2019`, `ISO 6336-3:2019`, `ISO 6336-5:2016` (extending existing `ISO 21771-1:2024` / `ISO 53:1998` geometry, kinematics, and mesh-force engine)

---

## 1. Architecture & Engineering Modules Implemented

1. **ISO 6336 Rating Types & Provenance (`src/engineering/gears/gearRatingTypes.ts`)**
   - Structured result contract (`GearRatingResult`) with explicit statuses (`PASS | WARNING | FAIL | NOT_CHECKED | INCOMPLETE | UNSUPPORTED`), provenance tags (`CALCULATED | VERIFIED_DATABASE | USER_PROVIDED | IMPORTED | CONFIRMED_ASSUMPTION | MISSING | UNSUPPORTED`), pinion/wheel member results, limiting member/mode, and explicit disclosure of unsupported failure modes.

2. **ISO 6336-5 Material Strength & Quality Lookup (`src/engineering/gears/materialStrength.ts`)**
   - Sourced ISO 6336-5:2016 MQ gear-grade presets (`GEAR_CERTIFIED_MATERIALS`: `gear-18crnimo7-6-case`, `gear-16mncr5-case`, `gear-42crmo4-qt`, `gear-31crmov9-nitrided`) plus verified through-hardened steel mappings (`aisi-4140`, `aisi-4340`, `aisi-1045`).
   - Non-ferrous alloys, austenitic stainless steels, and superalloys (e.g., `al-6061-t6`, `ss-304`, `ti-grade-5`) are explicitly rejected as `UNSUPPORTED` rather than inventing gear fatigue limits.

3. **ISO 6336-1 General Influence Factors (`src/engineering/gears/loadFactors.ts`)**
   - Evaluates $K_A$, $K_v$ (explicit or Method C from explicit ISO 1328-1 accuracy grade 4–11), $K_{H\beta}$, $K_{F\beta}$ (derived via $K_{H\beta}^{N_F}$ when omitted), $K_{H\alpha}$, and $K_{F\alpha}$.
   - Enforces strict input integrity: missing $K_A$, $K_{H\beta}$, or $K_v$/accuracy grade returns `INCOMPLETE` rather than silently defaulting.

4. **ISO 6336-3 Tooth-Root Bending Strength (`src/engineering/gears/toothRootBending.ts`)**
   - Method B 30-degree tangent critical root section solver for form factor $Y_F$, stress correction factor $Y_S$, helix angle factor $Y_\beta$, life factor $Y_{NT}$, size factor $Y_X$, nominal/operating root stresses ($\sigma_{F0}, \sigma_F$), permissible stress ($\sigma_{FP}$), and safety factor ($S_F$) for both pinion and wheel.

5. **ISO 6336-2 Surface Durability / Pitting (`src/engineering/gears/contactDurability.ts`)**
   - Evaluates zone factor $Z_H$, elasticity factor $Z_E$, contact ratio factor $Z_\varepsilon$, helix factor $Z_\beta$, single-pair tooth contact factors $Z_B$ / $Z_D$, life factors $Z_{NT}$, nominal/operating contact stresses ($\sigma_{H0}, \sigma_{H1}, \sigma_{H2}$), permissible contact stresses ($\sigma_{HP1}, \sigma_{HP2}$), and pitting safety factors ($S_{H1}, S_{H2}$).

6. **Orchestrator & Standards Registry (`src/engineering/gears/gearRating.ts`, `src/engineering/gears/index.ts`, `src/standards/registry.ts`)**
   - Reuses `calculateGearPairGeometry`, `calculateGearKinematics`, and `calculateMeshForces` from `src/engineering/gears/`.
   - Discloses unsupported/not-checked failure modes: Scuffing (`ISO/TS 6336-20/21`, `NOT_CHECKED`), Micropitting (`ISO/TS 6336-22`, `NOT_CHECKED`), Tooth Flank Fracture (`ISO/TS 6336-4`, `NOT_CHECKED`), and Variable Load Spectrum (`ISO 6336-6`, `UNSUPPORTED`).
   - Updated `src/standards/registry.ts` entries for `iso-6336-1`, `iso-6336-2`, `iso-6336-3`, and `iso-6336-5` to `verified` with accurate scope and limitations.

---

## 2. Backend, Copilot Tool & Frontend Integrations

- **Analysis Persistence (`server/services/analysisService.ts`, `server/routes/projects.ts`)**:
  - Extended `AnalysisService.executeAndSaveAnalysis()` to support `analysisType === 'gear_rating'`, rejecting `INCOMPLETE`/`UNSUPPORTED` inputs with `EngineeringInputError` (HTTP 400 `INPUT_INCOMPLETE`), and persisting immutable `analysis_runs`, `analysis_results`, and `engineering_parameters` snapshots.
- **Snapshot-Backed Reporting (`server/services/reportService.ts`)**:
  - Extended `ReportService.compileProjectReport()` with `compileGearRatingReport()` to compile authoritative gear rating reports strictly from persisted `analysis_runs` snapshots without recomputing.
- **Canonical Guarded Copilot Tool (`server/tools/domainToolsExtension.ts`)**:
  - Added `rate_cylindrical_gear_pair` to `domainExtensionMetadata` and `executeDomainExtensionTool()`, routed through `executeGuardedTool()`.
- **Frontend Workstation (`src/pages/GearsPage.tsx`, `src/services/projectApi.ts`)**:
  - Added ISO 6336-5 material selectors, ISO 6336-1 load factor inputs ($K_A$, ISO 1328 grade, $K_{H\beta}$), service life / safety factor targets, live rating cards, and **Run & Persist Rating** integration with `POST /api/projects/:id/analyses` and `GET /api/projects/:id/analyses`.

---

## 3. Verification Results

All checks passed after the final edit:

- `npx tsc --noEmit` -> **0 errors** (`exit 0`)
- `npx tsx --test src/engineering/__tests__/gear_rating.test.ts server/__tests__/prompt05GearRating.test.ts` -> **9 passed, 0 failed** (`exit 0`, 2 suites)
- `npm run test:engineering` -> **197 passed, 0 failed** (`exit 0`, 52 suites)
- `npm run test:frontend` -> **35 passed, 0 failed** (`exit 0`, 13 suites)
- `npm run build` -> **built in 31.45s** (`exit 0`)
- `npm run test:server` -> **226 passed, 0 failed** (`exit 0`, 90 suites)
