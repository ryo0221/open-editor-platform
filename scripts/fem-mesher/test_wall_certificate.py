import unittest
from fractions import Fraction as Q
from wall_certificate import Patch, certify


def patch(z, reverse, weight=1):
    # Quadratic trough along U, ruled along V. Middle pole controls the
    # unsampled interior. All four corners stay at z=1.
    net = []
    for x, height, w in [(0, 1, 1), (1, z, weight), (2, 1, 1)]:
        net.append([(Q(x * w), Q(y * w), Q(height * w), Q(w)) for y in (0, 1)])
    return Patch(net, 1, reverse)


class Bounds(unittest.TestCase):
    def test_quintic_pole(self):
        def surface(z, reverse):
            net = []
            for i in range(6):
                row = []
                for j in range(6):
                    w = Q(6 + i, 7) * Q(6 + j, 11)
                    row.append((w * i, w * i * j, w * z, w))
                net.append(row)
            return Patch(net, z, reverse)

        a, b = surface(0, False), surface(1, True)
        self.assertEqual(a.rays, {(0, 0, 1)})
        self.assertEqual(b.rays, {(0, 0, -1)})
        self.assertEqual(certify([a, b], Q(1), budget=3)["status"], "certified")
        self.assertEqual(certify([a, b], Q(101, 100), budget=5)["status"], "unresolved")

    def test_independent_projection_axes(self):
        from wall_certificate import common_cap, projected_cones

        a = [(1, 0, 0)]
        b = [(Q(-1, 5), 1, Q(k, 20)) for k in range(-2, 3)]
        self.assertFalse(common_cap(a, b, True))
        self.assertTrue(projected_cones(a, b, True))
        self.assertFalse(projected_cones(a, b + [(-1, 1, 0)], True))
        self.assertFalse(projected_cones(a, [(0, 1, 0), (0, -1, 0)], False))

    def test_common_cap(self):
        from wall_certificate import common_cap

        a, b = [(4, 5, 0)], [(4, -5, 0)]
        self.assertTrue(common_cap(a, b, True))
        self.assertFalse(common_cap(a, [(4, -6, 0)], True))
        self.assertFalse(common_cap(a, [(-4, -5, 0)], False))
        self.assertFalse(common_cap(a, [], False))

    def test_collapsed_rational_edge(self):
        # Polynomial and rational triangular patches parametrized by a square.
        for weight in (1, 3):

            def triangle(z, reverse):
                return Patch(
                    [
                        [
                            (Q(i * w), Q(i * j * w), Q(z * w), Q(w))
                            for j, w in enumerate((1, weight))
                        ]
                        for i in (0, 1)
                    ],
                    z,
                    reverse,
                )

            a, b = triangle(0, False), triangle(1, True)
            self.assertGreater(a.normal[2][0], 0)
            self.assertLess(b.normal[2][1], 0)
            self.assertEqual(certify([a, b], Q(1), budget=3)["status"], "certified")
            self.assertEqual(
                certify([a, b], Q(1001, 1000), budget=3)["status"], "unresolved"
            )

    def test_diagonal_edges(self):
        from wall_certificate import separated_hulls

        def strip(x, y, z):
            return Patch(
                [
                    [(Q(x + i + j), Q(y + i - j), Q(z), Q(1)) for j in range(2)]
                    for i in range(2)
                ],
                x,
            )

        a, b = strip(0, 0, 0), strip(2, -2, 1)
        # offset perpendicular to the diagonal edges is sqrt(2), plus 1 in Z.
        self.assertTrue(separated_hulls(a, b, Q(17, 10)))
        self.assertFalse(separated_hulls(a, b, Q(18, 10)))

    def test_oblique_control_projection(self):
        # Plane 3x - 4z = constant. Distance is exactly 4/5.
        def surface(off):
            return Patch(
                [
                    [
                        (Q(w * x), Q(w * y), w * (Q(3 * x, 4) + off), Q(w))
                        for y, w in ((0, 1), (1, 2))
                    ]
                    for x in (0, 4)
                ],
                off,
                bool(off),
            )

        pair = [surface(0), surface(1)]
        from wall_certificate import clear_parameters

        def point(z):
            return [(Q(x), Q(x)) for x in (2, 0, z)]

        # Both endpoints lie in the AABB. A parallel miss needs no subdivision.
        self.assertEqual(
            list(clear_parameters(point(2), point(3), pair[:1], [1])), [Q(1, 2)]
        )
        self.assertEqual(
            list(clear_parameters(point(1), point(2), pair[:1], [1])),
            [Q(1, 4), Q(3, 4)],
        )
        result = certify(pair, Q(4, 5), budget=3)
        self.assertEqual(result["status"], "certified")
        self.assertGreater(result["obliqueHullExclusions"], 0)
        self.assertEqual(certify(pair, Q(801, 1000), budget=3)["status"], "unresolved")

    def test_weighted_bicubic(self):
        # Nonuniform parameter speed on an inclined plane, exact normal direction.
        net = []
        for i in range(4):
            row = []
            for j in range(4):
                w = Q((i + 1) * (j + 2))
                row.append((i * w, j * w, (i - j) * w, w))
            net.append(row)
        normal = Patch(net, 0).normal
        self.assertLess(normal[0][1], 0)
        self.assertGreater(normal[1][0], 0)
        self.assertEqual(normal[1], normal[2])
        self.assertEqual(Patch(net, 0, True).normal[0], normal[2])

    def test_inward_chord(self):
        def plane(z, rev):
            return Patch(
                [[(Q(x), Q(y), Q(z), Q(1)) for y in (0, 1)] for x in (0, 1)], z, rev
            )

        void = [plane(0, False), plane(1, True)]
        material = [plane(0, True), plane(1, False)]
        self.assertEqual(certify(void, 1.1)["status"], "unresolved")
        self.assertGreater(certify(void, 1.1, inward=True)["exteriorExclusions"], 0)
        self.assertEqual(certify(material, 1.1, inward=True)["status"], "unresolved")

    def test_oblique(self):
        def plane(slope, offset, reverse):
            return Patch(
                [
                    [(Q(x), Q(y), Q(slope * x + offset), Q(1)) for y in (0, 1)]
                    for x in (0, 1)
                ],
                offset,
                reverse,
            )

        pair = [plane(0, 0, True), plane(3, 1, False)]
        self.assertEqual(certify(pair, 1.01)["status"], "certified")
        self.assertEqual(certify(pair, 1.01, oblique=True)["status"], "unresolved")
        self.assertEqual(certify(pair, 0.99, oblique=True)["status"], "certified")

    def test_hidden_thin_spot(self):
        # Center height 3/4. A corner-only test would pass 0.8.
        top = patch(Q(1, 2), False)
        base = Patch(
            [[(Q(x), Q(y), Q(0), Q(1)) for y in (0, 1)] for x in (0, 2)], 2, True
        )
        self.assertEqual(certify([top, base], 0.74)["status"], "certified")
        self.assertEqual(certify([top, base], 0.8)["status"], "unresolved")
        weighted = patch(Q(1, 2), False, 2)
        self.assertEqual(certify([weighted, base], 0.7)["status"], "unresolved")
        self.assertEqual(certify([weighted, base], 0.65)["status"], "certified")
        self.assertEqual(certify([top, base], 0.74, budget=1)["status"], "unresolved")


if __name__ == "__main__":
    unittest.main()
