"""Force-control second variation for the full (unreduced) swept prism.

At fixed unit grip speed s = +/-1, minimize k+2s p'z+z'Az over free
displacements and irreversible damage increments. Positive definiteness of A
also covers the zero grip-speed subspace. A dual feasible multiplier gives
a *lower* bound, whereas only a feasible, zero-slope direction can disprove
stability. No sign is inferred from failure of either test.
"""

import numpy as np
from scipy import sparse as sp
from scipy.linalg import cholesky_banded, cho_solve_banded


def factor(A, order):
    # Reorder displacement and damage variables together by axial plane.
    T = sp.tril(A[order][:, order], format="coo")
    rows = T.row - T.col
    ab = np.zeros((int(rows.max()) + 1, len(order)), order="F")
    ab[rows, T.col] = T.data
    # Demand a margin against roundoff on the normalized Hessian.
    ab[0] -= 1.0e-9
    L = cholesky_banded(ab, lower=True, overwrite_ab=True)

    def solve(rhs):
        answer = np.empty_like(rhs)
        answer[order] = cho_solve_banded((L, True), rhs[order])
        return answer

    return solve


def bounds(K, B, H, free, grip, d, lower, gradient):
    fixed = (d == lower) & (gradient > 1.0e-6)
    critical = ~(fixed | (d >= 1))
    residual = float(np.max(abs(d - np.clip(d - gradient, lower, 1))))
    out = dict(
        criticalNodes=int(critical.sum()),
        kktResidual=residual,
        positiveCone=False,
        negativeAdmissible=False,
        lowerNPerMm=None,
        trialNPerMm=None,
        method="condensed grip",
    )
    if residual > 1.0e-6 or not critical.any():
        return out
    C = B[free][:, critical]
    A = sp.bmat([[K[free][:, free], C], [C.T, H[critical][:, critical]]], format="csr")
    p = np.r_[(K @ grip)[free], (B.T @ grip)[critical]]
    k = float(grip @ (K @ grip))
    scale = 1 / np.sqrt(A.diagonal())
    D = sp.diags(scale)
    A = (D @ A @ D).tocsr()
    p = p * scale
    dis = int(free.sum())
    order = np.argsort(np.r_[np.flatnonzero(free), 3 * np.flatnonzero(critical) + 2.5])
    try:
        solve = factor(A, order)
    except np.linalg.LinAlgError:
        return out
    out["fixedGripPositive"] = True
    tolerance = 1e-7 * max(1, k)

    def certificate(rhs):
        # The shifted solve makes this lower bound conservative. Bound its
        # algebraic error by completing the square with A >= 1e-9 I.
        z = solve(-rhs)
        mismatch = A @ z + rhs
        bound = k + z @ (rhs + mismatch) - mismatch @ mismatch / 1.0e-9
        return float(bound), z

    bound, z = certificate(p)
    out["lowerNPerMm"] = bound
    if bound > tolerance:
        out["positiveCone"] = True
        return out
    # Search for a witness on the advancing nodes first. Clipping is
    # allowed for a trial, never for a stability lower bound.
    advancing = (d[critical] > lower[critical] + 1.0e-8) & (d[critical] < 1 - 1.0e-8)

    def witness(z, sign=1):
        z = z.copy()
        z[dis:] = np.where(advancing, np.maximum(0, z[dis:]), 0)
        slope = (scale[dis:] * z[dis:]) @ gradient[critical]
        value = float(k + z @ (A @ z + 2 * sign * p))
        if abs(slope) <= 1.0e-5 and (
            out["trialNPerMm"] is None or value < out["trialNPerMm"]
        ):
            out.update(
                trialNPerMm=value,
                slopeN=float(slope),
                negativeAdmissible=value < -tolerance,
            )
        return out["negativeAdmissible"]

    if witness(z):
        return out
    # Improve the feasible direction and the dual bound separately. For
    # unloading, the reflection of an admissible damage rate is not admissible.
    lower_bounds = []
    for sign in (1, -1):
        rhs = sign * p
        w = z * sign
        best = bound
        for _ in range(12):
            g = A @ w + rhs
            lock = np.r_[np.zeros(dis, bool), w[dis:] - g[dis:] <= 0]
            multiplier = np.where(lock, np.maximum(0, g), 0)
            dual, _ = certificate(rhs - multiplier)
            best = max(best, dual)
            if best > tolerance:
                break
            ids = order[~lock[order]]
            w.fill(0.0)
            w[ids] = factor(A, ids)(-rhs)[ids]
            if witness(w, sign):
                return out
            if (w[dis:] >= 0).all() and ((A @ w + rhs)[lock] >= 0).all():
                g = A @ w + rhs
                dual, _ = certificate(rhs - np.where(lock, np.maximum(0, g), 0))
                best = max(best, dual)
                break
        lower_bounds.append(best)
    out.update(
        lowerNPerMm=float(min(lower_bounds)),
        positiveCone=bool(min(lower_bounds) > tolerance),
    )
    return out


def tangent(
    K, H, free, grip, d, lower, gradient, uc, dc, dx, G, N, weight, r, intact, strain, E
):
    n = dc.shape[1]
    DN = np.tile(G, (len(dx) // len(G), 1, 1, 1))
    DN[:, :, :, 0] /= dx[:, None, None]
    stress = strain.transpose(0, 2, 1, 3)
    force = DN @ stress
    coef = -2 * E * (1 - 1.0e-7) * dx[:, None] * weight * r * r * intact
    mixed = (coef[:, :, None] * force.reshape(len(dc), len(N), 3 * n)).transpose(
        0, 2, 1
    ) @ N
    B = sp.coo_matrix(
        (
            mixed.ravel(),
            (np.repeat(uc, n, axis=1).ravel(), np.tile(dc, (1, 3 * n)).ravel()),
        ),
        shape=(len(free), len(d)),
    ).tocsr()
    return bounds(K, B, H, free, grip, d, lower, gradient)
