"""Generate deterministic OpenCASCADE B-rep STEP, IGES, and STL mechanical test fixtures."""
from __future__ import annotations

import os
import sys

from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut, BRepAlgoAPI_Fuse
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge, BRepBuilderAPI_MakeFace, BRepBuilderAPI_MakeWire
from OCP.BRepFilletAPI import BRepFilletAPI_MakeChamfer, BRepFilletAPI_MakeFillet
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.IGESControl import IGESControl_Controller, IGESControl_Writer
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCP.StlAPI import StlAPI_Writer
from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE
from OCP.TopExp import TopExp_Explorer
from OCP.TopoDS import TopoDS, TopoDS_Compound
from OCP.BRep import BRep_Builder


def write_step(shape, out_path: str) -> None:
    writer = STEPControl_Writer()
    writer.Transfer(shape, STEPControl_AsIs)
    status = writer.Write(out_path)
    if status != 1:
        raise RuntimeError(f"STEP write failed for {out_path}")


def write_iges(shape, out_path: str) -> None:
    IGESControl_Controller.Init_s()
    writer = IGESControl_Writer()
    writer.AddShape(shape)
    writer.ComputeModel()
    if not writer.Write(out_path):
        raise RuntimeError(f"IGES write failed for {out_path}")


def write_stl(shape, out_path: str) -> None:
    BRepMesh_IncrementalMesh(shape, 0.2, False, 0.2, True)
    writer = StlAPI_Writer()
    writer.ASCIIMode = False
    if not writer.Write(shape, out_path):
        raise RuntimeError(f"STL write failed for {out_path}")


def build_cylindrical_shaft():
    # Ø40 mm x 160 mm along Z
    ax = gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1))
    return BRepPrimAPI_MakeCylinder(ax, 20.0, 160.0).Shape()


def build_stepped_shaft():
    s1 = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 30.0, 40.0).Shape()
    s2 = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 40), gp_Dir(0, 0, 1)), 22.5, 60.0).Shape()
    s3 = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 100), gp_Dir(0, 0, 1)), 15.0, 50.0).Shape()
    fused1 = BRepAlgoAPI_Fuse(s1, s2).Shape()
    fused2 = BRepAlgoAPI_Fuse(fused1, s3).Shape()

    # Add a 1.5 mm chamfer on the z=150 top circular edge
    try:
        chamfer = BRepFilletAPI_MakeChamfer(fused2)
        exp = TopExp_Explorer(fused2, TopAbs_EDGE)
        while exp.More():
            edge = TopoDS.Edge(exp.Current())
            # Find an edge near z=150
            from OCP.Bnd import Bnd_Box
            from OCP.BRepBndLib import BRepBndLib
            box = Bnd_Box()
            BRepBndLib.Add_s(edge, box)
            _, _, zmin, _, _, zmax = box.CornerMin().Z(), box.CornerMin().Z(), box.CornerMin().Z(), box.CornerMax().X(), box.CornerMax().Y(), box.CornerMax().Z()
            if zmin > 149.5 and zmax > 149.5:
                # Find adjacent top planar face
                fexp = TopExp_Explorer(fused2, TopAbs_FACE)
                while fexp.More():
                    face = TopoDS.Face(fexp.Current())
                    fbox = Bnd_Box()
                    BRepBndLib.Add_s(face, fbox)
                    fzmin, fzmax = fbox.CornerMin().Z(), fbox.CornerMax().Z()
                    if fzmin > 149.5 and fzmax > 149.5:
                        chamfer.Add(1.5, edge, face)
                        break
                    fexp.Next()
                break
            exp.Next()
        chamfer.Build()
        if chamfer.IsDone():
            return chamfer.Shape()
    except Exception:
        pass
    return fused2


