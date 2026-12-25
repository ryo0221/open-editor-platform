import unittest
import gmsh
import numpy as np
from bulk_phase import align_boxes


class AxialGrid(unittest.TestCase):
    def test_rotated_axis(self):
        gmsh.initialize()
        try:
            m = gmsh.model
            m.add("coupon")
            tag = m.occ.addBox(0, 0, 0, 8, 4, 4)
            m.occ.synchronize()
            rotation = np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]])
            phase = dict(
                fitCaps=True, axialSizeMm=8 / 14, seeds=[dict(normal=[0, 1, 0])]
            )
            align_boxes(m, [(3, tag)], 0.5, phase, rotation)
            m.mesh.generate(1)
            for _, edge in m.getEntities(1):
                length = m.occ.getMass(1, edge)
                self.assertEqual(
                    len(m.mesh.getNodes(1, edge, includeBoundary=True)[0]),
                    15 if length == 8 else 9,
                )
        finally:
            gmsh.finalize()
