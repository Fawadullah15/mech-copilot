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
