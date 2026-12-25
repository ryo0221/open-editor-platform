from importlib import import_module
import cadquery as cq
import unittest

arc = import_module("round-auto").arc_candidates


class Arc(unittest.TestCase):
    def test_extrema(self):
        for x, expected in [(0, 1), (1.6, 1.2), (3, None)]:
            edge = cq.Edge.makeCircle(1, (x, 2, 0))
            values = [
                d
                for t, d in arc(
                    edge, cq.Vector(), cq.Vector(1, 0, 0), cq.Vector(0, 1, 0), 1
                )
            ]
            from trim_setback import projected

            estimate = projected(
                edge, cq.Vector(), cq.Vector(1, 0, 0), cq.Vector(0, 1, 0), 1
            )
            if expected is None:
                self.assertIsNone(estimate)
                self.assertFalse(values)
            else:
                self.assertAlmostEqual(min(values), expected)
                self.assertLessEqual(abs(estimate[1] - expected), estimate[2] + 1e-12)
                self.assertLessEqual(estimate[2], 1e-6)

    def test_trim(self):
        upper = cq.Edge.makeCircle(1, (0, 2, 0), angle1=0, angle2=180)
        values = [
            d
            for t, d in arc(
                upper, cq.Vector(), cq.Vector(1, 0, 0), cq.Vector(0, 1, 0), 2
            )
        ]
        self.assertAlmostEqual(min(values), 2)

    def test_spline_trim(self):
        from trim_setback import projected

        v = cq.Vector
        edge = cq.Edge.makeBezier([v(-1, 2, 0), v(0, -1, 0), v(1, 3, 0)])
        # y=2-6t+7t^2, x=2t-1. Closest point t=3/7.
        for half, exact in [(1, 5 / 7), (0.1, 2 - 6 * 0.45 + 7 * 0.45**2)]:
            x, width, gap = projected(edge, v(), v(1, 0, 0), v(0, 1, 0), half)
            self.assertLessEqual(abs(x), half)
            self.assertTrue(width - gap - 1e-14 <= exact <= width + 1e-14)
            self.assertLessEqual(gap, 1e-6)
        self.assertIsNone(projected(edge, v(), v(1, 0, 0), v(0, 1, 0), 1, budget=0))

    def test_tangent_distance(self):
        from line_setback import line_shortage

        v = cq.Vector
        axis = cq.Edge.makeLine(v(0, 0, 0), v(5, 0, 0))

        def candidate(p, q, r=50):
            return line_shortage(
                axis, cq.Edge.makeLine(v(*p), v(*q)), v(0, 0, 1), v(0, 1, 0), r
            )

        for p, q, t, gap in [
            ((-3, 6, 0), (9, 18, 0), 0, 9),
            ((3, 9, 0), (3, 15, 0), 3, 9),
            ((4, 9, 0), (4.00000001, 10, 0), 4, 9),
        ]:
            for a, b in [(p, q), (q, p)]:
                result = candidate(a, b)
                self.assertAlmostEqual(result["pointMm"][0], t)
                self.assertAlmostEqual(result["availableMm"], gap)
                self.assertAlmostEqual(result["shortageMm"], 41)
                self.assertLess(result["uncertaintyMm"], 1.0e-12)
                self.assertIsNone(candidate(a, b, gap))
