"""Check conformity and surface orientation independently of the FEM solver."""

from itertools import combinations
import unittest
import numpy as np
from vertex_layers import layers


class VertexLayers(unittest.TestCase):
    def test_two_adjacent_stars(self):
        points = np.array([[0.0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, -1]])
        mesh = dict(
            nodes=points,
            tets=[[0, 1, 2, 3], [0, 2, 1, 4]],
            triangles=[
                [0, 1, 3],
                [0, 3, 2],
                [1, 2, 3],
                [0, 4, 1],
                [0, 2, 4],
                [2, 1, 4],
            ],
        )
        for level in layers(mesh, points[0], 0.4, 4):
            x = level["nodes"].reshape(-1, 3)
            t = level["tets"].reshape(-1, 4)
            surface = level["triangles"].reshape(-1, 3)
            faces = np.vstack([t[:, key] for key in combinations(range(4), 3)])
            unique, counts = np.unique(
                np.sort(faces, axis=1), axis=0, return_counts=True
            )
            self.assertLessEqual(counts.max(), 2)
            self.assertCountEqual(
                map(tuple, unique[counts == 1]), map(tuple, np.sort(surface, axis=1))
            )
            z = x[t]
            det = np.linalg.det(z[:, 1:] - z[:, :1])
            self.assertTrue((det > 0).all())
            self.assertAlmostEqual(det.sum(), 2)
            a, b, c = x[surface].transpose(1, 0, 2)
            normal = np.cross(b - a, c - a)
            self.assertTrue(((normal * (a - [0.25, 0.25, 0])).sum(1) > 0).all())


if __name__ == "__main__":
    unittest.main()
