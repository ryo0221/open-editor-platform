"""Free coating tips remain attached to one elastic core after a sudden opening."""

import numpy as np
from scipy import sparse as sp
from scipy.sparse.linalg import factorized
from contact_search import require


def transient(a, b, A, area, n, offset, kn, kt, cfg):
    dt, steps, density, zeta = [
        cfg[k] for k in ("dtSeconds", "steps", "massTPerMm2", "dampingRatio")
    ]
    require(
        type(steps) is int
        and 0 < steps <= 512
        and 0 < density < 1
        and 0 <= zeta <= 1
        and 0 < dt < 1
        and dt * np.sqrt(max(kn, kt) / density) <= 0.25,
        "release parameters",
    )
    fa, fb = a.free, b.free
    size = fa.sum() + fb.sum() + 3 * len(n)
    require(max(fa.sum() + 3 * len(n), fb.sum()) <= 12000, "release size")
    base = sp.block_diag(
        [a.K[fa][:, fa], b.K[fb][:, fb], sp.csr_matrix((3 * len(n),) * 2)], format="csr"
    )
    B = sp.hstack(
        [
            -sp.kron(A, sp.eye(3), format="csr")[:, fa],
            sp.csr_matrix((3 * len(n), fb.sum())),
            sp.eye(3 * len(n)),
        ],
        format="csr",
    )
    nn = n[:, :, None] * n[:, None, :]

    def blocks(x, y):
        block = area[:, None, None] * (y * np.eye(3) + (x - y) * nn)
        return sp.bsr_matrix(
            (block, np.arange(len(n)), np.arange(len(n) + 1)), shape=(3 * len(n),) * 2
        )

    spring = B.T @ blocks(kn, kt) @ B
    C = (
        B.T
        @ blocks(2 * zeta * np.sqrt(kn * density), 2 * zeta * np.sqrt(kt * density))
        @ B
    )
    K = base + spring
    masses = np.r_[a.mass[fa], b.mass[fb], np.repeat(area * density, 3)]
    require(np.isfinite(masses).all() and min(masses) > 0, "mass")
    M = sp.diags(masses)
    if cfg.get("consistentMass"):

        def consistent(core):
            # Each nodal lump contains V*rho/4 per incident tetrahedron.
            cells = core.cells
            m0 = core.elementMass
            data = m0[:, None, None] * (np.ones((4, 4)) + np.eye(4)) / 20
            scalar = sp.coo_matrix(
                (
                    data.ravel(),
                    (
                        np.repeat(cells, 4, axis=1).ravel(),
                        np.tile(cells, (1, 4)).ravel(),
                    ),
                ),
                shape=(len(core.u),) * 2,
            )
            full = sp.kron(scalar, sp.eye(3), format="csr")
            require(
                np.allclose(
                    np.asarray(full.sum(axis=1)).ravel(), core.mass, atol=1e-20
                ),
                "mass consistency",
            )
            return full[core.free][:, core.free]

        M = sp.block_diag(
            [consistent(a), consistent(b), sp.diags(np.repeat(area * density, 3))],
            format="csr",
        )
    u = np.r_[a.u.ravel()[fa], b.u.ravel()[fb], (A @ a.u + offset).ravel()]
    v = np.zeros(size)
    # Separation disconnects the stationary core from the moving core and tips.
    operator = (M + dt * C / 2 + dt**2 * K / 4).tocsc()
    stationary = np.arange(fa.sum(), fa.sum() + fb.sum())
    moving = np.r_[0 : fa.sum(), fa.sum() + fb.sum() : size]
    require(operator[stationary][:, moving].nnz == 0, "release still coupled")
    blocks = [(i, factorized(operator[i][:, i].tocsc())) for i in (stationary, moving)]

    def solve(rhs):
        out = np.empty_like(rhs)
        for indices, inverse in blocks:
            out[indices] = inverse(rhs[indices])
        return out

    initial = u @ (K @ u) / 2
    history = []
    loss = 0.0
    cut = int(fa.sum() + fb.sum())
    for i in range(steps + 1):
        U = u @ (base @ u) / 2
        W = u @ (spring @ u) / 2
        kinetic = (M @ v) * v / 2
        err = initial - U - W - kinetic.sum() - loss
        require(
            np.isfinite(err) and abs(err) < 1e-7 * max(initial, 1e-12),
            "coupled release residual",
        )
        history.append(
            dict(
                seconds=i * dt,
                bulkNmm=U,
                coatingNmm=W,
                bulkKineticNmm=kinetic[:cut].sum(),
                tipKineticNmm=kinetic[cut:].sum(),
                dissipatedNmm=loss,
                residualNmm=err,
            )
        )
        if i == steps:
            break
        mid = solve(M @ v - dt / 2 * (K @ u))
        loss += dt * mid @ (C @ mid)
        u += dt * mid
        v = 2 * mid - v
    return dict(
        history=history,
        initialNmm=initial,
        safety=None,
        scope="fixed grips, initially at rest, detached coating remains bonded to moving core, no reimpact",
    )
