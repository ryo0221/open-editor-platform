"""Frozen grips, instantaneous traction removal, undamped P1 bulk response."""

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import factorized


def mass(x, cells, density):
    p = x[cells]
    volume = np.linalg.det(p[:, 1:] - p[:, :1]) / 6
    nodal = np.bincount(
        cells.ravel(), np.repeat(volume * density / 4, 4), minlength=len(x)
    )
    return np.repeat(nodal, 3)


def ringdown(energy, seconds, mode):
    """Isolated underdamped coating mode, zero velocity at detachment."""
    frequency, zeta = mode["frequencyHz"], mode["dampingRatio"]
    if not (0 < frequency <= 1e12 and 0 <= zeta < 1 and 0 <= seconds <= 512):
        raise ValueError("coating mode")
    phase = 2 * np.pi * frequency * seconds
    b = np.sqrt(1 - zeta**2)
    envelope = np.exp(-phase * zeta)
    wave = np.sin(phase * b) / b
    elastic = energy * (envelope * (np.cos(phase * b) + zeta * wave)) ** 2
    kinetic = energy * (envelope * wave) ** 2
    # Integral of viscous power, via the closed form energy identity.
    heat = energy - elastic - kinetic
    if heat < -1e-10 * energy:
        raise ValueError("coating energy")
    return dict(elasticNmm=elastic, kineticNmm=kinetic, dissipatedNmm=max(0.0, heat))


def release(K, free, masses, displacement, spring, options):
    dt, n = options["dtSeconds"], options["steps"]
    if not (
        type(n) is int
        and 1 <= n <= 512
        and 0 < dt <= 1
        and len(free) <= 12000
        and np.isfinite(masses).all()
        and min(masses) > 0
    ):
        raise ValueError("invalid time, mass or release budget")
    # Implicit midpoint on free DOFs. Keep the grip reaction term in K @ u.
    m = masses[free]
    solve = factorized((sparse.diags(m) + dt**2 / 4 * K[free][:, free]).tocsc())
    u = displacement.copy()
    v = np.zeros_like(m)
    initial = float(u @ (K @ u) / 2)
    history = []
    for i in range(n + 1):
        force = K @ u
        strain = float(u @ force / 2)
        kinetic = float(m @ (v * v) / 2)
        residual = initial - strain - kinetic
        if not np.isfinite(residual) or abs(residual) > 1e-7 * max(initial, 1e-12):
            raise ValueError("release balance")
        history.append(
            dict(
                seconds=i * dt,
                strainNmm=strain,
                kineticNmm=kinetic,
                residualNmm=residual,
            )
        )
        if "coatingMode" in options:
            if options["coatingMode"]["frequencyHz"] * dt > 0.05:
                raise ValueError("resolve coating period")
            coating = ringdown(spring, i * dt, options["coatingMode"])
            history[-1].update(
                coating=coating,
                combinedResidualNmm=residual + spring - sum(coating.values()),
            )
        if i < n:
            mid = solve(m * v - dt / 2 * force[free])
            u[free] += dt * mid
            v = 2 * mid - v
    return dict(
        history=history,
        removedInterfaceNmm=spring,
        coatingMode=options.get("coatingMode"),
        safety=None,
        scope="instantaneous removal at rest, fixed grips, undamped bulk, optional isolated coating, no recontact",
    )
