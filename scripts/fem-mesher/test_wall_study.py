"""Control solids exported and reopened by OCCT."""

from pathlib import Path
import tempfile, unittest
import cadquery as cq
from wall_study import study


class Wall(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "wall.step"

    def measure(self, t, **kwargs):
        data = dict(
            minimumMm=t,
            conversionMm=0.0,
            numericalMm=0.0,
            manufacturingMm=0.0,
            oblique=False,
        )
        data.update(kwargs)
        return study(self.path, data, budget=20000)

    def test_trimmed_wall_limits(self):
        folder = Path(__file__).resolve().parents[2] / "tests/e2e/fixtures/trimmed-wall"
        for name, lower, upper in [("saddle0", 1.5999, 1.61), ("saddle1", 0.64, 0.7)]:
            with self.subTest(name=name):
                path = folder / (name + ".step")
                request = dict(
                    conversionMm=0, numericalMm=1e-7, manufacturingMm=0, oblique=False
                )
                ok = study(path, dict(request, minimumMm=lower))
                self.assertEqual(ok["conditionalLowerMm"], lower)
                self.assertFalse(ok["unresolved"])
                thin = study(path, dict(request, minimumMm=upper))
                self.assertEqual(thin["status"], "thin-sample")
                self.assertIsNone(thin["conditionalLowerMm"])
                self.assertLess(thin["measuredUpperMm"], upper)
                if name == "saddle0":
                    self.assertGreater(thin["samples"]["focusedCount"], 0)

    def test_source_and_budget(self):
        import base64

        box = cq.Workplane().box(8, 4, 4).val()
        box.exportStep(str(self.path))
        source = self.path.with_name("reference.step")
        box.translate((0.0005, 0, 0)).exportStep(str(source))
        payload = base64.b64encode(source.read_bytes()).decode()
        ok = self.measure(3.99, sourceStep=payload, conversionMm=0.001)
        self.assertEqual(ok["status"], "conditional")
        self.assertAlmostEqual(ok["conversionCheck"]["upperMm"], 0.0005)
        self.assertEqual(len(ok["conversionCheck"]["faces"]), 6)
        over = self.measure(3.99, sourceStep=payload, conversionMm=0.0001)
        self.assertEqual(over["status"], "unresolved")
        self.assertIsNone(over["conditionalLowerMm"])
        limited = study(
            self.path,
            dict(
                minimumMm=3.99,
                conversionMm=0,
                numericalMm=0,
                manufacturingMm=0,
                oblique=False,
            ),
            budget=0,
        )
        for invalid in (-1, 0, True, "1", 2.5, 50001):
            with self.assertRaises(ValueError):
                self.measure(3.99, maxPairs=invalid)
        self.assertEqual(limited["proof"]["pairs"], 0)
        self.assertEqual(len(limited["proof"]["stoppedAt"]), 2)
        self.assertIsNone(limited["conditionalLowerMm"])
        cq.Workplane().sphere(2).val().exportStep(str(source))
        bad = self.measure(
            3.99, sourceStep=base64.b64encode(source.read_bytes()).decode()
        )
        self.assertEqual(bad["status"], "unresolved")
        self.assertIsNone(bad["conditionalLowerMm"])

    def test_shell_and_allowances(self):
        for t in (0.2399, 0.24, 0.2401):
            box = cq.Workplane().box(10, 9, 8)
            cavity = cq.Workplane().box(10 - 2 * t, 9 - 2 * t, 8 - 2 * t)
            cq.exporters.export(box.cut(cavity), str(self.path))
            r = self.measure(0.24)
            self.assertAlmostEqual(r["measuredUpperMm"], t)
            self.assertEqual(r["status"], "conditional" if t >= 0.24 else "thin-sample")
            if t == 0.24:
                self.assertEqual(self.measure(0.2399)["conditionalLowerMm"], 0.2399)
                self.assertIsNone(self.measure(0.2401)["conditionalLowerMm"])
            self.assertNotEqual(self.measure(t)["status"], "thin-sample")
            a = self.measure(
                0.239, conversionMm=0.0001, numericalMm=0.0001, manufacturingMm=0.0004
            )
            self.assertGreaterEqual(a["requiredStepMm"], 0.2402)
            self.assertEqual(a["status"], "allowance-not-met")
            self.assertIsNone(a["conditionalLowerMm"])

    def test_local_groove(self):
        for t in (1.0, 0.95):
            slab = cq.Workplane().box(10, 8, 1 + t, centered=(True, True, False))
            groove = slab.faces(">Z").workplane().rect(3, 12).cutBlind(-1.0)
            for shape in (groove, groove.edges("|Y").fillet(0.15)):
                cq.exporters.export(shape, str(self.path))
                r = self.measure(t - 0.001)
                self.assertEqual(r["status"], "conditional")
                self.assertAlmostEqual(r["measuredUpperMm"], t)
                self.assertEqual(self.measure(t + 0.001)["status"], "thin-sample")

    def test_rounded_reentrant_cavity(self):
        hole = (
            cq.Workplane("XY")
            .polyline([(0, 0), (3, 0), (3, 1), (1, 1), (1, 3), (0, 3)])
            .close()
            .extrude(4.0)
            .edges()
            .fillet(0.25)
        )
        cq.exporters.export(cq.Workplane().box(12, 12, 12).cut(hole), str(self.path))
        proof = self.measure(1.1)
        self.assertEqual(proof["status"], "conditional")
        self.assertGreater(proof["proof"]["incidentNormalExclusions"], 0)
        self.assertEqual(proof["proof"]["occtClassifiedPairs"], 0)
        self.assertIsNone(self.measure(2.1)["conditionalLowerMm"])

    def test_high_order_cavity(self):
        cavity = (
            cq.Workplane("XY")
            .ellipse(0.5, 0.3)
            .extrude(4.0)
            .edges("not |Z")
            .fillet(0.08)
        )
        cq.exporters.export(cq.Workplane().box(12, 12, 12).cut(cavity), str(self.path))
        result = self.measure(0.45)
        self.assertEqual(result["status"], "conditional")
        self.assertEqual(result["proof"]["occtClassifiedPairs"], 0)
        self.assertGreater(result["proof"]["incidentNormalExclusions"], 0)
        self.assertEqual(self.measure(2.01)["status"], "thin-sample")

    def test_trimmed_dome_in_nonconvex_void(self):
        from OCP.Geom import Geom_BezierSurface
        from OCP.TColgp import TColgp_Array2OfPnt
        from OCP.gp import gp_Pnt
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace

        # z=4+0.4(1-x²/4)(1-y²/4), |x|,|y|<=2. The central material chord
        # to the roof has length 0.6. Both trims leave its endpoints intact.
        grid = TColgp_Array2OfPnt(1, 3, 1, 3)
        for i, x in enumerate((-2, 0, 2), 1):
            for j, y in enumerate((-2, 0, 2), 1):
                grid.SetValue(i, j, gp_Pnt(x, y, 5.6 if x == y == 0 else 4))
        top = cq.Face(BRepBuilderAPI_MakeFace(Geom_BezierSurface(grid), 1e-8).Face())
        sides = (
            cq.Workplane().box(4, 4, 4, centered=(True, True, False)).faces("not >Z")
        )
        hole = cq.Solid.makeSolid(cq.Shell.makeShell(sides.vals() + [top]))
        for tool in (
            cq.Workplane().box(4, 4, 10).translate((3, 3, 1)),
            cq.Workplane().center(2, 2).circle(1.3).extrude(6, both=True),
        ):
            body = cq.Workplane().box(12, 12, 10).cut(hole.cut(tool.val())).val()
            self.assertTrue(body.isValid())
            self.assertEqual(len(body.Shells()), 2)
            cq.exporters.export(body, str(self.path))
            from fractions import Fraction as Q
            from wall_certificate import Patch, boundary_crossing, load_step

            dome = [
                p
                for p in load_step(self.path)
                if isinstance(p, Patch) and len(p.net) == len(p.net[0]) == 3
            ]
            self.assertEqual(len(dome), 1)

            def point(x, y, z):
                return [(Q(t), Q(t)) for t in (x, y, z)]

            from wall_certificate import fixed_chord_contact

            # Use the imported rational height. Decimal 4.4 is not exact.
            apex = Q(4) + (dome[0].net[1][1][2] - 4) / 4
            start = point(-1, 0, apex)
            self.assertTrue(fixed_chord_contact(dome[0], start, point(1, 0, apex)))
            self.assertTrue(boundary_crossing(start, point(1, 0, apex), dome, [2]))
            self.assertFalse(boundary_crossing(start, point(0, 0, apex), dome, [128]))
            above = apex + Q(1, 10**12)
            self.assertFalse(
                boundary_crossing(point(-1, 0, above), point(1, 0, above), dome, [128])
            )
            # At y=-0.7, z=4.2 the chord crosses the dome twice.
            # The normal projection changes sign at x=0. The column
            # through (1.7,1.8) is outside both retained trim domains.
            self.assertTrue(
                boundary_crossing(
                    point(-1.9, -0.7, 4.2), point(1.9, -0.7, 4.2), dome, [4096]
                )
            )
            self.assertFalse(
                boundary_crossing(point(1.7, 1.8, 3), point(1.7, 1.8, 5), dome, [4096])
            )
            for oblique in (False, True):
                for t in (0.5999, 0.6):
                    r = self.measure(t, oblique=oblique)
                    self.assertEqual(r["conditionalLowerMm"], t)
                    self.assertAlmostEqual(r["measuredUpperMm"], 0.6)
                    self.assertEqual(r["proof"]["occtClassifiedPairs"], 0)
                self.assertEqual(
                    self.measure(0.6001, oblique=oblique)["status"], "thin-sample"
                )

    def test_normal_intervals(self):
        from fractions import Fraction as Q
        from wall_certificate import Patch, normal_grid, split_grid

        coeff = {
            (i, j): [Q(i * j - 2, 9), Q(4 - i, 17), Q(j - 2, 13)]
            for i in range(4)
            for j in range(8)
        }
        q = normal_grid(coeff, 1, 2)
        for axis in [0, 1]:
            a, b = split_grid(q, axis == 0)
            for i in range(q.shape[1 - axis]):
                line = [coeff[(i, j) if axis else (j, i)] for j in range(q.shape[axis])]
                for k in range(len(line)):
                    for part, idx, pt in [(a, k, line[0]), (b, -1 - k, line[-1])]:
                        for bounds, x in zip(part[(i, idx) if axis else (idx, i)], pt):
                            exact = (
                                x
                                * (1 << 48)
                                / max(abs(t) for row in coeff.values() for t in row)
                            )
                            self.assertLessEqual(int(bounds[0]), exact)
                            self.assertGreaterEqual(int(bounds[1]), exact)
                    line = [
                        [(x + y) / 2 for x, y in zip(v, w)]
                        for v, w in zip(line, line[1:])
                    ]
        net = [
            [(Q(i, 2), Q(j, 13), Q(i * j, 26), Q(1)) for j in range(14)]
            for i in range(3)
        ]
        for rev in (True, False):
            root = Patch(net, 1, rev)
            for p in [
                root,
                *root.children,
                *[c for t in root.children for c in t.children],
            ]:
                sign = -1 if rev else 1
                z = p.normal[2]
                self.assertGreater(min(sign * x for x in z), 0)
                for k in (0, 1):
                    lo, hi = p.normal[k]
                    for edge in p.box[1 - k]:
                        self.assertLessEqual(lo, -edge * min(z))
                        self.assertGreaterEqual(hi, -edge * max(z))
