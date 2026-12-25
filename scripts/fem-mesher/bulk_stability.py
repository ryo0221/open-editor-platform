"""Local force-control second variation for small bonded AT2 studies."""

import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import splu


def cone_test(R, w, v, advancing, gradient, tol):
    """Sufficient lower bound on nonnegative damage increments and feasible trials."""
    # R-N positive definite and N entrywise nonnegative imply strict
    # copositivity. Recheck the eigenvalue after each projection. A failed
    # search is inconclusive. Never discard damage DOFs in the lower bound.
    A = R
    lower = float(w[0])
    best = None
    if lower < -tol:
        # Search the advancing face of the cone, keeping only admissible
        # directions. A negative result is a witness, not an eigenvalue.
        mask = np.flatnonzero(advancing)
        if len(mask):
            Q = R[np.ix_(mask, mask)]
            lam, U = np.linalg.eigh(Q)
            if lam[0] < -tol:
                for sign in (-1, 1):
                    z = np.maximum(sign * U[:, 0], 0)
                    for _ in range(100):
                        length = np.linalg.norm(z)
                        if length < 1e-10:
                            break
                        z /= length
                        q = Q @ z
                        value = float(z @ q)
                        if abs(z @ gradient[mask]) <= 1e-6 and (
                            best is None or value < best
                        ):
                            best = value
                        z = np.maximum(0, z - q / max(1e-12, lam[-1]))
        if best is None or best >= -tol:
            # Project alternately onto the PSD cone and matrices <= R.
            A = R.copy()
            target = max(tol * 10, abs(w[0]) * 0.01)
            for _ in range(32):
                neg = w < target
                A = np.minimum(R, A + (v[:, neg] * (target - w[neg])) @ v[:, neg].T)
                A = np.minimum(R, (A + A.T) / 2)
                w, v = np.linalg.eigh(A)
                lower = max(lower, float(w[0]))
                if lower > tol:
                    break
    # A seed can leave a basis function supported on a tiny sliver.
    # A positive diagonal congruence preserves the nonnegative cone.
    # Test the PSD minorant A <= R, translating its normalized lower
    # bound back to the original Euclidean norm. Do not scale KKT tests.
    scaled = False
    if 0 < lower <= tol and (best is None or best >= -tol):
        candidate = A
        diagonal = np.diag(candidate)
        if np.min(diagonal) > 0:
            scale = 1 / np.sqrt(diagonal)
            spectrum = np.linalg.eigvalsh((candidate * scale) * scale[:, None])
            if spectrum[0] > 1e-8 * max(1.0, abs(spectrum[-1])):
                scaled = True
                lower = float(spectrum[0] * np.min(diagonal))
    return dict(
        equilibratedBound=scaled,
        coneLowerNmm=lower,
        positiveCone=bool(lower > tol or scaled),
        negativeAdmissible=bool(best is not None and best < -tol),
        trialNmm=best,
    )


def spectrum(K, B, H, free, grip, advancing, gradient, d=None, lower=None):
    # Condense equilibrium variables and the single free grip amplitude.
    # An unrestricted positive minimum is sufficient for positive curvature.
    # A negative eigenvector must also satisfy irreversibility and stationarity.
    ids = np.flatnonzero(free)
    T = sp.hstack(
        [sp.eye(len(free), format="csc")[:, ids], sp.csc_matrix(grip[:, None])],
        format="csc",
    )
    factor = splu((T.T @ K @ T).tocsc(), permc_spec="MMD_AT_PLUS_A")
    C = (T.T @ B).toarray()
    R = H.toarray() - C.T @ factor.solve(C)
    R = (R + R.T) / 2
    w, v = np.linalg.eigh(R)
    tol = 1e-8 * max(1.0, float(np.max(abs(w))))
    result = dict(
        minEigenNmm=float(w[0]),
        positiveCurvature=bool(w[0] > tol),
        negativeAdmissible=False,
        trialNmm=None,
    )
    if d is not None:
        # A strict positive first derivative at the irreversible lower bound
        # precludes that coordinate from a zero-slope direction. Include
        # uncertain multipliers and all free nodes in the curvature bound.
        fixed = (d == lower) & (gradient > 1e-6)
        critical = ~(fixed | (d >= 1))
        projected = d - np.clip(d - gradient, lower, 1)
        residual = float(np.max(np.abs(projected)))
        result.update(kktResidual=residual, criticalNodes=int(critical.sum()))
        if not critical.any() or residual > 1e-6:
            return result
        R = R[np.ix_(critical, critical)]
        advancing = advancing[critical]
        gradient = gradient[critical]
        w, v = np.linalg.eigh(R)
    result.update(cone_test(R, w, v, advancing, gradient, tol))
    return result


def mixed_block(dof, tet, K0, u, M, intact, n):
    force = np.einsum("tij,tj->ti", K0, u[dof])
    scale = -2 * (1 - 1e-7) * np.einsum("tij,tj->ti", M, intact)
    return sp.coo_matrix(
        (
            (force[:, :, None] * scale[:, None, :]).ravel(),
            (np.repeat(dof, 4, axis=1).ravel(), np.tile(tet, (1, 12)).ravel()),
        ),
        shape=(3 * n, n),
    ).tocsr()


def onset_window(travel, history):
    """First adjacent sampled positive/negative pair under force control."""
    for i, row in enumerate(history[1:], 1):
        right = (row.get("trialWork") or {}).get("spectrum") or {}
        if right.get("negativeAdmissible"):
            left = (history[i - 1].get("trialWork") or {}).get("spectrum") or {}
            if not left.get("positiveCone"):
                return None
            return dict(
                indices=[i - 1, i],
                travelMm=[float(travel[i - 1]), float(travel[i])],
                reactionsN=[float(history[j]["reactionN"]) for j in (i - 1, i)],
                scope="discrete sign change only; force limit and mesh convergence unresolved",
            )
    return None
