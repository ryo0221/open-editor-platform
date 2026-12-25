"""Trihedral cavity on a skew base, after a STEP round trip."""

import tempfile
from pathlib import Path
import unittest
import cadquery as cq
from corner_bound import audit


class Trihedral(unittest.TestCase):
    def test_skew_double_cavity_order(self):
        stock = cq.Workplane().box(36, 24, 22)
        for x, y, w, h, angle in [(-8, 1, 8, 9, 17), (8, -2, 6, 11, -23)]:
            cavity = (
                cq.Workplane()
                .box(w, h, 7)
                .rotate((0, 0, 0), (0, 0, 1), angle)
                .translate((x, y, 0))
            )
            stock = stock.cut(cavity)
        solid = stock.val().Solids()[0]
        inner = [
            e
            for e in solid.Edges()
            if abs(e.Center().x) < 16
            and abs(e.Center().y) < 10
            and abs(e.Center().z) < 9
        ]
        self.assertEqual(len(inner), 24)
        with tempfile.TemporaryDirectory() as tmp:
            for order in ((-1, 1), (1, -1)):
                path = Path(tmp) / "double.step"
                shape = solid
                for sign in order:
                    edges = [
                        e
                        for e in shape.Edges()
                        if e.Center().x * sign > 0
                        and any(
                            e.isSame(q)
                            or all(q.distance(v) < 1e-7 for v in e.Vertices())
                            for q in inner
                        )
                    ]
                    self.assertEqual(len(edges), 12)
                    shape = shape.fillet(0.8, edges)
                cq.exporters.export(shape, str(path))
                saved = cq.importers.importStep(str(path)).val()
                self.assertEqual(len(saved.Shells()), 3)
                rows = audit(solid, saved, 0.8)["corners"]
                self.assertEqual(len(rows), 16)
                self.assertEqual(len({r["patch"] for r in rows}), 16)
                for row in rows:
                    for key in (
                        "trimArcUpperMm",
                        "trimCircleUpperMm",
                        "radialUpperMm",
                        "surfaceUpperMm",
                    ):
                        self.assertLess(row[key], 1e-8)

    def test_spline_sphere(self):
        from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert
        from corner_bound import spline_radial_bound, iv

        sphere = cq.Solid.makeSphere(2)
        converted = cq.Shape.cast(
            BRepBuilderAPI_NurbsConvert(sphere.wrapped, True).Shape()
        )
        face = max(converted.Faces(), key=lambda f: f.Area())
        origin = [iv.mpf(0)] * 3
        self.assertLess(spline_radial_bound(face, origin, 2), 1e-8)
        self.assertGreaterEqual(spline_radial_bound(face, origin, 1.99), 0.01)

    def test_skew(self):
        void = (
            cq.Workplane("XY")
            .polyline([(-5, -4), (3, -4), (5, 4), (-3, 4)])
            .close()
            .extrude(8)
            .translate((0, 0, -4))
        )
        solid = cq.Workplane().box(20, 20, 20).cut(void).val().Solids()[0]
        inner = [e for e in solid.Edges() if e.Center().Length < 9]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rounded.step"
            cq.exporters.export(solid.fillet(1, inner), str(path))
            saved = cq.importers.importStep(str(path)).val()
            rows = audit(solid, saved, 1)["corners"]
            from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert

            converted = cq.Shape.cast(
                BRepBuilderAPI_NurbsConvert(saved.wrapped, True).Shape()
            )
            rs = audit(solid, converted, 1)["corners"]
            bounds = [
                x["trimArcUpperMm"] for x in rs if x.get("trimArcUpperMm") is not None
            ]
            self.assertEqual(len(bounds), 8)
            self.assertLess(max(bounds), 1e-8)
            self.assertEqual(len(rows), 8)
            self.assertTrue(all(r["surfaceUpperMm"] < 1e-8 for r in rows))
            self.assertTrue(all(r["trimArcUpperMm"] < 1e-8 for r in rows))
            self.assertTrue(all(r["trimCircleUpperMm"] < 1e-8 for r in rows))
            self.assertTrue(all(r["radialUpperMm"] < 1e-8 for r in rows))
            self.assertTrue(
                all(
                    r["radialUpperMm"] >= 0.01
                    for r in audit(solid, saved, 1.01)["corners"]
                )
            )
            self.assertTrue(
                all(
                    r["radialUpperMm"] is None
                    for r in audit(solid, solid, 1)["corners"]
                )
            )
