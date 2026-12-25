"""Small algebraic controls independent of a particular STEP fixture."""

import unittest

import numpy as np
from scipy import sparse as sp

from swept_phase import scatter, band_system
from swept_section import check_section_map, grid
from swept_tangent import bounds


class Sweep(unittest.TestCase):
    def test_tied_dofs(self):
        # Distinct local entries map to one equation on the diagonal.
        connect = np.array([[0, 1, 1, 2], [2, 3, 4, 4]])
        free = np.array([False, True, True, True, False])
        grip = np.array([0.0, 0, 0, 0, 1])
        rng = np.random.default_rng(24)
        a = rng.normal(size=(2, 4, 4))
        local = a.transpose(0, 2, 1) @ a + np.eye(4)
        K = sum(
            np.eye(5)[ids].T @ elem @ np.eye(5)[ids]
            for ids, elem in zip(connect, local)
        )
        i, j = np.tril_indices(4)
        v = local[:, i, j]
        np.testing.assert_allclose(scatter(connect, 5)(v).toarray(), K)
        u = 0.7 * grip
        F = band_system(connect, 5, free, grip)(v, 0.7, u)
        np.testing.assert_allclose((K @ u)[free], 0, atol=1.0e-14)
        self.assertAlmostEqual(F, (K @ u)[-1])

    def test_full_jacobian(self):
        tri = np.array([[0, 0], [1, 0], [0, 1], [0.5, 0], [0.5, 0.5], [0, 0.5]])
        check_section_map(tri[None])
        # A small inversion at the origin lies between quadrature stations.
        tri[3, 0] = 0.249
        with self.assertRaisesRegex(ValueError, "folded"):
            check_section_map(tri[None])

    def test_caps_and_material_interface(self):
        for kind in ("sector", "prism"):
            x = grid([2, 10, 21], 8, 0.6, dict(kind=kind, band=8))
            self.assertTrue(np.all(np.diff(x) > 0))
            self.assertTrue({2, 7.4, 8, 8.6, 10, 21} <= set(x))
            with self.assertRaises(ValueError):
                grid([2, 10, 21], 10, 0.6, dict(kind=kind, band=8))

    def test_grip_condensation(self):
        # Analytic Hessian K with fixed-grip equilibrium u_free=grip/2.
        # After condensation, the tangent is 3/2 - b^2 for d>=0.
        def sign(b, grad=0, locked=False):
            return bounds(
                sp.csr_matrix([[2.0, -1], [-1, 2]]),
                sp.csr_matrix([[0.0], [-b]]),
                sp.eye(1, format="csr"),
                np.array([True, False]),
                np.array([0.0, 1]),
                np.array([0.0 if locked else 0.25]),
                np.zeros(1),
                np.array([grad]),
            )

        stable = sign(1.0)
        self.assertTrue(stable["positiveCone"])
        self.assertAlmostEqual(stable["lowerNPerMm"], 0.5, places=7)
        for b in (-2.0, 2.0):
            fail = sign(b)
            self.assertTrue(fail["negativeAdmissible"])
            self.assertAlmostEqual(fail["trialNPerMm"], -2.5, places=7)
        self.assertFalse(sign(2.0, grad=0.1)["negativeAdmissible"])
        self.assertFalse(sign(2.0, grad=0.1, locked=True)["negativeAdmissible"])
