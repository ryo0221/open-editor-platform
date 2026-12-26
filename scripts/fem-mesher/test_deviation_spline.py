"""Exact reference distances on positive-weight STEP faces."""

from fractions import Fraction as Q
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from deviation_fixtures import curved_fixtures
from deviation_spline import Spline, evaluate
from step_deviation import assess, read


class Splines(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.d = Path(tmp.name)
        curved_fixtures(cls.d)

    def run_pair(self, a, b, budget, eps="0.01", tol="0.5"):
        return assess(
            self.d / a, self.d / b, accuracy_mm=eps, tolerance_mm=tol, budget=budget
        )

    def verify(self, d, ref, budget):
        lo, hi = map(Q, d["intervalExactMm"])
        self.assertLessEqual(Q(d["lowerMm"]), lo)
        self.assertLessEqual(lo, ref)
        self.assertLessEqual(ref, hi)
        self.assertLessEqual(hi, Q(d["upperMm"]))
        self.assertLessEqual(d["splits"], budget)
        self.assertEqual(d["sourceSplits"] + d["targetSplits"], d["splits"])
        self.assertEqual(d["coveredCells"], len(d["resolved"]) + len(d["unresolved"]))
        self.assertTrue(d["targetCover"])
        return lo, hi

    def test_bow(self):
        # t=2u-1. x=2t/(3-t²), z=3(1-t²)/(4(3-t²)).
        # For x=0 on the flat face, x²+z² >= 1/16 at every target.
        last = (Q(0), Q(1))
        for budget in (0, 5, 12, 100):
            r = self.run_pair("cut", "bow", budget, "0.001")
            for k in ("forward", "reverse"):
                lo, hi = self.verify(r[k], Q(1, 4), budget)
                if k == "forward":
                    self.assertGreaterEqual(lo, last[0])
                    self.assertLessEqual(hi, last[1])
                    last = lo, hi
            if budget <= 5:
                self.assertEqual(r["status"], "held")
                self.assertTrue(r["forward"]["unresolved"])
        self.assertEqual(r["status"], "within")
        self.assertLessEqual(last[1] - last[0], Q(1, 1000))
        self.assertGreater(r["forward"]["targetSplits"], 0)
        swapped = self.run_pair("bow", "cut", 100, "0.001", "0.24")
        self.assertEqual(swapped["status"], "exceeds")
        self.assertEqual(
            r["forward"],
            {
                **swapped["reverse"],
                "direction": "forward",
                "source": "before",
                "target": "after",
            },
        )
        self.assertEqual(
            r["reverse"],
            {
                **swapped["forward"],
                "direction": "reverse",
                "source": "after",
                "target": "before",
            },
        )

    def test_changed_trim(self):
        r = self.run_pair("spline", "cut", 300)
        self.assertEqual(r["status"], "within")
        a, b = self.verify(r["forward"], Q(1, 3), 300)
        self.assertLessEqual(b - a, Q(1, 100))
        self.assertEqual(self.verify(r["reverse"], 0, 300), (0, 0))
        self.assertTrue(
            any("boundaryBoxDiameterMm" in p for p in r["forward"]["targetCover"])
        )
        self.assertEqual(r["splineDomains"][1][0]["uvJoinError"], "0")

    def test_witness(self):
        r = self.run_pair("cut", "bow", 100)
        for key, name in (("forward", "cut"), ("reverse", "bow")):
            w = r[key]["lowerWitness"]
            patch = read(self.d / name)[1][0].roots[0]
            u, v = map(Q, w["uvExact"])
            self.assertEqual(
                list(evaluate(patch, u, v)), list(map(Q, w["pointExactMm"]))
            )
            self.assertTrue(0 <= u <= 1 and 0 <= v <= Q(2, 3))

    def test_invalid_step_weights(self):
        data = (self.d / "bow").read_bytes()
        head, tail = data.split(b"RATIONAL_B_SPLINE_SURFACE", 1)
        for w in (b"0.", b"-1."):
            (self.d / "invalid").write_bytes(
                head
                + b"RATIONAL_B_SPLINE_SURFACE"
                + tail.replace(b"(2.,2.)", b"(" + w + b",2.)", 1)
            )
            r = self.run_pair("cut", "invalid", 1)
            self.assertEqual(r["status"], "held")
            self.assertIn("weight", r["reason"])

    def test_invalid_trim_and_net(self):
        s = read(self.d / "cut")[1][0]
        p = s.roots[0]
        with self.assertRaisesRegex(ValueError, "closure"):
            Spline(1, [(p.net, p.uv)], s.arcs[:-1])
        p.net[0][0] = (0, 0, 0, 0)
        with self.assertRaisesRegex(ValueError, "weight"):
            Spline(1, [(p.net, p.uv)], s.arcs)

    def test_two_knot_spans(self):
        from OCP.BRep import BRep_Tool
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
        import cadquery as cq

        net = BRep_Tool.Surface_s(read(self.d / "bow")[0].Faces()[0].wrapped)
        net.InsertUKnot(0.5, 1, 0.0)
        cq.Face(BRepBuilderAPI_MakeFace(net, 1e-8).Face()).exportStep(
            str(self.d / "two")
        )
        r = self.run_pair("two", "two", 0)
        self.assertEqual(r["status"], "within", r.get("reason"))
        self.assertEqual(r["splineDomains"][0][0]["rootPatches"], 2)
        self.assertEqual(r["forward"]["upperMm"], 0)

    def test_mixed_unsupported(self):
        import cadquery as cq

        face = read(self.d / "bow")[0].Faces()[0]
        cq.Compound.makeCompound(
            [face, cq.Solid.makeCylinder(1, 1, (5, 0, 0))]
        ).exportStep(str(self.d / "bad"))
        r = self.run_pair("cut", "bad", 300, tol="1000")
        self.assertEqual((r["status"], r["side"]), ("held", "after"))
        self.assertIn("face", r["reason"])

    def test_trim_on_curved_support(self):
        r = self.run_pair("full-bow", "bow", 400, "0.01", "0.3")
        self.assertEqual(r["status"], "exceeds")
        lo, hi = self.verify(r["forward"], Q(1, 3), 400)
        self.assertLessEqual(hi - lo, Q(1, 100))
        self.assertEqual(self.verify(r["reverse"], 0, 400), (0, 0))
