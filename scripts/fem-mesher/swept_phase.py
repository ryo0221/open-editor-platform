"""Fitted 3D AT2 sweeps. The constitutive law is restricted to zero Poisson ratio."""

import numpy as np
from scipy import sparse as sp
from assembly import require
from bulk_phase import damage_step
from swept_section import build
from scipy.linalg import solveh_banded


def scatter(connect, nd):
    # Assemble symmetric matrices via a precomputed map into CSR storage.
    i, j = np.tril_indices(connect.shape[1])
    a, b = connect[:, i], connect[:, j]
    keys = np.maximum(a, b) * nd + np.minimum(a, b)
    u, inv = np.unique(keys.ravel(), return_inverse=True)
    rows = u // nd
    cols = u % nd
    diagonal = rows == cols
    off = ~diagonal
    sort = np.argsort(np.r_[u, cols[off] * nd + rows[off]])
    order = np.r_[np.arange(len(u)), np.flatnonzero(off)][sort]
    indices = np.r_[cols, rows[off]][sort].astype(np.int32)
    indptr = np.r_[
        0, np.bincount(np.r_[rows, cols[off]], minlength=nd).cumsum()
    ].astype(np.int32)
    repeated = np.flatnonzero(((a == b) & (i != j)).ravel())

    def assemble(values):
        v = values.ravel()
        summed = np.bincount(inv, v, minlength=len(u))
        if len(repeated):
            np.add.at(summed, inv[repeated], v[repeated])
        return sp.csr_matrix((summed[order], indices, indptr), shape=(nd, nd))

    return assemble


def band_system(connect, nd, free, grip):
    # Order by axial plane. Eliminate end displacements and the odd symmetry DOFs.
    ids = np.full(nd, -1)
    ids[free] = np.arange(free.sum())
    ni, nj = np.tril_indices(connect.shape[1])
    a, b = connect[:, ni], connect[:, nj]
    ra, rb = ids[a], ids[b]
    n = int(free.sum())
    keep = (ra >= 0) & (rb >= 0)
    indices = np.flatnonzero(keep.ravel())
    repeated = np.flatnonzero(((ra == rb) & (ni != nj) & keep).ravel())
    width = 1 + int(abs(ra - rb)[keep].max())
    keys = np.minimum(ra, rb) * width + abs(ra - rb)
    idx = keys.ravel()[indices]
    rids = keys.ravel()[repeated]
    g1 = np.flatnonzero(((ra >= 0) & (grip[b] != 0)).ravel())
    g2 = np.flatnonzero(((rb >= 0) & (grip[a] != 0)).ravel())
    hits = np.r_[g1, g2]
    cols = np.r_[ra.ravel()[g1], rb.ravel()[g2]]
    gripgrip = grip[a] * grip[b] * (1 + (ni != nj).astype(int))
    gidx = np.flatnonzero(gripgrip.ravel())
    gs = gripgrip.ravel()[gidx]

    def evaluate(values, load, u):
        data = values.ravel()
        entries = np.bincount(idx, data[indices], minlength=width * n)
        if len(repeated):
            np.add.at(entries, rids, data[repeated])
        K = entries.reshape(n, width).T
        rhs = np.bincount(cols, data[hits], minlength=n)
        u[free] = solveh_banded(
            K, -load * rhs, lower=True, overwrite_ab=True, check_finite=False
        )
        return float(rhs @ u[free] + load * (gs @ data[gidx]))

    return evaluate


