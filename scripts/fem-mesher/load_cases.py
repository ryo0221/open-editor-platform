"""Load cases of one face: a resultant force and a resultant moment about its centroid.

Tension, bending, transverse shear and torsion are the same definition with other numbers,
so one stiffness matrix and one preconditioner serve them all.
"""

import os

import numpy as np

LIMIT = 12


def usable_cpus():
    """The CPUs this process may run on; where the system cannot say, all it has, or one."""
    try:
        return len(os.sched_getaffinity(0)) or 1
    except (AttributeError, OSError):  # macOS and Windows have no affinity call
        return os.cpu_count() or 1


def read_cases(action):
    """The checked cases of a `cases` action, in the order they were asked for."""
    rows = action["cases"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= LIMIT:
        raise ValueError("load case count")
    out = {}
    for row in rows:
        key = row["id"]
        force, moment = (np.asarray(row[k], dtype=float) for k in ("force", "moment"))
        if (
            not isinstance(key, str)
            or not key
            or key in out
            or any(a.shape != (3,) or not np.isfinite(a).all() for a in (force, moment))
            or not (force.any() or moment.any())
        ):
            raise ValueError("invalid load case")
        out[key] = (force, moment)
    return out


def traction(face, integrate, force, moment):
    """The affine traction with exactly this force and this moment about the face centroid.

    The force is spread evenly. The moment is w x r with r from the centroid, which has no
    resultant force. On a flat face it is the linear bending stress and the torsion shear.
    `face` is the position vector and `integrate` integrates a scalar over the loaded face.
    """
    import ngsolve as n

    area = integrate(n.CF(1))
    centre = [integrate(x) / area for x in face]
    r = [x - c for x, c in zip(face, centre)]
    second = np.array([[integrate(a * b) for b in r] for a in r])
    inertia = np.trace(second) * np.eye(3) - second
    w = np.linalg.solve(inertia, moment)
    return n.CF(
        (
            force[0] / area + w[1] * r[2] - w[2] * r[1],
            force[1] / area + w[2] * r[0] - w[0] * r[2],
            force[2] / area + w[0] * r[1] - w[1] * r[0],
        )
    )
