from collections import defaultdict
import unittest
import cadquery as cq
from junction_setback import inspect


class Junction(unittest.TestCase):
    def test_tangent_contact_and_overrun(self):
        outer = cq.Workplane().box(30, 30, 30)
        tool = cq.Workplane().box(10, 8, 6)
        solid = outer.cut(tool).val()
        inner = min(solid.Shells(), key=lambda s: s.Area())
        adjacent = defaultdict(list)
        for face in inner.Faces():
            for edge in face.Edges():
                adjacent[edge].append(face)
        good = inspect(list(adjacent), adjacent, 1)
        self.assertEqual(len(good), 8)
        for row in good:
            self.assertEqual(row["status"], "within-estimate")
        bad = inspect(list(adjacent), adjacent, 12)
        for row in bad:
            self.assertEqual(row["status"], "outside-trim")
            # Each contact stays on its supporting plane. The other two
            # coordinates miss the rectangle by (2,4), (2,6) or (4,6).
            contacts = sorted(row["contacts"], key=lambda p: p["shortageMm"])
            for c, squared in zip(contacts, (20, 40, 52), strict=True):
                self.assertLess(abs(c["shortageMm"] - squared**0.5), c["uncertaintyMm"])
                self.assertLess(c["uncertaintyMm"], 1e-6)
