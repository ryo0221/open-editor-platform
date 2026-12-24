import unittest
import numpy as np
from cohesive_contour import contour
from front_report import connectivity


class Contour(unittest.TestCase):
    def test_overlap(self):
        pts = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 1.0]])
        tri = np.array([[0, 1, 2]])
        x, y = pts[:, :2].T
        result = contour(tri, pts, x - 0.4, y - 0.4)
        self.assertEqual(connectivity(result), [(0, [1, 1])])
        self.assertEqual(len(result), 2)
        self.assertIn([0.4, 0.4, 0.4], result[0])

    def test_two_disjoint_fronts(self):
        pts = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 1.0]])
        tri = np.array([[0, 1, 2]])
        x, y = pts[:, :2].T
        self.assertEqual(len(contour(tri, pts, x - 0.6, y - 0.6)), 2)
        self.assertEqual(len(contour(tri, pts, x - 0.6, x - 0.6)), 1)
        self.assertEqual(contour(tri, pts, x - 0.6, 0.6 - x), [])
