# Phase 6 — Materials Intelligence

## Slice F1 (landed): property-level data model, sourced seed, APIs

### Data model

- `material_properties`: one row per sourced property value with unit,
  basis (`minimum_specified`, `typical`, `range`, `maximum_specified`,
  `user_provided`, `estimated`, `not_applicable`), provenance tier
  (`verified`, `manufacturer`, `user`, `estimated`), source reference,
  condition, product form, size range, temperature, design-basis flag and
  revision. Corrections supersede prior revisions; history is preserved.
- `resource_sources` extended with organization, title, standard
  designation, table/section, grade, condition, product form, access date
  and applicability notes.
- `material_prices`: supplier quotations (amount, currency incl. PKR,
  unit, supplier, location, source, quotation date, form, availability).
  No prices are seeded; absence is reported as `unavailable`.
- `materials_catalog` rebuilt so yield/tensile/elastic/density can be
  NULL: a missing property is represented explicitly, never by an
  invented placeholder. Child tables (machining profiles, component
  material references, selections) are snapshot-restored across the
  rebuild. Catalog columns are a design-value cache synced from
  design-basis properties; `property_version` increments on change.
- `cad_models.material_id` / `material_snapshot_json` added for F2 CAD
  assignment.
- SQLite migration 034 and Postgres v8 share `materialSeedData.ts`.

### Sourced seed (read from source documents 2026-12-14)

| Material | Yield basis | Source |
|---|---|---|
| AISI 4140 Q&T (10–100 mm) | 740 MPa manufacturer minimum | voestalpine datasheet 2026 v1 |
| AISI 1045 cold drawn 16–38 mm | 510 MPa manufacturer reference minimum | voestalpine datasheet 2026 v1 |
| AISI 1020 cold drawn | 340–610 MPa manufacturer range | voestalpine datasheet 2026 v2 |
| SS 304 / 1.4301 bar ≤160 mm | 190 MPa EN 10088-3 minimum | Aalco EN 10088-3:2005 datasheet |
| SS 316L / 1.4404 hot rolled bar | 200 MPa EN 10088-3 minimum | Outokumpu Prodec datasheet |
| Al 6061-T6 rod & bar | 276 MPa manufacturer typical | Kaiser KA-RBH-6061-8.10 |
| AISI 4340 OQ&T 540 °C, 25 mm | 1145 MPa ASM typical | ASM/MatWeb M434AG |
| Gray iron A48 Class 35 | yield not applicable; 241 MPa tensile minimum | ASTM A48/A48M + MatWeb |
| Gray iron A48 Class 30 | yield not applicable; 207 MPa tensile minimum | ASTM A48/A48M + Amercast |

A yield value supports a verified PASS only as a sourced specified
minimum (`minimum_specified` + verified/manufacturer tier + source).
Typical and range values remain candidates with explicit warnings.
Legacy records without property-level sources (Ti-6Al-4V, Inconel 718,
bronze C932, SS 316, Al 7075-T6, normalized 4140) stay `unverified` and
are listed by `GET /materials/incomplete`.

### APIs

- `GET /materials` filters: search, category, family, ISO group,
  `hasProperty`, `passEligible`.
- `GET /materials/:id` returns properties (with sources), completeness
  and prices; `GET /materials/:id/properties?history=true`,
  `POST/PATCH .../properties` (engineer+), `GET .../sources`,
  `POST /materials/sources`, `GET/POST .../prices`,
  `GET /materials/incomplete` (engineer+).
- Project material selection stores an enriched snapshot (property
  values, units, basis, provenance, sources, revisions) and marks
  dependent analyses outdated on change. Gray cast iron assignment for
  yield-based shaft design is rejected with the not-applicable reason.
- Validation: unit normalization (ksi→MPa, g/cm³→kg/m³, …), finite and
  positive checks, verified/manufacturer tiers require a source,
  estimated values cannot be relabelled verified, undated prices are
  rejected.

### Tests

`materialsPhase6.test.ts` (10 tests) covers seed provenance, PASS
eligibility rules, search/filter, validation, unit conversion, revision
preservation, pricing honesty, snapshot preservation, outdated marking,
cast-iron rejection and incomplete-record review. The pg-core suite adds
a Postgres materials test (v8 seed, properties API, snapshot, PKR price).

## Remaining slices

- F2: deterministic comparison + shaft material-selection engines,
  property-aware calculation snapshots (PASS gating by yield basis,
  size-range applicability), CAD material assignment, Copilot material
  tools.
- F3: Materials Library UI completion (comparison, selection workflow,
  per-property sources, pricing, incomplete review), CAD/engineering
  integration, 15-step workflow verification.
