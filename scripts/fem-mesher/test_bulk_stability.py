import json
import unittest
import numpy as np
from scipy import sparse
from scipy.optimize import brentq
from bulk_stability import spectrum


class Curvature(unittest.TestCase):
    def test_diagonal_congruence(self):
        from bulk_stability import cone_test

        for value in (1e-10, -1e-10):
            R = np.diag([value, 1.0])
            result = cone_test(
                R, *np.linalg.eigh(R), np.ones(2, bool), np.zeros(2), 1e-8
            )
            self.assertEqual(result["positiveCone"], value > 0)

    def test_sign_change_requires_adjacent_samples(self):
        from bulk_stability import onset_window

        def sample(positive=False, negative=False):
            return dict(
                reactionN=2,
                trialWork=dict(
                    spectrum=dict(positiveCone=positive, negativeAdmissible=negative)
                ),
            )

        h = [{}, sample(True), sample(negative=True)]
        self.assertEqual(onset_window([0, 0.1, 0.2], h)["indices"], [1, 2])
        h.insert(2, sample())
        self.assertIsNone(onset_window([0, 0.1, 0.2, 0.3], h))

    def test_unilateral_direction(self):
        # 1 free coordinate plus grip, coupled through grip only.
        def check(active, gradient):
            return spectrum(
                sparse.eye(2),
                sparse.csr_matrix([[0.0], [2.0]]),
                sparse.eye(1),
                np.array([True, False]),
                np.array([0.0, 1.0]),
                np.array([active]),
                np.array([gradient]),
            )

        self.assertAlmostEqual(check(True, 0.0)["trialNmm"], -3.0)
        self.assertFalse(check(False, 0.0)["negativeAdmissible"])
        self.assertFalse(check(True, 1.0)["negativeAdmissible"])

    def test_irreversible_projection(self):
        # Negative unrestricted mode proportional to (1,-1) cannot advance.
        result = spectrum(
            sparse.eye(2),
            sparse.csr_matrix([[0.0, 0.0], [1.0, -1.0]]),
            1.5 * sparse.eye(2),
            np.array([True, False]),
            np.array([0.0, 1.0]),
            np.ones(2, bool),
            np.zeros(2),
        )
        self.assertLess(result["minEigenNmm"], 0)
        self.assertFalse(result["negativeAdmissible"])


def uniform_limit(report):
    """First loss of tangent stiffness on the homogeneous AT2 branch only."""
    E, G, ell, A, L, k = 200000.0, 0.02, 1.5, 16.0, 16.0, 1e-7
    a = 1 - k
    t = brentq(lambda x: k + a * (1 - 3 * x) / (1 + x) ** 3, 0, 1)
    strain = np.sqrt(t * G / (a * E * ell))
    force = A * E * strain * (k + a / (1 + t) ** 2)
    assert abs(report["peakN"] / force - 1) < 1e-5
    signs = [r["trialWork"]["spectrum"] for r in report["history"][1:]]
    assert all(r["positiveCurvature"] for r in signs[:15])
    assert signs[16]["negativeAdmissible"]
    assert (
        report["settings"]["path"][15][0]
        < L * strain
        < report["settings"]["path"][17][0]
    )
    return dict(
        homogeneousForceLimitN=force,
        gripMm=L * strain,
        computedPeakN=report["peakN"],
        scope="synthetic unseeded uniform tension only",
    )


if __name__ == "__main__":
    import sys

    for line in sys.stdin:
        if line.startswith("{"):
            print(json.dumps(uniform_limit(json.loads(line))))
