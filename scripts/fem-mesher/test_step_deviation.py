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
        tenth=[panel(-4, 4, -4, 4, 0.1)],
        eighth=[panel(-4, 4, -4, 4, 0.125)],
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

    def check(self, name, f, b, tol, status, budget=500, *, align=True):
        result = assess(
            self.folder / "flat",
            self.folder / name,
            accuracy_mm="0.001",
            tolerance_mm=tol,
            budget=budget,
            align=align,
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

    def test_exact_decimal_threshold(self):
        from fractions import Fraction as Q
        from surface_deviation import Rectangle, compare

        def plane(z):
            return [Rectangle(1, ((0, 1), (0, 1), (z, z)))]

        for offset, expected in ((-1, "within"), (0, "within"), (1, "exceeds")):
            z = Q(1, 10) + Q(offset, 10**19)
            r = compare(
                plane(0), plane(z), accuracy_mm="0.001", tolerance_mm="0.1", budget=100
            )
            self.assertEqual(r["status"], expected)
            self.assertEqual(r["forward"]["intervalExactMm"], [str(z)] * 2)
            self.assertEqual(r["forward"]["upperMm"], 0.1)

    def test_split_merge(self):
        self.check("split", 0, 0, 0, "within")
        self.assertTrue(self.check("flat", 0, 0, 0, "within")["identicalPairs"])

    def test_hole(self):
        self.check("hole", 1, 0, 1, "within")

    def test_local_boss(self):
        self.check("boss", 0.125, 0.75, 0.5, "exceeds")

    def test_budget(self):
        r = self.check("skew", 0, 0, 10, "held", 1, align=False)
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

    def test_unsettled_tolerance(self):
        r = assess(
            self.folder / "flat",
            self.folder / "skew",
            accuracy_mm="0.31",
            align=False,
            tolerance_mm="0.01",
            budget=100,
        )
        self.assertEqual(r["status"], "held")
        self.assertFalse(r["forward"]["unresolved"])
        self.assertEqual(r["reason"], "tolerance inside interval")

    def test_swapped_and_repeat_cut(self):
        for name in ("hole", "boss"):
            a, b = self.folder / "flat", self.folder / name
            args = dict(accuracy_mm="0.001", tolerance_mm=0, budget=500)
            x = assess(a, b, **args)
            y = assess(b, a, **args)
            self.assertEqual(
                x["forward"],
                {
                    **y["reverse"],
                    "direction": "forward",
                    "source": "before",
                    "target": "after",
                },
            )
            self.assertEqual(
                x["reverse"],
                {
                    **y["forward"],
                    "direction": "reverse",
                    "source": "after",
                    "target": "before",
                },
            )
            self.assertEqual(assess(b, b, **args)["status"], "within")

    def test_monotonic(self):
        last = 10
        for budget in (0, 1, 10, 50):
            r = assess(
                self.folder / "flat",
                self.folder / "skew",
                accuracy_mm="0.0001",
                align=False,
                tolerance_mm=10,
                budget=budget,
            )
            d = r["forward"]
            self.assertEqual(d["lowerMm"], 0)
            self.assertLessEqual(d["upperMm"], last)
            last = d["upperMm"]
            self.assertEqual(r["status"], "held")
            self.assertEqual(
                d["coveredCells"], len(d["resolved"]) + len(d["unresolved"])
            )
            self.assertEqual(d["coveredCells"], budget + 1)

    def test_target_aligned_split(self):
        self.check("skew", 0, 0, 10, "held", 0)
        r = self.check("skew", 0, 0, 0, "within", 1)
        self.assertEqual(r["forward"]["splits"], 1)


class SplitPerimeterTests(unittest.TestCase):
    def test_solid_pairs(self):
        from test_pair_study import fixtures as solid_pairs

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            solid_pairs(root)
            for name, protected, kind, distance in (
                ("prism", [1, 6], "split", "0"),
                ("shoulder", [1, 10], "same", "1"),
            ):
                with self.subTest(name=name):
                    report = assess(
                        root / (name + ".step"),
                        root / (name + "After.step"),
                        protected=protected,
                        accuracy_mm="0.01",
                        tolerance_mm=distance,
                        budget=500,
                    )
                    self.assertEqual(report["status"], "within")
                    self.assertEqual(
                        [m["kind"] for m in report["regions"]["matches"]], [kind, kind]
                    )
                    for key in ("forward", "reverse"):
                        self.assertEqual(report[key]["intervalExactMm"], [distance] * 2)
                        self.assertFalse(report[key]["unresolved"])

    def test_notch_cannot_be_filled_by_bounding_box(self):
        from step_deviation import rectangle

        wire = cq.Wire.makePolygon(
            [
                (x, y, 0)
                for x, y in [
                    (0, 0),
                    (5, 0),
                    (5, 5),
                    (3, 5),
                    (3, 4),
                    (2, 4),
                    (2, 5),
                    (0, 5),
                ]
            ],
            close=True,
        )
        with self.assertRaisesRegex(ValueError, "non rectangular perimeter"):
            rectangle(cq.Face.makeFromWires(wire), 1)
