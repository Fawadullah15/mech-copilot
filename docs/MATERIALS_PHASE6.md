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

## Slice F2 — comparison, selection, calculation & CAD integration, Copilot tools

### Deterministic engines (`src/engineering/materials/`)

- `materialSnapshot.ts` builds the shaft-engine material snapshot from
  catalog records + property rows identically for SQLite, Postgres and
  selection, so PASS gating cannot drift. Yield options carry basis,
  provenance tier, size range (parsed to mm bounds), source and revision.
  A yield supports PASS only as a sourced specified minimum
  (`minimum_specified` + verified/manufacturer + source).
- The shaft engine now gates on property-level data: missing or
  not-applicable yield returns INCOMPLETE with the reason; a diameter
  outside every sourced yield size range returns INCOMPLETE
  (`MATERIAL_SIZE_RANGE`); typical/range/unverified yields stay
  preliminary. The selected/standardized diameter is re-checked against
  the verified yield's size range after sizing.
- `materialComparison.ts` compares 2–6 materials over 18 properties:
  display values carry basis, missing and not-applicable values are
  explicit, incompatible conditions and typical-vs-minimum mixing are
  flagged, and deterministic trade-offs (required diameter, deflection
  ratio, mass at sized diameter) are explained. No arbitrary scores.
- `materialSelection.ts` evaluates every candidate through the Phase 3
  shaft engine: eligibility requires an engine PASS with no fail reasons
  (mass-limit breaches and unverifiable mass fail explicitly);
  user-confirmed yields are labelled user-provided. Eligible candidates
  are ordered by estimated mass, then required diameter, then name —
  the criterion is stated verbatim in the result. Static scope limits
  (fatigue, stress concentrations, buckling, critical speed, toughness,
  corrosion, wear, temperature, manufacturability) are named.

### Integration

- Saved shaft-design runs preserve the full material snapshot (yield
  options, property records, condition, product form, property version);
  later property corrections mark runs outdated
  (`MATERIAL_PROPERTIES_CHANGED`) without altering the stored snapshot.
- CAD models carry `materialId` + `materialSnapshot`: creation attaches
  the source analysis material (or the project selection), and
  `POST /projects/:id/cad-models/:modelId/material` reassigns with a
  sourced snapshot, an audit event, and warnings when the material
  differs from the source analysis. Assignment never changes geometry
  and is never presented as FEA or stress simulation. The report summary
  returns the stored snapshot.
- APIs: `POST /resources/materials/compare` and
  `POST /resources/materials/select-for-shaft` (SQLite + Postgres).
- Copilot tools `search_materials`, `get_material_details`,
  `compare_materials`, `select_material_candidates`,
  `get_project_material`, `assign_material_to_project` run in both
  executors, the tool registry and the legacy bridge. Assignment
  requires the user's own clear material choice; candidates are never
  presented as a confirmed selection. The system instruction now
  carries explicit material-honesty rules (tool-sourced properties only,
  no invented specifications or prices, PASS only from sourced minima
  or user-confirmed yield).

### Tests

`materials_phase6.test.ts` (14 engineering tests) covers snapshot
building, PASS gating, size-range INCOMPLETE, comparison honesty and
selection ordering/eligibility. `materialsPhase6F2.test.ts` (5 server
tests) covers the compare/select APIs, snapshot preservation with
outdated marking, CAD assignment without geometry change, and Copilot
tool gating. The pg-core suite adds Postgres compare/select, Copilot
material tools and CAD assignment tests.

## F3 — Materials UI and integration (complete)

- Materials workspace tabs: Catalog / Compare / Select for Shaft /
  Incomplete Review (engineer+). Catalog cards carry PASS-eligibility
  badges and compare checkboxes (2–6); missing values render as
  "Unavailable", never as invented numbers.
- Material details: per-property sourced table (value with basis,
  provenance tier, condition/product form/size range, source link,
  revision, design-basis marker), completeness (missing / not
  applicable / shaft blockers), and supplier pricing shown only as
  dated quotations or explicitly unavailable.
- Comparison view: property-by-property table from the deterministic
  engine with explicit missing/N/A, per-value basis/tier/source,
  incompatible-condition flags, deterministic trade-offs, scope
  warnings. No scores.
- Selection workflow: shaft requirements form → eligible/ineligible
  candidates with diameters, FoS, mass, yield provenance and reasons;
  ordering criterion stated verbatim; assignment to the active project
  only on the user's explicit click.
- Incomplete review: records without property-level sources with
  missing properties and shaft blockers, linked back to inspection.
- CAD workspace: assigned-material panel showing the preserved
  snapshot (yield, basis, PASS eligibility, source, size range,
  property version) with an assign/change control; server warnings
  surface in place; the no-geometry-change / no-FEA note is always
  visible. Analysis-derived CAD snapshots are normalized to the same
  provenance shape as explicit assignments.
- Engineering shaft panel: material options carry PASS-eligible /
  preliminary markers; the selected material shows yield basis,
  provenance tier, condition and source, plus a live size-range
  warning when the entered diameter falls outside the sourced yield
  range (completeness now carries yieldSizeRange/yieldSource).
- Saved shaft-design runs preserve the full sourced material record
  (source, condition, product form, property version, yield options,
  property records) in their material snapshot.
- Presentation honesty rules live in `materialUiHelpers.ts` and are
  unit-tested; the full F3 workflow (catalog → sourced details →
  compare → select → assign → shaft PASS → CAD with material →
  CAD material change with mismatch warning → engineering badges and
  size-range warning) was verified live in a browser against the
  running app.
- Draft-reuse identity fix: requirement-draft fingerprints are now
  derived from the structured requirements state, so the same
  requirements arriving through provider tool calls or the
  deterministic fallback reuse the existing draft (pg-core CI fix),
  with a regression test.
