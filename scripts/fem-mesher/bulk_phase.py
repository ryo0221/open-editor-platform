"""Quasistatic isotropic AT2 in a bonded, conformal P1 assembly (mm, MPa)."""

import numpy as np
import os
from scipy import sparse as sp
from scipy.sparse.linalg import spsolve
from assembly import stiffness, require


def displacement_solver():
    """Optional CHOLMOD for the fixed sparsity pattern of one AT2 study."""
    if os.getenv("CAD_BULK_CHOLMOD") != "1":
        return lambda K, f: spsolve(K, f, permc_spec="MMD_AT_PLUS_A")
    import cvxopt as cv
    from cvxopt import cholmod

    factor = None

    def solve(K, f):
        nonlocal factor
        lower = sp.tril(K, format="coo")
        A = cv.spmatrix(
            lower.data,
            lower.row.astype(np.int64),
            lower.col.astype(np.int64),
            size=K.shape,
        )
        if factor is None:
            factor = cholmod.symbolic(A)
        cholmod.numeric(A, factor)
        rhs = cv.matrix(f)
        cholmod.solve(factor, rhs)
        return np.array(rhs).ravel()

    return solve


def matrix(cells, elements, size):
    n = cells.shape[1]
    return sp.coo_matrix(
        (
            elements.ravel(),
            (np.repeat(cells, n, axis=1).ravel(), np.tile(cells, (1, n)).ravel()),
        ),
        shape=(size, size),
    ).tocsr()


def damage_step(H, b, lower, start):
    """Bound-constrained quadratic minimization with primal-dual active sets."""
    d = start.copy()
    diag = H.diagonal()
    for _ in range(60):
        z = d - (H @ d - b) / diag
        lo = z <= lower
        hi = (z >= 1) & ~lo
        free = ~(lo | hi)
        d[lo] = lower[lo]
        d[hi] = 1
        if free.any():
            d[free] = spsolve(H[free][:, free], b[free] - H[free][:, ~free] @ d[~free])
        if np.max(np.abs(d - np.clip(d - (H @ d - b) / diag, lower, 1))) < 1e-9:
            return np.clip(d, lower, 1)
    raise ValueError("damage active set")


def enriched_basis(points, gradients, seeds, ell, order):
    """Use d=1-r sum(N_i q_i), r=1-exp(-distance/ell), q=1-growth."""
    from itertools import product

    nodes, weights = np.polynomial.legendre.leggauss(order)
    rule = list(zip((nodes + 1) / 2, weights / 2))
    size = len(points)
    avg = np.zeros((size, 4))
    mass = np.zeros((size, 4, 4))
    grad = np.zeros_like(mass)
    for (s, a), (t, b), (u, c) in product(rule, repeat=3):
        N = np.array(
            [s, (1 - s) * t, (1 - s) * (1 - t) * u, (1 - s) * (1 - t) * (1 - u)]
        )
        w = 6 * a * b * c * (1 - s) ** 2 * (1 - t)
        x = np.einsum("j,tji->ti", N, points)
        dist = np.full(size, np.inf)
        direction = np.zeros_like(x)
        for center, axis, radius, width in seeds:
            p = x - center
            z = p @ axis
            radial = p - z[:, None] * axis
            rho = np.linalg.norm(radial, axis=1)
            offset = (z - np.clip(z, -width, width))[
                :, None
            ] * axis + radial * np.maximum(0, 1 - radius / np.maximum(rho, 1e-30))[
                :, None
            ]
            near = np.linalg.norm(offset, axis=1)
            pick = near < dist
            direction[pick] = offset[pick] / np.maximum(near[pick, None], 1e-30)
            dist[pick] = near[pick]
        profile = np.exp(-dist / ell)
        r = 1 - profile
        B = r[:, None] * N
        D = (
            r[:, None, None] * gradients
            + N[None, :, None] * (profile[:, None] * direction / ell)[:, None, :]
        )
        avg += w * B
        mass += w * B[:, :, None] * B[:, None, :]
        grad += w * (D @ D.transpose(0, 2, 1))
    return avg, mass, grad


