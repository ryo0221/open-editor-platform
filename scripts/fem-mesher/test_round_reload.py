"""A protected patch must remain on the boundary after STEP serialization."""

from importlib import import_module
import unittest

import cadquery as cq
import numpy as np

rounding = import_module("round-auto")


class ProtectedBoundary(unittest.TestCase):
    def reload(self, z):
        solid = cq.Solid.makeBox(2, 2, 2)
        vertices = np.array([[0, 0, z], [1, 0, z], [0, 1, z]], float)
        # Repeat the index triple for the independent Euler count check.
        faces = np.array([[0, 1, 2], [0, 2, 1]])
        report, _ = rounding.export(
            solid, dict(edges=0), vertices, faces, [0], 1, 8, 0, False
        )
        return report["stepAudit"]

    def test_boundary(self):
        audit = self.reload(0)
        self.assertEqual(audit["protectedTriangles"], 1)
        self.assertAlmostEqual(audit["maxAreaErrorMm2"], 0)
        self.assertAlmostEqual(audit["retainedVolumeRatio"], 1)

    def test_interior_not_protected(self):
        with self.assertRaisesRegex(ValueError, "保護面"):
            self.reload(1)
