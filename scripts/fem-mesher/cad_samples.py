"""Sample the six-face control during meshing, before the same mesh is solved.

For every quadratic boundary triangle, compare its centroid to the nearest
point on the supporting CAD surface. In reverse, sample CAD at the mean UV
of the three corners and bound its distance to the mesh by the distance to
the corresponding point on that element. Only for untrimmed rectangular
patches and planar ends in the round-simp control.
"""

import numpy as np
import gmsh as g


def sample():
    m = g.model
    ids, points, _ = m.mesh.getNodes()
    order = np.argsort(ids)
    pts = points.reshape(-1, 3)[order]
    assert np.array_equal(ids[order], np.arange(1, len(ids) + 1))
    results = []
    for _, tag in m.getEntities(2):
        _, indices = m.mesh.getElementsByType(9, tag)
        tri = pts[indices.reshape(-1, 6) - 1]
        center = (4 * tri[:, 3:].sum(axis=1) - tri[:, :3].sum(axis=1)) / 9
        projected, _ = m.getClosestPoint(2, tag, center.ravel())
        uv = m.getParametrization(2, tag, tri[:, :3].ravel()).reshape(-1, 3, 2)
        target = m.getValue(2, tag, uv.mean(axis=1).ravel())
        forward = np.linalg.norm(center - projected.reshape(-1, 3), axis=1)
        reverse = np.linalg.norm(target.reshape(-1, 3) - center, axis=1)
        results.append(
            dict(
                tag=tag,
                count=len(center),
                meshToSurface=forward.max(),
                surfaceToMeshUpper=reverse.max(),
            )
        )
    return results