def align_boxes(m, solids, h, phase=None, rotation=None):
    """Conforming transfinite tetrahedral grids on rectangular STEP coupons."""
    import math

    axial = (phase or {}).get("axialSizeMm")
    if axial is not None:
        require(
            phase.get("fitCaps")
            and len(phase["seeds"]) == 1
            and type(axial) in (int, float)
            and np.isfinite(axial)
            and axial > 0,
            "axial mesh",
        )
        normal = np.asarray(phase["seeds"][0]["normal"], float)
        require(
            normal.shape == (3,)
            and np.isfinite(normal).all()
            and np.linalg.norm(normal) > 0,
            "seed normal",
        )
        axis = normal / np.linalg.norm(normal)
        if rotation is not None:
            axis = rotation.T @ axis

    def count(i):
        length = m.occ.getMass(1, i)
        step = h
        if axial is not None:
            # Use the actual STEP edge, before applying the part placement.
            a, b = [
                np.asarray(m.getValue(0, v, []))
                for _, v in m.getBoundary([(1, i)], oriented=False)
            ]
            cosine = abs((a - b) @ axis) / length
            require(cosine < 1e-8 or abs(cosine - 1) < 1e-8, "unaligned axial grid")
            if cosine > 0.5:
                step = axial
        return 1 + max(2, math.ceil(length / step - 1e-8))

    estimate = 0
    for dim, tag in solids:
        faces = m.getBoundary([(dim, tag)], oriented=False)
        edges = m.getBoundary(faces, combined=False, oriented=False)
        require(
            len(faces) == 6
            and len(set(edges)) == 12
            and all(m.getType(*f) == "Plane" for f in faces),
            "expected six planar faces",
        )
        require(all(m.getType(*e) == "Line" for e in edges), "straight edges required")
        lengths = sorted(m.occ.getMass(1, i) for _, i in set(edges))
        sides = lengths[::4]
        require(
            np.allclose(lengths, np.repeat(sides, 4), rtol=1e-8, atol=1e-10)
            and math.isclose(m.occ.getMass(dim, tag), math.prod(sides), rel_tol=1e-8),
            "rectangular box required",
        )
        estimate += math.prod(sorted(count(i) for _, i in set(edges))[::4])
        require(estimate <= 10000, "transfinite budget")
        for _, i in set(edges):
            m.mesh.setTransfiniteCurve(i, count(i))
        for _, i in faces:
            m.mesh.setTransfiniteSurface(i)
        m.mesh.setTransfiniteVolume(tag)


def seed_sizing(options, R, O, h, minimum):
    """Resolve the cylindrical front in world coordinates, not the whole volume."""
    disks = []
    require(0 < len(options["seeds"]) <= 64, "seed count")
    for seed in options["seeds"]:
        axis = np.asarray(seed["normal"], float)
        center = np.asarray(seed["centerMm"], float)
        radius = seed["radiusMm"]
        width = seed["halfWidthMm"]
        require(
            axis.shape == center.shape == (3,)
            and np.isfinite([axis, center]).all()
            and np.linalg.norm(axis) > 0
            and 0 < width < radius,
            "seed sizing",
        )
        disks.append(
            (R.T @ (center - O), R.T @ axis / np.linalg.norm(axis), radius, width)
        )

    def callback(dim, tag, x, y, z, lc):
        size = h
        for center, axis, r, w in disks:
            p = np.array([x, y, z]) - center
            axial = p @ axis
            distance = np.hypot(
                np.linalg.norm(p - axial * axis) - r, max(0, abs(axial) - w)
            )
            size = min(size, minimum + 0.45 * max(0, distance - minimum))
        return min(lc, size)

    return callback


