import base64
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import cad_geometry_worker as worker


class TestOcpParametricShaftGenerator(unittest.TestCase):
    def test_01_valid_solid_cylindrical_shaft(self):
        d, length = 50.0, 200.0
        res = worker.generate_shaft({
            "action": "generate_shaft",
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": [{"diameterMm": d, "lengthMm": length}],
        })
        self.assertTrue(res["available"])
        self.assertTrue(res["ok"], res.get("error"))
        self.assertEqual(res["validationStatus"], "VALIDATED")
        self.assertTrue(res["isValidBrep"])
        self.assertEqual(res["solidCount"], 1)
        expected_vol = math.pi * ((d / 2.0) ** 2) * length
        self.assertAlmostEqual(res["volumeMm3"], expected_vol, delta=0.05)
        self.assertEqual(res["boundingBox"]["dimensions"], [200.0, 50.0, 50.0])
        self.assertTrue(res["stepExport"]["reimportVerified"])
        self.assertGreater(res["stepExport"]["byteLength"], 100)
        self.assertGreater(res["tessellation"]["triangleCount"], 10)
        self.assertEqual(len(res["tessellation"]["positions"]), res["tessellation"]["triangleCount"] * 9)
        self.assertEqual(res["stlExport"]["format"], "STL")
        self.assertEqual(res["stlExport"]["unit"], "MM")
        self.assertEqual(res["stlExport"]["encoding"], "binary")
        self.assertTrue(res["stlExport"]["roundTripVerified"])
        self.assertGreater(res["stlExport"]["triangleCount"], 10)
        stl_bytes = base64.b64decode(res["stlBase64"])
        self.assertEqual(len(stl_bytes), res["stlExport"]["byteLength"])
        self.assertEqual(len(stl_bytes), 84 + 50 * res["stlExport"]["triangleCount"])
        stl_metrics = worker.binary_stl_metrics(stl_bytes)
        self.assertIsNotNone(stl_metrics)
        self.assertAlmostEqual(stl_metrics["volumeMm3"], expected_vol, delta=expected_vol * 0.02)
        self.assertAlmostEqual(stl_metrics["dimensions"][0], 200.0, delta=0.15)
        self.assertAlmostEqual(stl_metrics["dimensions"][1], 50.0, delta=0.15)
        self.assertAlmostEqual(stl_metrics["dimensions"][2], 50.0, delta=0.15)
        self.assertIsNone(worker.binary_stl_metrics(b"not an stl"))

    def test_02_explicit_stepped_multi_section_shaft(self):
        sections = [
            {"diameterMm": 40.0, "lengthMm": 50.0},
            {"diameterMm": 55.0, "lengthMm": 180.0},
            {"diameterMm": 40.0, "lengthMm": 50.0},
        ]
        res = worker.generate_shaft({
            "action": "generate_shaft",
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": sections,
        })
        self.assertTrue(res["ok"], res.get("error"))
        self.assertEqual(res["solidCount"], 1)
        self.assertTrue(res["isValidBrep"])
        expected_vol = sum(math.pi * ((s["diameterMm"] / 2.0) ** 2) * s["lengthMm"] for s in sections)
        self.assertAlmostEqual(res["volumeMm3"], expected_vol, delta=0.1)
        self.assertEqual(res["boundingBox"]["dimensions"], [280.0, 55.0, 55.0])
        self.assertTrue(res["stepExport"]["reimportVerified"])
        self.assertEqual(res["stepExport"]["reimportedSolidCount"], 1)
        self.assertTrue(res["stepExport"]["reimportedValidBrep"])
        self.assertTrue(res["stlExport"]["roundTripVerified"])
        self.assertAlmostEqual(res["stlExport"]["roundTripVolumeMm3"], expected_vol, delta=expected_vol * 0.02)

        # Re-import exported STEP bytes independently via analyze_geometry
        step_bytes = base64.b64decode(res["stepBase64"])
        fd, tmp_step = tempfile.mkstemp(suffix=".step")
        os.close(fd)
        try:
            with open(tmp_step, "wb") as f:
                f.write(step_bytes)
            re_analysis = worker.analyze_geometry({"filePath": tmp_step, "format": "STEP", "deepInspect": False})
            self.assertTrue(re_analysis["ok"])
            self.assertTrue(re_analysis["isValidBrep"])
            self.assertEqual(re_analysis["solidCount"], 1)
            self.assertAlmostEqual(re_analysis["volume"], expected_vol, delta=1.0)
        finally:
            if os.path.exists(tmp_step):
                os.unlink(tmp_step)

    def test_03_rejects_non_positive_diameter_and_length(self):
        for bad in [{"diameterMm": 0, "lengthMm": 100}, {"diameterMm": -10, "lengthMm": 100}, {"diameterMm": 30, "lengthMm": 0}, {"diameterMm": 30, "lengthMm": -5}]:
            res = worker.generate_shaft({"geometryType": "solid_shaft", "unit": "mm", "sections": [bad]})
            self.assertFalse(res["ok"])

    def test_04_rejects_nan_and_infinity(self):
        for bad_val in [float("nan"), float("inf"), float("-inf")]:
            res = worker.generate_shaft({
                "geometryType": "solid_shaft",
                "unit": "mm",
                "sections": [{"diameterMm": bad_val, "lengthMm": 100.0}],
            })
            self.assertFalse(res["ok"])

    def test_05_rejects_invalid_section_spec_and_empty_sections(self):
        self.assertFalse(worker.generate_shaft({"geometryType": "solid_shaft", "unit": "mm", "sections": []})["ok"])
        self.assertFalse(worker.generate_shaft({"geometryType": "solid_shaft", "unit": "inch", "sections": [{"diameterMm": 40, "lengthMm": 100}]})["ok"])
        self.assertFalse(worker.generate_shaft({"geometryType": "gear", "unit": "mm", "sections": [{"diameterMm": 40, "lengthMm": 100}]})["ok"])

    def test_06_subprocess_malformed_json_handling(self):
        worker_path = os.path.join(os.path.dirname(__file__), "cad_geometry_worker.py")
        proc = subprocess.run(
            [sys.executable, "-I", worker_path],
            input="{not-valid-json",
            text=True,
            capture_output=True,
            timeout=15,
        )
        self.assertNotEqual(proc.returncode, 0)

    def test_07_shoulder_fillet_and_chamfer_and_bearing_seat(self):
        res = worker.generate_shaft({
            "action": "generate_shaft",
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": [
                {"sectionId": "sec-1", "diameterMm": 40.0, "lengthMm": 40.0},
                {"sectionId": "sec-2", "diameterMm": 52.0, "lengthMm": 160.0},
                {"sectionId": "sec-3", "diameterMm": 40.0, "lengthMm": 40.0},
            ],
            "features": [
                {"featureId": "bs-1", "type": "bearing_seat", "sectionId": "sec-1"},
                {"featureId": "sh-1", "type": "shoulder_transition", "axialPositionMm": 40.0, "smallDiameterMm": 40.0, "transitionKind": "fillet", "filletRadiusMm": 2.0},
                {"featureId": "sh-2", "type": "shoulder_transition", "axialPositionMm": 200.0, "smallDiameterMm": 40.0, "transitionKind": "chamfer", "chamferSizeMm": 1.5},
            ],
        })
        self.assertTrue(res["ok"], res.get("error"))
        self.assertTrue(res["isValidBrep"])
        self.assertEqual(res["solidCount"], 1)
        self.assertEqual(len(res["featureResults"]), 3)
        self.assertTrue(res["stepExport"]["reimportVerified"])
        self.assertGreater(res["tessellation"]["triangleCount"], 100)

    def test_08_square_and_rounded_din_6885_keyways_and_multi_keyway(self):
        res = worker.generate_shaft({
            "action": "generate_shaft",
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": [
                {"sectionId": "sec-1", "diameterMm": 40.0, "lengthMm": 40.0},
                {"sectionId": "sec-2", "diameterMm": 50.0, "lengthMm": 200.0},
                {"sectionId": "sec-3", "diameterMm": 40.0, "lengthMm": 40.0},
            ],
            "features": [
                {"featureId": "kw-sq", "type": "keyway", "sectionId": "sec-2", "widthMm": 14.0, "depthMm": 5.5, "lengthMm": 50.0, "axialStartMm": 60.0, "angleDeg": 0.0, "endStyle": "square"},
                {"featureId": "kw-rnd", "type": "keyway", "sectionId": "sec-2", "widthMm": 14.0, "depthMm": 5.5, "lengthMm": 60.0, "axialStartMm": 140.0, "angleDeg": 180.0, "endStyle": "rounded"},
            ],
        })
        self.assertTrue(res["ok"], res.get("error"))
        self.assertTrue(res["isValidBrep"])
        self.assertEqual(res["solidCount"], 1)
        self.assertLess(res["volumeMm3"], res["analyticalVolumeMm3"])
        self.assertEqual(len(res["featureResults"]), 2)
        self.assertTrue(res["stepExport"]["reimportVerified"])

    def test_09_rejects_invalid_keyway_and_fillet_features(self):
        # Keyway extending beyond section bounds
        res_oob = worker.generate_shaft({
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": [{"sectionId": "sec-1", "diameterMm": 50.0, "lengthMm": 100.0}],
            "features": [{"featureId": "kw-oob", "type": "keyway", "sectionId": "sec-1", "widthMm": 14.0, "depthMm": 5.5, "lengthMm": 50.0, "axialStartMm": 80.0, "angleDeg": 0.0, "endStyle": "square"}],
        })
        self.assertFalse(res_oob["ok"])

        # Keyway depth exceeding radius
        res_deep = worker.generate_shaft({
            "geometryType": "solid_shaft",
            "unit": "mm",
            "sections": [{"sectionId": "sec-1", "diameterMm": 40.0, "lengthMm": 100.0}],
            "features": [{"featureId": "kw-deep", "type": "keyway", "sectionId": "sec-1", "widthMm": 12.0, "depthMm": 22.0, "lengthMm": 40.0, "axialStartMm": 20.0, "angleDeg": 0.0, "endStyle": "square"}],
        })
        self.assertFalse(res_deep["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
