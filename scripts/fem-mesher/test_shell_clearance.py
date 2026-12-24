import unittest
import numpy as np
from shell_clearance import shell_gap


class ClearanceTest(unittest.TestCase):
    def setUp(self):
        self.triangles = np.arange(12).reshape(2, 6)
        a = np.array(
            [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0.5, 0, 0], [0.5, 0.5, 0], [0, 0.5, 0]],
            float,
        )
        self.nodes = np.vstack([a, a + [0, 0, 0.24]])

    def test_swept(self):
        for travel in [0, 0.23, 0.24, 0.3]:
            shift = np.zeros_like(self.nodes)
            shift[:6, 2] = travel
            if travel < 0.24:
                self.assertEqual(shell_gap(self.nodes, self.triangles, shift), 2)
            else:
                with self.assertRaisesRegex(ValueError, "triangles 0, 1"):
                    shell_gap(self.nodes, self.triangles, shift)

    def test_quadratic_interior(self):
        shift = np.zeros_like(self.nodes)
        shift[3:6, 2] = 0.19
        with self.assertRaisesRegex(ValueError, "contact"):
            shell_gap(self.nodes, self.triangles, shift)

    def test_connected_groove(self):
        # Bridge both patches along one side to form a single component.
        nodes = np.vstack([self.nodes, [0, 0, 0.12], [0.5, 0, 0.12], [1, 0, 0.12]])
        tri = np.vstack([self.triangles, [0, 1, 6, 3, 13, 12], [1, 7, 6, 14, 9, 13]])
        shift = np.zeros_like(nodes)
        self.assertEqual(shell_gap(nodes, tri, shift), 1)
        shift[2, 2] = 0.25
        with self.assertRaisesRegex(ValueError, "contact"):
            shell_gap(nodes, tri, shift)

    def test_shared_edge_fold(self):
        nodes = np.vstack([self.nodes[:6], [0, -1, 0], [0.5, -0.5, 0], [0, -0.5, 0]])
        tri = np.array([[0, 1, 2, 3, 4, 5], [1, 0, 6, 3, 8, 7]])
        shift = np.zeros_like(nodes)
        self.assertEqual(shell_gap(nodes, tri, shift), 1)
        shift[6:, 1] = [2, 1, 1]
        with self.assertRaisesRegex(ValueError, "seam"):
            shell_gap(nodes, tri, shift)

    def test_shared_vertex_overlap(self):
        nodes = np.vstack([self.nodes[:6], -self.nodes[1:6]])
        tri = np.array([[0, 1, 2, 3, 4, 5], [0, 6, 7, 8, 9, 10]])
        self.assertEqual(shell_gap(nodes, tri, np.zeros_like(nodes)), 1)
        with self.assertRaisesRegex(ValueError, "seam"):
            shell_gap(nodes, tri, -2 * nodes * (np.arange(11) >= 6)[:, None])

    def test_split(self):
        self.nodes[:, 2] += self.nodes[:, 0]
        self.assertEqual(
            shell_gap(self.nodes, self.triangles, np.zeros_like(self.nodes)), 2
        )
        with self.assertRaisesRegex(ValueError, "budget"):
            shell_gap(self.nodes, self.triangles, np.zeros_like(self.nodes), budget=1)


if __name__ == "__main__":
    unittest.main()
