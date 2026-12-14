import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(__file__))
import cad_geometry_worker as worker
import index as worker_index


def _write_step(shape, path, unit):
    from OCP.Interface import Interface_Static
    from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer

    # OCCT registers write.step.unit only once a STEP writer exists.
    writer = STEPControl_Writer()
    Interface_Static.SetCVal_s("write.step.unit", unit)
    try:
        writer.Transfer(shape, STEPControl_AsIs)
        status = writer.Write(path)
    finally:
        Interface_Static.SetCVal_s("write.step.unit", "MM")
    return status


class TestWorkerHardening(unittest.TestCase):
    def test_01_inch_step_round_trip_normalizes_to_mm(self):
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox

        # 25.4 mm cube written as a 1-inch STEP; analysis must report mm.
        shape = BRepPrimAPI_MakeBox(25.4, 25.4, 25.4).Shape()
        fd, path = tempfile.mkstemp(suffix=".step")
        os.close(fd)
        try:
            _write_step(shape, path, "INCH")
            res = worker.analyze_geometry({"filePath": path, "format": "STEP", "deepInspect": False})
            self.assertTrue(res["ok"], res.get("error"))
            self.assertEqual(res["sourceLengthUnit"], "inch")
            dims = res["boundingBox"]["dimensions"]
            for dim in dims:
                self.assertAlmostEqual(dim, 25.4, delta=0.1)
            self.assertEqual(res["limits"]["maxSolidsAnalyzed"], 30)
            self.assertFalse(res["truncation"]["solidsTruncated"])
            self.assertEqual(res["truncation"]["solidsTotal"], 1)
        finally:
            if os.path.exists(path):
                os.unlink(path)

    def test_02_solids_truncation_is_reported(self):
        from OCP.BRep import BRep_Builder
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
        from OCP.gp import gp_Pnt
        from OCP.TopoDS import TopoDS_Compound

        builder = BRep_Builder()
        compound = TopoDS_Compound()
        builder.MakeCompound(compound)
        for i in range(31):
            box = BRepPrimAPI_MakeBox(gp_Pnt(float(i * 20), 0.0, 0.0), 10.0, 10.0, 10.0).Shape()
            builder.Add(compound, box)

        fd, path = tempfile.mkstemp(suffix=".step")
        os.close(fd)
        try:
            _write_step(compound, path, "MM")
            res = worker.analyze_geometry({"filePath": path, "format": "STEP", "deepInspect": False})
            self.assertTrue(res["ok"], res.get("error"))
            self.assertEqual(res["sourceLengthUnit"], "mm")
            self.assertEqual(res["truncation"]["solidsTotal"], 31)
            self.assertEqual(res["truncation"]["solidsAnalyzed"], 30)
            self.assertTrue(res["truncation"]["solidsTruncated"])
            self.assertEqual(len(res["assemblyComponents"]), 30)
        finally:
            if os.path.exists(path):
                os.unlink(path)

    def test_03_triangle_truncation_is_reported(self):
        from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox

        shape = BRepPrimAPI_MakeBox(10.0, 10.0, 10.0).Shape()
        fd, path = tempfile.mkstemp(suffix=".step")
        os.close(fd)
        try:
            _write_step(shape, path, "MM")
            res = worker.analyze_geometry(
                {"filePath": path, "format": "STEP", "deepInspect": False, "maxTriangles": 5}
            )
            self.assertTrue(res["ok"], res.get("error"))
            self.assertLessEqual(res["triangleCount"], 5)
            self.assertEqual(res["limits"]["maxTriangles"], 5)
            self.assertTrue(res["truncation"]["trianglesTruncated"])
        finally:
            if os.path.exists(path):
                os.unlink(path)

    def test_04_body_size_cap_helper(self):
        self.assertFalse(worker_index._body_too_large(0))
        self.assertFalse(worker_index._body_too_large(worker_index.MAX_BODY_BYTES))
        self.assertTrue(worker_index._body_too_large(worker_index.MAX_BODY_BYTES + 1))
        self.assertFalse(worker_index._body_too_large(None))
        self.assertFalse(worker_index._body_too_large("not-a-number"))

    def test_05_shared_secret_helper(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertTrue(worker_index._is_authorized({}))
            self.assertTrue(worker_index._is_authorized(None))
        with mock.patch.dict(os.environ, {"CAD_WORKER_SECRET": ""}):
            self.assertTrue(worker_index._is_authorized({}))
        with mock.patch.dict(os.environ, {"CAD_WORKER_SECRET": "s3cret-value"}):
            self.assertTrue(
                worker_index._is_authorized({"x-cad-worker-secret": "s3cret-value"})
            )
            self.assertFalse(
                worker_index._is_authorized({"x-cad-worker-secret": "wrong"})
            )
            self.assertFalse(worker_index._is_authorized({}))
            self.assertFalse(worker_index._is_authorized(None))

    def test_06_ocp_status_helper(self):
        available, version = worker_index._ocp_status()
        self.assertTrue(available)
        self.assertIsInstance(version, str)
        self.assertTrue(version)


if __name__ == "__main__":
    unittest.main(verbosity=2)
