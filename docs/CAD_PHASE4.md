# Phase 4 — Parametric CAD Workspace

Implemented 2026-12-14 on `mvp/industrial-pilot`. Scope from
`docs/MVP_ROADMAP.md` Phase 4.

## DXF export from real section geometry

- `src/engineering/drawing/sectionsModel.ts` builds a stepped-shaft model
  from user-provided `sections[]` (diameter/length per section). It never
  invents journals, gears, or dimensions; invalid sections throw.
- `src/engineering/drawing/dxfExport.ts` writes an ASCII DXF (R12 subset,
  `$INSUNITS=4` millimetres) tracing the actual stepped profile, with
  centerline, per-section diameter (`%%C`) and length dimensions, overall
  length, and title/material/revision text labelled preliminary.
  `parseShaftDxf` round-trips the file in tests: profile extents and step
  positions must match the source model exactly.
- Server: `GET /api/projects/:id/drawing/export?format=dxf` (SQLite and
  Postgres branches). Section source priority: latest CAD model's
  `geometrySpec.sections`, else a single section from project
  diameter/length. Missing geometry returns `INPUT_INCOMPLETE` (400) —
  no substituted defaults.
- Frontend: Export DXF button beside STEP/STL in the CAD workspace.

## Section-dimension editing

The CAD workspace now has a sections editor bound to `sections[]`:
per-section diameter/length inputs, add/remove, total-length and max-Ø
summary, validation (all values > 0) gating generation. CAD generation
sends the edited sections with `USER_PROVIDED` provenance, so the B-rep,
STEP/STL exports, and DXF drawing all derive from the same geometry the
user confirmed.

## Viewport measurement

`UploadedCadViewport3D` gains a two-pick measurement tool: raycast picks
on the tessellated mesh, markers + line in model-local millimetre
coordinates, readout of distance and ΔX/ΔY/ΔZ. Click vs orbit-drag is
distinguished by a movement threshold; pure distance helpers live in
`src/components/cad/measureUtils.ts` with unit tests.

## ISO 286 deviations from lookup

- `dimensionGenerator.ts` and `manufacturingSpecs.ts` no longer hardcode
  k5/P9 deviations. Journal fits use `calculateShaftLimits(dia,'k5')`;
  the keyway uses `calculateHoleLimits(width,'P9')`. The previous
  hardcoded +0.011 mm was wrong at Ø45; the lookup gives +0.013/+0.002.
- `iso286Engine.calculateHoleLimits` now implements the ISO 286-1 mirror
  rule for holes D,E,F,G,K,M,N,P,R,S (Δ correction for K/M/N ≤ IT8 and
  P/R/S ≤ IT7), verified against published ISO 286-2 values at Ø40
  (P9 −26/−88 µm, P7 −17/−42, K7 +7/−18, G7 +34/+9). Unsupported letters
  still throw; drawing code then omits deviations with an explicit
  "lookup unavailable" note instead of inventing constants.

## Worker hardening

- `analyze_geometry` reports `limits` and `truncation`
  (solids/trangles caps) plus `sourceLengthUnit` detected from STEP unit
  entities. Inch STEP imports are proven at correct scale by test
  (1-inch cube → 25.4 mm bounding box).
- HTTP worker (`index.py`): `/health` with OCP availability/version,
  25 MB body cap (413), optional shared-secret auth via
  `CAD_WORKER_SECRET` + `x-cad-worker-secret` header (constant-time
  compare); the bridge sends the header when the env var is set.

## Known limits

- The legacy orthographic SVG drawing still uses
  `computeShaftGeometryModel` (ratio-derived journal/gear proportions)
  for its schematic views; the DXF export and CAD generation use real
  section geometry. Unifying the SVG schematic onto the sections model
  is the remaining Phase 4 follow-up.
- GLTF export and a drawing-sheet DXF with full dimension entities
  (DIMENSION instead of line+text) are not included; the DXF uses
  line/text entities for maximum viewer compatibility.
- Live-browser verification of the measurement tool and sections editor
  is pending (build + unit tests pass; API paths are HTTP-tested).

## Brief completion update (Phase 4 CAD workspace brief)

The professional CAD workspace brief is implemented on top of the pipeline above:

- **Create from Engineering Analysis** — `deriveGeometrySpecFromAnalysisRun`
  derives sections from a saved `shaft_design` run (input sections, else
  selected/standardized diameter + length) or a `shaft_static_design` run
  (selected/evaluated diameter; never the theoretical minimum alone).
  `GET /:id/cad/analysis-sources` lists derivable runs with previews;
  `POST /:id/cad/generate {fromAnalysisRunId}` generates server-side and
  persists `sourceCalculationVersion` (e.g. `shaft-design/1.0.0`).
  Manual dimensions remain labelled user-provided; geometry validity and
  engineering safety are separate statuses in the UI.
- **Async jobs** — generation persists QUEUED → RUNNING → SUCCEEDED/FAILED
  (`job_status`, `job_sequence`, `job_error`; SQLite migration 031, PG v5).
  POST returns 202 by default; `wait:true` preserves the synchronous 201
  contract. A job finishing after a newer job succeeded becomes SUPERSEDED.
- **Verification** — post-generation bounding-box length and max diameter
  must match the spec within 0.5 mm and volume must be positive, else the
  job is FAILED with the mismatch recorded in `validationReport.verification`.
- **Feature validation** — fillet radius must fit the smaller adjacent
  section radius and radial step; chamfer and keyway constraints enforced
  with per-feature rationales (`FEATURE_CONSTRAINT_VIOLATION`).
- **Revisions** — `changedParameters` diff vs the previous SUCCEEDED
  revision; archive (soft) and delete (FAILED/SUPERSEDED only, else 409).
- **Workspace UI** — left model/feature/revision panel, centre viewport
  (Fit/Reset/Iso/Front/Top/Right, perspective–orthographic, grid/axes,
  projected dimension labels from actual sections, click-to-select section
  with highlight), right properties panel with section + feature editors,
  toolbar with undo/redo and job status, create-from-analysis picker,
  revision load/archive/delete.
- **Drawing honesty** — the 2D drawing model now traces actual parametric
  sections (`computeShaftGeometryModel`): single-section shafts show no
  invented journals/gear/keyway; stepped geometry (from CAD models or
  shaft_design runs) drives journal dimensions, SVG profiles, and
  manufacturing specs. ISO 286 deviations come from the lookup engine.

Tests: `cadJobsWorkflow.test.ts` (from-analysis, async lifecycle, revision
diff, export verification, invalid fillet, archive/delete), PG Phase 4 block
in `pgCoreWorkflow.test.ts`, `cadWorkspaceHelpers.test.ts` (labels, picking,
history, feature validation), updated drawing suites.
