"""Exercise the boundary map independently of the editor and the PDE solve."""

from pathlib import Path
from runpy import run_path
import tempfile
import unittest
import numpy as np

contract = run_path(str(Path(__file__).with_name("study-step.py")))["contract"]


class BoundaryTests(unittest.TestCase):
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