def build_machined_plate():
    # Base plate: 120 x 80 x 20 mm
    plate = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 120.0, 80.0, 20.0).Shape()

    # 1. Through hole Ø12 at (25, 40, 0..20)
    through = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(25, 40, -1), gp_Dir(0, 0, 1)), 6.0, 22.0).Shape()
    plate = BRepAlgoAPI_Cut(plate, through).Shape()

    # 2. Blind hole Ø10 depth 12 from top (z=8..20) at (50, 20)
    blind = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(50, 20, 8), gp_Dir(0, 0, 1)), 5.0, 13.0).Shape()
    plate = BRepAlgoAPI_Cut(plate, blind).Shape()

    # 3. Counterbore hole at (25, 18): Ø9 through + Ø16 top 5 mm (z=15..20)
    cb_thru = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(25, 18, -1), gp_Dir(0, 0, 1)), 4.5, 22.0).Shape()
    cb_top = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(25, 18, 15), gp_Dir(0, 0, 1)), 8.0, 6.0).Shape()
    plate = BRepAlgoAPI_Cut(plate, cb_thru).Shape()
    plate = BRepAlgoAPI_Cut(plate, cb_top).Shape()

    # 4. Pocket 40 x 26 x 8 mm from top (z=12..20) at x=65..105, y=35..61
    pocket = BRepPrimAPI_MakeBox(gp_Pnt(65, 35, 12), 40.0, 26.0, 9.0).Shape()
    plate = BRepAlgoAPI_Cut(plate, pocket).Shape()

    # 5. Thin-wall cutout near x=120 edge: cut x=108..118.9, y=10..30, z=4..21 leaving 1.1 mm wall at x=118.9..120
    thin_cut = BRepPrimAPI_MakeBox(gp_Pnt(108, 10, 4), 10.9, 20.0, 17.0).Shape()
    plate = BRepAlgoAPI_Cut(plate, thin_cut).Shape()

    # 6. Fillet one outer top corner edge with R=3 mm
    try:
        fillet = BRepFilletAPI_MakeFillet(plate)
        from OCP.Bnd import Bnd_Box
        from OCP.BRepBndLib import BRepBndLib
        exp = TopExp_Explorer(plate, TopAbs_EDGE)
        while exp.More():
            edge = TopoDS.Edge(exp.Current())
            box = Bnd_Box()
            BRepBndLib.Add_s(edge, box)
            pmin, pmax = box.CornerMin(), box.CornerMax()
            xmin, ymin, zmin, xmax, ymax, zmax = pmin.X(), pmin.Y(), pmin.Z(), pmax.X(), pmax.Y(), pmax.Z()
            if abs(xmin) < 0.1 and abs(xmax) < 0.1 and abs(ymin) < 0.1 and abs(ymax) < 0.1 and (zmax - zmin) > 15:
                fillet.Add(3.0, edge)
                break
            exp.Next()
        fillet.Build()
        if fillet.IsDone():
            plate = fillet.Shape()
    except Exception:
        pass

    return plate


def build_assembly():
    housing = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 80.0, 80.0, 40.0).Shape()
    bore = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(40, 40, -1), gp_Dir(0, 0, 1)), 20.5, 42.0).Shape()
    housing = BRepAlgoAPI_Cut(housing, bore).Shape()

    shaft = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(40, 40, -10), gp_Dir(0, 0, 1)), 20.0, 90.0).Shape()
    comp = TopoDS_Compound()
    builder = BRep_Builder()
    builder.MakeCompound(comp)
    builder.Add(comp, housing)
    builder.Add(comp, shaft)
    return comp


def build_iges_bracket():
    base = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 90.0, 50.0, 10.0).Shape()
    wall = BRepPrimAPI_MakeBox(gp_Pnt(0, 0, 0), 12.0, 50.0, 60.0).Shape()
    return BRepAlgoAPI_Fuse(base, wall).Shape()


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(__file__)
    os.makedirs(out_dir, exist_ok=True)

    shaft = build_cylindrical_shaft()
    write_step(shaft, os.path.join(out_dir, "cylindrical_shaft.step"))
    write_stl(shaft, os.path.join(out_dir, "cylindrical_shaft.stl"))
    write_step(build_stepped_shaft(), os.path.join(out_dir, "stepped_shaft.step"))
    write_step(build_machined_plate(), os.path.join(out_dir, "machined_plate.step"))
    write_step(build_assembly(), os.path.join(out_dir, "assembly_shaft_housing.step"))
    write_iges(build_iges_bracket(), os.path.join(out_dir, "bracket.iges"))
    print(f"Generated 6 OCP CAD fixtures in {out_dir}")


if __name__ == "__main__":
    main()
