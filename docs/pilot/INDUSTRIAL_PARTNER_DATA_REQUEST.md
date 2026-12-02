# Quantum MechAI — Industrial Partner Data Request & First Component Intake Package

**Candidate Partner:** Daudsons Armory *(Pending formal pilot authorization, NDA, and data sharing approval)*  
**Current Industrial Data Status:** `NOT_AVAILABLE` — No genuine partner CAD, drawing, CAM, CMM, or production records have been supplied yet.  
**Safety Policy:** Quantum MechAI never connects directly to CNC machine controllers and never transmits G-code to shop floor equipment. All manufacturing trials remain exclusively under partner safety procedures and qualified personnel supervision.

---

## 1. Requested First-Component Industrial Evidence Checklist

Every item below must come from genuine partner engineering/production records. **Quantum MechAI predictions or synthetic test fixtures must never be substituted for independent reference baselines.**

| # | Requested Artifact / Information | Classification | Availability on Disk / DB | Engineering Purpose & Intake Notes |
| :---: | :--- | :---: | :---: | :--- |
| 1 | **One actual mechanical component selection** | `REQUIRED` | `NOT_AVAILABLE` | Real production part with valid CAD geometry, known material, and established shop routing (e.g., rotating shaft, bracket, housing, gear, or fixture plate). |
| 2 | **Original STEP (`AP203/AP214/AP242`) or IGES CAD file** | `REQUIRED` | `NOT_AVAILABLE` | Required for OpenCASCADE B-Rep exact volume, surface area, bounding dimensions, hole/pocket recognition, and ray-cast wall thickness checks. |
| 3 | **Approved 2D engineering drawing (PDF/DXF)** | `REQUIRED` | `NOT_AVAILABLE` | Required for GD&T tolerances, critical fits, surface finish callouts, datum structure, and thread/chamfer requirements. |
| 4 | **Material specification & mill certificate** | `REQUIRED` | `NOT_AVAILABLE` | Exact alloy/grade, heat treatment/temper condition, hardness (HBW/HRC), yield strength, tensile strength, and elastic modulus. |
| 5 | **Raw stock dimensions & form** | `REQUIRED` | `NOT_AVAILABLE` | Bar diameter/length or billet $L \times W \times H$ (mm), plus supplier quotation date/validity if cost comparison is requested. |
| 6 | **Manufacturing requirements & loads** | `REQUIRED` | `NOT_AVAILABLE` | Target tolerances, batch size, and (if structural mechanics validation is in scope) actual torque, radial/axial loads, RPM, and boundary conditions. |
| 7 | **Existing manufacturing process / routing sheet** | `REQUIRED` | `NOT_AVAILABLE` | Current operation sequence, number of setups, workholding fixture/vise setup, and datum scheme. |
| 8 | **CNC machine tool specification** | `REQUIRED` | `NOT_AVAILABLE` | Make, model, controller type, axis travels ($X/Y/Z$), max spindle RPM, continuous/peak spindle power & torque curve, calibration status. |
| 9 | **Cutting tool & holder assemblies** | `REQUIRED` | `NOT_AVAILABLE` | Tool diameter, flute count, flute/overall length, substrate/coating, toolholder model, gauge length, overhang/stickout, measured runout (TIR). |
| 10 | **Existing CAM / NC G-code program** | `OPTIONAL` | `NOT_AVAILABLE` | ISO 6983 NC program (`.nc`/`.tap`/`.mpf`) for G-code kinematics validation, rapid/plunge checks, and CNC simulation collision comparison. |
| 11 | **Independent engineering calculations** | `OPTIONAL` | `NOT_AVAILABLE` | Authorized engineer hand calculations or trusted FEA/CAM reference results (with governing equations, units, assumptions, and reviewer identity). |
| 12 | **Actual machining & setup time records** | `OPTIONAL` | `NOT_AVAILABLE` | Observed shop-floor setup minutes, in-cut machining minutes, tool-change time, floor-to-floor cycle time, and scrap count. |
| 13 | **CMM or physical dimensional inspection report** | `OPTIONAL` | `NOT_AVAILABLE` | Post-machining CMM / micrometer / bore-gauge measurements with instrument uncertainty and inspection date. |

---

## 2. Optional Additional Data (If Modal / Cost Benchmarking Requested)
- **Measured Spindle-Tool Tap-Test FRF Data** (`OPTIONAL` / `NOT_AVAILABLE`): Natural frequency $f_n$ (Hz), modal stiffness $k$ (N/m), and damping ratio $\zeta$ from physical tap testing. Without measured FRF data, chatter stability evaluates strictly to `INSUFFICIENT_DATA`.
- **Active Material Quotation & Approved Machine Hourly Rate** (`OPTIONAL` / `NOT_AVAILABLE`): Needed only for `PRODUCTION_TIME_COST` comparison.

---

## 3. Recommended First-Component Selection Criteria
When partner authorization is granted, select the first pilot part meeting:
1. Single solid or sub-assembly available in **STEP AP214/AP242** (native B-Rep).
2. Standard CNC machining envelope ($X/Y/Z \le$ machine travels) with 3-axis milling or 2-axis turning operations.
3. Unambiguous alloy specification present in material certificates (e.g., AISI 4140, 4340, 17-4PH, or 6061-T6).
4. At least **one** independent baseline source available at intake (approved drawing tolerances, engineer calculation sheet, CAM routing, or CMM report).

---

## 4. Partner Authorization & Confidentiality Checklist
- [ ] Written pilot authorization signed by partner engineering/management lead (e.g., Daudsons Armory).
- [ ] Confidentiality / NDA tier configured in Quantum MechAI company workspace (`workspace_id` isolation enabled).
- [ ] Dedicated partner organization & project created without cross-company visibility.
- [ ] Export control / ITAR or proprietary IP classification confirmed before file upload.
