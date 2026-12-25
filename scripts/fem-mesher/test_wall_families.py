"""OCCT fixtures and exact positive/negative controls for the wall proof."""

import base64
import tempfile
import unittest
from fractions import Fraction as Q
from pathlib import Path

import cadquery as cq

from wall_certificate import Patch, certify, load_step, wire_joins, in_cavity
from wall_frame import transform
from wall_family import boxes, prove
from wall_study import study


def export_fixture(path, *, rounded=False):
    body = cq.Workplane().box(16, 12, 8)
    for x in (-5, 1):
        outline = [(0, 0), (3, 0), (3, 0.125), (0.25, 0.125), (0.25, 3), (0, 3)]
        hole = (
            cq.Workplane()
            .polyline([(x + u + v / 4, v) for u, v in outline])
            .close()
            .extrude(3.75)
        )
        body = body.cut(hole)
    if rounded:
        export_fixture(path)
        body = cq.importers.importStep(str(path))
        rounded_void = (
            cq.Workplane()
            .workplane(offset=-3.75)
            .polyline([(-3, -5), (2, -5), (2, -4), (-2, -4), (-2, -1), (-3, -1)])
            .close()
            .extrude(0.5)
            .edges()
            .fillet(0.18)
        )
        body = body.cut(rounded_void)
    cq.exporters.export(body, str(path))


