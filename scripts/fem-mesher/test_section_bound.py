import unittest
import cadquery as cq
from section_bound import section_bound


class SectionBound(unittest.TestCase):
    def test_round_trip_and_changed_bore(self):
        def part(height, radius=1):
            return (
                cq.Workplane("XY")
                .box(10, 8, height, centered=False)
                .faces(">Z")
                .workplane()
                .moveTo(5, 4)
                .hole(2 * radius)
                .val()
            )

        a, b = part(3), part(3.5)
        for src, dst in ((a, b), (b, a)):
            bound = section_bound(src, dst)
            self.assertEqual(bound["upperExactMm"], "1/2")
            self.assertEqual(len(bound["pairs"]), len(src.Faces()))
        self.assertIsNone(section_bound(a, part(3.5, 1.5)))

    def test_unsupported_blend(self):
        a = cq.Workplane("XY").box(10, 8, 3).val()
        b = cq.Workplane("XY").box(10, 8, 4).edges().fillet(1).val()
        self.assertIsNone(section_bound(a, b))
