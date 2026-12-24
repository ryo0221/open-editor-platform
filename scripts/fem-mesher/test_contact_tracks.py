import unittest
import numpy as np
import gmsh
from contact_search import scan


class Tracks(unittest.TestCase):
    def test_rotated_box(self):
        gmsh.initialize()
        try:
            gmsh.option.setNumber("General.Terminal", 0)
            m = gmsh.model
            solids = [
                (3, m.occ.addSphere(0, 0, 0, 1)),
                (3, m.occ.addBox(1.1, -1, -1, 2, 2, 2)),
            ]
            m.occ.synchronize()
            poses = [[0, 0, 0, v] for v in (0, 90, 180, 270, 360)]
            config = dict(movingBody=1, pivot=[2.1, 0, 0], axis=[0, 0, 1], poses=poses)
            r = scan(
                m,
                solids,
                np.eye(3),
                np.zeros(3),
                dict(hash="a", joint=dict(hash="b"), assembly=config),
            )
            rows = [h["pairs"][0] for h in r["history"]]
            for i, row in enumerate(rows):
                self.assertAlmostEqual(row["distanceMm"], 0.1)
                self.assertEqual(len(row["nearestSourcePairs"]), 1)
                self.assertEqual(row["changedSourcePairs"], i > 0)
            tags = [row["nearestSourcePairs"][0][1] for row in rows]
            self.assertEqual(len(set(tags)), 4)
            self.assertEqual(tags[0], tags[-1])
        finally:
            gmsh.finalize()
