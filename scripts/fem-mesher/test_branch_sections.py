import unittest
import numpy as np
from branch_sections import profile
from itertools import permutations


class Sections(unittest.TestCase):
    def test_fork(self):
        for h in [1, 0.5, 0.25]:
            shape = (int(6 / h) + 1, int(5 / h) + 1, 2)
            points = np.indices(shape).reshape(3, -1).T * h
            index = np.arange(len(points)).reshape(shape)
            cells = []
            for base in np.ndindex(*(v - 1 for v in shape)):
                for axes in permutations(np.eye(3, dtype=int)):
                    cells.append(
                        [
                            index[tuple(v)]
                            for v in base
                            + np.vstack(([0, 0, 0], np.cumsum(axes, axis=0)))
                        ]
                    )
            x, y, z = points.T
            damage = ((y <= 1) | (abs(x - 3) >= 2)).astype(float)
            r = profile(points, cells, damage, [0, 1, 0], [0.1, 0.8, 2.1, 4.7])
            self.assertEqual(r["components"], [1, 1, 2, 2])
            self.assertEqual(r["bands"], [[[1, 1]], [[1, 2]], [[1, 1], [1, 1]]])

    def test_island(self):
        x = np.vstack(([0, 0, 0], np.eye(3)))
        args = (x, [[0, 1, 2, 3]], [0, 0, 1, 0], [0, 1, 0])
        self.assertEqual(profile(*args, [0, 0.94, 1.1])["bands"], [[], [[0, 0]]])
        self.assertEqual(profile(*args, [0, 0.96, 1.1])["components"], [0, 1, 0])
        with self.assertRaises(ValueError):
            profile(*args, [1, 0])

    def test_resplit_and_bypass(self):
        from branch_sections import junctions

        first = [({0}, {0, 1}), ({1}, {2})]
        resplit = [({0}, {0, 1}), ({1}, {2}), ({2}, {3})]
        bypass = [({2}, {0, 1}), ({1}, {2}), ({0}, {3})]
        self.assertNotEqual(junctions([first, resplit]), junctions([first, bypass]))
        self.assertEqual(junctions([first, resplit]), junctions([first, resplit[::-1]]))
