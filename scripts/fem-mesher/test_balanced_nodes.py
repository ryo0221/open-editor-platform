"""Check quadratic volume integration independently of the mesher."""

import unittest
import numpy as np
from balanced_nodes import balanced, volume


class BalancedNodesTest(unittest.TestCase):
    def test_curved_and_compensated(self):
        corners = np.vstack((np.zeros(3), np.eye(3)))
        edges = [(0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3)]
        points = np.vstack(
            [corners] + [(corners[i] + corners[j]) / 2 for i, j in edges]
        )
        cells = np.arange(10).reshape(1, 10)
        self.assertAlmostEqual(volume(points, cells), 1 / 6)
        # z' = z(1+x) gives det(J) = 1+x with mean 5/4.
        points[:, 2] *= 1 + points[:, 0]
        self.assertAlmostEqual(volume(points, cells), 5 / 24)

        def peak(delta):
            return np.linalg.norm(delta, axis=1).max()

        delta = balanced(points, cells, points * [0, -1, -1], 0.1, peak)
        self.assertAlmostEqual(peak(delta), 0.1)
        self.assertAlmostEqual(volume(points + delta, cells), 5 / 24)
        self.assertLess(delta[2, 1], 0)
        self.assertGreater(delta[3, 2], 0)


if __name__ == "__main__":
    unittest.main()
