# CAM Toolpath Intelligence & CNC G-code Inspection Engine

**Phase 4 — Quantum MechAI (`mech-copilot`)**

## 1. Parser Architecture & Supported ISO Commands

`server/services/cam/gcodeParser.ts` implements a deterministic, non-executing ISO / RS-274NGC G-code parser (`MAX_LINES = 250,000`, `MAX_BYTES = 20 MB`):

- **Motion & Interpolation**: `G00` (rapid), `G01` (linear), `G02`/`G03` (CW/CCW circular/helical via `I/J/K` or `R`), `G04` (dwell `P`/`X`), `G28`/`G30` (reference return).
- **Planes, Units, Modes & Offsets**: `G17`/`G18`/`G19` planes, `G20`/`G21` inch/mm, `G90`/`G91` absolute/incremental, `G94`/`G95` feed-per-min/feed-per-rev, `G40`/`G41`/`G42` cutter comp (`D`), `G43`/`G49` tool length comp (`H`), `G54`–`G59` WCS, `G80`–`G89` canned cycles (`R`, `Z`, `Q`, `P`).
- **Machine M-Codes & Words**: `M03`/`M04`/`M05` spindle, `M06` tool change, `M08`/`M09` coolant, `M02`/`M30` program end, `T`, `S`, `F`, `X`, `Y`, `Z`, `I`, `J`, `K`, `R`, `P`, `Q`, `H`, `D`, `N` block numbers, `(...)` and `;` comments.
- **Unsupported & Dialect Handling**: Unrecognized G/M codes or controller-specific keywords are never silently ignored; they are recorded in `unsupportedInstructions` and surfaced as `WARNING`/`FAIL` findings.

## 2. Toolpath Geometry & Cycle Time

`server/services/cam/toolpathGeometryEngine.ts` normalizes coordinates to `mm` (`1 in = 25.4 mm`), computes exact helical/circular arc length $\sqrt{(R \cdot \Delta\theta)^2 + \Delta z^2}$ and discretized arc polylines (`sampledPoints`), groups movements into operation segments, and computes cycle time (`cuttingTimeSec` from `G94`/`G95` feed, `nonCuttingTimeSec` from machine rapid traverse or 15,000 mm/min default + 6.0 s/M06 assumption).

## 3. Machine Compatibility, Cutting Physics & Stock Simulation

`server/services/cam/camInspectionService.ts` connects parsed toolpaths to Phase 2 database tables (`cnc_machines`, `machine_spindle_curves`, `materials_catalog`, `material_machining_profiles`, `cutting_tools`):

- **Travel, Spindle, Feed & Tooling**: Checks X/Y/Z travel or lathe turning diameter/length, RPM bounds, max cutting feed, ATC magazine capacity, and active spindle/feed presence during cutting moves.
- **Cutting Physics**: Computes $v_c = \pi D n / 1000$, $f_n$, $f_z$, $Q = a_p a_e v_f / 1000$, Kienzle cutting power $P_c = Q k_{c1.1} / (60000\,\eta)$ ($\eta = 0.8$), and torque $M_c = 9550 P_c / n$ against interpolated `machine_spindle_curves`. Missing inputs emit `INSUFFICIENT_DATA`.
- **Collision & Voxel Stock Simulation**: `runVoxelStockSimulation` uses a bounded `36×36×24` voxel grid (`method: 'voxel_approximation'`) when stock bounds (or linked CAD model) and tool diameter are provided, estimating removed volume and detecting rapid `G00` moves through uncut stock. Holder/fixture geometry is not modeled.

## 4. Database Migration 011 & REST / Copilot APIs

Migration `011_cam_toolpath_inspections` (`server/db/migration011.ts`) adds `cam_gcode_inspections` and `cam_inspection_findings`.

Authenticated RBAC endpoints in `server/routes/files.ts`:
- `GET /api/files/:id/gcode/parsed`
- `POST /api/files/:id/cam-inspect`
- `GET /api/files/:id/cam-inspections`
- `GET /api/files/cam-inspections/:inspectionId`
- `GET /api/files/cam-inspections/:inspectionId/export?format=json|md`

Copilot tools in `server/tools/engineeringTools.ts`: `list_project_gcode_files` (`READ_ONLY`) and `inspect_gcode_program` (`REVERSIBLE`).
