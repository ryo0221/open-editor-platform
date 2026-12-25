import tempfile
import unittest
from pathlib import Path

import cadquery as cq

from corner_bound import audit
from wall_certificate import uv_exclusion
from fractions import Fraction as Q


class Curved(unittest.TestCase):
    def test_seam(self):
        cyl = cq.Workplane().circle(3).extrude(6).faces("%CYLINDER").val()
        outside = uv_exclusion(cyl)
        self.assertIsNotNone(outside)
        self.assertFalse(outside(tuple(map(Q, [0, 1, -2, -1]))))
        self.assertTrue(outside(tuple(map(Q, [0, 1, 9, 10]))))

    def test_sphere(self):
        c = (
            cq.Workplane()
            .sphere(6)
            .rotate((0, 0, 0), (1, 1, 0), 40)
            .intersect(cq.Workplane().box(8, 8, 8, centered=(False, False, False)))
        )
        self.check_corners(c, 3, 0.01)

    def test_cavity(self):
        c = (
            cq.Workplane()
            .circle(6)
            .extrude(6)
            .intersect(cq.Workplane().box(8, 8, 8, centered=(False, False, False)))
        )
        self.check_corners(c, 4)

    def check_corners(self, c, count, tolerance=1e-8):
        box = cq.Workplane().box(20, 20, 20)
        source = box.cut(c).val()
        result = box.cut(c.edges().fillet(0.6)).val()
        with tempfile.TemporaryDirectory() as folder:
            path = str(Path(folder) / "wedge.step")
            cq.exporters.export(result, path)
            saved = cq.importers.importStep(path).val()
        corners = audit(source, saved, 0.6)["corners"]
        self.assertEqual(sum(c["curvedSupport"] for c in corners), count)
        for c in corners:
            self.assertLess(c["surfaceUpperMm"], tolerance)
        for c in audit(source, saved, 0.62)["corners"]:
            self.assertTrue(c["surfaceUpperMm"] is None or c["surfaceUpperMm"] > 0.01)