class Families(unittest.TestCase):
    def test_independent_chords(self):
        # z=(u-v)^2, y=v, x=u. At z=0 the contact is double.
        def trim(uv):
            return False

        trim.inside = lambda uv: True
        p = Patch(
            [
                [
                    (Q(i, 2), Q(j, 2), Q((i == 2) + (j == 2)) - Q(i * j, 2), Q(1))
                    for j in range(3)
                ]
                for i in range(3)
            ],
            1,
            trim=trim,
            uv=(0, 1, 0, 1),
        )
        a, b = boxes([[0, 0.4, 0, 0.1, 0.6, 0], [0.8, 0.4, 0, 1, 0.6, 0]])
        self.assertTrue(prove(p, a, b).get("proven"))
        for gap in [(-Q(1, 10**12),) * 2, (-Q(1, 10**12), Q(0))]:
            self.assertFalse(prove(p, a[:2] + [gap], b[:2] + [gap]).get("proven"))
        end = [(Q(1, 2),) * 2] * 2 + [(Q(0),) * 2]
        self.assertFalse(prove(p, a, end).get("proven"))
        # A chord spanning a continuous set, with disjoint endpoint boxes.
        flat = Patch(
            [[(Q(i), Q(j), Q(0), Q(1)) for j in range(2)] for i in range(2)],
            1,
            trim=trim,
            uv=(0, 1, 0, 1),
        )
        self.assertTrue(prove(flat, a, b).get("proven"))
        trim.inside = lambda uv: False
        self.assertFalse(prove(flat, a, b).get("proven"))

    def test_multiple_roots_and_clearance(self):
        def trim(uv):
            return False

        trim.inside = lambda uv: True
        # z=3(4u-1)^2(4u-3)^2, repeated contacts at 1/4 and 3/4.
        import sympy as sp
        from math import comb

        u = sp.Symbol("u")
        f = sp.Poly(3 * (4 * u - 1) ** 2 * (4 * u - 3) ** 2, u)
        z = [
            sum(Q(int(f.nth(k)) * comb(i, k), comb(4, k)) for k in range(i + 1))
            for i in range(5)
        ]
        p = Patch(
            [[(Q(i, 4), Q(j), h, Q(1)) for j in (0, 1)] for i, h in enumerate(z)],
            1,
            trim=trim,
            uv=(0, 1, 0, 1),
        )

        def endpoint(x, h=Q(0), vary=False):
            return [(x, x), (Q(1, 4), Q(3, 4) if vary else Q(1, 4)), (h, h)]

        proof = prove(p, endpoint(0, vary=True), endpoint(1, vary=True))
        self.assertEqual([r["multiplicity"] for r in proof["roots"]], [2, 2])
        self.assertEqual(
            prove(p, endpoint(0), endpoint(Q(1, 4)))["reason"], "endpoint contact only"
        )
        gap = -Q(1, 10**12)
        self.assertEqual(
            prove(p, endpoint(0, gap), endpoint(1, gap))["reason"], "no graph contact"
        )

    def test_reference_face_bijection(self):
        from wall_source import identical_faces, translated_topology

        base = Path(__file__).resolve().parents[2] / "tests/e2e/fixtures/trimmed-wall"
        one = cq.importers.importStep(str(base / "saddle0.step")).solids().val()
        two = cq.importers.importStep(str(base / "saddle1.step")).solids().val()
        # Reorder the faces, keeping their native wire and edge uses.
        shuffled = cq.Compound.makeCompound(one.Faces()[::-1])
        matched = identical_faces(one, shuffled)
        self.assertTrue(any(r["sourceFace"] != r["stepFace"] for r in matched))
        self.assertTrue(all(w["candidates"] == 1 for r in matched for w in r["wires"]))
        with self.assertRaises(ValueError):
            identical_faces(one, two)
        plate = (
            cq.Workplane()
            .box(16, 12, 2)
            .faces(">Z")
            .workplane()
            .pushPoints([(-4, 0), (3, 0)])
            .rect(1, 2)
            .cutThruAll()
            .solids()
            .val()
        )
        rows, upper = translated_topology(plate, plate.translate((0, 0, 0.125)))
        self.assertAlmostEqual(upper, 0.125)
        self.assertTrue(any(len(row["wires"]) == 3 for row in rows))
        with self.assertRaises(ValueError):
            translated_topology(plate, cq.Workplane().box(16, 12, 2).val())

    def test_unique_guard(self):
        from wall_certificate import TRIM_JOIN_UV

        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        h = TRIM_JOIN_UV
        ends = [
            ((i * h / 10, Q(0)), v, d) for i, d in [(0, 1), (8, 1), (9, -1), (-8, -1)]
        ]
        audit = {}
        joins = wire_joins(ends, audit)
        self.assertEqual(audit["candidates"], 1)
        self.assertTrue(all(j.support == set(j) for j in joins))

    def test_matching_count(self):
        vertex = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        ends = [((Q(i, 10**12), Q(0)), vertex, d) for i, d in enumerate((1, -1, 1, -1))]
        first, second = {}, {}
        self.assertEqual(wire_joins(ends, first), wire_joins(ends[::-1], second))
        self.assertEqual(first, second)
        self.assertEqual(first["candidates"], 2)

    def test_forced_pairs_inside_previous_component_guard(self):
        from wall_certificate import TRIM_JOIN_UV as h, guarded_trim

        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        a, b, c, d = [(i * h / 10, i * h / 10) for i in (-8, 0, 8, 16)]
        ends = list(zip((a, b, c, d), [v] * 4, (-1, 1, -1, 1)))
        path = [d, (0, 40 * h), (-40 * h, 0), a]
        curves = [[b, c], *map(list, zip(path, path[1:]))]
        for order in (ends, ends[::-1]):
            joins = wire_joins(order)
            test = guarded_trim(curves, (None, None), joins)
            self.assertTrue(test.inside((-15 * h / 10,) * 2 + (22 * h / 10,) * 2))
            self.assertTrue(test((22 * h / 10,) * 2 + (-15 * h / 10,) * 2))
            self.assertFalse(test.inside((0, 0, 0, 0)))
            self.assertFalse(test((0, 0, 0, 0)))

    def test_mixed_voids(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "curved293.step"
            export_fixture(path, rounded=True)
            patches = load_step(path)
            solid = cq.Shape.cast(patches.solid)
            self.assertEqual(len(solid.Shells()), 4)
            self.assertEqual(len(patches.affine_cells), 2)
            self.assertFalse(solid.isInside((-2.5, -4.5, -3.5)))
            self.assertTrue(solid.isInside((0, -3, -3.5)))
            self.assertEqual(
                [solid.isInside((x, 1 / 16, 1)) for x in (-6, -4, 0, 2, 5)],
                [True, False, True, False, True],
            )

    def test_two_slanted_reentrant_voids(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "affine293.step"
            export_fixture(path)
            patches = load_step(path)
            self.assertEqual(len(patches.affine_cells), 2)
            solid = cq.Shape.cast(patches.solid)
            # Both spans are at z=1. The first crosses the narrow branch,
            # the second stays inside the material in the reentrant corner.
            for y, void in [(Q(1, 16), True), (Q(1), False)]:
                start, end = (Q(2), y, Q(1)), (Q(3), y, Q(1))

                def box(dual, p):
                    return [(x, x) for x in transform(dual, p)]

                self.assertEqual(
                    any(
                        in_cavity(box(d, start), box(d, end), c)
                        for d, c in patches.affine_cells
                    ),
                    void,
                )
                self.assertEqual(solid.isInside((2.5, float(y), 1)), not void)
            args = dict(
                conversionMm=0,
                numericalMm=0,
                manufacturingMm=0,
                oblique=False,
                sourceStep=base64.b64encode(path.read_bytes()).decode(),
            )
            for value in (0.24999, 0.25, 0.25001):
                r = study(path, dict(args, minimumMm=value))
                self.assertEqual(r["measuredUpperMm"], 0.25)
                if value <= 0.25:
                    self.assertEqual(r["conditionalLowerMm"], value)
                    self.assertTrue(r["proof"]["complete"])
                    self.assertEqual(r["unresolved"], [])
                else:
                    self.assertEqual(r["status"], "thin-sample")
                    self.assertIsNone(r["conditionalLowerMm"])
            limited = certify(patches, 0.25, budget=0, material=True)
            self.assertFalse(limited["complete"])
            self.assertEqual(len(limited["stoppedAt"]), 2)


if __name__ == "__main__":
    unittest.main()
