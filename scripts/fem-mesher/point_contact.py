"""Single compliant point at an OCC distance witness, prescribed rigid motion."""

import numpy as np


def response(cfg, pose, previous, axis, pivot, moving, pair, last):
    # Contact is carried by a compliant surface layer outside a rigid core.
    thickness, stiffness, mu = (
        float(cfg[k]) for k in ("layerMm", "stiffnessNPerMm", "mu")
    )
    if not (0 < thickness <= 1e3 and 0 < stiffness <= 1e12 and 0 <= mu <= 2):
        raise ValueError("contact layer")
    travel = pose - previous
    if abs(travel[3]) > 15:
        raise ValueError("refine rotation steps to 15 degrees or less")

    def sample(row, offset):
        d = row["distanceMm"]
        if d <= 1e-7:
            raise ValueError("rigid core contact or overlap")
        x, y = np.array(row["witness"])[[moving, 1 - moving]]
        if abs(np.linalg.norm(x - y) - d) > 1e-6 * d:
            raise ValueError("inconsistent closest point")
        normal = (x - y) / np.linalg.norm(x - y)
        arm = x - pivot - offset[:3]
        # Derivative wrt unit interval, not a chord between body positions.
        dx = travel[:3] + np.cross(np.deg2rad(travel[3]) * axis, arm)
        tangent = dx - normal * (normal @ dx)
        slip = np.linalg.norm(tangent)
        load = stiffness * max(0, thickness - d)
        force = load * normal
        if slip > 1e-12:
            force -= mu * load * tangent / slip
        return (
            dict(
                normalN=load,
                forceN=force.tolist(),
                momentNmm=np.cross(arm, force).tolist(),
                sliding=bool(load > 0 and slip > 1e-12),
                springNmm=load**2 / (2 * stiffness),
            ),
            mu * load * slip,
        )

    current, loss = sample(pair, pose)
    prior = 0
    if last:
        _, old = sample(last, previous)
        prior = last["pointContact"]["frictionNmm"] + (old + loss) / 2
    return dict(**current, frictionNmm=float(prior), safety=None)
