"""Balance transverse nodal motion on the original quadratic tetrahedra."""

import numpy as np
from scipy.optimize import brentq


def volume(points, cells):
    # Five-point degree-three tetrahedral rule integrates det(J) exactly for P2.
    grad = np.vstack((-np.ones(3), np.eye(3)))
    edges = [(0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3)]
    nodes = points[cells]

    def jacobian_sum(b):
        d = np.vstack(
            [(4 * b[:, None] - 1) * grad]
            + [4 * (b[i] * grad[j] + b[j] * grad[i]) for i, j in edges]
        )
        return np.linalg.det(d.T @ nodes).sum()

    off = sum(jacobian_sum((1 + 2 * e) / 6) for e in np.eye(4))
    return (0.45 * off - 0.8 * jacobian_sum(np.full(4, 0.25))) / 6


def balanced(points, cells, shift, limit, peak):
    target = volume(points, cells)

    def move(k):
        delta = shift * [1, 1, -k]
        return delta * (limit / peak(delta))

    k = brentq(lambda k: volume(points + move(k), cells) - target, 0.05, 10)
    return move(k)
