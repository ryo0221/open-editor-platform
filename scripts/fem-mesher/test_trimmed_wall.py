"""Run in the CadQuery interpreter."""

import tempfile, unittest
from pathlib import Path
from fractions import Fraction as Q
import cadquery as cq
from wall_certificate import (
    crosses_void,
    outside_midpoints,
    trim_hulls,
    trim_segments,
    uv_exclusion,
    load_step,
    certify,
    polygon_exclusion,
)


class Trim(unittest.TestCase):
    def test_hole_and_diagonal(self):
        frame = cq.Workplane().rect(10, 10).rect(4, 4).extrude(1).faces(">Z").val()
        outside = polygon_exclusion(frame)

        def box(a, b):
            return [(Q(a), Q(b))] * 2 + [(Q(1), Q(1))]

        self.assertTrue(outside(box(0, 1)))
        self.assertFalse(outside(box(0, 2)))
        self.assertFalse(outside(box(3, 4)))
        triangle = (
            cq.Workplane()
            .polyline([(0, 0), (5, 0), (0, 5)])
            .close()
            .extrude(1)
            .faces(">Z")
            .val()
        )
        self.assertTrue(polygon_exclusion(triangle)(box(3, 4)))
        self.assertFalse(polygon_exclusion(triangle)(box(2, 3)))

    def test_shared_vertex_trim_closure(self):
        from wall_certificate import guarded_trim, wire_joins

        a, b = [v.wrapped for v in cq.Workplane().box(1, 1, 1).vertices().vals()[:2]]
        x = (Q(0), Q(0))
        y = (Q(1, 10**12), Q(0))
        self.assertIsNone(wire_joins([(x, a), (y, b)]))
        self.assertIsNone(wire_joins([(x, a), ((Q(1, 10**6), Q(0)), a)]))
        self.assertIsNone(wire_joins([(x, a), (y, a), ((Q(0), Q(1, 10**12)), a)]))
        joins = wire_joins([(x, a), (y, a)])
        self.assertEqual(joins, [[x, y]])
        points = [y, (Q(1), Q(0)), (Q(1), Q(1)), (Q(0), Q(1)), x]
        open_loop = [list(pair) for pair in zip(points, points[1:])]
        self.assertIsNone(trim_hulls(open_loop))
        for period, offset in ((None, 0), (Q(3), 3)):
            trim = guarded_trim(open_loop, (period, None), joins)
            self.assertTrue(
                trim.inside((Q(1, 3) + offset, Q(2, 3) + offset, Q(1, 3), Q(2, 3)))
            )
            self.assertTrue(
                trim((Q(4, 3) + offset, Q(5, 3) + offset, Q(1, 3), Q(2, 3)))
            )
            for delta in (Q(-1, 10**12), Q(1, 10**12)):
                box = (offset + delta, offset + delta, abs(delta), abs(delta))
                self.assertFalse(trim(box))
                self.assertFalse(trim.inside(box))

    def test_ambiguous_trim_component(self):
        from wall_certificate import guarded_trim, wire_joins

        vertex = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        delta = Q(1, 10**12)
        # Two valid matchings around the same vertex, on two open chains.
        a, b, c, d = [(Q(0), i * delta) for i in range(4)]
        ends = [(p, vertex, sign) for p, sign in zip((a, b, c, d), (1, -1, 1, -1))]
        joins = wire_joins(ends)
        self.assertEqual(len(joins), 2)
        self.assertEqual(joins, wire_joins(ends[::-1]))
        self.assertEqual(len(joins[0].component), 4)
        self.assertIsNone(wire_joins([(p, vertex, 1) for p, _, _ in ends]))
        curves = []
        for chain in (
            [a, (Q(1), Q(-1)), (Q(1), Q(1)), b],
            [c, (Q(-1), Q(-1)), (Q(-1), Q(1)), d],
        ):
            curves.extend([list(edge) for edge in zip(chain, chain[1:])])
        test = guarded_trim(curves, (None, None), joins)
        self.assertTrue(test.inside((Q(1, 2), Q(3, 4), Q(0), Q(1, 4))))
        self.assertTrue(test((Q(2), Q(3), Q(0), Q(1))))
        self.assertFalse(test.inside((0, 0, delta, delta)))
        self.assertFalse(test((0, 0, delta, delta)))

    def test_oriented_trim_matching(self):
        from wall_certificate import wire_joins, guarded_trim

        vertex = cq.Workplane().box(1, 1, 1).vertices().val().wrapped
        a, b, c, d = [(Q(i, 10**11), Q(0)) for i in (0, 8, 9, -8)]
        # First end can use either destination, the second can only use c.
        ends = [(p, vertex, sign) for p, sign in ((a, 1), (b, 1), (c, -1), (d, -1))]
        self.assertEqual(wire_joins(ends), [[d, a], [b, c]])
        # Four uses of the same vertex. Winding parity is independent
        # of which incoming arc continues into which outgoing arc.
        origin = (Q(0), Q(0))
        self.assertEqual(wire_joins([(origin, vertex, i) for i in (-1, 1, -1, 1)]), [])
        chains = []
        for sign in (1, -1):
            path = [origin, (Q(sign), Q(-1)), (Q(sign), Q(1)), origin]
            chains.extend(list(edge) for edge in zip(path, path[1:]))
        test = guarded_trim(chains, (None, None), [], verified_wire=True)
        self.assertTrue(test.inside((Q(1, 2), Q(3, 4), Q(0), Q(1, 4))))
        self.assertFalse(test.inside((0, 0, 0, 0)))
        self.assertFalse(test((0, 0, 0, 0)))

    def test_retained_wire_order(self):
        from OCP.TopAbs import TopAbs_FORWARD, TopAbs_EDGE
        from OCP.TopExp import TopExp_Explorer, TopExp
        from OCP.TopoDS import TopoDS
        from wall_certificate import (
            ordered_wire_joins,
            successor_joins,
            wire_joins,
            TRIM_JOIN_UV,
        )

        face = cq.Workplane().box(2, 2, 1).faces(">Z").val()
        wire = face.Wires()[0]
        uses = []
        walk = TopExp_Explorer(wire.wrapped, TopAbs_EDGE)
        while walk.More():
            edge = TopoDS.Edge_s(walk.Current())
            direction = 1 if edge.Orientation() == TopAbs_FORWARD else -1

            def end(v, sign):
                return tuple(map(Q, cq.Vertex(v).toTuple()[:2])), v, sign

            uses.append(
                (
                    edge,
                    end(TopExp.FirstVertex_s(edge), direction),
                    end(TopExp.LastVertex_s(edge), -direction),
                )
            )
            walk.Next()
        self.assertEqual(ordered_wire_joins(wire, face, uses), [])
        self.assertIsNone(ordered_wire_joins(wire, face, uses[:-1]))
        self.assertIsNone(
            ordered_wire_joins(wire, face, [uses[i] for i in (0, 2, 1, 3)])
        )

        vertex = uses[0][1][1]
        h = TRIM_JOIN_UV
        a, b, c, d = [
            (h * x / 10, h * y / 10) for x, y in ((0, 0), (5, 0), (14, 9), (19, 9))
        ]
        first = ((a, vertex, 1), (d, vertex, -1))
        last = ((c, vertex, 1), (b, vertex, -1))
        uncertain = wire_joins([*first, *last])
        self.assertEqual(len(uncertain[0].component), 4)
        resolved = successor_joins([first, last])
        self.assertEqual(resolved, [[d, c], [b, a]])
        self.assertEqual(len(resolved[0].component), 2)
        self.assertIsNone(successor_joins([first, (first[0], last[1])]))

    def test_quartic_contact(self):
        from OCP.Geom import Geom_BezierSurface
        from OCP.TColgp import TColgp_Array2OfPnt
        from OCP.gp import gp_Pnt
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
        from wall_certificate import Patch, boundary_crossing, transverse_hit

        # z=12[(u²-1/2)²+(v²-1/2)²]. The diagonal chord has one
        # isolated real double contact in the trim, u=v=1/sqrt(2).
        controls = (3, 3, 1, -3, 3)
        grid = TColgp_Array2OfPnt(1, 5, 1, 5)
        for i, x in enumerate(controls):
            for j, y in enumerate(controls):
                grid.SetValue(i + 1, j + 1, gp_Pnt(i, j, x + y))
        surface = Geom_BezierSurface(grid)
        face = cq.Face(BRepBuilderAPI_MakeFace(surface, 1e-8).Face())
        self.assertTrue(face.isValid())
        net = [
            [tuple(map(Q, surface.Pole(i, j).Coord())) + (Q(1),) for j in range(1, 6)]
            for i in range(1, 6)
        ]
        patch = Patch(net, 1, trim=uv_exclusion(face), uv=tuple(map(Q, (0, 1, 0, 1))))

        def point(x, z=Q(0)):
            return [(Q(a), Q(a)) for a in (x, x, z)]

        self.assertTrue(boundary_crossing(point(-1), point(5), [patch], [1]))
        self.assertFalse(boundary_crossing(point(-1), point(2), [patch], [64]))
        gap = Q(-1, 10**12)
        self.assertFalse(
            boundary_crossing(point(-1, gap), point(5, gap), [patch], [64])
        )
        # A whole family of chords along the extruded quartic profile.
        strip = Patch(
            [
                [(Q(i), Q(j), Q(z), Q(1)) for j in (0, 4)]
                for i, z in enumerate(controls)
            ],
            2,
        )

        def end(x, z):
            return [(Q(x), Q(x)), (Q(1), Q(3)), (z, z)]

        self.assertTrue(transverse_hit(strip, end(-1, 0), end(5, 0)))
        self.assertFalse(transverse_hit(strip, end(-1, gap), end(5, gap)))

    def test_continuous_and_large_contact(self):
        from OCP.Geom import Geom_BezierSurface
        from OCP.TColgp import TColgp_Array2OfPnt
        from OCP.gp import gp_Pnt
        from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
        from wall_certificate import Patch, boundary_crossing, transverse_hit
        from math import comb, lcm

        def patch(rows):
            grid = TColgp_Array2OfPnt(1, len(rows), 1, len(rows[0]))
            for i, row in enumerate(rows, 1):
                for j, q in enumerate(row, 1):
                    grid.SetValue(i, j, gp_Pnt(*q))
            surface = Geom_BezierSurface(grid)
            face = cq.Face(BRepBuilderAPI_MakeFace(surface, 1e-8).Face())
            self.assertTrue(face.isValid())
            net = [
                [
                    tuple(map(Q, surface.Pole(i, j).Coord())) + (Q(1),)
                    for j in range(1, len(rows[0]) + 1)
                ]
                for i in range(1, len(rows) + 1)
            ]
            return Patch(
                net, 1, trim=uv_exclusion(face), uv=tuple(map(Q, (0, 1, 0, 1)))
            )

        # y=12(v²+v-1), z=y²/12. Every interior point on this
        # chord lies on the face at the irrational v=(sqrt(5)-1)/2.
        bent = patch(
            [
                [(x, y, z) for y, z in zip((-12, -9, -4, 3, 12), (12, 6, -2, -6, 12))]
                for x in (0, 1)
            ]
        )

        def end(a, b, gap=Q(0)):
            return [(Q(a, 10), Q(b, 10)), (Q(0), Q(0)), (gap, gap)]

        from wall_family import inspect

        for a, b, expected in (
            (end(1, 2), end(3, 4), True),
            (end(4, 4), end(2, 2), True),
            (end(-2, -2), end(0, 0), False),
            (end(1, 2, -Q(1, 10**12)), end(3, 4, -Q(1, 10**12)), False),
        ):
            report = inspect([bent], a, b)
            self.assertEqual(report["proven"], expected)
            if expected:
                self.assertTrue(report["attempts"][0]["uvRegions"])
        self.assertTrue(boundary_crossing(end(1, 2), end(3, 4), [bent], [1]))
        self.assertTrue(boundary_crossing(end(4, 4), end(2, 2), [bent], [1]))
        self.assertFalse(boundary_crossing(end(-2, -2), end(0, 0), [bent], [1]))
        gap = Q(-1, 10**12)
        self.assertFalse(boundary_crossing(end(1, 2, gap), end(3, 4, gap), [bent], [1]))

        # A genuine degree-18 factor (1+u^14) preserves the double
        # contact of the quartic and gives 19 x 5 homogeneous poles.
        n = 18
        scale = lcm(*(comb(n, k) for k in range(n + 1)))
        z = [
            sum(
                c * comb(i, k) * (scale // comb(n, k))
                for k, c in ((0, 1), (2, -4), (4, 4), (14, 1), (16, -4), (18, 4))
            )
            for i in range(n + 1)
        ]
        high = patch(
            [
                [(i, j, alt + w) for j, w in enumerate((3, 3, 1, -3, 3))]
                for i, alt in enumerate(z)
            ]
        )

        def line(t, h):
            return [(Q(a), Q(a)) for a in (18 * t, 4 * t, h)]

        from wall_family import prove

        hit = prove(high, line(0, 0), line(1, 0))
        self.assertTrue(hit.get("proven"), hit)
        self.assertEqual(hit["roots"][0]["multiplicity"], 2)
        self.assertTrue(boundary_crossing(line(0, 0), line(1, 0), [high], [1]))
        self.assertFalse(boundary_crossing(line(0, gap), line(1, gap), [high], [1]))
        strip = Patch(
            [[(Q(i), Q(j), Q(val), Q(1)) for j in (0, 4)] for i, val in enumerate(z)], 2
        )

        def section(x, h):
            return [(Q(x), Q(x)), (Q(1), Q(3)), (h, h)]

        self.assertTrue(transverse_hit(strip, section(-1, 0), section(19, 0)))
        self.assertFalse(transverse_hit(strip, section(-1, gap), section(19, gap)))

    def test_rational_trim(self):
        arcs = list(
            trim_segments([(Q(0), Q(0), Q(1)), (Q(2), Q(-2), Q(2)), (Q(2), Q(0), Q(1))])
        )
        self.assertEqual(arcs[7][-1], (1, Q(-2, 3)))
        outside = trim_hulls(arcs + [[(Q(2), Q(0)), (Q(0), Q(0))]])
        self.assertTrue(outside(tuple(map(Q, [0, 2, -2, -1]))))
        self.assertFalse(outside((Q(1), Q(1), Q(-1, 2), Q(-1, 2))))

    def test_adaptive_trim_parity(self):
        bow = [(Q(0), Q(0), Q(1)), (Q(2), Q(-2), Q(2)), (Q(2), Q(0), Q(1))]
        loop = list(trim_segments(bow, depth=0)) + [[(Q(2), Q(0)), (Q(0), Q(0))]]
        check = trim_hulls(loop)
        # In the unrefined hull, but below the lowest point at -2/3.
        self.assertTrue(check((Q(9, 10), Q(11, 10), Q(-4, 5), Q(-7, 10))))
        self.assertFalse(check((Q(1), Q(1), Q(-1, 2), Q(-1, 2))))
        self.assertFalse(check((Q(1), Q(1), Q(-2, 3), Q(-2, 3))))

    def test_trim_crossing_with_rotating_normal(self):
        from wall_certificate import Patch, boundary_crossing, strictly_outward

        # z=x². The direction (1,0,1) has normal projection 1-2x.
        net = [
            [tuple(map(Q, (x, y, z, 1))) for y in (-1, 1)]
            for x, z in [(-1, 1), (0, -1), (1, 1)]
        ]

        def trimmed(left):
            loop = [(left, -1), (2, -1), (2, 2), (left, 2)]
            trim = trim_hulls(
                [
                    [tuple(map(Q, a)), tuple(map(Q, b))]
                    for a, b in zip(loop, loop[1:] + loop[:1])
                ]
            )
            return Patch(net, 1, trim=trim, uv=tuple(map(Q, (0, 1, 0, 1))))

        p = trimmed(-1)

        def end(x):
            return [(Q(x), Q(x)), (Q(-1, 20), Q(1, 20)), (x + Q(1, 2), x + Q(1, 2))]

        a, b = end(-3), end(3)
        for k in (-1, 1):
            self.assertFalse(strictly_outward(p, [(k, k), (0, 0), (k, k)]))
        self.assertTrue(boundary_crossing(a, b, [p], [128]))
        self.assertTrue(boundary_crossing(b, a, [p], [128]))

        # Tangency at x=1/3, not a dyadic subdivision boundary.
        def tangent(x, gap=Q(0)):
            z = Q(2, 3) * x - Q(1, 9) - gap
            return [(Q(x), Q(x)), (Q(-1, 20), Q(1, 20)), (z, z)]

        self.assertTrue(boundary_crossing(tangent(-3), tangent(3), [p], [1]))
        self.assertFalse(
            boundary_crossing(
                tangent(-3, Q(1, 10**12)), tangent(3, Q(1, 10**12)), [p], [128]
            )
        )
        # Trim away x < 1/5, including the sole intersection.
        cropped = trimmed(Q(3, 5))
        self.assertEqual(cropped.trim_children[0].uv[1], Q(3, 5))
        self.assertEqual(cropped.trim_children[1].net[0][0][0], Q(1, 5))
        self.assertFalse(boundary_crossing(a, b, [cropped], [128]))
        self.assertFalse(boundary_crossing(a, b, [p], [0]))

    def test_extruded_spline_with_trim(self):
        plate = (
            cq.Workplane("XZ")
            .moveTo(0, 0)
            .lineTo(8, 0)
            .lineTo(8, 2)
            .spline([(6, 2.3), (4, 2), (2, 2.3), (0, 2)], includeCurrent=True)
            .close()
            .extrude(8)
        )
        plate = plate.cut(cq.Workplane().center(4, -4).circle(1.5).extrude(4))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "free.step"
            cq.exporters.export(plate, str(path))
            patches = load_step(path)
            self.assertEqual(
                certify(patches, 1.0, material=True)["status"], "certified"
            )
            self.assertEqual(
                certify(patches, 2.1, material=True)["status"], "unresolved"
            )

    def test_frustum(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "frustum.step"
            cq.exporters.export(cq.Solid.makeCone(4, 2, 5), str(path))
            patches = load_step(path)
            self.assertEqual(certify(patches, 0.24)["status"], "certified")
            self.assertEqual(certify(patches, 5.01)["status"], "unresolved")

    def test_annular_void(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "ring.step"
            for offset in [0, 0.35]:
                ring = cq.Workplane().circle(3).center(offset, 0).circle(2).extrude(3)
                cq.exporters.export(cq.Workplane().box(12, 12, 12).cut(ring), str(path))
                a = load_step(path)
                result = certify(a, 1.1, material=True, oblique=True)
                self.assertEqual(result["status"], "certified")
                self.assertGreater(result["annularExclusions"], 0)
                self.assertEqual(
                    certify(a, 3.1, material=True, budget=100)["status"], "unresolved"
                )
            from wall_certificate import outside_midpoints

            def box(x):
                return [(Q(i), Q(i)) for i in (x, 0, 1)]

            self.assertTrue(outside_midpoints(box(2.5), box(2.75), a, [5000]))
            self.assertFalse(outside_midpoints(box(-1), box(1), a, [5000]))
            self.assertFalse(outside_midpoints(box(2), box(4), a, [5000]))

    def test_off_grid_torus(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "thin-torus.step"
            ring = cq.Solid.makeTorus(4, 0.08)
            cq.exporters.export(cq.Workplane().box(14, 14, 14).cut(ring), str(path))
            patches = load_step(path)
            a, b = [(Q(0), Q(0))] * 3, [(Q(6), Q(6)), (Q(0), Q(0)), (Q(0), Q(0))]
            self.assertFalse(
                any(
                    outside_midpoints(a, b, patches, [50000], Q(k, 8))
                    for k in range(1, 8)
                )
            )
            self.assertTrue(crosses_void(a, b, patches, [50000]))
            self.assertFalse(crosses_void(a, b, patches, [1]))

    def test_ring_void(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "torus.step"
            ring = cq.Solid.makeTorus(4, 0.5)
            cq.exporters.export(cq.Workplane().box(14, 14, 14).cut(ring), str(path))
            patches = load_step(path)
            self.assertEqual(len(patches.rings), 1)

            def pt(x):
                return [(x, x), (Q(0), Q(0)), (Q(0), Q(0))]

            a, b = pt(Q(-16, 3)), pt(Q(16, 3))
            self.assertFalse(outside_midpoints(a, b, patches, [50000]))
            self.assertTrue(crosses_void(a, b, patches, [50000]))
            self.assertFalse(crosses_void(pt(Q(-2)), pt(Q(2)), patches, [50000]))
            for oblique in (False, True):
                result = certify(patches, 1.1, oblique=oblique, material=True)
                self.assertEqual(result["status"], "certified")
                self.assertGreater(result["torusVoidExclusions"], 0)
            self.assertEqual(certify(patches, 1.1, budget=100)["status"], "unresolved")
            self.assertEqual(
                certify(patches, 2.6, budget=100, material=True)["status"], "unresolved"
            )

    def test_thin_void_between_sample_stations(self):
        from wall_certificate import in_cavity, cuts_void_cell

        cell = [[(Q(101, 1000), Q(102, 1000)), (Q(-1), Q(1)), (Q(-1), Q(1))]]

        def box(x, half=Q(0)):
            return [(x - half, x + half), (Q(0), Q(0)), (Q(0), Q(0))]

        for a, b in ((0, 1), (1, 0)):
            self.assertTrue(in_cavity(box(a), box(b), cell))
            left, right = box(a, Q(1, 100)), box(b, Q(1, 100))
            self.assertFalse(in_cavity(left, right, cell))
            self.assertTrue(cuts_void_cell(left, right, cell))
            self.assertFalse(
                cuts_void_cell(left, right, [[cell[0][0], (1, 2), (-1, 1)]])
            )
        self.assertFalse(in_cavity(box(0), box(Q(101, 1000)), cell))

    def test_nonconvex(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "slot.step"
            # L-shaped closed cavity. A chord across the notch can be material.
            hole = (
                cq.Workplane("XY")
                .polyline([(0, 0), (3, 0), (3, 1), (1, 1), (1, 3), (0, 3)])
                .close()
                .extrude(4)
            )
            cq.exporters.export(cq.Workplane().box(12, 12, 12).cut(hole), str(path))
            patches = load_step(path)
            self.assertGreater(len(patches.cells), 1)
            from wall_certificate import in_cavity

            def point(x, y):
                return [(Q(v), Q(v)) for v in (x, y, 0.5)]

            self.assertFalse(in_cavity(point(1, 2), point(2, 1), patches.cells))
            self.assertTrue(in_cavity(point(0, 2), point(1, 2), patches.cells))
            proof = certify(patches, 1.1, material=True)
            self.assertGreater(proof["nonconvexExclusions"], 0)
            self.assertEqual(proof["status"], "certified")
            self.assertEqual(
                certify(patches, 2.1, material=True)["status"], "unresolved"
            )

    def test_nonconvex_diagonal(self):
        # Chord from (1+e,1,0) to (1,1+e,1) stays in material except its
        # endpoints, despite both ends lying on the same cavity.
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "shallow.step"
            hole = (
                cq.Workplane("XY")
                .polyline([(0, 0), (3, 0), (3, 1), (1, 1), (1, 3), (0, 3)])
                .close()
                .extrude(1)
            )
            cq.exporters.export(cq.Workplane().box(12, 12, 12).cut(hole), str(path))
            self.assertEqual(
                certify(load_step(path), 1.1, material=True)["status"], "unresolved"
            )

    def test_rounded_reentrant_cavity_below_saddle(self):
        def section(y, side):
            return cq.Wire.makePolygon(
                [
                    cq.Vector(x, y, z)
                    for x, z in [
                        (-5, 0),
                        (5, 0),
                        (5, 2 + side * 0.4),
                        (-5, 2 - side * 0.4),
                    ]
                ],
                close=True,
            )

        block = cq.Solid.makeLoft([section(-5, -1), section(5, 1)], ruled=True)
        cut = (
            cq.Workplane()
            .workplane(offset=0.65)
            .polyline([(-2, -2), (2, -2), (2, -1), (-1, -1), (-1, 2), (-2, 2)])
            .close()
            .extrude(0.5)
            .edges()
            .fillet(0.18)
            .val()
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "saddle.step"
            block.cut(cut).exportStep(str(path))
            result = certify(load_step(path), 0.55, material=True, budget=50000)
            self.assertEqual(result["status"], "certified")
            self.assertFalse(result["conditionalOnOcctSide"])

    def test_limiting_normal_cones(self):
        from wall_certificate import Patch, strictly_outward, norm_lower

        # (u², 2u-u², v) has rotating normal (2-2u, -2u, 0).
        net = [
            [tuple(map(Q, (x, y, z, 1))) for z in (0, 1)]
            for x, y in [(0, 0), (0, 1), (1, 1)]
        ]
        patch = Patch(net, 1)
        self.assertEqual(norm_lower(patch.normal), 0)
        direction = [(Q(x), Q(x)) for x in (1, -1, 0)]
        self.assertTrue(strictly_outward(patch, direction))
        self.assertFalse(strictly_outward(Patch(net, 1, True), direction))
        self.assertFalse(strictly_outward(patch, [(0, 1), (-1, -1), (0, 0)]))

        # Tangent at u=0 but inward at every u>0.
        self.assertFalse(
            strictly_outward(patch, [(0, 0), (1, 1), (0, 0)], allow_tangent=True)
        )

        # Degree-six representation of (u, uv, 0) collapses at u=0.
        pole = Patch(
            [[(Q(i, 6), Q(i * j, 36), Q(0), Q(1)) for j in range(7)] for i in range(7)],
            2,
        )
        for region in (pole, *pole.children):
            self.assertGreater(region.normal[2][0], 0)

    def test_exterior_section(self):
        from wall_certificate import exterior_section, proven_void

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "rounded.step"
            hole = (
                cq.Workplane()
                .polyline([(0, 0), (5, 0), (5, 2), (2, 2), (2, 5), (0, 5)])
                .close()
                .extrude(3)
                .edges()
                .fillet(0.3)
            )
            cq.exporters.export(cq.Workplane().box(14, 14, 14).cut(hole), str(path))
            patches = load_step(path)

            def box(x, y):
                return [(Q(x), Q(x)), (Q(y), Q(y)), (Q(1), Q(1))]

            from wall_certificate import outward_family, Patch

            # Slide along the planar part of the cavity. A displacement
            # towards the material, however small, must remain a candidate.
            def strip(x, y):
                return Patch(
                    [
                        [(Q(i), Q(y), Q(z), Q(1)) for z in (1, 2)]
                        for i in (x, x + Q(1, 8))
                    ],
                    1,
                    reverse=True,
                )

            start = strip(3, 0)
            self.assertTrue(outward_family(start, strip(4, 0), patches, [50000], Q(2)))
            self.assertFalse(
                outward_family(start, strip(4, Q(-1, 10**8)), patches, [50000], Q(2))
            )
            self.assertFalse(outward_family(start, strip(4, 0), patches, [0], Q(2)))

            a, b = box(4, 0), box(4, 2)
            # The half section y=3.5 is in material. The eighth
            # section y=0.875 crosses the L cavity before re-entry.
            end = box(4, 7)
            self.assertFalse(exterior_section(a, end, patches, Q(8), [50000]))
            from wall_certificate import boundary_crossing

            self.assertTrue(boundary_crossing(a, end, patches, [4096]))
            self.assertFalse(boundary_crossing(a, b, patches, [4096]))
            self.assertFalse(boundary_crossing(box(4, 2), box(2, 4), patches, [4096]))
            self.assertTrue(proven_void(a, end, patches, Q(8), [50000]))
            self.assertTrue(exterior_section(a, b, patches, Q(21, 10), [50000]))
            self.assertFalse(exterior_section(a, b, patches, Q(21, 10), [1]))
            self.assertFalse(
                exterior_section(box(4, 2), box(2, 4), patches, Q(3), [50000])
            )

    def test_void(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "void.step"
            for hole in [cq.Workplane().box(1, 1, 1), cq.Workplane().sphere(0.5)]:
                cq.exporters.export(cq.Workplane().box(10, 10, 10).cut(hole), str(path))
                patches = load_step(path)
                self.assertEqual(certify(patches, 1.1)["status"], "unresolved")
                result = certify(patches, 1.1, material=True)
                self.assertGreater(result["convexVoidExclusions"], 0)
                self.assertEqual(result["status"], "certified")
                self.assertEqual(
                    certify(patches, 4.6, material=True)["status"], "unresolved"
                )

    def test_uv(self):
        frame = cq.Workplane().rect(10, 10).rect(4, 4).extrude(1).faces(">Z").val()
        self.assertIsNotNone(uv_exclusion(frame))
        curves = [
            [(Q(0), Q(0)), (Q(1), Q(-1)), (Q(2), Q(0))],
            [(Q(2), Q(0)), (Q(2), Q(2))],
            [(Q(2), Q(2)), (Q(0), Q(2))],
            [(Q(0), Q(2)), (Q(0), Q(0))],
        ]
        check = trim_hulls(curves)
        self.assertFalse(check((Q(1), Q(1), Q(-1, 2), Q(-1, 2))))
        self.assertFalse(check((Q(1), Q(1), Q(1), Q(1))))
        self.assertTrue(check((Q(1), Q(1), Q(-2), Q(-2))))
        self.assertIsNone(trim_hulls(curves[:-1]))

    def test_slanted_hull(self):
        a, b, c = (Q(0), Q(0)), (Q(4), Q(4)), (Q(0), Q(4))
        test = trim_hulls([[a, (Q(2), Q(1)), b], [b, c], [c, a]])
        self.assertTrue(test((Q(3), Q(4), Q(0), Q(1))))
        # Inside the chord strip but strictly outside the control triangle.
        self.assertTrue(test((Q(1), Q(1), Q(1, 4), Q(1, 4))))
        self.assertFalse(test((Q(1), Q(1), Q(1, 2), Q(1, 2))))
        self.assertFalse(test((Q(2), Q(2), Q(1), Q(1))))
        self.assertFalse(test((Q(1), Q(1), Q(3), Q(3))))

    def test_ring(self):
        with tempfile.TemporaryDirectory() as root:
            step = Path(root) / "ring.step"
            cq.Solid.makeTorus(8, 1).exportStep(str(step))
            patches = load_step(step)
            self.assertTrue(patches[0].torus)
            self.assertEqual(certify(patches, 0.25)["status"], "certified")
            self.assertEqual(certify(patches, 2.1)["status"], "unresolved")


class ExactSpline(unittest.TestCase):
    def test_weighted_multiple_spans(self):
        from OCP.TColgp import TColgp_Array2OfPnt
        from OCP.TColStd import (
            TColStd_Array2OfReal,
            TColStd_Array1OfReal,
            TColStd_Array1OfInteger,
        )
        from OCP.Geom import Geom_BSplineSurface
        from OCP.gp import gp_Pnt
        from wall_certificate import exact_spline_patches
        from math import comb, dist

        xyz = TColgp_Array2OfPnt(1, 6, 1, 4)
        weights = TColStd_Array2OfReal(1, 6, 1, 4)
        for i in range(1, 7):
            for j in range(1, 5):
                xyz.SetValue(i, j, gp_Pnt(i, j, i * j % 4))
                weights.SetValue(i, j, 1 + i * j / 30)

        def array(kind, values):
            a = kind(1, len(values))
            for i, x in enumerate(values, 1):
                a.SetValue(i, x)
            return a

        knots = array(TColStd_Array1OfReal, [0.0, 0.375, 1.0])
        mult = lambda x: array(TColStd_Array1OfInteger, x)
        s = Geom_BSplineSurface(
            xyz,
            weights,
            knots,
            knots,
            mult([4, 2, 4]),
            mult([3, 1, 3]),
            3,
            2,
            False,
            False,
        )
        pieces = list(exact_spline_patches(s))
        self.assertEqual(len(pieces), 4)

        def basis(n, i, t):
            return comb(n, i) * t**i * (1 - t) ** (n - i)

        for net, (a, b, c, d) in pieces:
            for u, v in [(Q(0), Q(1)), (Q(1, 3), Q(2, 5)), (Q(1), Q(0))]:
                h = [
                    sum(
                        basis(3, i, u) * basis(2, j, v) * p[k]
                        for i, row in enumerate(net)
                        for j, p in enumerate(row)
                    )
                    for k in range(4)
                ]
                expected = s.Value(
                    float(a + (b - a) * u), float(c + (d - c) * v)
                ).Coord()
                self.assertLess(dist(expected, [float(x / h[3]) for x in h[:3]]), 1e-12)
        self.assertEqual(pieces[0][0][-1], pieces[2][0][0])

    def test_all_spline_bore_after_step(self):
        from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert

        plate = cq.Workplane().box(10, 8, 2).faces(">Z").workplane().hole(3).val()
        shape = cq.Shape.cast(BRepBuilderAPI_NurbsConvert(plate.wrapped, True).Shape())
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "bore.step"
            cq.exporters.export(shape, str(path))
            self.assertEqual(
                {
                    f.geomType()
                    for f in cq.importers.importStep(str(path)).val().Faces()
                },
                {"BSPLINE"},
            )
            patches = load_step(path)
            result = certify(patches, 1.99, material=True, budget=50000)
            self.assertEqual(result["status"], "certified")
            self.assertFalse(result["conditionalOnOcctSide"])
            self.assertEqual(
                certify(patches, 2.01, material=True, budget=50000)["status"],
                "unresolved",
            )


class PeriodicSurface(unittest.TestCase):
    def test_both_seams_and_unclamped_ends(self):
        from OCP.Geom import Geom_ToroidalSurface
        from OCP.GeomConvert import GeomConvert
        from OCP.gp import gp_Ax3
        from wall_certificate import exact_spline_patches
        from math import comb, dist

        def evaluate(s):
            pieces = list(exact_spline_patches(s))
            self.assertEqual(len(pieces), 9)
            for net, (a, b, c, d) in pieces:
                for u, v in [(Q(0), Q(1)), (Q(1, 3), Q(2, 5)), (Q(1), Q(0))]:

                    def basis(n, i, t):
                        return comb(n, i) * t**i * (1 - t) ** (n - i)

                    h = [
                        sum(
                            basis(s.UDegree(), i, u) * basis(s.VDegree(), j, v) * p[k]
                            for i, row in enumerate(net)
                            for j, p in enumerate(row)
                        )
                        for k in range(4)
                    ]
                    expected = s.Value(
                        float(a + (b - a) * u), float(c + (d - c) * v)
                    ).Coord()
                    self.assertLess(
                        dist(expected, [float(x / h[3]) for x in h[:3]]), 1.0e-12
                    )

        s = GeomConvert.SurfaceToBSplineSurface_s(Geom_ToroidalSurface(gp_Ax3(), 3, 1))
        self.assertTrue(s.IsUPeriodic() and s.IsVPeriodic())
        evaluate(s)
        s.IncreaseDegree(4, 3)
        evaluate(s)
        s.SetUNotPeriodic()
        evaluate(s)
        s.SetVNotPeriodic()
        evaluate(s)

    def test_periodic_lift_and_rational_crop(self):
        from wall_certificate import lifted_trim, trim_interval

        pts = [(Q(9), Q(0)), (Q(11), Q(0)), (Q(11), Q(2)), (Q(9), Q(2))]
        outside = lifted_trim(
            [[p, q] for p, q in zip(pts, pts[1:] + pts[:1])], (Q(10), None)
        )
        self.assertFalse(outside((Q(0), Q(1, 2), Q(1), Q(3, 2))))
        self.assertFalse(outside((Q(1), Q(2), Q(1), Q(3, 2))))
        self.assertTrue(outside((Q(2), Q(8), Q(1), Q(3, 2))))
        curve = [(Q(0), Q(0), Q(1)), (Q(2), Q(4), Q(2)), (Q(2), Q(0), Q(1))]
        part = trim_interval(curve, Q(1, 4), Q(3, 4))
        for t, pt in [(Q(1, 4), part[0]), (Q(3, 4), part[-1])]:
            self.assertEqual(
                pt,
                tuple(
                    (1 - t) ** 2 * a + 2 * t * (1 - t) * b + t**2 * c
                    for a, b, c in zip(*curve)
                ),
            )