def solve(m, solids, groups, request, rotation, origin, travel, seam):
    cfg = request["assembly"]
    phase = cfg["bulkPhase"]
    data, x, joint, center, radius, width, digest = build(
        m, solids, groups, request, rotation, origin, travel, seam
    )
    points, dc, uc, free, grip, N, G, wr, t, y, z, meta = data
    ell = phase["lengthMm"]
    gc = phase["GcNPerMm"]
    material = request["material"]["youngsModulus"]
    nd = len(points)
    nu = len(grip)
    nloc = dc.shape[1]
    nx, ny = len(x) - 1, len(wr)
    a = np.repeat(np.arange(nx), ny)
    dx = np.diff(x)[a]
    scale = dx * np.where(x[a] < joint, gc[0], gc[1])
    assemble = band_system(uc, nu, free, grip)
    damage = scatter(dc, nd)
    use_spectrum = phase.get("forceSpectrum", False)
    active = np.zeros(len(travel), bool)
    if use_spectrum:
        bounds = np.asarray(phase["spectrumRangeMm"], float)
        require(
            meta["kind"] == "prism"
            and bounds.shape == (2,)
            and np.isfinite(bounds).all()
            and 0 < bounds[0] < bounds[1],
            "invalid tangent range",
        )
        active = (travel >= bounds[0]) & (travel <= bounds[1])
        require(2 <= active.sum() <= 16, "tangent budget")
    else:
        require("spectrumRangeMm" not in phase, "inactive tangent range")
    tol = 1.0e-9 if use_spectrum else 1.0e-7
    distance = np.hypot(
        np.maximum(0, abs(points[:, 0] - center[0]) - width),
        np.maximum(0, np.linalg.norm(points[:, 1:] - center[1:], axis=1) - radius),
    )
    seed = np.exp(-distance / ell)
    require(np.count_nonzero(seed == 1) >= 3, "unresolved seed")
    pos = np.empty((len(dc), len(t), 3))
    pos[:, :, 0] = x[a, None] + dx[:, None] * t
    pos[:, :, 1] = np.tile(y, (nx, 1))
    pos[:, :, 2] = np.tile(z, (nx, 1))
    DN = np.tile(G, (nx, 1, 1, 1))
    DN[:, :, :, 0] /= dx[:, None, None]
    delta = pos - center
    rho = np.linalg.norm(delta[:, :, 1:], axis=2)
    offset = delta.copy()
    offset[:, :, 0] -= np.clip(delta[:, :, 0], -width, width)
    offset[:, :, 1:] *= np.maximum(0, 1 - radius / np.maximum(rho, 1.0e-30))[:, :, None]
    dist = np.linalg.norm(offset, axis=2)
    profile = np.exp(-dist / ell)
    grad = offset / np.maximum(dist[:, :, None], 1e-25) * profile[:, :, None] / ell
    r = 1 - profile
    gradshape = DN * r[:, :, None, None] + N[None, :, :, None] * grad[:, :, None, :]
    di, dj = np.tril_indices(nloc)
    mass = N[:, di] * N[:, dj]
    weight = np.tile(wr, (nx, 1))
    Sm = (r * r * weight) @ mass / ell
    for axis in range(3):
        g = np.ascontiguousarray(gradshape[:, :, :, axis])
        Sm += ell * np.einsum("cqi,cqj,cq->cij", g, g, weight)[:, di, dj]
    S = damage(Sm * scale[:, None])
    avg = (r * weight) @ N
    linear = np.bincount(dc.ravel(), (scale[:, None] * avg / ell).ravel(), minlength=nd)
    bias = S @ np.ones(nd) - linear
    initial = (weight.sum(axis=1) @ scale / ell - linear.sum() + bias.sum()) / 2
    S = S + sp.diags((S.diagonal() == 0).astype(float))
    ui, uj = np.tril_indices(3 * nloc)
    ni, ci = ui // 3, ui % 3
    nj, cj = uj // 3, uj % 3
    u0 = G[:, :, ni, cj] * G[:, :, nj, ci]
    same = np.flatnonzero(ci == cj)
    alpha = (ci == 0).astype(int) + (cj == 0).astype(int)
    mult = (material / 2) * dx[:, None] ** (1 - alpha)
    diag = np.stack([G[:, :, ni[same], s] * G[:, :, nj[same], s] for s in range(3)])

    def integrate(z, values):
        return (
            (z.reshape(nx, ny, -1).transpose(1, 0, 2) @ values)
            .transpose(1, 0, 2)
            .reshape(len(dc), -1)
        )

    gradmat = np.ascontiguousarray(G.transpose(0, 2, 1, 3).reshape(ny, nloc, -1))
    del gradshape, grad, offset, DN, pos
    phi = np.zeros(nd)
    u = np.zeros(nu)

    history = []
    ones = np.ones(nd)
    scale_norm = np.sqrt(np.maximum(S.diagonal(), 1.0e-16))
    transverse = diag[1] + diag[2]
    stiffness_matrix = scatter(uc, nu)
    support = np.unique(uc.reshape(nx, ny, nloc, 3)[0, :, : nloc // 2, 0])
    for step, load in enumerate(travel):
        lower = phi.copy()
        u[:] = load * grip
        last = None
        DX = []
        DR = []
        for it in range(600):
            intact = (1 - phi[dc]) @ N.T
            factor = 1.0e-7 + (1 - 1.0e-7) * (r * intact) ** 2
            meas = factor * weight
            stiffness = integrate(meas, u0) * mult
            addition = integrate(meas, diag[0]) / dx[:, None]
            addition += integrate(meas, transverse) * dx[:, None]
            stiffness[:, same] += addition * (material / 2)
            force = assemble(stiffness, load, u)
            du = (
                (
                    u[uc]
                    .reshape(nx, ny, nloc, 3)
                    .transpose(1, 0, 3, 2)
                    .reshape(ny, -1, nloc)
                    @ gradmat
                )
                .reshape(ny, nx, 3, -1, 3)
                .transpose(1, 0, 2, 3, 4)
                .reshape(len(dc), 3, -1, 3)
            )
            du[:, :, :, 0] /= dx[:, None, None]
            strain = (du + du.transpose(0, 3, 2, 1)) * 0.5
            W = np.einsum("ciqj,ciqj->cq", strain, strain) * material
            A = damage((1 - 1.0e-7) * dx[:, None] * ((W * weight * r * r) @ mass))
            update = damage_step(S + A, A @ ones + bias, lower, phi)
            err = np.max(abs(update - phi))
            elastic = float((W * factor * weight).sum(axis=1) @ dx)
            delta = update - phi
            raw = np.clip(phi + 1.3 * delta, lower, 1.0)
            # Accept acceleration only if the total energy does not increase.
            if last is not None:
                value = 0.5 * (phi @ (S @ phi) - 2 * bias @ phi + elastic)
                if value > last[0] + 1.0e-13:
                    phi = last[1]
                    last = None
                    DX.clear()
                    DR.clear()
                    continue
                DX.append(phi - last[2])
                DR.append(delta - last[3])
                if len(DX) > 6:
                    del DX[0], DR[0]
            if err < tol:
                break
            trial = raw
            if len(DX) >= 1:
                dR = np.array(DR).T
                dX = np.array(DX).T
                h = np.linalg.lstsq(
                    scale_norm[:, None] * dR, scale_norm * delta, rcond=1e-8
                )[0]
                corr = delta - (dX + dR) @ h
                if delta @ (corr * scale_norm**2) > 0 and np.max(abs(corr)) < min(
                    0.5, 100 * err
                ):
                    trial = np.clip(phi + corr, lower, 1.0)
            last = (
                0.5 * (phi @ (S @ phi) - 2 * bias @ phi + elastic),
                update,
                phi,
                delta,
            )
            phi = trial

        else:
            raise ValueError("sweep alternation")

        elastic = float((W * factor * weight).sum(axis=1) @ dx)

        require(
            np.isfinite(elastic)
            and np.isclose(force * load, elastic, rtol=2e-6, atol=1e-12),
            "sweep work",
        )
        # Recover both reactions independently, including the repeated nodes
        # on the polar axis and the pair of tied displacement components.
        K = stiffness_matrix(stiffness)
        f = K @ u
        balance = float(f[support].sum() + force)
        residual = float(np.max(abs(f[free])))
        require(
            max(abs(balance), residual, abs(f @ grip - force))
            <= 2e-6 * max(1, abs(force)),
            "sweep equilibrium",
        )
        work = None
        if active[step]:
            from swept_tangent import tangent

            work = dict(
                spectrum=tangent(
                    K,
                    S + A,
                    free,
                    grip,
                    phi,
                    lower,
                    (S + A) @ phi - A @ ones - bias,
                    uc,
                    dc,
                    dx,
                    G,
                    N,
                    weight,
                    r,
                    intact,
                    strain,
                    material,
                )
            )
        history.append(
            dict(
                trialWork=work,
                reactionN=float(force),
                forceN=(rotation[:, 0] * force).tolist(),
                elasticNmm=elastic / 2,
                fractureNmm=float(initial + phi @ (S @ phi) / 2 - bias @ phi),
                damageVolumeMm3=float(
                    dx @ (weight.sum(axis=1) - np.sum(avg * (1 - phi[dc]), axis=1))
                ),
                damage=(seed + (1 - seed) * phi).tolist(),
                iterations=it + 1,
                residual=float(err),
                equilibriumResidualN=residual,
                balanceN=balance,
            )
        )
    from bulk_stability import onset_window

    return dict(
        bulkPhase=True,
        mesh=digest,
        sweep=meta,
        subdivisions=[1] * len(travel),
        stabilityWindow=onset_window(travel, history),
        history=history,
        points=(points @ rotation.T + origin).tolist(),
        cells=dc.tolist(),
        settings=cfg,
        seed=seed.tolist(),
        peakN=max(row["reactionN"] for row in history),
        unstableFractureN=None,
        safety=None,
        scope="Bonded isotropic AT2, nu=0, monotone axial displacement, small strain, sampled reactions. "
        + (
            "Reflection-invariant 1/8 domain."
            if meta["kind"] == "sector"
            else "Full extruded section."
        ),
    )
