import unittest
import numpy as np
from contact_patch import integrate


class TestPatch(unittest.TestCase):
    def test_clipped_right_triangle(self):
        p = np.array([[0, 0, 0], [0, 3, 4], [2, 0, 0]])
        triangles = np.array([[0, 1, 2]])

        def solve(q):
            return integrate(triangles, 3, list(range(len(q))), p, np.array(q, float))

        full = solve([2, 2, 2])
        self.assertAlmostEqual(full["areaMm2"], 5)
        self.assertAlmostEqual(full["integratedPressureN"], 10)
        self.assertAlmostEqual(full["pressureL2MPaMm"] ** 2, 20)
        part = solve([1, -1, -1])
        self.assertAlmostEqual(part["areaMm2"], 1.25)
        self.assertAlmostEqual(part["integratedPressureN"], 1.25 / 3)
        self.assertAlmostEqual(part["pressureL2MPaMm"] ** 2, 1.25 / 6)
        self.assertAlmostEqual(solve([1, 1, -1])["areaMm2"], 3.75)
        self.assertFalse(solve([1, 1])["complete"])

    def test_zero_pressure_vertex(self):
        p = np.array([[0.0, 0, 0], [1, 0, 0], [0, 1, 0]])
        triangles = np.array([[0, 1, 2]])

        def solve(q, points=p):
            return integrate(triangles, 3, [0, 1, 2], points, np.array(q, float))

        # One vertex exactly on the boundary: the whole triangle carries pressure.
        for q in ([1, 0, 1], [0, 1, 1], [1, 1, 0]):
            full = solve(q)
            self.assertTrue(full["complete"], q)
            self.assertEqual(len(full["pressureTriangles"]), 1)
            self.assertAlmostEqual(full["areaMm2"], 0.5)
            self.assertAlmostEqual(full["integratedPressureN"], 1 / 3)
        for q in ([1, 0, 0], [0, 1, 0], [0, 0, 1]):
            one = solve(q)
            self.assertAlmostEqual(one["areaMm2"], 0.5)
            self.assertAlmostEqual(one["integratedPressureN"], 1 / 6)
        # A zero vertex beside a negative one: the cut runs from that vertex.
        for q in ([1, 0, -1], [-1, 1, 0], [0, -1, 1]):
            half = solve(q)
            self.assertAlmostEqual(half["areaMm2"], 0.25)
            self.assertAlmostEqual(half["integratedPressureN"], 0.25 / 3)
        self.assertAlmostEqual(solve([1, 1, 1])["integratedPressureN"], 0.5)
        # A triangle that was degenerate to begin with is still refused.
        flat = np.array([[0.0, 0, 0], [1, 0, 0], [2, 0, 0]])
        for q in ([1, 0, 1], [1, 1, 1]):
            self.assertEqual(
                solve(q, flat),
                dict(complete=False, reason="degenerate pressure triangle"),
            )

    def test_series_rejects_incomplete_and_changed_material(self):
        from contact_convergence import study_pair

        def report(h):
            return dict(
                sources=[dict(material={"E": 180})],
                settings={
                    "surfaceLayer": {"sizeMm": h, "elasticCores": {"sizeMm": 2 * h}}
                },
                history=[
                    dict(
                        pose=[0, 0, 0, 0],
                        pairs=[
                            dict(
                                surfaceLayer={
                                    "sites": [1],
                                    "deformedPatch": dict(
                                        complete=True,
                                        areaMm2=1,
                                        integratedPressureN=1,
                                        pressureL2MPaMm=1,
                                    ),
                                }
                            )
                        ],
                    )
                ],
            )

        a, b = report(0.4), report(0.3)
        self.assertEqual(study_pair(a, b)["maxRelative"]["areaMm2"], 0)
        patch = a["history"][0]["pairs"][0]["surfaceLayer"]["deformedPatch"]
        patch["areaMm2"] = 1.0201
        self.assertGreater(study_pair(a, b)["maxRelative"]["areaMm2"], 0.02)
        patch["areaMm2"] = 1
        missing = report(0.3)
        missing["history"][0]["pairs"][0]["surfaceLayer"]["sites"] = []
        with self.assertRaisesRegex(ValueError, "vanished"):
            study_pair(a, missing)
        b["sources"][0]["material"]["E"] = 181
        with self.assertRaises(ValueError):
            study_pair(a, b)
        b = report(0.3)
        b["history"][0]["pairs"][0]["surfaceLayer"]["deformedPatch"]["complete"] = False
        with self.assertRaises(ValueError):
            study_pair(a, b)

    def test_spatial_pressure(self):
        from surface_compare import compare

        def patch(offset, scale=1.0):
            points = (
                np.array([[0.0, 0.0, 0.0], [1.0, 2.0, 3.0], [1.0, 0.0, 2.0]]) + offset
            )
            return integrate(
                np.array([[0, 1, 2]]),
                3,
                [0, 1, 2],
                points,
                scale * np.array([1.0, -1.0, 2.0]),
            )

        base = patch(0)
        self.assertLess(compare(base, patch(0), 0.02), 1e-10)
        self.assertAlmostEqual(compare(base, patch(0, 1.2), 0.02), 0.2)
        self.assertAlmostEqual(compare(base, patch(3), 0.02), 1.0)
        with self.assertRaises(ValueError):
            compare(base, dict(complete=False), 0.02)
