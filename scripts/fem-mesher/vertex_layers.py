"""Conforming graded layers at a fixed vertex of a linear tetrahedral mesh."""

import numpy as np
from reference import qual


def oriented(x, cells, sign):
    cells = np.asarray(cells, dtype=int)
    z = x[cells]
    det = np.linalg.det(z[:, 1:] - z[:, :1])
    flip = det * sign < 0
    cells[flip] = cells[flip][:, [1, 0, 2, 3]]
    return cells


def layers(level, point, ratio, count):
    x = np.asarray(level["nodes"]).reshape(-1, 3)
    cells = np.asarray(level["tets"]).reshape(-1, 4)
    faces = np.asarray(level["triangles"]).reshape(-1, 3)
    (k,) = np.flatnonzero(np.linalg.norm(x - point, axis=1) < 1e-10)
    sign = np.sign(np.linalg.det(x[cells[0, 1:]] - x[cells[0, 0]]))
    # A three-to-two flip is allowed only for an interior edge with a
    # triangular link, no existing opposite face and a convex cavity.
    touch = (cells == k).any(1)
    for j in np.unique(cells[touch]):
        mask = touch & (cells == j).any(1)
        if (
            j == k
            or mask.sum() != 3
            or np.any((faces == k).any(1) & (faces == j).any(1))
        ):
            continue
        ring = np.setdiff1d(cells[mask], [k, j])
        if len(ring) != 3 or np.any(np.isin(cells, ring).sum(1) == 3):
            continue
        replacement = oriented(x, [[k, *ring], [j, *ring]], sign)
        old = qual(x[cells[mask]])
        r, d, v = qual(x[replacement])
        if (
            abs(v.sum() - old[2].sum()) > 1e-10 * old[2].sum()
            or r.min() <= old[0].min()
            or d.min() < 2
        ):
            continue
        cells = np.vstack([cells[~mask], replacement])
        touch = (cells == k).any(1)
    star = cells[touch]
    side = (faces == k).any(1)
    outer = cells[~touch].tolist()
    surface = faces[~side].tolist()
    rays = np.setdiff1d(star, k)
    # One global edge ordering makes neighboring prism diagonals agree.
    order = np.linalg.norm(x - point, axis=1)
    volume = qual(x[star])[2].sum()
    current = np.arange(len(x))
    for depth in range(count + 1):
        core = current[star]
        boundary = surface + current[faces[side]].tolist()
        yield dict(
            nodes=x.ravel(),
            tets=(np.vstack([outer, core]) if outer else core).ravel(),
            triangles=np.asarray(boundary).ravel(),
        )
        if depth == count:
            return
        inner = current.copy()
        inner[rays] = len(x) + np.arange(len(rays))
        x = np.vstack([x, point + (x[current[rays]] - point) * ratio])

        def belt(items):
            for row in items:
                ids = sorted((i for i in row if i != k), key=lambda i: (order[i], i))
                for cut in range(len(ids)):
                    yield [*current[ids[: cut + 1]], *inner[ids[cut:]]]

        added = oriented(x, list(belt(star)), sign)
        r, d, v = qual(x[added])
        if (
            r.min() < 0.05
            or d.min() < 2
            or abs(v.sum() / volume - (1 - ratio**3)) > 1e-6
        ):
            raise ValueError("layer quality or coverage")
        outer.extend(added.tolist())
        for face in faces[side]:
            normal = np.cross(*(x[face[1:]] - x[face[0]]))
            for tri in belt([face]):
                if normal @ np.cross(*(x[tri[1:]] - x[tri[0]])) < 0:
                    tri.reverse()
                surface.append(tri)
        current = inner
        volume *= ratio**3
