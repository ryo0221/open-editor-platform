"""Exercise the boundary map independently of the editor and the PDE solve."""

from pathlib import Path
from runpy import run_path
import tempfile
import unittest
import numpy as np

study = run_path(str(Path(__file__).with_name("study-step.py")))
contract = study["contract"]


class BoundaryTests(unittest.TestCase):
    def test_guard_fade_is_physical_and_refinement_invariant(self):
        fade = study["fade_protected"]
        boxes = [[0, 0, 0, 1, 1, 1], [5, 0, 0, 6, 1, 1]]
        axis = np.linspace(0, 6, 25)
        xyz = np.column_stack((axis, np.full((25, 2), 0.5)))
        values = fade(xyz, boxes, 2.0)
        np.testing.assert_array_equal(values[::2], fade(xyz[::2], boxes, 2.0))
        np.testing.assert_array_equal(values[::4], [0, 0, 0.5, 1, 0.5, 0, 0])
        # The gradient vanishes at the protected face and far edge.
        eps = 1e-6
        near = fade(np.array([[1 + eps, 0, 0], [3 - eps, 0, 0]]), boxes, 2.0)
        self.assertLess(near[0], eps**2)
        self.assertLess(abs(near[1] - 1), eps**2)
        with self.assertRaises(ValueError):
            fade(xyz, boxes, 0)

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.mesh = Path(root.name) / "sample.msh"
        self.nodes = np.array(
            [
                [0, 0, 0],
                [4, 0, 0],
                [0, 4, 4],
                [2, 0, 0],
                [2, 2, 2],
                [0, 2, 2],
            ],
            float,
        )
        self.mesh.write_text(
            "$Nodes\n6\n"
            + "".join(f"{i} {x} {y} {z}\n" for i, (x, y, z) in enumerate(self.nodes, 1))
            + "$EndNodes\n$Elements\n1\n1 9 2 1 7 1 2 3 4 5 6\n$EndElements\n"
        )

    def test_interior_and_ends(self):
        maximum = contract(self.mesh, 0.3, [])
        moved = np.loadtxt(self.mesh, skiprows=2, max_rows=6)[:, 1:] - self.nodes
        np.testing.assert_array_equal(moved[[0, 1, 2, 5]], 0)
        self.assertAlmostEqual(np.linalg.norm(moved, axis=1).max(), maximum)
        self.assertGreater(maximum, 0)
        for i in range(41):
            for j in range(41 - i):
                a, b = i / 40, j / 40
                c = 1 - a - b
                shape = np.array(
                    [
                        a * (2 * a - 1),
                        b * (2 * b - 1),
                        c * (2 * c - 1),
                        4 * a * b,
                        4 * b * c,
                        4 * c * a,
                    ]
                )
                self.assertLessEqual(np.linalg.norm(shape @ moved), 0.3)

    def test_rejects_immobile_faces_and_unknown_limit(self):
        with self.assertRaisesRegex(ValueError, "no movable surface"):
            contract(self.mesh, 0.1, [(None, [7])])
        with self.assertRaisesRegex(ValueError, "boundary limit"):
            contract(self.mesh, 0.2, [])


if __name__ == "__main__":
    unittest.main()
