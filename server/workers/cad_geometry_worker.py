"""
Isolated OpenCASCADE / OCP B-Rep Geometry Intelligence Worker for STEP and IGES files.
Reads JSON parameters from stdin, inspects only the validated read-only file path,
and emits structured JSON on stdout. Never executes uploaded file contents.
"""
import base64
import json
import math
import os
import sys
import tempfile


def r4(val):
    return round(float(val), 4)


def vec_norm(v):
    mag = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if mag < 1e-12:
        return [0.0, 0.0, 1.0]
    return [v[0] / mag, v[1] / mag, v[2] / mag]


def vec_dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def bbox_limits(box):
    pmin = box.CornerMin()
    pmax = box.CornerMax()
    return float(pmin.X()), float(pmin.Y()), float(pmin.Z()), float(pmax.X()), float(pmax.Y()), float(pmax.Z())


def analyze_geometry(req: dict) -> dict:
    temp_file_path = None
    try:
        file_path = req.get("filePath")
        file_content_b64 = req.get("fileContentBase64")
        fmt = (req.get("format") or "STEP").upper()
        max_triangles = int(req.get("maxTriangles") or 120000)
        deep_inspect = bool(req.get("deepInspect", True))

        if file_content_b64 and (not file_path or not os.path.exists(file_path)):
            suffix = ".stp" if fmt == "STEP" else ".igs"
            tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
            try:
                tmp.write(base64.b64decode(file_content_b64))
            finally:
                tmp.close()
            temp_file_path = tmp.name
            file_path = temp_file_path

        try:
            import OCP
            from OCP.STEPControl import STEPControl_Reader
            from OCP.IGESControl import IGESControl_Reader
            from OCP.IFSelect import IFSelect_RetDone
            from OCP.Interface import Interface_Static
            from OCP.TopExp import TopExp_Explorer, TopExp
            from OCP.TopAbs import (
                TopAbs_SOLID,
                TopAbs_SHELL,
                TopAbs_FACE,
                TopAbs_EDGE,
                TopAbs_VERTEX,
                TopAbs_REVERSED,
            )
            try:
                from OCP.TopTools import (
                    TopTools_IndexedMapOfShape,
                    TopTools_IndexedDataMapOfShapeListOfShape,
                )
            except ImportError:
                from OCP.collections import (
                    IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as TopTools_IndexedMapOfShape,
                    IndexedDataMap_TopoDS_Shape_List_TopoDS_Shape_TopTools_ShapeMapHasher as TopTools_IndexedDataMapOfShapeListOfShape,
                )
            from OCP.BRepGProp import BRepGProp
            from OCP.GProp import GProp_GProps
            from OCP.Bnd import Bnd_Box
            from OCP.BRepBndLib import BRepBndLib
            from OCP.BRepMesh import BRepMesh_IncrementalMesh
            from OCP.BRep import BRep_Tool
            from OCP.BRepAdaptor import BRepAdaptor_Surface
            from OCP.GeomAbs import (
                GeomAbs_Plane,
                GeomAbs_Cylinder,
                GeomAbs_Cone,
                GeomAbs_Sphere,
                GeomAbs_Torus,
                GeomAbs_BezierSurface,
                GeomAbs_BSplineSurface,
                GeomAbs_SurfaceOfRevolution,
                GeomAbs_SurfaceOfExtrusion,
            )
            from OCP.BRepCheck import BRepCheck_Analyzer
            from OCP.BRepClass3d import BRepClass3d_SolidClassifier
            from OCP.BRepIntCurveSurface import BRepIntCurveSurface_Inter
            from OCP.BRepExtrema import BRepExtrema_DistShapeShape
            from OCP.BRepLProp import BRepLProp_SLProps
            from OCP.gp import gp_Pnt, gp_Dir, gp_Lin
            from OCP.TopLoc import TopLoc_Location
            from OCP.TopoDS import TopoDS
        except ImportError as exc:
            return {"available": False, "reason": f"OCP not installed: {exc}"}

        kernel_version = getattr(OCP, "__version__", "OCP")

        # Force mm output normalization in OCCT cascade transfer when unit metadata exists
        try:
            Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")
        except Exception:
            pass

        reader = STEPControl_Reader() if fmt == "STEP" else IGESControl_Reader()
        status = reader.ReadFile(file_path)
        if status != IFSelect_RetDone:
            return {"available": True, "ok": False, "kernelVersion": kernel_version, "error": f"OpenCASCADE failed to parse {fmt} file"}

        nb_roots = reader.TransferRoots()
        shape = reader.OneShape()
        if shape.IsNull():
            return {"available": True, "ok": False, "kernelVersion": kernel_version, "error": f"{fmt} file produced null B-rep shape"}

        def count_unique(top_type):
            m = TopTools_IndexedMapOfShape()
            TopExp.MapShapes_s(shape, top_type, m)
            return m.Extent()

        solid_count = count_unique(TopAbs_SOLID)
        shell_count = count_unique(TopAbs_SHELL)
        face_count = count_unique(TopAbs_FACE)
        edge_count = count_unique(TopAbs_EDGE)
        vertex_count = count_unique(TopAbs_VERTEX)

        # Open vs closed shells
        open_shells = 0
        closed_shells = 0
        sh_exp = TopExp_Explorer(shape, TopAbs_SHELL)
        while sh_exp.More():
            sh = sh_exp.Current()
            if sh.Closed():
                closed_shells += 1
            else:
                open_shells += 1
            sh_exp.Next()

        # Validity check
        checker = BRepCheck_Analyzer(shape)
        is_valid_brep = bool(checker.IsValid())
        validity_issues = []
        if not is_valid_brep:
            validity_issues.append("BRepCheck_Analyzer reported invalid or non-closed topology; verify healing/stitching.")

        # Volume, Surface Area, Center of Mass, Principal Axes
        vol_props = GProp_GProps()
        BRepGProp.VolumeProperties_s(shape, vol_props)
        volume = r4(vol_props.Mass()) if solid_count > 0 else None
        com_pnt = vol_props.CentreOfMass()
        center_of_mass = [r4(com_pnt.X()), r4(com_pnt.Y()), r4(com_pnt.Z())] if solid_count > 0 else None

        principal_axes = None
        principal_moments = None
        if solid_count > 0:
            try:
                pp = vol_props.PrincipalProperties()
                v1 = pp.FirstAxisOfInertia()
                v2 = pp.SecondAxisOfInertia()
                v3 = pp.ThirdAxisOfInertia()
                m1, m2, m3 = pp.Moments()
                principal_axes = [
                    [r4(v1.X()), r4(v1.Y()), r4(v1.Z())],
                    [r4(v2.X()), r4(v2.Y()), r4(v2.Z())],
                    [r4(v3.X()), r4(v3.Y()), r4(v3.Z())],
                ]
                principal_moments = [r4(m1), r4(m2), r4(m3)]
            except Exception:
                pass

        surf_props = GProp_GProps()
        BRepGProp.SurfaceProperties_s(shape, surf_props)
        surface_area = r4(surf_props.Mass())

        bbox = Bnd_Box()
        BRepBndLib.AddOptimal_s(shape, bbox)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox_limits(bbox)
        bbox_dict = {
            "min": [r4(xmin), r4(ymin), r4(zmin)],
            "max": [r4(xmax), r4(ymax), r4(zmax)],
            "dimensions": [r4(xmax - xmin), r4(ymax - ymin), r4(zmax - zmin)],
            "center": [r4((xmin + xmax) / 2.0), r4((ymin + ymax) / 2.0), r4((zmin + zmax) / 2.0)],
        }

        # Map solids for assembly & interference analysis
        solid_map = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(shape, TopAbs_SOLID, solid_map)
        assembly_components = []
        interference_pairs = []
        if solid_map.Extent() > 1:
            solids = []
            for idx in range(1, min(solid_map.Extent(), 30) + 1):
                sol = (TopoDS.Solid if hasattr(TopoDS, "Solid") else TopoDS.Solid_s)(solid_map.FindKey(idx))
                solids.append(sol)
                sb = Bnd_Box()
                BRepBndLib.AddOptimal_s(sol, sb)
                sxmin, symin, szmin, sxmax, symax, szmax = bbox_limits(sb)
                svp = GProp_GProps()
                BRepGProp.VolumeProperties_s(sol, svp)
                ssp = GProp_GProps()
                BRepGProp.SurfaceProperties_s(sol, ssp)
                assembly_components.append({
                    "id": f"solid-{idx}",
                    "name": f"Solid_Body_{idx}",
                    "occurrenceCount": 1,
                    "transformMatrix": None,
                    "boundingBox": {
                        "min": [r4(sxmin), r4(symin), r4(szmin)],
                        "max": [r4(sxmax), r4(symax), r4(szmax)],
                        "dimensions": [r4(sxmax - sxmin), r4(symax - symin), r4(szmax - szmin)],
                        "center": [r4((sxmin + sxmax) / 2.0), r4((symin + symax) / 2.0), r4((szmin + szmax) / 2.0)],
                    },
                    "volumeMm3": r4(svp.Mass()),
                    "surfaceAreaMm2": r4(ssp.Mass()),
                })
            # Check pairwise distance/contact when component count is tractable
            for i in range(len(solids)):
                for j in range(i + 1, min(len(solids), 12)):
                    try:
                        ext = BRepExtrema_DistShapeShape(solids[i], solids[j])
                        if ext.IsDone():
                            d = float(ext.Value())
                            if d < 0.01:
                                interference_pairs.append({
                                    "componentA": f"Solid_Body_{i + 1}",
                                    "componentB": f"Solid_Body_{j + 1}",
                                    "minDistanceMm": r4(d),
                                })
                    except Exception:
                        pass

        # Face enumeration & Surface type breakdown
        face_map = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(shape, TopAbs_FACE, face_map)
        edge_to_faces = TopTools_IndexedDataMapOfShapeListOfShape()
        TopExp.MapShapesAndAncestors_s(shape, TopAbs_EDGE, TopAbs_FACE, edge_to_faces)

        surface_type_counts = {}
        planar_count = 0
        curved_count = 0
        face_records = []

        SURF_NAMES = {
            GeomAbs_Plane: "Plane",
            GeomAbs_Cylinder: "Cylinder",
            GeomAbs_Cone: "Cone",
            GeomAbs_Sphere: "Sphere",
            GeomAbs_Torus: "Torus",
            GeomAbs_BezierSurface: "BezierSurface",
            GeomAbs_BSplineSurface: "BSplineSurface",
            GeomAbs_SurfaceOfRevolution: "SurfaceOfRevolution",
            GeomAbs_SurfaceOfExtrusion: "SurfaceOfExtrusion",
        }

        for f_idx in range(1, face_map.Extent() + 1):
            face = (TopoDS.Face if hasattr(TopoDS, "Face") else TopoDS.Face_s)(face_map.FindKey(f_idx))
            adaptor = BRepAdaptor_Surface(face, True)
            stype_enum = adaptor.GetType()
            stype = SURF_NAMES.get(stype_enum, "OtherSurface")
            surface_type_counts[stype] = surface_type_counts.get(stype, 0) + 1
            if stype_enum == GeomAbs_Plane:
                planar_count += 1
            else:
                curved_count += 1

            fg = GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, fg)
            farea = float(fg.Mass())
            fcom = fg.CentreOfMass()

            fb = Bnd_Box()
            BRepBndLib.AddOptimal_s(face, fb)
            fx0, fy0, fz0, fx1, fy1, fz1 = bbox_limits(fb)

            u0, u1, v0, v1 = adaptor.FirstUParameter(), adaptor.LastUParameter(), adaptor.FirstVParameter(), adaptor.LastVParameter()
            umid, vmid = 0.5 * (u0 + u1), 0.5 * (v0 + v1)
            sl = BRepLProp_SLProps(adaptor, umid, vmid, 1, 1e-6)
            normal = [0.0, 0.0, 1.0]
            mid_pt = [fcom.X(), fcom.Y(), fcom.Z()]
            if sl.IsNormalDefined():
                nd = sl.Normal()
                nx, ny, nz = nd.X(), nd.Y(), nd.Z()
                if face.Orientation() == TopAbs_REVERSED:
                    nx, ny, nz = -nx, -ny, -nz
                normal = vec_norm([nx, ny, nz])
                vp = sl.Value()
                mid_pt = [vp.X(), vp.Y(), vp.Z()]

            rec = {
                "faceIndex": f_idx - 1,
                "surfaceType": stype,
                "area": farea,
                "centroid": [r4(fcom.X()), r4(fcom.Y()), r4(fcom.Z())],
                "midPt": mid_pt,
                "normal": normal,
                "bbox": [fx0, fy0, fz0, fx1, fy1, fz1],
                "reversed": face.Orientation() == TopAbs_REVERSED,
            }

            if stype_enum == GeomAbs_Cylinder:
                cyl = adaptor.Cylinder()
                loc = cyl.Location()
                ax = cyl.Axis().Direction()
                rec["radius"] = float(cyl.Radius())
                rec["axisOrigin"] = [loc.X(), loc.Y(), loc.Z()]
                rec["axisDir"] = vec_norm([ax.X(), ax.Y(), ax.Z()])
                # Radial vector from axis to mid_pt
                dx = mid_pt[0] - loc.X()
                dy = mid_pt[1] - loc.Y()
                dz = mid_pt[2] - loc.Z()
                proj = vec_dot([dx, dy, dz], rec["axisDir"])
                rad_vec = [dx - proj * rec["axisDir"][0], dy - proj * rec["axisDir"][1], dz - proj * rec["axisDir"][2]]
                rec["isConcave"] = vec_dot(normal, rad_vec) < 0.0
                rec["spanU"] = abs(u1 - u0)
                rec["axialLength"] = abs(v1 - v0)
            elif stype_enum == GeomAbs_Cone:
                cone = adaptor.Cone()
                loc = cone.Location()
                ax = cone.Axis().Direction()
                rec["semiAngleDeg"] = math.degrees(abs(cone.SemiAngle()))
                rec["refRadius"] = float(cone.RefRadius())
                rec["axisOrigin"] = [loc.X(), loc.Y(), loc.Z()]
                rec["axisDir"] = vec_norm([ax.X(), ax.Y(), ax.Z()])
                rec["axialLength"] = math.sqrt((fx1 - fx0) ** 2 + (fy1 - fy0) ** 2 + (fz1 - fz0) ** 2)
            elif stype_enum == GeomAbs_Torus:
                tor = adaptor.Torus()
                rec["minorRadius"] = float(tor.MinorRadius())
                rec["majorRadius"] = float(tor.MajorRadius())

            face_records.append(rec)

        features = []
        geometric_risks = []
        wall_thickness_result = None

        if deep_inspect:
            # ── Feature Recognition ────────────────────────────────────────────
            first_solid = (TopoDS.Solid if hasattr(TopoDS, "Solid") else TopoDS.Solid_s)(solid_map.FindKey(1)) if solid_map.Extent() >= 1 else None
            classifier = BRepClass3d_SolidClassifier(first_solid) if first_solid else None

            def point_in_solid(pt):
                if classifier is None:
                    return False
                classifier.Perform(gp_Pnt(pt[0], pt[1], pt[2]), 1e-4)
                from OCP.TopAbs import TopAbs_IN
                return classifier.State() == TopAbs_IN

            # Group coaxial concave cylinders (holes / bores / counterbores)
            concave_cyls = [f for f in face_records if f["surfaceType"] == "Cylinder" and f.get("isConcave")]
            convex_cyls = [f for f in face_records if f["surfaceType"] == "Cylinder" and not f.get("isConcave")]
            cones = [f for f in face_records if f["surfaceType"] == "Cone"]

            # Cluster concave cylinders by axis line
            hole_groups = []
            for fc in concave_cyls:
                placed = False
                for grp in hole_groups:
                    ref = grp[0]
                    dot_d = abs(vec_dot(fc["axisDir"], ref["axisDir"]))
                    if dot_d > 0.998:
                        # perpendicular distance between axis origins
                        dv = [fc["axisOrigin"][k] - ref["axisOrigin"][k] for k in range(3)]
                        proj = vec_dot(dv, ref["axisDir"])
                        perp = math.sqrt(sum((dv[k] - proj * ref["axisDir"][k]) ** 2 for k in range(3)))
                        if perp < 0.1:
                            grp.append(fc)
                            placed = True
                            break
                if not placed:
                    hole_groups.append([fc])

            feat_seq = 1
            for grp in hole_groups:
                # Merge coaxial segments with same radius (split cylinders)
                radii = sorted({round(g["radius"], 3) for g in grp})
                ax_dir = grp[0]["axisDir"]
                all_face_ids = [g["faceIndex"] for g in grp]

                # Overall axial span from face bounding boxes projected onto axis
                pts_proj = []
                for g in grp:
                    b = g["bbox"]
                    for cx in (b[0], b[3]):
                        for cy in (b[1], b[4]):
                            for cz in (b[2], b[5]):
                                pts_proj.append(vec_dot([cx, cy, cz], ax_dir))
                depth_mm = max(pts_proj) - min(pts_proj) if pts_proj else grp[0]["axialLength"]
                center_pt = [
                    sum(g["centroid"][0] for g in grp) / len(grp),
                    sum(g["centroid"][1] for g in grp) / len(grp),
                    sum(g["centroid"][2] for g in grp) / len(grp),
                ]

                # Check coaxial cone (countersink)
                coax_cone = None
                for cn in cones:
                    if abs(vec_dot(cn["axisDir"], ax_dir)) > 0.998:
                        dv = [cn["axisOrigin"][k] - grp[0]["axisOrigin"][k] for k in range(3)]
                        proj = vec_dot(dv, ax_dir)
                        perp = math.sqrt(sum((dv[k] - proj * ax_dir[k]) ** 2 for k in range(3)))
                        if perp < 0.15:
                            coax_cone = cn
                            all_face_ids.append(cn["faceIndex"])
                            break

                # Check through vs blind via solid classifier past both ends
                is_through = False
                if first_solid is not None:
                    p_plus = [center_pt[k] + (depth_mm * 0.55 + 2.0) * ax_dir[k] for k in range(3)]
                    p_minus = [center_pt[k] - (depth_mm * 0.55 + 2.0) * ax_dir[k] for k in range(3)]
                    in_plus = point_in_solid(p_plus)
                    in_minus = point_in_solid(p_minus)
                    is_through = (not in_plus) and (not in_minus)

                # Full circular arc check (~2*pi) vs partial fillet blend
                total_arc = sum(g.get("spanU", 0.0) for g in grp)
                if total_arc < math.pi * 1.4 and grp[0]["radius"] < 10.0:
                    features.append({
                        "id": f"feat-{feat_seq}",
                        "featureType": "fillet",
                        "position": [r4(center_pt[0]), r4(center_pt[1]), r4(center_pt[2])],
                        "orientation": [r4(ax_dir[0]), r4(ax_dir[1]), r4(ax_dir[2])],
                        "dimensions": {"radiusMm": r4(grp[0]["radius"]), "lengthMm": r4(depth_mm)},
                        "depthMm": None,
                        "diameterMm": r4(grp[0]["radius"] * 2.0),
                        "radiusMm": r4(grp[0]["radius"]),
                        "confidence": 0.86,
                        "recognitionMethod": "ocp_concave_partial_cylinder_blend",
                        "supportingFaceIndices": all_face_ids,
                    })
                    feat_seq += 1
                    continue

                if coax_cone is not None:
                    ftype = "countersink"
                    diam = r4(radii[0] * 2.0)
                    dims = {
                        "diameterMm": diam,
                        "depthMm": r4(depth_mm),
                        "countersinkAngleDeg": r4(coax_cone["semiAngleDeg"] * 2.0),
                    }
                elif len(radii) >= 2:
                    ftype = "counterbore"
                    diam = r4(radii[0] * 2.0)
                    cb_diam = r4(radii[-1] * 2.0)
                    dims = {"holeDiameterMm": diam, "counterboreDiameterMm": cb_diam, "totalDepthMm": r4(depth_mm)}
                else:
                    diam = r4(radii[0] * 2.0)
                    if diam >= 25.0 and not is_through:
                        ftype = "cylindrical_bore"
                    else:
                        ftype = "through_hole" if is_through else "blind_hole"
                    dims = {"diameterMm": diam, "depthMm": r4(depth_mm)}

                features.append({
                    "id": f"feat-{feat_seq}",
                    "featureType": ftype,
                    "position": [r4(center_pt[0]), r4(center_pt[1]), r4(center_pt[2])],
                    "orientation": [r4(ax_dir[0]), r4(ax_dir[1]), r4(ax_dir[2])],
                    "dimensions": dims,
                    "depthMm": r4(depth_mm),
                    "diameterMm": diam,
                    "radiusMm": r4(radii[0]),
                    "confidence": 0.94,
                    "recognitionMethod": "ocp_brep_coaxial_cylinder_classifier",
                    "supportingFaceIndices": all_face_ids,
                })
                feat_seq += 1

            # Convex cylindrical features (shafts / bosses / outer diameters)
            for fc in convex_cyls:
                if fc.get("spanU", 0.0) >= math.pi * 1.4:
                    diam = r4(fc["radius"] * 2.0)
                    features.append({
                        "id": f"feat-{feat_seq}",
                        "featureType": "boss" if fc["axialLength"] < diam else "cylindrical_face",
                        "position": fc["centroid"],
                        "orientation": [r4(x) for x in fc["axisDir"]],
                        "dimensions": {"diameterMm": diam, "lengthMm": r4(fc["axialLength"])},
                        "depthMm": r4(fc["axialLength"]),
                        "diameterMm": diam,
                        "radiusMm": r4(fc["radius"]),
                        "confidence": 0.92,
                        "recognitionMethod": "ocp_convex_cylinder_surface",
                        "supportingFaceIndices": [fc["faceIndex"]],
                    })
                    feat_seq += 1

            # Torus fillets
            for ft in [f for f in face_records if f["surfaceType"] == "Torus"]:
                features.append({
                    "id": f"feat-{feat_seq}",
                    "featureType": "fillet",
                    "position": ft["centroid"],
                    "orientation": [r4(x) for x in ft["normal"]],
                    "dimensions": {"minorRadiusMm": r4(ft["minorRadius"]), "majorRadiusMm": r4(ft["majorRadius"])},
                    "depthMm": None,
                    "diameterMm": r4(ft["minorRadius"] * 2.0),
                    "radiusMm": r4(ft["minorRadius"]),
                    "confidence": 0.90,
                    "recognitionMethod": "ocp_torus_blend_surface",
                    "supportingFaceIndices": [ft["faceIndex"]],
                })
                feat_seq += 1

            # Partial concave/convex cylindrical corner fillets (e.g. 90-deg edge blends)
            used_cyl_faces = {fid for feat in features for fid in feat["supportingFaceIndices"]}
            for fc in concave_cyls + convex_cyls:
                if fc["faceIndex"] in used_cyl_faces:
                    continue
                if fc.get("spanU", 0.0) < math.pi * 1.1 and fc["radius"] <= 20.0:
                    features.append({
                        "id": f"feat-{feat_seq}",
                        "featureType": "fillet",
                        "position": fc["centroid"],
                        "orientation": [r4(x) for x in fc["axisDir"]],
                        "dimensions": {"radiusMm": r4(fc["radius"]), "lengthMm": r4(fc["axialLength"])},
                        "depthMm": r4(fc["axialLength"]),
                        "diameterMm": r4(fc["radius"] * 2.0),
                        "radiusMm": r4(fc["radius"]),
                        "confidence": 0.87,
                        "recognitionMethod": "ocp_cylindrical_edge_fillet",
                        "supportingFaceIndices": [fc["faceIndex"]],
                    })
                    feat_seq += 1

            # Conical chamfers / tapers (not already consumed as countersink)
            used_cone_faces = {fid for feat in features if feat["featureType"] == "countersink" for fid in feat["supportingFaceIndices"]}
            for cn in cones:
                if cn["faceIndex"] in used_cone_faces:
                    continue
                is_chamfer = cn["axialLength"] <= 8.0 and 20.0 <= cn["semiAngleDeg"] <= 70.0
                features.append({
                    "id": f"feat-{feat_seq}",
                    "featureType": "chamfer" if is_chamfer else "tapered_surface",
                    "position": cn["centroid"],
                    "orientation": [r4(x) for x in cn["axisDir"]],
                    "dimensions": {"semiAngleDeg": r4(cn["semiAngleDeg"]), "axialSpanMm": r4(cn["axialLength"])},
                    "depthMm": r4(cn["axialLength"]),
                    "diameterMm": r4(cn["refRadius"] * 2.0),
                    "radiusMm": r4(cn["refRadius"]),
                    "confidence": 0.88 if is_chamfer else 0.91,
                    "recognitionMethod": "ocp_conical_surface",
                    "supportingFaceIndices": [cn["faceIndex"]],
                })
                feat_seq += 1

            # Planar pocket / slot / step / planar face recognition
            planes = [f for f in face_records if f["surfaceType"] == "Plane"]
            # Check internal planar faces depressed inside global bounding box
            for fp in planes:
                n = fp["normal"]
                b = fp["bbox"]
                w_x = b[3] - b[0]
                w_y = b[4] - b[1]
                w_z = b[5] - b[2]
                dims_nonzero = sorted([d for d in (w_x, w_y, w_z) if d > 0.2], reverse=True)
                # Internal pocket floor: normal points +Z/-Z/etc and sits strictly inside outer bbox along normal
                is_interior_floor = False
                depth_est = None
                if abs(n[2]) > 0.95:
                    if n[2] > 0 and fp["centroid"][2] < zmax - 1.0 and fp["centroid"][2] > zmin + 0.5:
                        is_interior_floor = True
                        depth_est = zmax - fp["centroid"][2]
                    elif n[2] < 0 and fp["centroid"][2] > zmin + 1.0 and fp["centroid"][2] < zmax - 0.5:
                        is_interior_floor = True
                        depth_est = fp["centroid"][2] - zmin

                if is_interior_floor and len(dims_nonzero) >= 2 and depth_est is not None:
                    # Distinguish annular turning shoulders from milled pockets/slots
                    is_turning_shoulder = False
                    if abs(w_x - w_y) < 0.5:
                        for fc in convex_cyls:
                            if fc.get("spanU", 0.0) >= math.pi * 1.8 and abs(vec_dot(fc["axisDir"], n)) > 0.98:
                                dx = fp["centroid"][0] - fc["axisOrigin"][0]
                                dy = fp["centroid"][1] - fc["axisOrigin"][1]
                                if math.hypot(dx, dy) < 0.5:
                                    is_turning_shoulder = True
                                    break
                    if is_turning_shoulder:
                        features.append({
                            "id": f"feat-{feat_seq}",
                            "featureType": "step",
                            "position": fp["centroid"],
                            "orientation": [r4(x) for x in n],
                            "dimensions": {"outerDiameterMm": r4(w_x), "depthMm": r4(depth_est)},
                            "depthMm": r4(depth_est),
                            "diameterMm": r4(w_x),
                            "radiusMm": r4(w_x * 0.5),
                            "confidence": 0.90,
                            "recognitionMethod": "ocp_coaxial_turning_shoulder",
                            "supportingFaceIndices": [fp["faceIndex"]],
                        })
                        feat_seq += 1
                        continue

                    major_span, minor_span = dims_nonzero[0], dims_nonzero[1]
                    aspect = major_span / max(minor_span, 0.1)
                    ftype = "slot" if aspect >= 2.5 and minor_span <= 25.0 else "pocket"
                    features.append({
                        "id": f"feat-{feat_seq}",
                        "featureType": ftype,
                        "position": fp["centroid"],
                        "orientation": [r4(x) for x in n],
                        "dimensions": {"lengthMm": r4(major_span), "widthMm": r4(minor_span), "depthMm": r4(depth_est)},
                        "depthMm": r4(depth_est),
                        "diameterMm": None,
                        "radiusMm": None,
                        "confidence": 0.85,
                        "recognitionMethod": "ocp_recessed_planar_floor_analysis",
                        "supportingFaceIndices": [fp["faceIndex"]],
                    })
                    feat_seq += 1

                    if depth_est > minor_span * 4.0:
                        geometric_risks.append({
                            "riskType": "deep_pocket",
                            "severity": "warning",
                            "measuredValue": r4(depth_est / max(minor_span, 0.1)),
                            "unit": "aspect_ratio",
                            "location": fp["centroid"],
                            "affectedFaceIndices": [fp["faceIndex"]],
                            "calculationMethod": "depth / min_floor_width",
                            "confidence": "medium",
                            "explanation": f"Deep {ftype} ({r4(depth_est)} mm deep × {r4(minor_span)} mm wide, L/D={r4(depth_est/max(minor_span,0.1))}) increases tool deflection and chatter risk.",
                        })
                    if ftype == "slot" and minor_span < 3.0:
                        geometric_risks.append({
                            "riskType": "narrow_slot",
                            "severity": "warning",
                            "measuredValue": r4(minor_span),
                            "unit": "mm",
                            "location": fp["centroid"],
                            "affectedFaceIndices": [fp["faceIndex"]],
                            "calculationMethod": "ocp_slot_floor_width",
                            "confidence": "medium",
                            "explanation": f"Narrow slot width ({r4(minor_span)} mm) restricts end-mill rigidity and limits reach depth.",
                        })

            # ── Wall Thickness Ray-Casting (BRepIntCurveSurface_Inter) ─────────
            thickness_samples = []
            thin_regions = []
            if first_solid is not None:
                inter = BRepIntCurveSurface_Inter()
                for f_idx in range(1, min(face_map.Extent(), 120) + 1):
                    rec = face_records[f_idx - 1]
                    if rec["area"] < 1.0:
                        continue
                    pt = rec["midPt"]
                    n = rec["normal"]
                    # Ray points into the solid (-normal)
                    inward = [-n[0], -n[1], -n[2]]
                    start = [pt[0] + inward[0] * 1e-3, pt[1] + inward[1] * 1e-3, pt[2] + inward[2] * 1e-3]
                    lin = gp_Lin(gp_Pnt(start[0], start[1], start[2]), gp_Dir(inward[0], inward[1], inward[2]))
                    try:
                        inter.Init(first_solid, lin, 1e-4)
                        min_hit = None
                        while inter.More():
                            w_param = float(inter.W())
                            if w_param > 0.05:
                                if min_hit is None or w_param < min_hit:
                                    min_hit = w_param
                            inter.Next()
                        if min_hit is not None and min_hit < 500.0:
                            t_val = r4(min_hit)
                            sample = {
                                "faceIndex": rec["faceIndex"],
                                "position": [r4(pt[0]), r4(pt[1]), r4(pt[2])],
                                "thicknessMm": t_val,
                            }
                            thickness_samples.append(sample)
                            if t_val < 2.0:
                                thin_regions.append(sample)
                    except Exception:
                        pass

            if thickness_samples:
                vals = [s["thicknessMm"] for s in thickness_samples]
                wall_thickness_result = {
                    "minMm": r4(min(vals)),
                    "meanMm": r4(sum(vals) / len(vals)),
                    "maxMm": r4(max(vals)),
                    "sampleCount": len(vals),
                    "method": "brep_inward_normal_ray_intersection",
                    "thinWallRegions": thin_regions[:20],
                }
                if thin_regions:
                    min_thin = min(thin_regions, key=lambda x: x["thicknessMm"])
                    geometric_risks.append({
                        "riskType": "thin_wall",
                        "severity": "critical" if min_thin["thicknessMm"] < 1.0 else "warning",
                        "measuredValue": min_thin["thicknessMm"],
                        "unit": "mm",
                        "location": min_thin["position"],
                        "affectedFaceIndices": [r["faceIndex"] for r in thin_regions[:10]],
                        "calculationMethod": "BRepIntCurveSurface_Inter opposing-face ray distance",
                        "confidence": "high",
                        "explanation": f"Minimum measured wall thickness is {min_thin['thicknessMm']} mm across {len(thin_regions)} face sample(s), prone to machining vibration/distortion.",
                    })

            # Small internal fillet radii risk
            for feat in features:
                if feat["featureType"] == "fillet" and feat.get("radiusMm") is not None and feat["radiusMm"] < 1.5:
                    geometric_risks.append({
                        "riskType": "small_internal_radius",
                        "severity": "warning",
                        "measuredValue": feat["radiusMm"],
                        "unit": "mm",
                        "location": feat["position"],
                        "affectedFaceIndices": feat["supportingFaceIndices"],
                        "calculationMethod": "ocp_fillet_radius_check",
                        "confidence": "high",
                        "explanation": f"Internal fillet radius {feat['radiusMm']} mm requires small-diameter cutter (<= {r4(feat['radiusMm']*2)} mm) with lower stiffness.",
                    })

            # Sharp internal corners between orthogonal/concave planar faces without fillet
            # Check edges shared by 2 planar faces whose angle is ~90 deg and inward mid-point is inside solid
            for e_idx in range(1, min(edge_to_faces.Extent(), 400) + 1):
                flist = edge_to_faces.FindFromIndex(e_idx)
                if flist.Extent() != 2:
                    continue
                f_a = (TopoDS.Face if hasattr(TopoDS, "Face") else TopoDS.Face_s)(flist.First())
                f_b = (TopoDS.Face if hasattr(TopoDS, "Face") else TopoDS.Face_s)(flist.Last())
                idx_a = face_map.FindIndex(f_a) - 1
                idx_b = face_map.FindIndex(f_b) - 1
                if idx_a < 0 or idx_b < 0:
                    continue
                ra, rb = face_records[idx_a], face_records[idx_b]
                if ra["surfaceType"] == "Plane" and rb["surfaceType"] == "Plane":
                    dot_n = vec_dot(ra["normal"], rb["normal"])
                    if abs(dot_n) < 0.2:
                        # Concave vs convex check: step slightly along na + nb from edge midpoint; if inside solid -> convex; if outside? Wait:
                        # For concave internal corner, moving along +(na + nb) moves into free space outside solid, while -(na+nb) is inside? Actually at an internal pocket corner, normals point inward to pocket air, so +na+nb is in air (not in solid) and midpoint + 0.5*(ra.normal) is outside, wait: test both!
                        edge_shape = (TopoDS.Edge if hasattr(TopoDS, "Edge") else TopoDS.Edge_s)(edge_to_faces.FindKey(e_idx))
                        eb = Bnd_Box()
                        BRepBndLib.Add_s(edge_shape, eb)
                        ex0, ey0, ez0, ex1, ey1, ez1 = bbox_limits(eb)
                        emid = [0.5 * (ex0 + ex1), 0.5 * (ey0 + ey1), 0.5 * (ez0 + ez1)]
                        probe_plus = [emid[k] + 0.3 * (ra["normal"][k] + rb["normal"][k]) for k in range(3)]
                        probe_minus = [emid[k] - 0.3 * (ra["normal"][k] + rb["normal"][k]) for k in range(3)]
                        if (not point_in_solid(probe_plus)) and point_in_solid(probe_minus):
                            # Check if vertical-to-vertical pocket wall corner (both planes roughly vertical or one vertical)
                            if abs(ra["normal"][2]) < 0.2 and abs(rb["normal"][2]) < 0.2:
                                geometric_risks.append({
                                    "riskType": "sharp_internal_corner",
                                    "severity": "warning",
                                    "measuredValue": 0.0,
                                    "unit": "mm",
                                    "location": [r4(emid[0]), r4(emid[1]), r4(emid[2])],
                                    "affectedFaceIndices": [idx_a, idx_b],
                                    "calculationMethod": "ocp_dihedral_concave_edge_classifier",
                                    "confidence": "high",
                                    "explanation": "Zero-radius sharp internal vertical corner cannot be produced directly by rotating cylindrical milling cutters.",
                                })
                                if len([g for g in geometric_risks if g["riskType"] == "sharp_internal_corner"]) >= 8:
                                    break

        # ── Per-Face Tessellation for Interactive 3D Viewport Highlighting ────
        BRepMesh_IncrementalMesh(shape, 0.25, False, 0.5, True)
        positions = []
        face_triangle_ranges = []
        tri_count = 0

        for f_idx in range(1, face_map.Extent() + 1):
            face = (TopoDS.Face if hasattr(TopoDS, "Face") else TopoDS.Face_s)(face_map.FindKey(f_idx))
            loc = TopLoc_Location()
            triangulation = BRep_Tool.Triangulation_s(face, loc)
            f_start = tri_count
            f_tris = 0
            if triangulation is not None:
                trsf = loc.Transformation()
                nb_tri = triangulation.NbTriangles()
                is_rev = face.Orientation() == TopAbs_REVERSED
                for i in range(1, nb_tri + 1):
                    if tri_count >= max_triangles:
                        break
                    t = triangulation.Triangle(i)
                    n1, n2, n3 = t.Get()
                    order = (n1, n3, n2) if is_rev else (n1, n2, n3)
                    for idx in order:
                        pt = triangulation.Node(idx).Transformed(trsf)
                        positions.extend([float(pt.X()), float(pt.Y()), float(pt.Z())])
                    tri_count += 1
                    f_tris += 1
            rec = face_records[f_idx - 1]
            face_triangle_ranges.append({
                "faceIndex": f_idx - 1,
                "surfaceType": rec["surfaceType"],
                "triangleStart": f_start,
                "triangleCount": f_tris,
                "centroid": rec["centroid"],
            })

        return {
            "available": True,
            "ok": True,
            "kernelVersion": kernel_version,
            "sourceUnits": "mm",
            "unitScaleToMm": 1.0,
            "isValidBrep": is_valid_brep,
            "validityIssues": validity_issues,
            "solidCount": solid_count,
            "shellCount": shell_count,
            "openShellCount": open_shells,
            "closedShellCount": closed_shells,
            "faceCount": face_count,
            "edgeCount": edge_count,
            "vertexCount": vertex_count,
            "planarFaceCount": planar_count,
            "curvedFaceCount": curved_count,
            "surfaceTypeCounts": surface_type_counts,
            "volume": volume,
            "surfaceArea": surface_area,
            "centerOfMass": center_of_mass,
            "principalAxes": principal_axes,
            "principalMoments": principal_moments,
            "boundingBox": bbox_dict,
            "assemblyComponents": assembly_components,
            "interferencePairs": interference_pairs,
            "features": features,
            "wallThickness": wall_thickness_result,
            "geometricRisks": geometric_risks,
            "triangleCount": tri_count,
            "positions": positions,
            "faceTriangleRanges": face_triangle_ranges,
        }
    except Exception as exc:
        return {"available": True, "ok": False, "error": str(exc)}
    finally:
        if temp_file_path and os.path.exists(temp_file_path):
            try:
                os.unlink(temp_file_path)
            except OSError:
                pass


