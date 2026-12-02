# CAD Interoperability & File Processing Research

**Project:** Quantum MechAI (`mech-copilot`)  
**Phase:** Prompt 4 — Industrial CAD/CAM File Ingestion & Processing Foundation  
**Reference Research:** [morluto/rea (Reverse Engineer Anything)](https://github.com/morluto/rea) & Neutral/Vendor CAD Standards

---

## 1. REA (Reverse Engineer Anything) Architectural Findings

Reviewing the `morluto/rea` architecture, documentation, and MCP workflow patterns highlights several structural principles directly applicable to industrial CAD/CAM file ingestion:

1. **Inward-Flowing Dependency Architecture**: REA separates domain semantics and contracts from engine-specific provider adapters (e.g., Ghidra, static JS/archive analyzers) and application workflows. Quantum MechAI adopts this exact separation: a unified **CAD/CAM Format Registry & Ingestion Contract** sits at the center, while format-specific processors (STEP, IGES, STL, OBJ, DXF, G-code, Optional OpenCASCADE Worker) plug in behind explicit interfaces.
2. **Read-Only, Fail-Closed Local Execution**: REA inspects binaries and archives in strict read-only modes on isolated copies without modifying original artifacts. Quantum MechAI enforces atomic immutable file storage (`fileStorageService`), checksum verification (`SHA-256`), isolated subprocess execution when invoking external geometry kernels, and never executes uploaded files.
3. **Evidence-Driven Provenance & Explicit Unknowns**: REA explicitly distinguishes **observed facts**, **computed derivations**, and **unverified inferences**, refusing to guess missing symbols. Quantum MechAI applies this to CAD metadata extraction: exact B-rep properties (from STEP/OpenCASCADE) are distinguished from mesh approximations (STL/OBJ), and missing units, author, or solid volumes remain `null` rather than fabricated.
4. **No Production Runtime Coupling**: REA is studied as an architectural & lawful analysis reference and is **not** added as a production runtime dependency in `package.json`.

---

## 2. CAD Application Workflows Studied (Documented & Observed Interoperability)

Using documented interchange specifications (ISO 10303-21, IGES 5.3, Autodesk DXF, NIST RS-274NGC G-code) and standard desktop CAD export behaviors (SolidWorks, Autodesk Inventor, AutoCAD, Fusion 360):

| Workflow | Neutral Export / Interchange Path | Observable Behavior & Preserved Data | Common Interoperability Gaps |
| :--- | :--- | :--- | :--- |
| **Part Modeling** | Export **STEP AP214 / AP242** (`.step`/`.stp`) or **IGES** (`.iges`/`.igs`) | Preserves exact B-rep analytical surfaces (planes, cylinders, cones, NURBS), units (`SI_UNIT` / `CONVERSION_BASED_UNIT`), and `PRODUCT` metadata. | Feature history tree, parametric sketches, and SolidWorks equations are stripped during neutral export. |
| **Assembly Modeling** | Export **STEP AP214 / AP242** | Preserves `NEXT_ASSEMBLY_USAGE_OCCURRENCE` hierarchy, child part names, and `ITEM_DEFINED_TRANSFORMATION` 3D placement transforms. | Parametric mates (concentric, coincident, distance limits) and kinematic constraints are not preserved in STEP AP203/AP214. |
| **3D Mesh / Additive / Inspection** | Export **STL** (`.stl`) or **OBJ** (`.obj`) | Preserves triangulated boundary facets, vertex coordinates, and (for OBJ) object/group splits and material group labels. | Units are **not** encoded in binary/ASCII STL headers (assumed mm in mechanical workflows, explicitly flagged as assumed/unspecified). |
| **2D Engineering Drawings** | Export **DXF** (`.dxf`, AutoCAD R12–2018+) | Preserves layers, colors, blocks, `LINE`, `ARC`, `CIRCLE`, `LWPOLYLINE`, `SPLINE`, `TEXT`, `MTEXT`, `DIMENSION`, `$INSUNITS`, `$EXTMIN`/`$EXTMAX`. | Associative parametric links to 3D SolidWorks/Inventor models are lost; custom proxy/ACIS 3DSOLID entities require explicit unsupported-entity tracking. |
| **CAM & CNC Postprocessing** | Export **ISO G-code** (`.nc`, `.tap`, `.gcode`, `.cnc`) | Preserves modal units (`G20`/`G21`), coordinate modes (`G90`/`G91`), rapid/linear/arc toolpaths (`G00`–`G03`), tools (`T`), spindle RPM (`S`), feedrates (`F`). | Controller-specific macro cycles (`G81`–`G89`, vendor subprograms) and stock/fixture definitions vary by postprocessor. |
| **Native Vendor Files** | `.sldprt`/`.sldasm`/`.slddrw`, `.ipt`/`.iam`/`.idw`, `.f3d` | Stored in Microsoft OLE2 Compound Document (`D0 CF 11 E0 ...`) or ZIP container (`.f3d`) with internal preview streams/manifests. | Exact parametric B-rep geometry inside proprietary OLE2 streams is undocumented without licensed vendor SDKs/translators. |

---

## 3. Supported File Formats & Explicit Processing Statuses

Every format registered in Quantum MechAI carries an explicit capability status—never claiming full support solely from an upload extension:

| Category | Format / Extensions | Processing Status | Extracted Data & Geometry Capabilities |
| :--- | :--- | :--- | :--- |
| **Neutral 3D CAD** | STEP (`.step`, `.stp`) | `SUPPORTED` (Topology & Metadata) / Full B-rep Volume via optional OCP worker | ISO-10303-21 schema/header, units, author, B-rep entity counts (`ADVANCED_FACE`, `CLOSED_SHELL`, `MANIFOLD_SOLID_BREP`, `EDGE_CURVE`, `VERTEX_POINT`), assembly occurrences/transforms, coordinate bounding box, and 3D viewer geometry (OCP tessellation when installed, or real coordinate/wireframe/convex hull preview). |
| **Neutral 3D CAD** | IGES (`.iges`, `.igs`) | `PARTIALLY_SUPPORTED` | 80-col Start/Global metadata, units flag, author, entity counts (`100` arc, `110` line, `120` rev surf, `126`/`128` NURBS, `144` trimmed surf, `186` solid), bounding box, and 3D curve/edge preview. |
| **3D Mesh** | STL (`.stl` ASCII & Binary) | `SUPPORTED` | Exact triangle count, vertex count, surface area, signed mesh volume, center of mass, watertightness/edge manifold check, connected components, bounding box, and Three.js `BufferGeometry`. |
| **3D Mesh** | OBJ (`.obj`) | `SUPPORTED` | Vertex/normal/UV counts, triangle count (quad/n-gon fan triangulation), object/group hierarchy, surface area, bounding box, connected components, watertight volume (when closed), and Three.js `BufferGeometry`. |
| **2D Drawing** | DXF (`.dxf`) | `SUPPORTED` | `$INSUNITS`, `$ACADVER`, layers, blocks, `LINE`, `CIRCLE`, `ARC`, `LWPOLYLINE`, `POLYLINE`, `SPLINE`, `TEXT`, `MTEXT`, `DIMENSION`, `INSERT`, bounding extents, unsupported entity inventory, and interactive 2D SVG/Canvas viewer. |
| **CNC / CAM** | G-Code (`.nc`, `.tap`, `.gcode`, `.cnc`) | `SUPPORTED` (Toolpath & Modal) | Modal units (`G20`/`G21`), abs/inc (`G90`/`G91`), planes (`G17`–`G19`), rapid/cutting distances, tool list, spindle/feed ranges, toolpath bounding box, and 3D toolpath segment preview. |
| **Native CAD** | SolidWorks (`.sldprt`, `.sldasm`, `.slddrw`) | `REQUIRES_CONVERSION` | OLE2 Compound File signature verification + container metadata extraction where present; instructs engineer to export STEP AP214/AP242 or DXF from SolidWorks. |
| **Native CAD** | Autodesk Inventor (`.ipt`, `.iam`, `.idw`), Fusion 360 (`.f3d`) | `REQUIRES_CONVERSION` | OLE2 / ZIP signature verification + container entry inventory; instructs engineer to export STEP AP214/AP242 or DXF. |

---

## 4. Library Evaluation & Architecture Decision

| Candidate Library | Role Evaluated | Decision | Rationale |
| :--- | :--- | :--- | :--- |
| **Three.js** (already installed `^0.170.0`) | Browser 3D rendering, OrbitControls, BufferGeometry, raycasting | **Selected (Frontend Viewer)** | Already integrated in `EngineeringViewport3D.tsx`; renders real STL/OBJ/STEP/IGES meshes, wireframes, bounding boxes, and G-code toolpaths without replacing the existing CAD workspace. |
| **Dedicated TypeScript Parsers** (`stepParser`, `igesParser`, `stlParser`, `objParser`, `dxfParser`, `gcodeParser`) | Core synchronous/async parsing inside isolated job worker | **Selected (Primary Engine)** | Zero native C++ build fragility on Windows/Node 22; deterministic validation, exact signature verification, full unit/provenance tracking, and instant execution in CI & local workstations. |
| **OpenCASCADE / Python `OCP` / `CadQuery`** | Exact B-rep solid healing, NURBS surface tessellation, exact B-rep mass properties | **Selected as Optional Isolated Subprocess Adapter** (`server/workers/cad_geometry_worker.py`) | Python 3.12 is present on host; `cad_geometry_worker.py` communicates over bounded JSON stdin/stdout with strict timeouts, zero arbitrary script execution, and graceful fallback to the TypeScript STEP/IGES parser when `OCP` is not installed. |
| **Assimp** | Multi-format 3D mesh import | **Deferred** | Adds heavy native C++/WASM binary footprint while STL + OBJ + STEP/IGES cover Priority A neutral CAD & mesh formats cleanly. |

---

## 5. Legal & Technical Boundaries

1. **No Proprietary Source Code Extraction**: Quantum MechAI does not decompile, disassemble, or extract proprietary SolidWorks, Inventor, or Fusion 360 source code or geometric kernels.
2. **No Licensing or DRM Bypass**: Native vendor files (`.sldprt`, `.ipt`, `.f3d`) are validated structurally by container signature only and explicitly tagged `REQUIRES_CONVERSION` when no licensed vendor SDK/converter is present.
3. **Observed vs. Derived vs. Assumed Separation**: Every extracted metric records its `source` (e.g., `stl_binary_mesh`, `step_ap214_text_parser`, `ocp_brep_kernel`, `dxf_header_insunits`) and flags approximations (such as STL unit assumptions when headers omit scale).
