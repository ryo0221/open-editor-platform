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


def export_high(
    path,
    *,
    warped=False,
    shifted=False,
    diagonal=False,
    max_degree=False,
    parabola=False,
):
    # z is proportional to u(1-u)(2u-1)^16 v(1-v); all four edges are planar.
    from OCP.Geom import Geom_BezierSurface
    from OCP.TColgp import TColgp_Array2OfPnt
    from OCP.gp import gp_Pnt
    from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace

    m, n = (10, 10) if shifted or diagonal or parabola else (18, 8)
    if max_degree:
        # u^7 v^7 (1-u)^8 (1-v)^8 (u-v)^10 in degree 25,25.
        # Integer-scaled Bernstein coefficients survive a STEP roundtrip.
        from math import comb, lcm

        m = n = 25
        z = [
            Q((-1) ** k * comb(10, k), comb(25, k + 7) * comb(25, 17 - k))
            for k in range(11)
        ]
        scale = lcm(*(q.denominator for q in z))
    grid = TColgp_Array2OfPnt(1, m + 1, 1, n + 1)
    for i in range(m + 1):
        for j in range(n + 1):
            h = (-1) ** (i + 1) * i * (18 - i) * j * (8 - j) / 16384
            offset = j * (8 - j) / 32 if warped and 0 < i < 18 else 0
            if shifted or diagonal or parabola:
                # u(1-u)(1-3u)^8 B_5^10(v), exact binary controls.
                h = ((-2) ** (i - 1) * i * (10 - i) / 4096) if j == 5 and i else 0
                offset = j * (10 - j) / 64 if 0 < i < 10 else 0
                if diagonal:
                    # Positive multiple of [uv(1-u)(1-v)]^3 (u-v)^4.
                    h = (
                        [147, -192, 200, -192, 147][i - 3] / 4096
                        if i + j == 10 and 3 <= i <= 7
                        else 0
                    )
                if parabola:
                    # Positive multiple of [u(1-u)]^4 [v(1-v)]^3 (u-v²-1/4)^2.
                    rows = [
                        [63, 144, 420, 720, 1575],
                        [-315, -720, -1300, -1680, 525],
                        [567, 1296, 900, -432, 63],
                    ]
                    h = rows[i - 4][j - 3] / 4096 if 4 <= i <= 6 and 3 <= j <= 7 else 0
            if max_degree:
                h = (
                    float(z[i - 7] * scale / 1024)
                    if i + j == 24 and 7 <= i <= 17
                    else 0
                )
            grid.SetValue(i + 1, j + 1, gp_Pnt(i + offset, j, h))
    face = cq.Face(BRepBuilderAPI_MakeFace(Geom_BezierSurface(grid), 1e-8).Face())
    stock = cq.Workplane().box(m, n, 2, centered=False).translate((0, 0, -2))
    solid = cq.Solid.makeSolid(
        cq.Shell.makeShell(stock.faces("not >Z").vals() + [face])
    )
    assert solid.isValid()
    cq.exporters.export(solid, str(path))


def export_tilted(path, *, cavity_frame=False):
    outline = [(-2, -2), (2, -2), (2, -1), (-1, -1), (-1, 2), (-2, 2)]
    void = cq.Workplane().polyline(outline).close().extrude(0.2).edges("|Z").fillet(0.4)
    stock = cq.Workplane().box(8, 8, 6)
    # Preserve the relative angle. The two STEP exports are separate
    # controls, never substituted for one another when testing a model.
    if cavity_frame:
        stock = stock.rotate((0, 0, 0), (1, 0, 0), -15)
    else:
        void = void.rotate((0, 0, 0), (1, 0, 0), 15)
    cq.exporters.export(stock.cut(void), str(path))


def export_split(path):
    tilted = (
        cq.Workplane()
        .box(1, 1, 0.5)
        .edges()
        .fillet(0.15)
        .rotate((0, 0, 0), (1, 0, 0), 23)
    )
    pocket = (
        cq.Workplane()
        .workplane(offset=-2.375)
        .polyline([(-3, -3), (1, -3), (1, -1.5), (-1.5, -1.5), (-1.5, 1), (-3, 1)])
        .close()
        .extrude(1)
        .edges()
        .fillet(0.45)
    )
    stock = cq.Workplane().box(8, 8, 6)
    cq.exporters.export(stock.cut(tilted).cut(pocket), str(path))