def generate_shaft(req: dict) -> dict:
    """
    Generate a parametric solid or stepped cylindrical shaft via OpenCASCADE (OCP),
    validate B-Rep topology & analytical volume/bounding box, export STEP with
    round-trip re-import verification, and produce kernel tessellation.
    """
    import base64
    import contextlib
    import tempfile

    @contextlib.contextmanager
    def _suppress_c_stdout():
        sys.stdout.flush()
        devnull_fd = os.open(os.devnull, os.O_WRONLY)
        saved_fd = os.dup(1)
        try:
            os.dup2(devnull_fd, 1)
            yield
        finally:
            sys.stdout.flush()
            os.dup2(saved_fd, 1)
            os.close(saved_fd)
            os.close(devnull_fd)

    try:
        import OCP
        from OCP.gp import gp_Ax1, gp_Ax2, gp_Pnt, gp_Dir, gp_Trsf
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakeBox
        from OCP.BRepAlgoAPI import BRepAlgoAPI_Fuse, BRepAlgoAPI_Cut
        from OCP.BRepFilletAPI import BRepFilletAPI_MakeFillet, BRepFilletAPI_MakeChamfer
        from OCP.BRepBuilderAPI import BRepBuilderAPI_Transform
        from OCP.BRepCheck import BRepCheck_Analyzer
        from OCP.BRepGProp import BRepGProp
        from OCP.GProp import GProp_GProps
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.BRep import BRep_Tool
        from OCP.BRepAdaptor import BRepAdaptor_Surface
        from OCP.GeomAbs import (
            GeomAbs_Plane,
            GeomAbs_Cylinder,
            GeomAbs_Cone,
            GeomAbs_Sphere,
            GeomAbs_Torus,
            GeomAbs_BezierSurface,
            GeomAbs_BSplineSurface,
            GeomAbs_SurfaceOfRevolution,
            GeomAbs_SurfaceOfExtrusion,
        )
        from OCP.TopExp import TopExp
        from OCP.TopAbs import (
            TopAbs_SOLID,
            TopAbs_SHELL,
            TopAbs_FACE,
            TopAbs_EDGE,
            TopAbs_VERTEX,
            TopAbs_REVERSED,
        )
        try:
            from OCP.TopTools import TopTools_IndexedMapOfShape
        except ImportError:
            from OCP.collections import (
                IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher as TopTools_IndexedMapOfShape,
            )
        from OCP.TopLoc import TopLoc_Location
        from OCP.TopoDS import TopoDS
        from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs, STEPControl_Reader
        from OCP.IFSelect import IFSelect_RetDone
        from OCP.Interface import Interface_Static
    except ImportError as exc:
        return {"available": False, "ok": False, "reason": f"OCP not installed: {exc}"}

    kernel_version = getattr(OCP, "__version__", "OCP")
    temp_step_path = None

    try:
        geometry_type = req.get("geometryType") or "solid_shaft"
        unit = (req.get("unit") or "mm").lower()
        if unit != "mm":
            return {"available": True, "ok": False, "error": f"Unsupported unit '{unit}'. Expected 'mm'."}
        if geometry_type != "solid_shaft":
            return {"available": True, "ok": False, "error": f"Unsupported geometryType '{geometry_type}'."}

        sections = req.get("sections")
        if not isinstance(sections, list) or len(sections) == 0:
            return {"available": True, "ok": False, "error": "At least one shaft section is required."}
        if len(sections) > 64:
            return {"available": True, "ok": False, "error": "Maximum 64 shaft sections supported."}

        parsed_sections = []
        for idx, sec in enumerate(sections):
            if not isinstance(sec, dict):
                return {"available": True, "ok": False, "error": f"Section {idx} must be an object."}
            raw_d = sec.get("diameterMm")
            raw_l = sec.get("lengthMm")
            if isinstance(raw_d, bool) or isinstance(raw_l, bool) or not isinstance(raw_d, (int, float)) or not isinstance(raw_l, (int, float)):
                return {"available": True, "ok": False, "error": f"Section {idx} diameterMm and lengthMm must be numbers."}
            d = float(raw_d)
            l = float(raw_l)
            if not math.isfinite(d) or not math.isfinite(l):
                return {"available": True, "ok": False, "error": f"Section {idx} contains non-finite (NaN/Inf) dimensions."}
            if d <= 0.0 or l <= 0.0:
                return {"available": True, "ok": False, "error": f"Section {idx} dimensions must be strictly positive (d={d}, L={l})."}
            if d > 10000.0 or l > 50000.0:
                return {"available": True, "ok": False, "error": f"Section {idx} dimensions exceed physical envelope bounds."}
            parsed_sections.append({"diameterMm": d, "lengthMm": l})

        # Build coaxial cylinders along +X axis starting at X = 0
        shape = None
        x_cursor = 0.0
        analytical_volume = 0.0
        max_diameter = 0.0
        min_diameter = float("inf")

        for idx, sec in enumerate(parsed_sections):
            d = sec["diameterMm"]
            l = sec["lengthMm"]
            r = d / 2.0
            analytical_volume += math.pi * (r ** 2) * l
            max_diameter = max(max_diameter, d)
            min_diameter = min(min_diameter, d)

            ax2 = gp_Ax2(gp_Pnt(x_cursor, 0.0, 0.0), gp_Dir(1.0, 0.0, 0.0))
            cyl_maker = BRepPrimAPI_MakeCylinder(ax2, r, l)
            cyl_maker.Build()
            if not cyl_maker.IsDone():
                return {"available": True, "ok": False, "error": f"OpenCASCADE failed to build cylinder for section {idx}."}
            cyl_shape = cyl_maker.Shape()

            if shape is None:
                shape = cyl_shape
            else:
                fuse = BRepAlgoAPI_Fuse(shape, cyl_shape)
                fuse.Build()
                if not fuse.IsDone():
                    return {"available": True, "ok": False, "error": f"OpenCASCADE Boolean fuse failed at section {idx}."}
                shape = fuse.Shape()

            x_cursor += l

        total_length = x_cursor
        if shape is None or shape.IsNull():
            return {"available": True, "ok": False, "error": "Generated OpenCASCADE shape is null."}

        def count_unique(target_shape, top_type):
            m = TopTools_IndexedMapOfShape()
            TopExp.MapShapes_s(target_shape, top_type, m)
            return m.Extent()

        # Validate base shaft before applying features
        if not bool(BRepCheck_Analyzer(shape).IsValid()) or count_unique(shape, TopAbs_SOLID) != 1:
            return {"available": True, "ok": False, "error": "Base shaft B-Rep validation failed prior to feature operations."}

        # Build section interval map for feature operations
        section_intervals = {}
        x_map_cursor = 0.0
        for idx, sec in enumerate(sections):
            sid = sec.get("sectionId") or f"sec-{idx + 1}"
            d = float(sec["diameterMm"])
            l = float(sec["lengthMm"])
            section_intervals[sid] = {"startMm": x_map_cursor, "endMm": x_map_cursor + l, "diameterMm": d, "lengthMm": l}
            x_map_cursor += l

        features = req.get("features") or []
        if not isinstance(features, list):
            return {"available": True, "ok": False, "error": "features must be an array."}

        feature_results = []
        has_subtractive_or_blend_features = False

        # Apply shoulder transitions (fillets/chamfers) and keyway cuts in deterministic order
        for feat in features:
            if not isinstance(feat, dict):
                return {"available": True, "ok": False, "error": "Each feature must be an object."}
            fid = str(feat.get("featureId") or "unknown")
            ftype = feat.get("type")

            if ftype == "bearing_seat":
                sid = str(feat.get("sectionId") or "")
                if sid not in section_intervals:
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Bearing seat section '{sid}' not found."}
                sec_info = section_intervals[sid]
                feature_results.append({
                    "featureId": fid,
                    "type": "bearing_seat",
                    "operation": "explicit_cylindrical_section",
                    "success": True,
                    "measuredDimensions": {
                        "diameterMm": sec_info["diameterMm"],
                        "lengthMm": sec_info["lengthMm"],
                        "axialStartMm": sec_info["startMm"],
                        "axialEndMm": sec_info["endMm"],
                    },
                })
                continue

            if ftype == "shoulder_transition":
                tkind = feat.get("transitionKind") or "sharp"
                ax_pos = float(feat.get("axialPositionMm") or 0.0)
                small_d = float(feat.get("smallDiameterMm") or 0.0)
                if tkind == "sharp":
                    feature_results.append({
                        "featureId": fid,
                        "type": "shoulder_transition",
                        "operation": "sharp_step",
                        "success": True,
                        "measuredDimensions": {"axialPositionMm": ax_pos, "smallDiameterMm": small_d},
                    })
                    continue

                # Locate the circular concave edge at x = ax_pos with radius = small_d / 2
                edge_map = TopTools_IndexedMapOfShape()
                TopExp.MapShapes_s(shape, TopAbs_EDGE, edge_map)
                target_edge = None
                target_r = small_d / 2.0
                for e_i in range(1, edge_map.Extent() + 1):
                    e_shape = (TopoDS.Edge if hasattr(TopoDS, "Edge") else TopoDS.Edge_s)(edge_map.FindKey(e_i))
                    eb = Bnd_Box()
                    BRepBndLib.Add_s(e_shape, eb)
                    ex0, ey0, ez0, ex1, ey1, ez1 = bbox_limits(eb)
                    if abs(ex0 - ax_pos) < 0.05 and abs(ex1 - ax_pos) < 0.05:
                        rad_est = 0.25 * ((ey1 - ey0) + (ez1 - ez0))
                        if abs(rad_est - target_r) < 0.15:
                            target_edge = e_shape
                            break

                if target_edge is None:
                    return {
                        "available": True,
                        "ok": False,
                        "failedFeatureId": fid,
                        "error": f"Could not locate shoulder edge at x={ax_pos} mm, D={small_d} mm.",
                    }

                if tkind == "fillet":
                    radius_val = float(feat.get("filletRadiusMm") or 0.0)
                    if not math.isfinite(radius_val) or radius_val <= 0.0:
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Invalid filletRadiusMm: {radius_val}"}
                    mk_fillet = BRepFilletAPI_MakeFillet(shape)
                    mk_fillet.Add(radius_val, target_edge)
                    mk_fillet.Build()
                    if not mk_fillet.IsDone():
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"OpenCASCADE fillet failed for R={radius_val} mm."}
                    shape = mk_fillet.Shape()
                    has_subtractive_or_blend_features = True
                    if not bool(BRepCheck_Analyzer(shape).IsValid()) or count_unique(shape, TopAbs_SOLID) != 1:
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"B-Rep invalid after shoulder fillet '{fid}'."}
                    feature_results.append({
                        "featureId": fid,
                        "type": "shoulder_transition",
                        "operation": "BRepFilletAPI_MakeFillet",
                        "success": True,
                        "measuredDimensions": {"axialPositionMm": ax_pos, "filletRadiusMm": radius_val},
                    })
                    continue

                if tkind == "chamfer":
                    chamfer_val = float(feat.get("chamferSizeMm") or 0.0)
                    if not math.isfinite(chamfer_val) or chamfer_val <= 0.0:
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Invalid chamferSizeMm: {chamfer_val}"}
                    mk_chamfer = BRepFilletAPI_MakeChamfer(shape)
                    mk_chamfer.Add(chamfer_val, target_edge)
                    mk_chamfer.Build()
                    if not mk_chamfer.IsDone():
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"OpenCASCADE chamfer failed for C={chamfer_val} mm."}
                    shape = mk_chamfer.Shape()
                    has_subtractive_or_blend_features = True
                    if not bool(BRepCheck_Analyzer(shape).IsValid()) or count_unique(shape, TopAbs_SOLID) != 1:
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"B-Rep invalid after shoulder chamfer '{fid}'."}
                    feature_results.append({
                        "featureId": fid,
                        "type": "shoulder_transition",
                        "operation": "BRepFilletAPI_MakeChamfer",
                        "success": True,
                        "measuredDimensions": {"axialPositionMm": ax_pos, "chamferSizeMm": chamfer_val},
                    })
                    continue

            if ftype == "keyway":
                sid = str(feat.get("sectionId") or "")
                if sid not in section_intervals:
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Keyway parent section '{sid}' not found."}
                sec_info = section_intervals[sid]
                kw_w = float(feat.get("widthMm") or 0.0)
                kw_d = float(feat.get("depthMm") or 0.0)
                kw_l = float(feat.get("lengthMm") or 0.0)
                kw_start = float(feat.get("axialStartMm") or 0.0)
                kw_angle = float(feat.get("angleDeg") or 0.0)
                end_style = feat.get("endStyle")

                if end_style not in ("square", "rounded"):
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Explicit endStyle ('square' or 'rounded') required for keyway '{fid}'."}
                if any(not math.isfinite(v) or v <= 0.0 for v in (kw_w, kw_d, kw_l)):
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Keyway '{fid}' dimensions must be positive finite numbers."}
                if kw_d >= sec_info["diameterMm"] / 2.0:
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Keyway '{fid}' depth ({kw_d} mm) exceeds shaft radius."}
                if kw_start < sec_info["startMm"] - 1e-6 or (kw_start + kw_l) > sec_info["endMm"] + 1e-6:
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Keyway '{fid}' extends outside parent section '{sid}'."}

                R_sec = sec_info["diameterMm"] / 2.0
                y_bottom = R_sec - kw_d
                cutter_h = kw_d + 5.0  # extend cleanly past outer cylindrical surface

                if end_style == "square":
                    box_maker = BRepPrimAPI_MakeBox(gp_Pnt(kw_start, y_bottom, -kw_w / 2.0), kw_l, cutter_h, kw_w)
                    box_maker.Build()
                    if not box_maker.IsDone():
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Failed to build square keyway cutter for '{fid}'."}
                    cutter = box_maker.Shape()
                else:
                    if kw_l <= kw_w:
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Rounded keyway '{fid}' length ({kw_l}) must exceed width ({kw_w})."}
                    r_end = kw_w / 2.0
                    mid_l = kw_l - kw_w
                    mid_box = BRepPrimAPI_MakeBox(gp_Pnt(kw_start + r_end, y_bottom, -r_end), mid_l, cutter_h, kw_w)
                    mid_box.Build()
                    c1 = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(kw_start + r_end, y_bottom, 0.0), gp_Dir(0.0, 1.0, 0.0)), r_end, cutter_h)
                    c1.Build()
                    c2 = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(kw_start + kw_l - r_end, y_bottom, 0.0), gp_Dir(0.0, 1.0, 0.0)), r_end, cutter_h)
                    c2.Build()
                    f1 = BRepAlgoAPI_Fuse(mid_box.Shape(), c1.Shape())
                    f1.Build()
                    f2 = BRepAlgoAPI_Fuse(f1.Shape(), c2.Shape())
                    f2.Build()
                    if not f2.IsDone():
                        return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"Failed to build rounded keyway cutter for '{fid}'."}
                    cutter = f2.Shape()

                if abs(kw_angle) > 1e-6:
                    trsf = gp_Trsf()
                    trsf.SetRotation(gp_Ax1(gp_Pnt(0.0, 0.0, 0.0), gp_Dir(1.0, 0.0, 0.0)), math.radians(kw_angle))
                    cutter = BRepBuilderAPI_Transform(cutter, trsf, True).Shape()

                cut_op = BRepAlgoAPI_Cut(shape, cutter)
                cut_op.Build()
                if not cut_op.IsDone():
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"OpenCASCADE Boolean cut failed for keyway '{fid}'."}
                shape = cut_op.Shape()
                has_subtractive_or_blend_features = True

                if not bool(BRepCheck_Analyzer(shape).IsValid()) or count_unique(shape, TopAbs_SOLID) != 1:
                    return {"available": True, "ok": False, "failedFeatureId": fid, "error": f"B-Rep invalid or disconnected after keyway cut '{fid}'."}

                feature_results.append({
                    "featureId": fid,
                    "type": "keyway",
                    "operation": f"BRepAlgoAPI_Cut ({end_style})",
                    "success": True,
                    "measuredDimensions": {
                        "widthMm": kw_w,
                        "depthMm": kw_d,
                        "lengthMm": kw_l,
                        "axialStartMm": kw_start,
                        "angleDeg": kw_angle,
                        "endStyle": end_style,
                    },
                })
                continue

        # B-Rep validation
        analyzer = BRepCheck_Analyzer(shape)
        is_valid_brep = bool(analyzer.IsValid())
        solid_count = count_unique(shape, TopAbs_SOLID)
        shell_count = count_unique(shape, TopAbs_SHELL)
        face_count = count_unique(shape, TopAbs_FACE)
        edge_count = count_unique(shape, TopAbs_EDGE)
        vertex_count = count_unique(shape, TopAbs_VERTEX)

        validity_issues = []
        if not is_valid_brep:
            validity_issues.append("BRepCheck_Analyzer reported invalid B-Rep topology.")
        if solid_count != 1:
            validity_issues.append(f"Expected exactly 1 contiguous solid, found {solid_count}.")

        # Volume & Surface Area
        v_props = GProp_GProps()
        BRepGProp.VolumeProperties_s(shape, v_props)
        ocp_volume = float(v_props.Mass())
        com = v_props.CentreOfMass()
        center_of_mass = [r4(com.X()), r4(com.Y()), r4(com.Z())]

        s_props = GProp_GProps()
        BRepGProp.SurfaceProperties_s(shape, s_props)
        surface_area = float(s_props.Mass())

        if not math.isfinite(ocp_volume) or ocp_volume <= 0.0:
            validity_issues.append(f"Non-positive or non-finite OCP volume: {ocp_volume}")

        # Documented numerical volume tolerance:
        # - Pure cylindrical envelope: relative <= 1e-4 (0.01%) or absolute <= 0.05 mm^3
        # - Feature-enhanced shaft (cuts/fillets): volume must remain positive and <= base envelope (with 0.05 mm^3 tolerance for fillets)
        vol_diff = abs(ocp_volume - analytical_volume)
        vol_rel_err = vol_diff / max(analytical_volume, 1e-9)
        if not has_subtractive_or_blend_features:
            if vol_rel_err > 1e-4 and vol_diff > 0.05:
                validity_issues.append(
                    f"Volume mismatch: OCP={ocp_volume:.4f} mm^3 vs analytical={analytical_volume:.4f} mm^3 (relErr={vol_rel_err:.6f})."
                )
        else:
            if ocp_volume <= 0.0 or ocp_volume > analytical_volume * 1.01 + 0.05:
                validity_issues.append(
                    f"Feature-enhanced volume out of bounds: OCP={ocp_volume:.4f} mm^3 vs base={analytical_volume:.4f} mm^3."
                )

        # Bounding box verification
        box = Bnd_Box()
        BRepBndLib.Add_s(shape, box)
        xmin, ymin, zmin, xmax, ymax, zmax = bbox_limits(box)
        dims = [xmax - xmin, ymax - ymin, zmax - zmin]
        expected_dims = [total_length, max_diameter, max_diameter]
        for axis_name, actual_dim, exp_dim in zip(["X (length)", "Y (diameter)", "Z (diameter)"], dims, expected_dims):
            if abs(actual_dim - exp_dim) > 0.05:
                validity_issues.append(
                    f"Bounding box {axis_name} mismatch: actual={actual_dim:.4f} mm vs expected={exp_dim:.4f} mm."
                )

        bbox_dict = {
            "min": [r4(xmin), r4(ymin), r4(zmin)],
            "max": [r4(xmax), r4(ymax), r4(zmax)],
            "dimensions": [r4(dims[0]), r4(dims[1]), r4(dims[2])],
            "center": [r4(0.5 * (xmin + xmax)), r4(0.5 * (ymin + ymax)), r4(0.5 * (zmin + zmax))],
        }

        if validity_issues:
            return {
                "available": True,
                "ok": False,
                "kernelVersion": kernel_version,
                "validationStatus": "FAILED",
                "isValidBrep": is_valid_brep,
                "validityIssues": validity_issues,
                "solidCount": solid_count,
                "volumeMm3": r4(ocp_volume),
                "analyticalVolumeMm3": r4(analytical_volume),
                "boundingBox": bbox_dict,
                "error": "; ".join(validity_issues),
            }

        # STEP Export + Round-Trip Re-Import Verification
        try:
            Interface_Static.SetCVal_s("write.step.unit", "MM")
            Interface_Static.SetCVal_s("xstep.cascade.unit", "MM")
        except Exception:
            pass

        fd, temp_step_path = tempfile.mkstemp(prefix="qmechai_shaft_", suffix=".step")
        os.close(fd)

        with _suppress_c_stdout():
            writer = STEPControl_Writer()
            transfer_status = writer.Transfer(shape, STEPControl_AsIs)
            if transfer_status != IFSelect_RetDone:
                return {"available": True, "ok": False, "error": f"STEPControl_Writer Transfer failed (status={transfer_status})."}
            write_status = writer.Write(temp_step_path)
            if write_status != IFSelect_RetDone:
                return {"available": True, "ok": False, "error": f"STEPControl_Writer Write failed (status={write_status})."}

        if not os.path.exists(temp_step_path) or os.path.getsize(temp_step_path) == 0:
            return {"available": True, "ok": False, "error": "Exported STEP file is missing or empty."}

        with open(temp_step_path, "rb") as f:
            step_bytes = f.read()

        # Re-import verification
        with _suppress_c_stdout():
            reader = STEPControl_Reader()
            if reader.ReadFile(temp_step_path) != IFSelect_RetDone:
                return {"available": True, "ok": False, "error": "Round-trip STEPControl_Reader failed to read exported STEP."}
            reader.TransferRoots()
            reimported = reader.OneShape()
        if reimported.IsNull():
            return {"available": True, "ok": False, "error": "Round-trip STEP re-import produced null shape."}

        re_valid = bool(BRepCheck_Analyzer(reimported).IsValid())
        re_solids = count_unique(reimported, TopAbs_SOLID)
        re_vprops = GProp_GProps()
        BRepGProp.VolumeProperties_s(reimported, re_vprops)
        re_volume = float(re_vprops.Mass())
        re_box = Bnd_Box()
        BRepBndLib.Add_s(reimported, re_box)
        rxmin, rymin, rzmin, rxmax, rymax, rzmax = bbox_limits(re_box)
        re_dims = [rxmax - rxmin, rymax - rymin, rzmax - rzmin]

        if not re_valid or re_solids != 1:
            return {
                "available": True,
                "ok": False,
                "error": f"Round-trip STEP validation failed (isValid={re_valid}, solids={re_solids}).",
            }
        if abs(re_volume - ocp_volume) / max(ocp_volume, 1e-9) > 1e-3:
            return {
                "available": True,
                "ok": False,
                "error": f"Round-trip STEP volume mismatch: {re_volume:.4f} vs {ocp_volume:.4f} mm^3.",
            }
        for a, b in zip(re_dims, dims):
            if abs(a - b) > 0.05:
                return {
                    "available": True,
                    "ok": False,
                    "error": f"Round-trip STEP dimension mismatch: {re_dims} vs {dims}.",
                }

        # Kernel-Generated Tessellation (linear deflection 0.1 mm, angular 0.35 rad)
        max_triangles = int(req.get("maxTriangles") or 120000)
        BRepMesh_IncrementalMesh(shape, 0.1, False, 0.35, True)

        face_map = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(shape, TopAbs_FACE, face_map)

        def surf_label(f):
            adapt = BRepAdaptor_Surface(f)
            st = adapt.GetType()
            mapping = {
                GeomAbs_Plane: "Plane",
                GeomAbs_Cylinder: "Cylinder",
                GeomAbs_Cone: "Cone",
                GeomAbs_Sphere: "Sphere",
                GeomAbs_Torus: "Torus",
                GeomAbs_BezierSurface: "BezierSurface",
                GeomAbs_BSplineSurface: "BSplineSurface",
                GeomAbs_SurfaceOfRevolution: "SurfaceOfRevolution",
                GeomAbs_SurfaceOfExtrusion: "SurfaceOfExtrusion",
            }
            return mapping.get(st, "Other")

        positions = []
        face_triangle_ranges = []
        tri_count = 0

        for f_idx in range(1, face_map.Extent() + 1):
            face = (TopoDS.Face if hasattr(TopoDS, "Face") else TopoDS.Face_s)(face_map.FindKey(f_idx))
            loc = TopLoc_Location()
            triangulation = BRep_Tool.Triangulation_s(face, loc)
            f_start = tri_count
            f_tris = 0
            if triangulation is not None:
                trsf = loc.Transformation()
                nb_tri = triangulation.NbTriangles()
                is_rev = face.Orientation() == TopAbs_REVERSED
                for i in range(1, nb_tri + 1):
                    if tri_count >= max_triangles:
                        break
                    t = triangulation.Triangle(i)
                    n1, n2, n3 = t.Get()
                    order = (n1, n3, n2) if is_rev else (n1, n2, n3)
                    for idx in order:
                        pt = triangulation.Node(idx).Transformed(trsf)
                        positions.extend([float(pt.X()), float(pt.Y()), float(pt.Z())])
                    tri_count += 1
                    f_tris += 1
            face_triangle_ranges.append({
                "faceIndex": f_idx - 1,
                "surfaceType": surf_label(face),
                "triangleStart": f_start,
                "triangleCount": f_tris,
            })

        return {
            "available": True,
            "ok": True,
            "kernelVersion": kernel_version,
            "geometryType": geometry_type,
            "unit": "mm",
            "validationStatus": "VALIDATED",
            "isValidBrep": is_valid_brep,
            "validityIssues": [],
            "solidCount": solid_count,
            "shellCount": shell_count,
            "faceCount": face_count,
            "edgeCount": edge_count,
            "vertexCount": vertex_count,
            "volumeMm3": r4(ocp_volume),
            "analyticalVolumeMm3": r4(analytical_volume),
            "volumeRelativeError": round(vol_rel_err, 9),
            "surfaceAreaMm2": r4(surface_area),
            "centerOfMass": center_of_mass,
            "boundingBox": bbox_dict,
            "totalLengthMm": r4(total_length),
            "maxDiameterMm": r4(max_diameter),
            "minDiameterMm": r4(min_diameter),
            "sectionCount": len(parsed_sections),
            "featureResults": feature_results,
            "stepExport": {
                "format": "STEP",
                "unit": "MM",
                "byteLength": len(step_bytes),
                "reimportVerified": True,
                "reimportedValidBrep": re_valid,
                "reimportedSolidCount": re_solids,
                "reimportedVolumeMm3": r4(re_volume),
            },
            "stepBase64": base64.b64encode(step_bytes).decode("ascii"),
            "tessellation": {
                "linearDeflectionMm": 0.1,
                "angularDeflectionRad": 0.35,
                "triangleCount": tri_count,
                "positions": positions,
                "faceTriangleRanges": face_triangle_ranges,
            },
        }
    except Exception as exc:
        return {"available": True, "ok": False, "error": str(exc)}
    finally:
        if temp_step_path and os.path.exists(temp_step_path):
            try:
                os.unlink(temp_step_path)
            except OSError:
                pass


def run() -> None:
    raw = sys.stdin.read()
    req = json.loads(raw or "{}")
    action = req.get("action") or "analyze"
    if action == "generate_shaft":
        print(json.dumps(generate_shaft(req)))
    else:
        print(json.dumps(analyze_geometry(req)))


if __name__ == "__main__":
    run()