def grade_coupon(x, seed, parts):
    """Cluster transverse planes at free edges and fit both disk caps."""
    require(len(parts) == 2, "two boxes required")
    axis = np.array(seed["normal"], float)
    require(
        axis.shape == (3,) and np.isfinite(axis).all() and np.linalg.norm(axis) > 0,
        "seed normal",
    )
    axis /= np.linalg.norm(axis)
    k = int(np.argmax(abs(axis)))
    require(abs(axis[k]) > 1 - 1e-12, "axis-aligned disk required")
    spans = []
    for ids in parts:
        q = x[np.unique(ids)]
        left, right = q.min(axis=0), q.max(axis=0)
        # Axis-aligned rectangular domains must contain all eight corners.
        from itertools import product

        require(
            all(
                np.any(np.max(abs(q - corner), axis=1) < 1e-8)
                for corner in product(*zip(left, right))
            ),
            "rotated coupon",
        )
        spans.append((left[k], right[k]))
    lo, hi = x[:, k].min(), x[:, k].max()
    mid = (lo + hi) / 2
    require(
        np.allclose(sorted(spans), [[lo, mid], [mid, hi]], rtol=0, atol=1e-8),
        "unequal coupon lengths",
    )
    for j in range(3):
        lo, hi = x[:, j].min(), x[:, j].max()
        for ids in parts:
            q = x[ids, j]
            ends = np.array([lo, hi])
            if j == k:
                ends = np.array([lo, (lo + hi) / 2, hi])
            require(
                all(min(abs(ends - v)) < 1e-8 for v in (q.min(), q.max())),
                "unequal coupon spans",
            )
        t = (x[:, j] - lo) / (hi - lo)
        if j != k:
            x[:, j] = lo + (hi - lo) * (1 - np.cos(np.pi * t)) / 2
        else:
            center = seed["centerMm"][k]
            width = seed["halfWidthMm"]
            mid = (lo + hi) / 2
            targets = np.sort([lo, mid, hi, center - width, center, center + width])
            planes = np.unique(np.round(x[:, j], 9))
            indices = np.argmin(abs(planes[:, None] - targets), axis=0)
            require(
                0 < width and lo < center - width and center + width < mid,
                "seed must be in first half",
            )
            # Allocate half the first block to the crack band. Both
            # halves use the same number of cells along the normal.
            divisions = indices[-2]
            count = divisions // 4
            margin = max(
                1,
                round(
                    (divisions - 2 * count)
                    * (mid - center - width)
                    / (mid - lo - 2 * width)
                ),
            )
            indices[1:4] = divisions - margin - count * np.array([2, 1, 0])
            require(np.all(np.diff(indices) > 0), "unresolved caps")
            original = planes[indices]
            require(
                lo < center - width < center + width < hi
                and np.all(np.diff(original) > 0),
                "unresolved caps",
            )
            x[:, j] = np.interp(x[:, j], original, targets)


