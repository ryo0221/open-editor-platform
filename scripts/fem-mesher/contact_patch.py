"""Integrate the positive part of linear nodal pressure on a deformed 3D mesh."""

import numpy as np


def integrate(triangles, node_count, candidates, points, signed_pressure):
    # Only triangles with a positive vertex contribute. Missing neighbours
    # at an active triangle make the integral indeterminate.
    index = np.full(node_count, -1, int)
    index[candidates] = np.arange(len(candidates))
    ids = index[triangles]
    mask = (ids >= 0) & (signed_pressure[ids] > 0)
    active = ids[mask.any(axis=1)]
    if (active < 0).any():
        return dict(
            complete=False, missingTriangles=int((active < 0).any(axis=1).sum())
        )
    clipped = []
    area = force = squared = 0.0
    for face in active:
        p = points[face]
        q = signed_pressure[face]
        polygon = []
        for j in range(3):
            # A vertex at exactly zero pressure is the boundary itself: it
            # enters once as a vertex, never again as the crossing of its edges.
            if q[j - 1] * q[j] < 0:
                t = q[j - 1] / (q[j - 1] - q[j])
                polygon.append(((1 - t) * p[j - 1] + t * p[j], 0.0))
            if q[j] >= 0:
                polygon.append((p[j], q[j]))
        a, x = polygon[0]
        for (b, y), (c, z) in zip(polygon[1:], polygon[2:]):
            weight = np.linalg.norm(np.cross(b - a, c - a)) / 2
            if not np.isfinite(weight) or weight <= 0:
                return dict(complete=False, reason="degenerate pressure triangle")
            clipped.append([[*a, x], [*b, y], [*c, z]])
            area += weight
            force += weight * (x + y + z) / 3
            squared += weight * (x * x + y * y + z * z + x * y + x * z + y * z) / 6
    return dict(
        complete=True,
        triangles=len(active),
        pressureTriangles=clipped,
        areaMm2=float(area),
        integratedPressureN=float(force),
        pressureL2MPaMm=float(np.sqrt(squared)),
    )
