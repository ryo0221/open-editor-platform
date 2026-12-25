"""Directional second-order work along the last displacement increment.
Only a negative witness is informative, positive values do not prove stability.
"""

import numpy as np


def probe(
    K,
    du,
    ds,
    jump,
    n,
    area,
    opening,
    shear,
    damage,
    kn,
    kt,
    T,
    S,
    GI,
    GII,
    eta,
    spectrum=None,
):
    if ds <= 0 or np.min(opening) < -1e-11 or np.any(eta < 1):
        return None
    v = du / ds
    y = (jump @ v).reshape(-1, 3)
    x = (n * y).sum(axis=1)
    z = y - n * x[:, None]
    u = np.maximum(opening, 0)
    normal = kn * u * u
    tangential = kt * (shear * shear).sum(axis=1)
    g = normal + tangential
    b = np.sqrt(normal * kn / T**2 + tangential * kt / S**2)
    active = (b >= 1 - 1e-9) & (damage < 1)

    def gradient(x, z):
        db = np.zeros_like(b)
        rate = np.zeros_like(b)
        if active.any():
            a = active
            dn = 2 * kn * u * x
            dt = 2 * kt * (shear * z).sum(axis=1)
            dg = dn + dt
            db[a] = (dn[a] * kn[a] / T[a] ** 2 + dt[a] * kt[a] / S[a] ** 2) / (2 * b[a])
            mode = tangential[a] / g[a]
            gc = GI[a] + (GII[a] - GI[a]) * mode ** eta[a]
            dgc = (
                (GII[a] - GI[a])
                * eta[a]
                * mode ** (eta[a] - 1)
                * (dt[a] - mode * dg[a])
                / g[a]
            )
            r = g[a] / (2 * gc * b[a] ** 2)
            if np.any(r >= 1):
                return None
            dr = r * (dg[a] / g[a] - dgc / gc - 2 * db[a] / b[a])
            D = (1 - 1 / b[a]) / (1 - r)
            derivative = (db[a] / b[a] ** 2 + D * dr) / (1 - r)
            rate[a] = np.where(D >= damage[a] - 2e-7, derivative, 0)
        return rate

    rate = gradient(x, z)
    if rate is None:
        return None
    rate = np.maximum(0, rate)
    bulk = v @ (K @ v)
    interface = area @ (
        (1 - damage) * (kn * x * x + kt * (z * z).sum(axis=1))
        - rate * (kn * u * x + kt * (shear * z).sum(axis=1))
    )
    total = bulk + interface
    result = dict(
        bulkNPerMm=bulk,
        interfaceNPerMm=interface,
        totalNPerMm=total,
        negative=bool(total < -1e-7 * max(1, bulk, abs(interface))),
    )

    if spectrum is not None and opening.min() > 0:
        from scipy import sparse as sp
        from scipy.sparse.linalg import eigsh, ArpackNoConvergence

        free, load, machine = spectrum
        if not np.isfinite(machine) or machine < 0:
            raise ValueError("Invalid machine stiffness")
        if len(free) > 6000 or len(n) > 15000:
            raise ValueError("stability budget")
        # Symmetric work Hessian. Drop positive eigenparts of the
        # damage correction for a lower bound under unilateral unloading.
        grad = np.stack(
            [gradient(n[:, i], np.eye(3)[i] - n * n[:, i, None]) for i in range(3)],
            axis=1,
        )
        traction = (kn * u)[:, None] * n + kt[:, None] * shear
        damage_term = -traction[:, :, None] * grad[:, None, :]
        vals, vecs = np.linalg.eigh((damage_term + damage_term.transpose(0, 2, 1)) / 2)
        correction = (vecs * np.minimum(0, vals)[:, None, :]) @ vecs.transpose(0, 2, 1)
        frozen = (1 - damage)[:, None, None] * (
            kt[:, None, None] * np.eye(3)
            + (kn - kt)[:, None, None] * n[:, :, None] * n[:, None, :]
        )
        H = sp.bsr_matrix(
            (
                (frozen + correction) * area[:, None, None],
                np.arange(len(n)),
                np.arange(len(n) + 1),
            ),
            shape=(3 * len(n),) * 2,
        )
        # Free nodal variations plus the imposed grip direction.
        P = sp.coo_matrix(
            (
                np.r_[np.ones(len(free)), v[load]],
                (
                    np.r_[free, load],
                    np.r_[np.arange(len(free)), np.full(len(load), len(free))],
                ),
            ),
            shape=(len(v), len(free) + 1),
        ).tocsr()
        H = P.T @ (K + jump.T @ H @ jump) @ P + sp.diags(
            np.r_[np.zeros(len(free)), machine]
        )
        try:
            eig, mode = eigsh(
                (H + H.T) * 0.5,
                k=1,
                which="SA",
                tol=1e-8,
                maxiter=1500,
                v0=np.random.default_rng(0).normal(size=H.shape[0]),
            )
        except ArpackNoConvergence:
            result["spectrum"] = {"status": "unresolved"}
            return result
        z0 = mode[:, 0]
        w = P @ z0
        residual = np.linalg.norm(H @ z0 - eig[0] * z0)
        values = []
        for sign in (-1, 1):
            trial = probe(
                K,
                sign * w,
                1,
                jump,
                n,
                area,
                opening,
                shear,
                damage,
                kn,
                kt,
                T,
                S,
                GI,
                GII,
                eta,
            )
            values.append(trial["totalNPerMm"] + machine * z0[-1] ** 2)
        tol = max(1e-6, 10 * residual)
        result["spectrum"] = dict(
            lowerEigenNPerMm=eig[0],
            residual=residual,
            modeWorkNPerMm=values,
            status=(
                "negative witness"
                if min(values) < -tol
                else "positive lower estimate" if eig[0] > tol else "unresolved"
            ),
        )
    return result