def solve(m, solids, groups, request, R, O, seam=None):
    cfg = request["assembly"]
    c = cfg["bulkPhase"]
    require(
        set(cfg)
        <= {"bulkPhase", "path", "interfaces", "interfaceRefinements", "maxPenetration"}
        and not cfg.get("interfaceRefinements"),
        "unsupported bulk settings",
    )
    require(
        c.get("bonded") is True
        and not any(
            cfg.get(k)
            for k in ("interfaces", "rotations", "release", "autoGapMm", "rigidScan")
        ),
        "bonded bulk only",
    )
    path = np.asarray(cfg["path"], float)
    require(
        path.ndim == 2
        and path.shape[1] == 3
        and 2 <= len(path) <= 80
        and np.isfinite(path).all()
        and np.all(path[0] == 0),
        "bulk path",
    )
    travel = np.linalg.norm(path, axis=1)
    require(
        np.all(np.diff(travel) > 0)
        and np.allclose(
            path, travel[:, None] * path[-1] / travel[-1], atol=1e-12, rtol=1e-10
        ),
        "proportional path",
    )
    parts = [request, request["joint"], *request["joint"].get("extra", [])]
    ell = float(c["lengthMm"])
    G = np.asarray(c["GcNPerMm"], float)
    require(
        G.shape == (len(parts),)
        and np.all((G > 0) & (G < 1e6))
        and 0 < ell < 1e5
        and isinstance(c.get("source"), str)
        and c["source"].strip(),
        "bulk toughness",
    )
    if "sweepMesh" in c:
        from swept_phase import solve as sweep

        return sweep(m, solids, groups, request, R, O, travel, seam)
    tets = [
        m.mesh.getElementsByType(11, tag)[1].reshape(-1, 10)[:, :4] for _, tag in solids
    ]
    tags, xyz, _ = m.mesh.getNodes()
    nodes = np.unique(np.vstack(tets))
    n = len(nodes)
    cap = 5200 if os.getenv("CAD_BULK_CHOLMOD") == "1" else 4000
    require(n <= cap and n * len(path) <= 20 * cap, "bulk size")
    increment = c.get("maxIncrementMm")
    subdivisions = np.ones(len(path), dtype=int)
    if increment is not None:
        require(
            type(increment) in (int, float)
            and np.isfinite(increment)
            and increment > 0,
            "invalid increment",
        )
        counts = np.ceil(np.diff(travel) / increment)
        require(
            np.max(counts) <= 32 and (1 + counts.sum()) * n <= 40 * cap,
            "substep budget",
        )
        subdivisions[1:] = counts.astype(int)
    active = travel > 0
    if "spectrumRangeMm" in c:
        bounds = np.asarray(c["spectrumRangeMm"], float)
        require(
            c.get("forceSpectrum")
            and bounds.shape == (2,)
            and np.isfinite(bounds).all()
            and 0 <= bounds[0] < bounds[1],
            "spectrum range",
        )
        active &= (travel >= bounds[0]) & (travel <= bounds[1])
        require(active.sum() >= 2, "insufficient spectrum stations")
    require(
        not c.get("forceSpectrum")
        or (n <= 1360 and n**3 * int(active.sum()) <= 400**3 * 80),
        "bulk spectrum size",
    )
    indices = np.argsort(tags)
    x = xyz.reshape(-1, 3)[indices[np.searchsorted(tags[indices], nodes)]] @ R.T + O
    if c.get("fitCaps"):
        require(c.get("alignedBoxes") and len(c["seeds"]) == 1, "one coupon seed")
        grade_coupon(x, c["seeds"][0], [np.searchsorted(nodes, t) for t in tets])
    blocks = []
    surface = []
    volumes = []
    cells = []
    gradients = []
    toughness = []
    M = (np.eye(4) + 1) / 20
    for tet, part, gc in zip(tets, parts, G, strict=True):
        a = np.searchsorted(nodes, tet)
        k, V, g = stiffness(
            x, a, part.get("material", request["material"]), element_data=True
        )
        gradients.append(g)
        toughness.append(np.full(len(a), gc))
        blocks.append(k)
        volumes.append(V)
        cells.append(a)
        surface.append(
            gc * V[:, None, None] * (M / ell + ell * (g @ g.transpose(0, 2, 1)))
        )
    tet = np.vstack(cells)
    V = np.concatenate(volumes)
    K0 = np.vstack(blocks)
    S = matrix(tet, np.vstack(surface), n)
    require(
        sp.csgraph.connected_components(S, directed=False)[0] == 1, "disconnected bulk"
    )
    fixed = np.zeros(n, bool)
    driven = fixed.copy()
    for action, faces in groups:
        for face in faces:
            ids = m.mesh.getElementsByType(9, face)[1].reshape(-1, 6)[:, :3]
            (fixed if action["kind"] == "fixed" else driven)[
                np.searchsorted(nodes, ids)
            ] = True
    require(
        not (fixed & driven).any() and fixed.any() and driven.any(), "bulk supports"
    )
    free = np.repeat(~(fixed | driven), 3)
    d = np.zeros(n)
    require(isinstance(c["seeds"], list) and len(c["seeds"]) <= 64, "seed budget")
    disks = []
    for seed in c["seeds"]:
        center = np.asarray(seed["centerMm"], float)
        require(center.shape == (3,) and np.isfinite(center).all(), "seed center")
        p = x - center
        axis = np.asarray(seed["normal"], float)
        radius = seed["radiusMm"]
        width = seed["halfWidthMm"]
        require(
            axis.shape == (3,)
            and np.isfinite(axis).all()
            and np.linalg.norm(axis) > 0
            and 0 < width < radius,
            "seed disk",
        )
        axis = axis / np.linalg.norm(axis)
        disks.append((center, axis, radius, width))
        z = p @ axis
        radial = np.linalg.norm(p - z[:, None] * axis, axis=1)
        hit = (abs(z) <= width) & (radial <= radius)
        require(
            hit.sum() >= 3 and not (hit & (fixed | driven)).any(), "unresolved seed"
        )
        # AT2 straight-crack profile extended by distance to the finite
        # initial disk with its prescribed half-width. Merge seeds by max.
        distance = np.hypot(
            np.maximum(0, abs(z) - width), np.maximum(0, radial - radius)
        )
        d = np.maximum(d, np.exp(-distance / ell))

    order = c.get("seedQuadrature", 0)
    require(type(order) is int and order in (0, 3, 4, 5, 6), "seed quadrature")
    seed = d.copy()
    initial_seed = seed.tolist()
    avg = np.ones((len(tet), 4)) / 4
    bias = np.zeros(n)
    initial = 0.0
    if order:
        avg, M, grad = enriched_basis(x[tet], np.vstack(gradients), disks, ell, order)
        scale = V * np.concatenate(toughness)
        S = matrix(tet, scale[:, None, None] * (M / ell + ell * grad), n)
        linear = np.bincount(
            tet.ravel(), weights=(avg * scale[:, None] / ell).ravel(), minlength=n
        )
        bias = S @ np.ones(n) - linear
        initial = (scale.sum() / ell - linear.sum() + bias.sum()) / 2
        # Basis functions supported entirely in the initial crack vanish.
        S = S + sp.diags((S.diagonal() == 0).astype(float))
        d.fill(0)
    else:
        seed = np.zeros_like(d)
    M = np.broadcast_to(M, (len(tet), 4, 4))
    dof = (tet[:, :, None] * 3 + np.arange(3)).reshape(-1, 12)
    linear_solve = displacement_solver()
    history = []
    u = np.zeros(3 * n)
    for step, load in enumerate(path):
        previous = u.copy()
        total_steps = int(subdivisions[step])
        start_damage = d.copy()
        for j in range(1, total_steps + 1):
            lower = d.copy()
            u.reshape(-1, 3)[driven] = (
                load
                if j == total_steps
                else path[step - 1] + (load - path[step - 1]) * (j / total_steps)
            )
            for iteration in range(260):
                intact = 1 - d[tet]
                weights = 1e-7 + (1 - 1e-7) * np.sum(
                    (np.einsum("ti,tij->tj", intact, M)) * intact, axis=1
                )
                K = matrix(dof, weights[:, None, None] * K0, 3 * n)
                u[free] = linear_solve(
                    K[free][:, free],
                    -K[free][:, ~free] @ u[~free],
                )
                energy = np.einsum("ti,tij,tj->t", u[dof], K0, u[dof])
                A = matrix(tet, (1 - 1e-7) * energy[:, None, None] * M, n)
                update = damage_step(S + A, A @ np.ones(n) + bias, lower, d)
                err = np.max(abs(d - update))
                if err < (1e-9 if c.get("forceSpectrum") else 1e-6):
                    break
                # Preserve an exact homogeneous fixed point before over-relaxing.
                factor = 1.0 if iteration == 0 and not disks else 1.45
                d = np.clip(d + factor * (update - d), lower, 1)
            else:
                raise ValueError("bulk alternation")
            f = K @ u
            require(
                np.max(abs(f[free])) < 1e-6 * max(1, np.max(abs(f))), "bulk equilibrium"
            )
        force = f.reshape(-1, 3)[driven].sum(axis=0)
        # Trial direction under proportional force control. Locked and saturated
        # nodes cannot advance; never interpret a positive trial as stability.
        work = None
        if step:
            ds = travel[step] - travel[step - 1]
            du = (u - previous) / ds
            dd = (d - start_damage) / ds
            dd[(d >= 1 - 1e-8) | (d <= lower + 1e-8)] = 0
            cross = np.einsum("ti,tij,tj->t", du[dof], K0, u[dof])
            mixed = (
                -4
                * (1 - 1e-7)
                * cross
                @ np.sum((np.einsum("ti,tij->tj", intact, M)) * dd[tet], axis=1)
            )
            stiffness_term = du @ (K @ du)
            damage_term = dd @ ((S + A) @ dd)
            total = stiffness_term + mixed + damage_term
            slope = dd @ ((S + A) @ d - A @ np.ones(n) - bias)
            work = dict(
                curvatureNPerMm=float(total),
                damageSlopeN=float(slope),
                negativeTrial=bool(
                    total < -1e-6 * max(stiffness_term, damage_term, 1)
                    and abs(slope) < 1e-4 * max(1, np.linalg.norm(force))
                ),
            )
        if active[step] and c.get("forceSpectrum"):
            from bulk_stability import mixed_block, spectrum

            grip = (driven[:, None] * (path[-1] / travel[-1])).ravel()
            B = mixed_block(dof, tet, K0, u, M, intact, n)
            work["spectrum"] = spectrum(
                K,
                B,
                S + A,
                free,
                grip,
                (d > lower + 1e-8) & (d < 1 - 1e-8),
                (S + A) @ d - A @ np.ones(n) - bias,
                d,
                lower,
            )
        history.append(
            dict(
                trialWork=work,
                forceN=force.tolist(),
                reactionN=float(force @ path[-1] / travel[-1]),
                damage=(seed + (1 - seed) * d).tolist(),
                elasticNmm=float(u @ f / 2),
                fractureNmm=float(initial + d @ (S @ d) / 2 - bias @ d),
                damageVolumeMm3=float(V @ (1 - (avg * (1 - d[tet])).sum(axis=1))),
                iterations=iteration + 1,
                residual=float(err),
            )
        )
    from bulk_stability import onset_window

    return dict(
        bulkPhase=True,
        subdivisions=subdivisions.tolist(),
        stabilityWindow=onset_window(travel, history),
        history=history,
        points=x.tolist(),
        cells=tet.tolist(),
        settings=cfg,
        seed=initial_seed,
        peakN=max(r["reactionN"] for r in history),
        safety=None,
        unstableFractureN=None,
        scope="isotropic AT2, bonded, monotone small strain, compression also degrades, sampled reactions only",
    )
