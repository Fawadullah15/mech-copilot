# Material Provenance Independent Audit

**Audit Date:** 2026-12-09  
**Audited Sources:** `src/data/materials.ts`, `materials_catalog` (`server/db/migrations.ts`, `migration008.ts`, `migration027.ts`), `server/services/resourceService.ts`, `server/services/analysisService.ts`, `server/services/agent/mvpShaftTools.ts`.

## 1. Critical Findings & Remediation
1. **AISI 4140 (`aisi-4140`) & Seeded Handbook Materials:**
   - The seeded `aisi-4140` record lists `yieldStrength = 655 MPa` (`Normalized & Tempered (Air cooled 870°C, Tempered 595°C)`), citing `ASM Handbook Vol. 1; ASTM A322`.
   - **Finding:** `655 MPa` is a **typical** handbook value, not a universal ASTM A322 minimum specified yield strength across all section thicknesses/diameters. The same applies to all 10 seeded `system` handbook records (e.g., `aisi-1045` 530 MPa, `al-6061-t6` 276 MPa vs ASTM B221 240 MPa min, `ss-304` 215 MPa vs ASTM A276 205 MPa min, `ti-grade-5` 880 MPa vs ASTM B348 828 MPa min).
   - **Remediation:** Downgraded all 10 seeded `system` handbook records in `src/data/materials.ts` and via `migration027_phase6_material_provenance_audit` to `verificationStatus = 'unverified'`. Historical `analysis_runs` and `analysis_results` snapshots were preserved untouched.
2. **Server-Side Provenance Bypass Fixed:**
   - Removed `|| dbMat.resourceOrigin === 'system'` from `analysisService.ts` and `mvpShaftTools.ts`, and changed `resourceService.ts` fallback from `'verified'` to `'unverified'`.
   - Verified calculations now strictly require `verificationStatus === 'verified'`, a server-recorded source (`sourceCitation || specification || sourceId`), `designation`, and `condition`.

## 2. Material Audit Table (`src/data/materials.ts`)

| ID | Material | Condition | Sy (MPa) | Classification | Updated Status |
|---|---|---|---|---|---|
| `aisi-4140` | AISI 4140 Steel (UNS G41400) | Normalized & Tempered (870°C / 595°C) | 655 | `TYPICAL_VALUE_ONLY` (no section-size min) | `unverified` |
| `aisi-1045` | AISI 1045 Steel (UNS G10450) | Cold Drawn | 530 | `TYPICAL_VALUE_ONLY` (no diameter range min) | `unverified` |
| `al-6061-t6` | Aluminum 6061-T6 (UNS A96061) | T6 Solution HT & Aged | 276 | `TYPICAL_VALUE_ONLY` (typical 276 vs 240 min) | `unverified` |
| `ss-304` | Stainless Steel 304 (UNS S30400) | Annealed | 215 | `TYPICAL_VALUE_ONLY` (typical 215 vs 205 min) | `unverified` |
| `ti-grade-5` | Titanium Grade 5 (UNS R56400) | Annealed Bar | 880 | `TYPICAL_VALUE_ONLY` (typical 880 vs 828 min) | `unverified` |
| `aisi-4340` | AISI 4340 Steel (UNS G43400) | Oil Q&T (845°C / 540°C) | 710 | `TYPICAL_VALUE_ONLY` (no ruling section) | `unverified` |
| `inconel-718` | Inconel 718 (UNS N07718) | Precipitation HT (AMS 5662) | 1034 | `TRACEABLE_BUT_INCOMPLETE` (no size limit/rev) | `unverified` |
| `bronze-c932` | Bronze C932 (UNS C93200) | Continuous Cast | 124 | `TYPICAL_VALUE_ONLY` (typical 124 vs ASTM B505 min) | `unverified` |
| `ss-316` | Stainless Steel 316 (UNS S31600) | Annealed | 240 | `TYPICAL_VALUE_ONLY` (typical 240 vs 205 min) | `unverified` |
| `al-7075-t6` | Aluminum 7075-T6 (UNS A97075) | T651 Stretched & Aged | 503 | `TYPICAL_VALUE_ONLY` (no product-form thickness) | `unverified` |
