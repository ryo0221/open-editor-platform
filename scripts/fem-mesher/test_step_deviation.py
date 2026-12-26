import json
import tempfile
import unittest
from pathlib import Path

import cadquery as cq
from step_deviation import assess


def panel(x0, x1, y0, y1, z=0):
    w = cq.Wire.makePolygon(
        [(x0, y0, z), (x1, y0, z), (x1, y1, z), (x0, y1, z)], close=True
    )
    return cq.Face.makeFromWires(w)


def fixtures(folder):
    flat = panel(-4, 4, -4, 4)
    hole = cq.Face.makeFromWires(
        flat.outerWire(), [cq.Wire.makeCircle(1, (0, 0, 0), (0, 0, 1))]
    )
    # Narrow boss between the integer samples x=1,2 and y=0,1.
    x, y, a, h = 1.375, 0.375, 0.125, 0.75
    block = cq.Solid.makeBox(2 * a, 2 * a, h, (x - a, y - a, 0))
    boss = [f for f in block.Faces() if f.Center().z > 0]
    boss.extend(
        [
            panel(-4, x - a, -4, 4),
            panel(x + a, 4, -4, 4),
            panel(x - a, x + a, -4, y - a),
            panel(x - a, x + a, y + a, 4),
        ]
    )
    for name, faces in dict(
        flat=[flat],
        split=[panel(-4, 0, -4, 4), panel(0, 4, -4, 4)],
        hole=[hole],
        boss=boss,
        skew=[panel(-4, -0.3, -4, 4), panel(-0.3, 4, -4, 4)],
        cylinder=[cq.Solid.makeCylinder(1, 2)],
    ).items():
        cq.Compound.makeCompound(faces).exportStep(str(folder / name))


class Deviation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.folder = Path(tmp.name)
        fixtures(cls.folder)

    def check(self, name, f, b, tol, status, budget=500):
        result = assess(
            self.folder / "flat",
            self.folder / name,
            accuracy_mm="0.001",
            tolerance_mm=tol,
            budget=budget,
        )
        self.assertEqual(result["status"], status, str(result)[:450])
        for side, value in (("forward", f), ("reverse", b)):
            d = result[side]
            self.assertLessEqual(d["lowerMm"], value)
            self.assertGreaterEqual(d["upperMm"], value)
            if status != "held":
                self.assertFalse(d["unresolved"])
                self.assertLessEqual(d["upperMm"] - d["lowerMm"], 0.001)
        json.dumps(result, allow_nan=False)
        return result

    def test_split_merge(self):
        self.check("split", 0, 0, 0, "within")
        self.assertTrue(self.check("flat", 0, 0, 0, "within")["identicalPairs"])

    def test_hole(self):
        self.check("hole", 1, 0, 1, "within")

    def test_local_boss(self):
        self.check("boss", 0.125, 0.75, 0.5, "exceeds")

    def test_budget(self):
        r = self.check("skew", 0, 0, 10, "held", 1)
        self.assertEqual(r["forward"]["reason"], "split budget")
        self.assertTrue(r["forward"]["unresolved"])

    def test_unsupported(self):
        r = assess(
            self.folder / "flat",
            self.folder / "cylinder",
            accuracy_mm=1,
            tolerance_mm=100,
            budget=5,
        )
        self.assertEqual((r["status"], r["side"]), ("held", "after"))
