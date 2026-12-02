# CAD Geometry Intelligence & Manufacturability (DFM) Inspection Engine

**Phase 3 — Quantum MechAI (`mech-copilot`)**

## 1. OpenCASCADE / OCP Isolated Worker Setup

Quantum MechAI executes exact B-rep solid geometry inspection in an isolated Python subprocess (`server/workers/cad_geometry_worker.py`) using OpenCASCADE via `cadquery-ocp`. Uploaded files are never executed; the worker reads JSON parameters on `stdin`, opens validated read-only file paths, and writes structured JSON to `stdout`.

- **Pinned Dependency**: `server/workers/requirements.txt` pins `cadquery-ocp==8.0.1.1.0`.
- **Isolated Virtual Environment**:
  ```powershell
  python -m venv server/workers/.venv
  server\workers\.venv\Scripts\python.exe -m pip install -r server/workers/requirements.txt
  ```
- **Worker Resolution Order** (`server/services/cadProcessors/ocpBridge.ts`):
  1. `CAD_WORKER_PYTHON` environment variable (if set)
  2. `server/workers/.venv/Scripts/python.exe` (Windows) or `server/workers/.venv/bin/python` (Linux/macOS)
  3. System `python` fallback

## 2. Measurement Bases & Format Honesty

| Format | Kernel / Processor | `measurementBasis` | Capabilities & Limits |
|---|---|---|---|
| **STEP** (`.step`, `.stp`) | OpenCASCADE (`OCP`) | `brep_exact` | Exact B-rep volume, surface area, validity (`BRepCheck_Analyzer`), closed/open shell counts, surface type histogram, assembly solid breakdown, `BRepExtrema_DistShapeShape` interference, B-rep feature recognition, ray-cast wall thickness, and per-face `faceTriangleRanges`. |
| **IGES** (`.igs`, `.iges`) | OpenCASCADE (`OCP`) | `brep_exact` | Same exact B-rep kernel pipeline as STEP when valid B-rep solids/shells are present. |
| **STL / OBJ** | `mesh_processor` | `mesh_approximation` | Triangle count, mesh bounding box, watertightness. Does **not** fabricate B-rep features or wall thickness (`wallThickness = null`, `features = []`). |
| **DXF** | `dxf_processor` | `drawing_vector` | 2D layer/entity inspection; no 3D B-rep claims. |

## 3. Feature Recognition & Geometric Risk Detection

- **Holes & Bores**: Concave `GeomAbs_Cylinder` faces classified into `through_hole`, `blind_hole`, `counterbore` (coaxial stepped concave cylinders), `countersink` (coaxial cone + cylinder), and `cylindrical_bore`.
- **Fillets & Chamfers**: `GeomAbs_Torus` blends and partial cylindrical edge blends (`spanU < 1.1π`, `radius <= 20 mm`) → `fillet`; `GeomAbs_Cone` faces (`axialLength <= 8 mm`, `20°..70°`) → `chamfer` or `tapered_surface`.
- **Turning & Milling Features**: Coaxial convex cylinders (`boss`, `cylindrical_face`), coaxial annular turning shoulders (`step`), and recessed interior planar floors (`pocket`, `slot`).
- **Wall Thickness**: `BRepIntCurveSurface_Inter` inward-normal ray casting from face sample points to opposing B-rep faces, reporting `minMm`, `medianMm`, `maxMm`, and `thinWallLocations`.
- **Sharp Internal Corners**: Concave orthogonal planar-edge dihedral probing via `BRepClass3d_SolidClassifier`.

## 4. Manufacturability (DFM) Inspection Engine

`ManufacturabilityInspectionService` (`server/services/manufacturabilityInspectionService.ts`) connects `cad_geometry_analyses` and `cad_recognized_features` with live Phase 2 Manufacturing Intelligence tables (`materials_catalog`, `material_machining_profiles`, `cnc_machines`, `machine_axes_limits`, `machine_spindle_curves`, `cutting_tools`, `cutting_parameter_recommendations`):

- **Process Suitability**: Evaluates `2_axis_turning`, `3_axis_milling`, `turning_and_milling`, or `auto`.
- **Machine & Material Checks**: Envelope travel check (`xTravelMm`/`yTravelMm`/`zTravelMm` or `maxTurningDiameterMm`/`maxTurningLengthMm`), spindle speed range, Kienzle specific cutting force (`kc1.1`) power/torque curve interpolation, and end-mill radius compatibility (`tool.diameterMm <= 2 * minFilletRadiusMm`).
- **Honest Insufficient Data**: Never invents `kc1.1` or machine limits; emits `INSUFFICIENT_DATA` findings when material machining profiles or machine selections are absent.

## 5. Database Schema (Migration 010) & REST API

Migration `010_cad_geometry_and_dfm` (`server/db/migration010.ts`) adds:
- `cad_geometry_analyses`
- `cad_recognized_features`
- `dfm_inspections`
- `dfm_findings`

All routes in `server/routes/files.ts` enforce `requireAuth` and `checkProjectPermission(..., 'read' | 'write')`:
- `POST /api/files/:id/geometry-analysis` — start/wait for B-rep or mesh geometry analysis
- `GET /api/files/:id/geometry-analysis` — list analyses for file
- `GET /api/files/geometry-analysis/:analysisId` — fetch analysis with recognized features
- `POST /api/files/geometry-analysis/:analysisId/cancel` — cancel active/queued analysis
- `POST /api/files/:id/dfm-inspect` — run DFM inspection for material/machine/process
- `GET /api/files/:id/dfm-inspections` — list DFM inspections for file
- `GET /api/files/dfm-inspections/:inspectionId` — fetch inspection + findings
- `GET /api/files/dfm-inspections/compare?baseId=...&compareId=...` — compare two inspection revisions
- `GET /api/files/dfm-inspections/:inspectionId/export?format=json|md` — export structured JSON or Markdown DFM report