class Families(unittest.TestCase):
    def test_parity_graph_without_a_unique_cycle(self):
        from wall_certificate import (
            TRIM_JOIN_UV as h,
            repair_graph_side,
            guarded_trim,
            cycle_consensus,
        )

        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped

        # Exponentially many local matchings on a diagonal strip.
        # The query lies inside their aggregate box, away from the strip.
        def point(i, d):
            return ((i * 4 * h / 5, (i * 80 + (d < 0)) * h / 100), v, d)

        uses = [(None, point(i, 1), point((i + 1) % 24, -1)) for i in range(24)]
        self.assertIsNone(cycle_consensus(uses))
        for group in (uses, uses[::-1]):
            ends = [p for _, a, b in group for p in (a, b)]
            joins = wire_joins(ends)
            self.assertTrue(joins)
            graph = joins[0].repair_graph
            query = (2 * h, 3 * h, 13 * h, 14 * h)
            self.assertTrue(repair_graph_side(query, graph))
            self.assertFalse(repair_graph_side((0, h, 0, h), graph))
            check = guarded_trim(
                [[a[0], b[0]] for _, a, b in group], (None, None), joins
            )
            self.assertTrue(check(query))
            self.assertFalse(check.inside(query))
        # A choice that changes winding cannot be pruned.
        square = [
            (x * h, y * h)
            for x, y in [
                *((i, -3) for i in range(-3, 3)),
                *((3, i) for i in range(-3, 3)),
                *((-i, 3) for i in range(-3, 3)),
                *((-3, -i) for i in range(-3, 3)),
            ]
        ]
        graph = {
            p: {square[i - 1], square[(i + 1) % len(square)]}
            for i, p in enumerate(square)
        }
        self.assertFalse(repair_graph_side((-h, h, -h, h), graph))

    def test_endpoint_projection_on_an_off_center_strip(self):
        from wall_family import inspect

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "maxDegree293.step"
            export_high(path, max_degree=True)
            patches = load_step(path)
            a, b = boxes([[1, 4.5, 0, 2, 5.5, 1e-12], [23, 4.5, 0, 24, 5.5, 1e-12]])
            hit = inspect(patches, a, b)["attempts"][-1]
            self.assertEqual(hit["searchRegion"], "endpoint-projection")
            self.assertEqual(hit["rectangleIndex"], 1)
            self.assertTrue(hit["proven"])
            self.assertLess(Q(hit["uvRegions"][0][3]), Q(1, 4))
            a[2] = b[2] = (-Q(1, 10**12), Q(1, 10**12))
            missed = inspect(patches, a, b)
            self.assertFalse(missed["proven"])
            self.assertEqual(missed["attempts"][-1]["method"], "graph-separation")

    def test_crossing_between_moving_sections(self):
        from wall_family import inspect
        from wall_contact import graph_contact

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "slant.step"
            export_high(path, max_degree=True)
            patches = load_step(path)
            a, b = boxes([[1, 23, 0, 2, 24, 1e-12], [23, 1, 0, 24, 2, 1e-12]])
            for l, r in ((a, b), (b, a)):
                outcome = inspect(patches, l, r)
                hit = outcome["attempts"][-1]
                self.assertTrue(outcome["proven"])
                self.assertEqual(hit["method"], "graph-crossing")
                self.assertEqual(hit["contactRange"], ["1/4", "3/4"])
                self.assertEqual(hit["factorMultiplicity"], 10)
                self.assertEqual(hit["levelMm"], "0")
            top = next(p for p in patches if p.face == hit["face"])
            # All u=v roots occur before 1/4. A second interval is
            # necessary, but not a second polynomial decomposition.
            from unittest.mock import patch
            from wall_contact import factors

            off, end = boxes([[1, 7, 0, 2, 7.5, 1e-12], [23, 1, 0, 24, 2, 1e-12]])
            with patch("wall_contact.factors", wraps=factors) as decompose:
                shifted = graph_contact(top, off, end)
                decompose.assert_called_once()
            self.assertEqual(shifted["factorMultiplicity"], 10)
            self.assertEqual(shifted["contactRange"], ["1/8", "7/8"])
            self.assertEqual(shifted["rectangleIndex"], 2)
            a[2] = b[2] = (Q(0), Q(0))
            self.assertEqual(graph_contact(top, a, b)["factorMultiplicity"], 10)
            # Do not cross outside the retained trim.
            keep = top.trim.inside
            top.trim.inside = lambda uv: False
            self.assertIsNone(graph_contact(top, a, b))
            top.trim.inside = keep
            a[2] = b[2] = (-Q(1, 10**12), Q(0))
            self.assertIsNone(graph_contact(top, a, b))

    def test_graph_separation_preserves_tangent_and_endpoint(self):
        from wall_contact import graph_miss

        # z=(2u-1)^2 and y=v. The split point u=1/2 must not be lost.
        net = [
            [(Q(i, 2), Q(j), Q(z), Q(1)) for j in range(2)]
            for i, z in enumerate([1, -1, 1])
        ]
        patch = Patch(net, 1)
        a, b = boxes([[0, 0, 0, 0, 1, 0], [1, 0, 0, 1, 1, 0]])
        self.assertIsNone(graph_miss(patch, a, b))
        a[2] = b[2] = (-Q(1, 10**12), Q(0))
        miss = graph_miss(patch, a, b)
        self.assertEqual(miss["method"], "graph-separation")
        self.assertGreater(miss["checkedIntervals"], 1)
        self.assertFalse(miss.get("proven"))
        # First contact at t=1 does not count as an interior contact.
        a[2] = b[2] = (Q(0), Q(0))
        b[0] = (Q(1, 2),) * 2
        self.assertIsNotNone(graph_miss(patch, a, b))

    def test_consistency_is_not_a_thickness_result(self):
        from wall_rim import boundary_conflict

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "splitB293.step"
            export_tilted(path)
            params = dict(
                minimumMm=0.2,
                conversionMm=0,
                numericalMm=0,
                manufacturingMm=0,
                oblique=False,
            )
            report = study(path, params)
            self.assertEqual(report["status"], "trim-shortfall")
            data = report["boundaryConflict"]
            self.assertEqual(data["thicknessStatus"], "trim-shortfall")
            from wall_step_input import original_numbers

            self.assertIsNone(original_numbers(b"0.2 0.20000000000000001", [0.2]))
            self.assertIsNone(original_numbers(b"0.21", [0.2]))
            self.assertEqual(original_numbers(b"0.20 2.E-1", [0.2]), {0.2: Q(1, 5)})
            source = data["inputSupports"]
            self.assertEqual(source["fileUncertaintyMm"], 1e-7)
            self.assertFalse(source["coincidentAtZeroError"])
            self.assertLess(Q(source["planesMm"][1]), Q(1, 5))
            self.assertGreater(Q(source["circlesMm"][0]), Q(1, 5))
            self.assertGreater(Q(source["offsetMm"][0]), 0)
            for field, value in zip(
                ("planesMm", "circlesMm", "offsetMm"), source["squaredMm"]
            ):
                l, h = map(Q, source[field])
                self.assertLessEqual(l * l, Q(value))
                self.assertGreaterEqual(h * h, Q(value))
            self.assertEqual(data["inputDecision"], "infeasible-at-declared-error")
            self.assertNotIn("exactWitness", report)
            interval = report["trimThickness"]
            self.assertEqual(interval["scope"], "imported-pcurves")
            self.assertFalse(interval["closedSolidVerified"])
            self.assertTrue(interval["proof"]["complete"])
            self.assertEqual(interval["proof"]["rootPairs"], 210)
            self.assertFalse(interval["proof"]["conditionalOnOcctSide"])
            self.assertIsNone(report["conditionalLowerMm"])
            self.assertTrue(report["unresolved"])
            self.assertTrue(interval["adjacentFloats"])
            self.assertEqual(
                interval["boundsMm"], data_bounds := report["rimCheck"]["planeSpanMm"]
            )
            self.assertLess(Q(data_bounds[1]), Q(1, 5))
            self.assertLessEqual(
                sum(x["pairs"] for x in (report["proof"], interval["proof"]))
                + report["rimCheck"]["recheckPairs"],
                report["maxPairs"],
            )
            local = report["trimWitness"]
            self.assertFalse(local["closedSolidVerified"])
            self.assertEqual(
                [s["state"] for s in local["occt"]["samples"]], ["TopAbs_ON"] * 3
            )
            self.assertEqual(local["scope"], "imported-pcurves")
            a, b = local["pointsMm"]
            d2 = sum((Q(x) - Q(y)) ** 2 for x, y in zip(a, b))
            self.assertEqual(d2, Q(local["lengthSquaredMm"]))
            l, h = map(Q, local["lengthBoundsMm"])
            self.assertLessEqual(l * l, d2)
            self.assertGreaterEqual(h * h, d2)
            self.assertLess(h, Q(0.2))
            from wall_frame import dot
            from OCP.BRep import BRep_Tool
            from wall_witness import trim_trace_counterexample
            from OCP.BRepClass3d import BRepClass3d_SolidClassifier
            from OCP.TopAbs import TopAbs_IN
            from OCP.gp import gp_Pnt

            patches = load_step(path)
            from wall_rim import enclose_trim_thickness

            rim = report["rimCheck"]
            held = enclose_trim_thickness(patches, rim, local, 1, False)
            self.assertEqual(held["proof"]["reason"], "pair budget")
            self.assertNotIn("boundsMm", held)
            self.assertIsNone(enclose_trim_thickness(patches, rim, local, 0, False))
            self.assertIsNone(
                enclose_trim_thickness(
                    patches, rim, dict(local, faces=[7, 11]), 50000, False
                )
            )
            original = cq.Shape.cast(patches.solid).Faces()
            side = original[local["sideFace"] - 1]
            plane = BRep_Tool.Surface_s(side.wrapped)
            normal = tuple(map(Q, side.normalAt().toTuple()))
            # Independent point evaluation at the actual parameter on
            # each shared edge. Recompute the signed gap as a rational.
            for k, point, t, uv, squared in zip(
                local["faces"],
                (a, b),
                local["parameters"],
                local["uv"],
                local["sideDistanceSquaredMm"],
            ):
                cap = original[k - 1]
                (edge,) = [
                    e for e in cap.Edges() if any(e.isSame(e2) for e2 in side.Edges())
                ]
                c = BRep_Tool.CurveOnSurface_s(edge.wrapped, cap.wrapped, 0.0, 0.0)
                xyz = (
                    BRep_Tool.Surface_s(cap.wrapped)
                    .Value(*c.Value(float(Q(t))).Coord())
                    .Coord()
                )
                self.assertLess(
                    max(abs(x - float(Q(y))) for x, y in zip(xyz, point)), 1e-14
                )
                self.assertEqual(
                    tuple(map(Q, uv)),
                    tuple(
                        Q(x) + Q(t) * Q(d)
                        for x, d in zip(c.Location().Coord(), c.Direction().Coord())
                    ),
                )
                delta = [Q(x) - Q(y) for x, y in zip(point, plane.Location().Coord())]
                self.assertLess(dot(delta, normal), 0)
                self.assertEqual(
                    dot(delta, normal) ** 2 / dot(normal, normal), Q(squared)
                )
            from OCP.TopAbs import TopAbs_ON, TopAbs_OUT

            classifier = BRepClass3d_SolidClassifier(patches.solid)
            for t in (Q(1, 4), Q(1, 2), Q(3, 4)):
                for delta, expected in (
                    (0, TopAbs_ON),
                    (Q(1, 8), TopAbs_IN),
                    (-Q(1, 32), TopAbs_OUT),
                ):
                    pt = [
                        (1 - t) * Q(x) + t * Q(y) - n * delta
                        for x, y, n in zip(a, b, normal)
                    ]
                    classifier.Perform(gp_Pnt(*map(float, pt)), 1e-9)
                    self.assertEqual(classifier.State(), expected)
            stopped = report["proof"]["stoppedAt"]
            self.assertIsNone(trim_trace_counterexample(patches, 0.19999, stopped))
            self.assertIsNone(trim_trace_counterexample(patches, 0.2, stopped[:1]))
            self.assertEqual(
                trim_trace_counterexample(patches, 0.2, stopped[::-1]), local
            )
            self.assertEqual(
                boundary_conflict(report["rimCheck"], 0)["thicknessStatus"],
                "unresolved",
            )
            self.assertIsNone(report["conditionalLowerMm"])
            faces = cq.Shape.cast(load_step(path).solid).Faces()
            cap, side = [faces[data[k] - 1] for k in ("capFace", "sideFace")]
            (arc,) = [e for e in cap.Edges() if any(e.isSame(s) for s in side.Edges())]
            self.assertEqual(arc.geomType(), "CIRCLE")
            for i, pt in enumerate(data["displayArcMm"]):
                self.assertLess((cq.Vector(*pt) - arc.positionAt(i / 8)).Length, 1e-10)
            lo, hi = map(Q, data["necessaryPerSideMm"])
            self.assertLessEqual(4 * lo**2, Q(data["offsetSquaredMm"]))
            self.assertGreaterEqual(4 * hi**2, Q(data["offsetSquaredMm"]))
            self.assertIsNone(boundary_conflict(report["rimCheck"], hi))
            control = Path(tmp) / "placement293.step"
            export_tilted(control, cavity_frame=True)
            self.assertIsNone(
                trim_trace_counterexample(load_step(control), 0.20001, stopped)
            )
            same_design = study(control, params)
            self.assertNotEqual(same_design["stepHash"], report["stepHash"])
            self.assertEqual(same_design["conditionalLowerMm"], 0.2)
            self.assertTrue(same_design["proof"]["complete"])
            self.assertEqual(same_design["proof"]["rootPairs"], 210)
            self.assertEqual(same_design["unresolved"], [])
            above = study(control, dict(params, minimumMm=0.20001))
            witness = above["exactWitness"]
            self.assertEqual(witness["method"], "reentrant-rim")
            self.assertIsNone(above["conditionalLowerMm"])
            d2 = Q(witness["lengthSquaredMm"])
            self.assertLess(Q(0.2) ** 2, d2)
            self.assertLess(d2, Q(0.20001) ** 2)
            # Independent OCCT classification along the open chord.
            from OCP.BRepClass3d import BRepClass3d_SolidClassifier
            from OCP.TopAbs import TopAbs_IN
            from OCP.gp import gp_Pnt

            classifier = BRepClass3d_SolidClassifier(load_step(control).solid)
            for t in (Q(1, 4), Q(1, 2), Q(3, 4)):
                xyz = [(1 - t) * Q(a) + t * Q(b) for a, b in zip(*witness["pointsMm"])]
                classifier.Perform(gp_Pnt(*map(float, xyz)), 1e-9)
                self.assertEqual(classifier.State(), TopAbs_IN)

    def test_different_repair_parity(self):
        from wall_certificate import common_repair_side, TRIM_JOIN_UV as h

        # Alternate matchings around a square give a closed difference
        # surrounding the center. All connectors fit the repair tolerance.
        pts = [
            (i * h, j * h)
            for i, j in (
                [(x, -3) for x in range(-3, 3)]
                + [(3, y) for y in range(-3, 3)]
                + [(x, 3) for x in range(3, -3, -1)]
                + [(-3, y) for y in range(3, -3, -1)]
            )
        ]
        edges = list(zip(pts, pts[1:] + pts[:1]))
        options = (edges[::2], edges[1::2])
        self.assertFalse(common_repair_side((-h, h, -h, h), options))
        self.assertTrue(common_repair_side((5 * h, 6 * h, 0, h), options))
        self.assertFalse(common_repair_side((3 * h, 3 * h, 0, h), options))

    def test_source_order_changes_winding(self):
        # Two directed Hamiltonian cycles have opposite winding in a
        # cell wholly disjoint from the local endpoint repair boxes.
        from wall_certificate import (
            source_joins,
            cycle_consensus,
            guarded_trim,
            TRIM_JOIN_UV as h,
        )

        pts = [
            (x * h, y * h)
            for x, y in (
                [(i, 0) for i in range(7)]
                + [(7, i) for i in range(8)]
                + [(7 - i, 8) for i in range(7)]
                + [(0, 8 - i) for i in range(8)]
            )
        ]
        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        uses = [
            (None, (pts[2 * j + 1], v, 1), (pts[(2 * j + 4) % 30], v, -1))
            for j in range(15)
        ]
        curves = [[a[0], b[0]] for _, a, b in uses]
        center = (3 * h, 4 * h, 3 * h, 5 * h)
        agreed = cycle_consensus(uses)
        self.assertEqual(agreed[1], 2)
        check = guarded_trim(curves, (None, None), agreed[0])
        self.assertFalse(check(center) or check.inside(center))
        for step in (1, 2):
            order = [(j * step) % 15 + 1 for j in range(15)]
            for group, permutation in (
                (uses, order),
                (uses[::-1], [16 - i for i in order]),
            ):
                joins = source_joins(group, permutation)
                check = guarded_trim(curves, (None, None), joins)
                self.assertEqual(check.inside(center), step == 1)
                self.assertEqual(check(center), step == 2)
                guard = (h, h, 0, 0)
                self.assertFalse(check.inside(guard) or check(guard))
        # All edges share a vertex. Even if 13 of 15 edge transfers
        # are missing, two consecutive bound slots can fix the winding.
        from wall_transfer import partial_slots

        for step in (1, 2):
            raw = [(j * step % 15 + 1, v, v, True) for j in range(15)]
            for group in (uses, uses[::-1]):
                linked = [(uses.index(u) + 1, v, v, True) for u in group]
                sparse = [
                    row if row[0] in (1, step + 1) else (None, *row[1:])
                    for row in linked
                ]
                slots = partial_slots(raw[4:] + raw[:4], sparse)
                selected = cycle_consensus(group, slots=slots)
                self.assertEqual(selected[1], 1)
                trim = guarded_trim(curves, (None, None), selected[0])
                self.assertEqual(trim.inside(center), step == 1)
                self.assertEqual(trim(center), step == 2)
                single = [row if row[0] == 1 else (None, *row[1:]) for row in linked]
                left = cycle_consensus(group, slots=partial_slots(raw, single))
                self.assertEqual(left[1], 2)
                trim = guarded_trim(curves, (None, None), left[0])
                self.assertFalse(trim(center) or trim.inside(center))
                self.assertIsNone(cycle_consensus(group, slots=slots, budget=1))
                self.assertIsNone(partial_slots([raw[0], *raw[:-1]], sparse))
        self.assertIsNone(source_joins(uses, [1] * 15))
        self.assertIsNone(source_joins(uses, list(range(15, 0, -1))))

    def test_max_degree_spatial_interior(self):
        from wall_family import inspect
        from wall_transfer import traced_step, orders

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "maxDegree293.step"
            export_high(path, max_degree=True)
            a, b = boxes([[1, 11, 0, 2, 13, 0], [23, 11, 0, 24, 13, 0]])
            body, reader = traced_step(path)
            from OCP.TopAbs import TopAbs_WIRE, TopAbs_EDGE
            from types import SimpleNamespace

            transfer = reader.WS().TransferReader()
            wire = body.Faces()[-1].Wires()[0]
            lost = wire.Edges()[0]

            def trace(shape, mode):
                if shape.ShapeType() == TopAbs_WIRE or (
                    shape.ShapeType() == TopAbs_EDGE and shape.IsSame(lost.wrapped)
                ):
                    return None
                return transfer.EntityFromShapeResult(shape, mode)

            partial_reader = SimpleNamespace(
                WS=lambda: SimpleNamespace(
                    TransferReader=lambda: SimpleNamespace(EntityFromShapeResult=trace)
                )
            )
            partial = orders(body, partial_reader, inspected_only=True)
            rebuilt = load_step(path, body=body, verified_orders=partial)
            item = rebuilt.trim_wires[-1]
            self.assertTrue(item["boundOrder"])
            self.assertEqual(item["adjacency"]["recoveredEdges"], 1)
            self.assertEqual(item["sourceOrder"], item["vertexOrder"])
            # Suppress the corroborating face transfers to exercise the
            # independent partial-loop fallback as well.
            from unittest.mock import patch

            with patch("wall_transfer.incidence_bindings", return_value={}):
                slots = orders(body, partial_reader, inspected_only=True)
                limited = load_step(path, body=body, verified_orders=slots)
                self.assertEqual(limited.trim_wires[-1]["matchedCycles"], 1)
            from OCP.TopAbs import TopAbs_FACE

            def only_faces(shape, mode):
                if shape.ShapeType() == TopAbs_FACE:
                    return transfer.EntityFromShapeResult(shape, mode)

            sparse = SimpleNamespace(
                WS=lambda: SimpleNamespace(
                    TransferReader=lambda: SimpleNamespace(
                        EntityFromShapeResult=only_faces
                    )
                )
            )
            bindings = orders(body, sparse, inspected_only=True)
            restored = load_step(path, body=body, verified_orders=bindings)
            top = restored.trim_wires[-1]
            self.assertEqual(
                top["adjacency"],
                dict(edgeCount=4, recoveredEdges=4, recoveredVertices=4),
            )
            self.assertEqual(top["sourceOrder"], item["sourceOrder"])
            self.assertTrue(inspect(restored, a, b)["proven"])
            from wall_transfer import incidence_bindings

            other = transfer.EntityFromShapeResult(wire.Edges()[1].wrapped, 1)

            def swapped(shape):
                return (
                    other
                    if shape.IsSame(lost.wrapped)
                    else transfer.EntityFromShapeResult(shape, 1)
                )

            self.assertEqual(incidence_bindings(body, swapped), {})
            self.assertTrue(inspect(rebuilt, a, b)["proven"])
            raw = load_step(path, body=body)
            # Without a transfer reader the 3D graph, four exact edge uses,
            # vertices and oriented incidence must suffice on their own.
            self.assertTrue(inspect(raw, a, b)["proven"])
            recovered = raw.trim_wires[-1]
            self.assertEqual(recovered["orderEvidence"], "vertex-cycle")
            self.assertNotIn("sourceOrder", recovered)
            self.assertEqual(len(recovered["vertexOrder"]), 4)
            from wall_transfer import InputOrders

            missing = load_step(path, body=body, verified_orders=InputOrders())
            self.assertEqual(missing.trim_wires[-1]["orderEvidence"], "vertex-cycle")
            # Explicit rejection and an unverified reference are not missing data.
            key = (recovered["face"], recovered["wire"])
            for mapping in (InputOrders({key: None}), {}):
                held = load_step(path, body=body, verified_orders=mapping)
                self.assertNotIn("orderEvidence", held.trim_wires[-1])
                self.assertFalse(inspect(held, a, b)["proven"])
            patches = load_step(path, body=body, verified_orders=orders(body, reader))
            attempt = inspect(patches, a, b)["attempts"][-1]
            self.assertEqual(attempt["factorMultiplicity"], 10)
            self.assertTrue(attempt["proven"])
            record = patches.trim_wires[-1]
            self.assertEqual(record["method"], "spatial-interior")
            self.assertTrue(record["sourceConflict"])
            trim = next(p.trim for p in patches if p.face == attempt["face"])
            guard = (Q(1, 2),) * 2 + (Q(1) - Q(1, 10**9),) * 2
            self.assertFalse(trim.inside(guard) or trim(guard))

    def test_recover_shared_spline_boundary(self):
        from wall_transfer import orders, traced_step, matching_splines
        from types import SimpleNamespace
        from OCP.TopAbs import TopAbs_FACE

        path = (
            Path(__file__).resolve().parents[2]
            / "tests/e2e/fixtures/trimmed-wall/saddle0.step"
        )
        body, reader = traced_step(path)
        transfer = reader.WS().TransferReader()

        def faces_only(shape, mode):
            if shape.ShapeType() == TopAbs_FACE:
                return transfer.EntityFromShapeResult(shape, mode)

        sparse = SimpleNamespace(
            WS=lambda: SimpleNamespace(
                TransferReader=lambda: SimpleNamespace(EntityFromShapeResult=faces_only)
            )
        )
        expected = orders(body, reader, inspected_only=True)
        rebuilt = orders(body, sparse, inspected_only=True)
        self.assertEqual(rebuilt[7, 2], expected[7, 2])
        self.assertEqual(
            rebuilt.adjacency[7, 2],
            dict(edgeCount=2, splineCount=2, recoveredEdges=2, recoveredVertices=2),
        )
        patches = load_step(path, body=body, verified_orders=rebuilt)
        trace = next(t for t in patches.trim_wires if t["face"] == 7 and t["wire"] == 2)
        self.assertEqual(trace["method"], "input-loop")
        edges = body.Faces()[6].Wires()[1].Edges()
        raw = [transfer.EntityFromShapeResult(e.wrapped, 1) for e in edges]
        self.assertEqual(
            matching_splines(edges[::-1], raw), list(zip(edges[::-1], raw[::-1]))
        )
        self.assertFalse(matching_splines(edges, [raw[0], raw[0]]))
        self.assertFalse(matching_splines([edges[0], edges[0]], raw))

    def test_input_loop_requires_closed_order(self):
        import re
        from wall_family import inspect

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "maxDegree293.step"
            export_high(path, max_degree=True)
            source = path.read_text()
            a, b = boxes([[1, 11, 0, 2, 13, 1e-12], [23, 11, 0, 24, 13, 1e-12]])
            original = load_step(path).trim_wires[-1]
            self.assertEqual(original["orderEvidence"], "inspected-step")
            for permutation in ((1, 2, 3, 0), (1, 0, 2, 3)):

                def reorder(match):
                    edges = match[1].split(",")
                    return match[0].replace(
                        match[1], ",".join(edges[i] for i in permutation)
                    )

                # Rotating the starting use preserves a loop. Swapping
                # consecutive uses breaks it, even if OCCT heals the face.
                changed = re.sub(r"EDGE_LOOP\('',\((#[\d,#]+)\)\)", reorder, source)
                self.assertNotEqual(changed, source)
                path.write_text(changed)
                patches = load_step(path)
                wire = patches.trim_wires[-1]
                if permutation[1] == 2:
                    self.assertEqual(wire["interiorUv"], original["interiorUv"])
                    self.assertTrue(inspect(patches, a, b)["proven"])
                else:
                    self.assertEqual(wire["method"], "unresolved")
                    self.assertNotIn("orderEvidence", wire)
                    self.assertFalse(inspect(patches, a, b)["proven"])

    def test_plane_miss_only_refutes_universal_contact(self):
        from wall_contact import plane_miss

        net = [[(Q(i), Q(j), Q(i + j), Q(1)) for j in range(2)] for i in range(2)]
        a, b = boxes([[0.5, 0.5, 1, 0.5, 0.5, 1], [0.5, 0.5, 2, 0.5, 0.5, 2]])
        self.assertEqual(plane_miss(net, a, b)["method"], "plane-separation")
        a[2] = (Q(0), Q(1, 2))
        self.assertIsNone(plane_miss(net, a, b))
        # Only the upper corner of A misses the plane. This must
        # not be promoted to clearance of the rest of the family.
        a[2] = (Q(0), 1 + Q(1, 10**12))
        missed = plane_miss(net, a, b)
        self.assertFalse(missed.get("proven"))
        self.assertEqual(Q(missed["missedChordMm"][0][2]), a[2][1])
        net[-1][-1] = (Q(1), Q(1), 2 + Q(1, 10**15), Q(1))
        self.assertIsNone(plane_miss(net, a, b))

    def test_space_family(self):
        from wall_family import inspect
        from wall_contact import space_contact

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "diagonal293.step"
            export_high(path, diagonal=True)
            patches = load_step(path)
            self.assertEqual(patches.trim_wires[-1]["method"], "input-loop")
            self.assertEqual(patches.trim_wires[-1]["orderEvidence"], "inspected-step")
            a, b = boxes(
                [[0.25, 4.5, 0, 0.75, 5.5, 1e-10], [9, 4.5, 0, 9.75, 5.5, 1e-10]]
            )
            forward = inspect(patches, a, b)["attempts"][-1]
            self.assertEqual(forward["method"], "spatial-chords")
            self.assertTrue(forward["proven"])
            patch = next(p for p in patches if p.face == forward["face"])
            backward = space_contact(patch, b, a)
            l, h = map(Q, forward["contactRange"])
            self.assertTrue(0 < l < h < 1)
            self.assertEqual(list(map(Q, backward["contactRange"])), [1 - h, 1 - l])
            # The z=0 subfamily has an even root along u=v. Moving a
            # corner below the surface by 10^-12 mm creates a missing chord.
            a[2] = b[2] = (-Q(1, 10**12), Q(1, 10**10))
            self.assertFalse(inspect(patches, a, b)["proven"])

    def test_sloping_moving_tangent(self):
        from wall_contact import space_contact, transform, bernstein

        def trim(_):
            return False

        trim.inside = lambda uv: True
        # z=(u-v/2-3/16)^2. A fixed rectangle cannot put one entire
        # side on the moving tangent locus.
        c = Q(3, 16)
        values = transform([[c * c, c, Q(1, 4)], [-2 * c, -1, 0], [1, 0, 0]], bernstein)
        patch = Patch(
            [
                [(Q(i, 2), Q(j, 2), z, Q(1)) for j, z in enumerate(row)]
                for i, row in enumerate(values)
            ],
            1,
            trim=trim,
            uv=(0, 1, 0, 1),
        )
        a, b = boxes([[0, 0.45, 0, 0.05, 0.55, 1e-6], [0.95, 0.45, 0, 1, 0.55, 1e-6]])
        hit = space_contact(patch, a, b)
        self.assertTrue(hit["proven"])
        self.assertEqual(sum(Q(u) == Q(v) / 2 + c for u, v in hit["uvCorners"]), 2)
        trim.inside = lambda uv: False
        self.assertIsNone(space_contact(patch, a, b))

    def test_curved_moving_tangent(self):
        from wall_contact import space_contact, transform, bernstein

        def trim(_):
            return False

        trim.inside = lambda uv: True
        for tangent in (
            # z=(u-1/4-v²/2)^2 and z=((1+v/2)u-1/4-v/2)^2.
            {(1, 0): 1, (0, 0): -Q(1, 4), (0, 2): -Q(1, 2)},
            {(1, 0): 1, (1, 1): Q(1, 2), (0, 0): -Q(1, 4), (0, 1): -Q(1, 2)},
        ):
            n = max(j for i, j in tangent) * 2
            coeff = [[Q(0)] * (n + 1) for _ in range(3)]
            for (i, j), x in tangent.items():
                for (k, l), y in tangent.items():
                    coeff[i + k][j + l] += x * y
            net = [
                [(Q(i, 2), Q(j, n), z, Q(1)) for j, z in enumerate(row)]
                for i, row in enumerate(transform(coeff, bernstein))
            ]
            for flip in (False, True):
                patch = Patch(
                    list(zip(*net)) if flip else net, 1, trim=trim, uv=(0, 1, 0, 1)
                )
                a, b = boxes(
                    [[0, 0.45, 0, 0.05, 0.55, 1e-7], [0.95, 0.45, 0, 1, 0.55, 1e-7]]
                )
                hit = space_contact(patch, a, b)
                self.assertTrue(hit["proven"])
                self.assertEqual(hit["edgeGraph"]["dependent"], "v" if flip else "u")
                self.assertGreaterEqual(len(hit["edgeGraph"]["homogeneous"]), 2)
                a[2] = b[2] = (-Q(1, 10**12), Q(1, 10**7))
                self.assertIsNone(space_contact(patch, a, b))

    def test_non_affine_slanted_strip(self):
        from wall_family import inspect
        from wall_contact import space_contact, straddle

        with tempfile.TemporaryDirectory() as tmp:
            for variant, degree in (("diagonal", 4), ("parabola", 2)):
                path = Path(tmp) / (variant + ".step")
                export_high(path, **{variant: True})
                patches = load_step(path)
                a, b = boxes(
                    [[0.25, 9, 0, 0.75, 9.75, 1e-12], [9, 0.25, 0, 9.75, 0.75, 1e-12]]
                )
                for left, right in ((a, b), (b, a)):
                    hit = inspect(patches, left, right)["attempts"][-1]
                    self.assertTrue(hit["proven"])
                    self.assertEqual(hit["searchRegion"], "oblique-strip")
                    self.assertEqual(hit["factorMultiplicity"], degree)
                    self.assertEqual(hit["rectangleIndex"], 1)
                    self.assertEqual(hit["supportSide"], "lower")
                    for key in ("transverseBounds", "factorIntervals"):
                        self.assertTrue(straddle(*(tuple(map(Q, x)) for x in hit[key])))
                    lo, hi = map(Q, hit["contactRange"])
                    outer_lo, outer_hi = map(Q, hit["displayRange"])
                    self.assertTrue(0 < lo <= hi < 1)
                    self.assertTrue(outer_lo <= lo <= hi <= outer_hi)
                    self.assertLess(max(lo - outer_lo, outer_hi - hi), Q(1, 10**6))
                top = next(q for q in patches if q.face == hit["face"])
                inside = top.trim.inside
                top.trim.inside = lambda uv: False
                self.assertIsNone(space_contact(top, a, b))
                top.trim.inside = inside
                # Some chords are entirely below the nonnegative surface.
                # The support for the tangent then has the wrong sign.
                a[2] = b[2] = (-Q(1, 10**12), Q(0))
                self.assertIsNone(space_contact(top, a, b))

    def test_rational_reparameterization_of_contact(self):
        from wall_contact import space_contact

        with tempfile.TemporaryDirectory() as tmp:
            for variant, degree in (
                ("diagonal", 4),
                ("parabola", 2),
                ("max_degree", 10),
            ):
                path = Path(tmp) / (variant + ".step")
                export_high(path, **{variant: True})
                top = load_step(path)[-1]
                self.assertEqual(tuple(top.uv), (0, 1, 0, 1))
                a, b = boxes(
                    [[1, 23, 0, 2, 24, 1e-12], [23, 1, 0, 24, 2, 1e-12]]
                    if degree == 10
                    else [
                        [0.25, 9, 0, 0.75, 9.75, 1e-12],
                        [9, 0.25, 0, 9.75, 0.75, 1e-12],
                    ]
                )
                # Scale homogeneous poles to reparameterize both
                # coordinates by the same increasing fractional-linear map.
                net = [
                    [
                        tuple(v * Q(33, 32) ** (i + j) for v in pt)
                        for j, pt in enumerate(row)
                    ]
                    for i, row in enumerate(top.net)
                ]

                class MappedTrim:
                    def inside(self, rect):
                        return top.trim.inside(tuple(33 * v / (32 + v) for v in rect))

                mapped = Patch(net, top.face, trim=MappedTrim(), uv=top.uv)
                result = space_contact(mapped, a, b)
                self.assertEqual(result["searchRegion"], "oblique-strip")
                self.assertEqual(result["factorMultiplicity"], degree)

    def test_diagonal_contact(self):
        from wall_family import inspect
        from wall_contact import bivariate_contact

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "diagonal293.step"
            export_high(path, diagonal=True)
            patches = load_step(path)
            a, b = boxes([[0.25, 4.5, 0, 0.75, 5.5, 0], [9, 4.5, 0, 9.75, 5.5, 0]])
            for left, right in ((a, b), (b, a)):
                outcome = inspect(patches, left, right)
                self.assertTrue(outcome["proven"])
                row = outcome["attempts"][-1]
                self.assertEqual(row["factorMultiplicity"], 4)
                self.assertEqual(row["method"], "bivariate-factor")
            patch = next(q for q in patches if q.face == row["face"])
            # At y=5 the contact u=v=1/2 is exactly the left endpoint.
            from math import comb

            x = (
                sum(
                    comb(10, i) * comb(10, j) * q[0]
                    for i, line in enumerate(patch.net)
                    for j, q in enumerate(line)
                )
                / 2**20
            )
            left = [(x, x), (Q(5),) * 2, (Q(0),) * 2]
            right = [(Q(9),) * 2, (Q(5),) * 2, (Q(0),) * 2]
            self.assertIsNone(bivariate_contact(patch, left, right))
            for endpoint in (a, b):
                endpoint[2] = (-Q(1, 10**12),) * 2
            self.assertFalse(inspect(patches, a, b)["proven"])
            b[2] = (Q(-1), Q(0))
            self.assertIsNone(bivariate_contact(patch, a, b))

    def test_strict_binary_witness(self):
        from wall_witness import cylinder_counterexample

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "split293.step"
            export_split(path)
            patches = load_step(path)
            w = cylinder_counterexample(patches, 0.625)
            self.assertLess(Q(w["lengthMm"]), Q(5, 8))
            self.assertEqual(Q(w["shortfallMm"]) + Q(w["lengthMm"]), Q(5, 8))
            self.assertLess(Q(w["shortfallMm"]), Q(1, 10**16))
            self.assertLess(Q(w["normalDot"]), -Q(1, 2))
            self.assertIsNone(cylinder_counterexample(patches, 0.62499))
            self.assertIsNone(cylinder_counterexample(patches, 0.625, 0))
            # An unverified cylindrical trim cannot supply a witness.
            from unittest.mock import patch

            with patch("wall_witness.uv_exclusion", return_value=None):
                self.assertIsNone(cylinder_counterexample(patches, 0.625))

    def test_shifted_step(self):
        from wall_family import inspect

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shift293.step"
            export_high(path, shifted=True)
            patches = load_step(path)
            a, b = boxes([[1, 2, 0, 2, 3, 0], [7, 5, 0, 9, 6, 0]])
            result = inspect(patches, a, b)
            self.assertTrue(result["proven"])
            self.assertEqual(result["attempts"][-1]["sectionInterval"], ["1/3", "1/3"])
            self.assertEqual(result["attempts"][-1]["sectionMultiplicity"], 8)
            for endpoint in (a, b):
                endpoint[2] = (-Q(1, 10**12),) * 2
            self.assertFalse(inspect(patches, a, b)["proven"])

    def test_multiple_cycles_share_only_forced_repairs(self):
        from wall_certificate import cycle_consensus, TRIM_JOIN_UV as h, guarded_trim

        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped

        def point(i, d):
            return ((i * 85 * h / 100, (85 * i + (d < 0)) * h / 100), v, d)

        uses = [(None, point(i, 1), point(j, -1)) for i, j in enumerate((1, 3, 2, 0))]
        curves = [[a[0], b[0]] for _, a, b in uses]
        self.assertIsNone(cycle_consensus(uses, budget=2))
        # Split one use at a second, exactly coincident CAD vertex.
        other = cq.Workplane().box(2, 2, 2).vertices().val().wrapped
        _, a, b = uses[0]
        same = (Q(1), Q(1))
        chained = [(None, a, (same, other, -1)), (None, (same, other, 1), b), *uses[1:]]
        edges, n = cycle_consensus(chained)
        self.assertEqual(n, 2)
        self.assertEqual(sorted(len(e.support) for e in edges), [2, 6, 6, 6])
        for order in (uses, uses[::-1], uses[1:] + uses[:1]):
            joins, count = cycle_consensus(order)
            self.assertEqual(count, 2)
            self.assertEqual(sorted(len(j.support) for j in joins), [2, 6, 6, 6])
            test = guarded_trim(curves, (None, None), joins)
            self.assertTrue(test((-h / 2, -h / 2, 2 * h, 2 * h)))
            # Inside the old component guard, outside each actual repair.
            self.assertTrue(test((Q(0), Q(0), 34 * h / 10, 34 * h / 10)))
            query = (h, h, h, h)
            self.assertFalse(test(query))
            self.assertFalse(test.inside(query))

    def test_non_affine_step(self):
        from wall_family import inspect

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "warp293.step"
            export_high(p, warped=True)
            patches = load_step(p)
            a, b = boxes([[1, 2, 0, 5, 3, 0], [13, 5, 0, 17, 6, 0]])
            proof = inspect(patches, a, b)
            self.assertTrue(proof["proven"])
            self.assertEqual(proof["attempts"][-1]["method"], "retained-isocurve")
            # Shear the entire plane z=0 to z=x. Only y varies independently.
            top = next(q for q in patches if len(q.net) == 19)
            sheared = Patch(
                [[(x, y, z + x, w) for x, y, z, w in row] for row in top.net],
                top.face,
                trim=top.trim,
                uv=top.uv,
            )
            u = [(1, 1), a[1], (1, 1)]
            v = [(17, 17), b[1], (17, 17)]
            self.assertTrue(prove(sheared, u, v)["proven"])
            self.assertFalse(prove(sheared, u, [*v[:2], (17, 18)]).get("proven"))
            self.assertFalse(inspect(patches, a, [(Q(9), Q(17)), *b[1:]])["proven"])
            for endpoint in (a, b):
                endpoint[2] = (-Q(1, 10**12),) * 2
            self.assertFalse(inspect(patches, a, b)["proven"])

    def test_split_section_coverage(self):
        from wall_certificate import cover_void

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "split293.step"
            export_split(path)
            patches = load_step(path)
            result = certify(patches, 0.6, material=True)
            self.assertTrue(result["complete"])
            i = result["exteriorSections"].index(["3/8", "1/2", "5/8"])
            pair = result["exteriorCovers"][i]
            a, b = [next(p for p in patches if p.face == f) for f in pair]
            self.assertFalse(
                cover_void(a.box, b.box, patches, Q(0.6), [40000], depth=0)
            )
            self.assertFalse(cover_void(a.box, b.box, patches, Q(0.6), [1]))
            self.assertFalse(certify(patches, 0.625, material=True)["complete"])

    def test_high_step_family(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "high293.step"
            export_high(path)
            patches = load_step(path)
            from wall_family import inspect, rational_anchor

            top = next(p for p in patches if len(p.net) == 19)
            self.assertEqual(rational_anchor(top), (9, 4, 0))

            a, b = boxes([[1, 2, 0, 5, 3, 0], [13, 5, 0, 17, 6, 0]])
            proof = inspect(patches, a, b)
            self.assertTrue(proof["proven"])
            self.assertEqual(
                proof["attempts"][-1]["roots"],
                [dict(interval=["1/3", "2/3"], multiplicity=16)],
            )
            self.assertFalse(inspect(patches, a, b, limit=0)["proven"])
            for endpoint in (a, b):
                endpoint[2] = (-Q(1, 10**12),) * 2
            self.assertFalse(inspect(patches, a, b)["proven"])

    def test_swept_repeated_root(self):
        # z=(2u-1)^32 (1+v^6), graph with 231 homogeneous poles.
        def trim(uv):
            return False

        trim.inside = lambda uv: uv[0] > 0 and uv[1] < 1
        p = Patch(
            [
                [
                    (Q(i, 32), Q(j, 6), Q((-1) ** i * (1 + (j == 6))), Q(1))
                    for j in range(7)
                ]
                for i in range(33)
            ],
            1,
            trim=trim,
            uv=(0, 1, 0, 1),
        )
        a = [(Q(0), Q(1, 4)), (Q(1, 8), Q(1, 4)), (0, 0)]
        b = [(Q(3, 4), Q(1)), (Q(1, 2), Q(3, 4)), (0, 0)]
        result = prove(p, a, b)
        self.assertEqual(
            result["roots"], [dict(multiplicity=32, interval=["1/3", "2/3"])]
        )
        self.assertEqual(result["levelInterval"], ["1/2", "1/2"])
        self.assertFalse(prove(p, a, [(Q(1, 2), 1), *b[1:]]).get("proven"))
        trim.inside = lambda uv: False
        self.assertFalse(prove(p, a, b).get("proven"))

    def test_cycle_recovers_guard_corner(self):
        from wall_certificate import TRIM_JOIN_UV as h, unique_cycle, guarded_trim

        vertex = cq.Workplane().box(1, 1, 1).vertices().val().wrapped

        def point(i, d):
            return ((i * 85 * h / 100, (85 * i + (d < 0)) * h / 100), vertex, d)

        uses = [(None, point(i, 1), point((i + 1) % 3, -1)) for i in range(3)]
        curves = [[a[0], b[0]] for _, a, b in uses]
        gaps = wire_joins([end for _, a, b in uses for end in (a, b)])
        corner = (Q(0), Q(0), 5 * h / 2, 5 * h / 2)
        self.assertFalse(guarded_trim(curves, (None, None), gaps)(corner))
        for order in (uses, uses[::-1]):
            cycle = unique_cycle(order)
            self.assertIsNotNone(cycle)
            trim = guarded_trim(curves, (None, None), cycle)
            self.assertTrue(trim(corner))
            self.assertFalse(trim.inside(corner))
            self.assertFalse(trim((0, 0, 0, 0)))
            self.assertFalse(trim.inside((0, 0, 0, 0)))

    def test_single_cycle_required(self):
        from wall_certificate import unique_cycle

        v = cq.Workplane().box(1, 1, 1).vertices().val().wrapped

        def end(i, d):
            return ((Q(i, 10**12), Q(0)), v, d)

        uses = [(None, end(i, 1), end(i + 1, -1)) for i in (0, 2, 4)]
        self.assertIsNone(unique_cycle(uses))
        self.assertIsNone(unique_cycle(uses[:2], budget=1))
        self.assertEqual(
            unique_cycle(uses[:2]),
            [[end(1, -1)[0], end(2, 1)[0]], [end(3, -1)[0], end(0, 1)[0]]],
        )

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
        from step_match import identical_faces
        from wall_source import translated_topology

        base = Path(__file__).resolve().parents[2] / "tests/e2e/fixtures/trimmed-wall"
        from wall_transfer import traced_step, orders, bind_orders

        one, reader = traced_step(base / "saddle0.step")
        two = cq.importers.importStep(str(base / "saddle1.step")).solids().val()
        # Reorder the faces, keeping their native wire and edge uses.
        shuffled = cq.Compound.makeCompound(one.Faces()[::-1])
        matched = identical_faces(one, shuffled)
        original = orders(one, reader)
        shuffled_orders = orders(shuffled, reader)
        self.assertTrue(all(original.values()))
        self.assertEqual(
            bind_orders(matched, original, shuffled_orders), shuffled_orders
        )
        key = next(k for k, seq in shuffled_orders.items() if len(seq) >= 3)
        seq = shuffled_orders[key]
        for wrong in (None, [1] + seq[:0:-1]):
            bound = bind_orders(matched, original, {**shuffled_orders, key: wrong})
            self.assertNotIn(key, bound)
            self.assertEqual(len(bound), len(shuffled_orders) - 1)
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

    def test_tilted_rounded_cap(self):
        from wall_family import section_side
        from wall_transfer import traced_step, orders

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "splitB293.step"
            export_tilted(path)
            body, reader = traced_step(path)
            verified = orders(body, reader)
            self.assertTrue(all(verified.values()))
            patches = load_step(path, body=body, verified_orders=verified)
            for x, expected in [(0, "material"), (-1.6, "exterior")]:
                a, b = boxes(
                    [
                        [x - 0.05, 0, 0.10, x + 0.05, 0, 0.10],
                        [x - 0.05, 0, 0.12, x + 0.05, 0, 0.12],
                    ]
                )
                side = section_side(patches, a, b)
                self.assertEqual(side["status"], expected)
                for dx in (-0.05, 0, 0.05):
                    for z in (0.10, 0.11, 0.12):
                        self.assertEqual(
                            body.isInside((x + dx, 0, z)), expected == "material"
                        )
                if expected == "material":
                    self.assertEqual(side["anchorMm"][:2], ["3", "0"])
                    self.assertEqual(
                        section_side(patches, a, b, 1)["status"], "unresolved"
                    )
            planes = [p for p in patches if isinstance(p, Patch) and p.trim]
            self.assertEqual(len(planes), 2)
            self.assertTrue(all(p.uv for p in planes))
            self.assertTrue(certify(patches, 0.19999, material=True)["complete"])
            from wall_rim import check_rims, rim_interval

            ids = [p.face for p in planes]
            self.assertIsNone(rim_interval(patches, ids, 0.19999))
            self.assertIsNone(rim_interval(patches, ids, 0.20001))
            limit = Q(0.2) ** 2
            blocked = certify(patches, 0.2, material=True)
            self.assertFalse(blocked["complete"])
            self.assertNotIn(
                "verifiedStepLowerMm",
                check_rims(patches, blocked, 0.2, blocked["pairs"], False),
            )
            partial = check_rims(patches, blocked, 0.2, blocked["pairs"] + 1, False)
            self.assertNotIn("verifiedStepLowerMm", partial)
            self.assertEqual(partial["reason"], "pair budget")
            report = check_rims(patches, blocked, 0.2, 50000, False)
            self.assertLess(Q(report["planeSquaredMm"]), limit)
            for arc in report["oppositeArcs"]:
                self.assertGreater(Q(arc["squaredMm"]), limit)
            self.assertTrue(0.19999999999 < report["verifiedStepLowerMm"] < 0.2)
            self.assertLessEqual(
                Q(report["verifiedStepLowerMm"]) ** 2, Q(report["envelopeSquaredMm"])
            )
            self.assertEqual(report["rootPairs"], blocked["rootPairs"])

    def test_mixed_voids(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "curved293.step"
            export_fixture(path, rounded=True)
            patches = load_step(path)
            solid = cq.Shape.cast(patches.solid)
            self.assertEqual(len(solid.Shells()), 4)
            from wall_family import section_side, adaptive_gap

            for y, z, t in ((1, 1, Q(27, 128)), (-2, Q(-7, 2), Q(11, 32))):
                a, b = [[(Q(x), Q(x)), (Q(y), Q(y)), (Q(z), Q(z))] for x in (-8, 8)]
                self.assertEqual(adaptive_gap(patches, a, b, [16000]), t)
                self.assertIsNone(adaptive_gap(patches, a, b, [0]))
                self.assertFalse(
                    solid.isInside((float(16 * t - 8), float(y), float(z)))
                )
                for i in range(1, 8):
                    self.assertTrue(solid.isInside((2 * i - 8, float(y), float(z))))

            def side_status(z, t, limit=12000):
                a, b = boxes(
                    [[-2.55, -4.5, z, -2.45, -4.5, z], [-2.55, -4.5, t, -2.45, -4.5, t]]
                )
                return section_side(patches, a, b, limit)["status"]

            self.assertEqual(side_status(-3.96, -3.8), "material")
            self.assertEqual(side_status(-3.75, -3.25), "exterior")
            self.assertEqual(side_status(-4, -3.75), "material")
            self.assertEqual(side_status(-3.75, -4), "material")
            self.assertEqual(side_status(-4, -3.74999999), "exterior")
            self.assertEqual(side_status(-4, -3.75, 1), "unresolved")
            self.assertEqual(side_status(-3.75, -3.75), "unresolved")
            self.assertEqual(side_status(-3.75, -3.25, 0), "unresolved")
            from wall_certificate import cover_void

            # Chords across the rounded slot and a negative control in the stock.
            def side(z, y):
                return [(Q(-11, 4), Q(-9, 4)), (y, y), (z, z)]

            def check(y, budget):
                return cover_void(
                    side(Q(-15, 4), y),
                    side(Q(-13, 4), y),
                    patches,
                    Q(51, 100),
                    [budget],
                )

            self.assertTrue(check(Q(-9, 2), 24000))
            self.assertFalse(check(Q(-9, 2), 0))
            self.assertFalse(
                cover_void(
                    side(Q(-4), Q(-9, 2)),
                    side(Q(-15, 4), Q(-9, 2)),
                    patches,
                    Q(26, 100),
                    [24000],
                )
            )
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
