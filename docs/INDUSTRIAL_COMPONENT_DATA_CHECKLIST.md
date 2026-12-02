# Quantum MechAI — Industrial Component Data Checklist

## 1. Supported Intake Formats
The Partner Data Intake Center (`/api/pilot/intake`) validates extensions and computes SHA-256 checksums:
- **3D CAD:** `.step`, `.stp`, `.iges`, `.igs`, `.stl`, `.obj`, `.dxf`
- **CAM / NC G-Code:** `.nc`, `.ngc`, `.tap`, `.gcode`, `.mpf`, `.cnc`
- **Drawings, Certificates & Tables:** `.pdf`, `.png`, `.jpg`, `.jpeg`, `.csv`, `.json`, `.xlsx`
- Unsupported formats (executables, archives, unknown extensions) are automatically rejected (`400 UNSUPPORTED_FILE_FORMAT`).

## 2. Required Evidence Categories per Component
1. `CAD_MODEL` — Native/neutral B-Rep STEP/IGES with explicit `revisionCode`, `units`, and `coordinateConvention`.
2. `ENGINEERING_DRAWING` — 2D drawing PDF/DXF with GD&T, tolerances, and surface finish callouts.
3. `MATERIAL_CERTIFICATE` — Mill Test Report (MTR) or certified alloy specification.
4. `CMM_INSPECTION_REPORT` — Actual measured dimensions or benchmark inspection sheet.
5. `INDEPENDENT_CALCULATION` — Hand calculations, FEA summary, or partner engineering spreadsheet for reference comparison.
6. `MACHINE_SPECIFICATION` — Target CNC machine envelope, spindle, and controller details.

## 3. Optional / Supplemental Evidence
- `TOOLING_INVENTORY` (cutting tool diameters, flute counts, stickout)
- `NC_GCODE` (post-processed toolpath for CAM inspection & simulation)
- `PRODUCTION_CYCLE_RECORD` (measured setup/machining/cycle times)
- `COST_QUOTATION_RECORD` (regional machine/material rate basis)

## 4. Duplicate & Metadata Rules
- Identical SHA-256 checksums within the same partner/component are blocked (`409 DUPLICATE_INTAKE_FILE`).
- Missing `revisionCode`, `units`, or `coordinateConvention` flags the submission as `INCOMPLETE` with explicit warnings.
