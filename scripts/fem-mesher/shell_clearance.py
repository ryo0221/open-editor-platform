"""Conservative separation of quadratic boundary triangles.

A moving patch lies inside the convex hull of the Bernstein coefficients of
its start and end positions for the entire linear move. Test subpatch boxes
when the coarse boxes overlap. Budget exhaustion is inconclusive.
"""

import numpy as np


def controls(points):
    corners = points[..., :3, :]
    edges = 2 * points[..., 3:, :] - (corners + np.roll(corners, -1, axis=-2)) / 2
    return np.concatenate([corners, edges], axis=-2)


def split_weights():
    a, b, c = np.eye(3)
    d, e, f = (a + b) / 2, (b + c) / 2, (c + a) / 2
    children = np.array([[a, d, f], [d, b, e], [f, e, c], [d, e, f]])
    mid = (children + np.roll(children, -1, axis=1)) / 2
    bary = np.concatenate([children, mid], axis=1)
    return np.concatenate(
        [bary * (2 * bary - 1), 4 * bary * np.roll(bary, -1, axis=2)], axis=2
    )


def incident_check(hull, tri, pairs, tol):
    """Certify disjoint interiors for moving patches with shared corners."""
    if not pairs:
        return
    matrix = np.array([[0, 3, 5], [3, 1, 4], [5, 4, 2]])

    def fail(ids):
        raise ValueError(
            f"shell contact or unresolved seam: triangles {ids[0]}, {ids[1]}"
        )

    def unit(v):
        return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-30)

    def dot(v, d):
        return np.einsum("ijk,ik->ij", v, d)

    for start in range(0, len(pairs), 2048):
        batch = np.asarray(pairs[start : start + 2048])
        a, b = tri[batch[:, 0], :3], tri[batch[:, 1], :3]
        same = a[:, :, None] == b[:, None, :]
        count = same.sum((1, 2))
        if (count >= 3).any():
            fail(batch[count >= 3][0])
        shared = batch[count == 1]
        if len(shared):
            # A strict separating plane through the moving common vertex
            # separates the convex hulls except at that vertex.
            vectors = []
            for side, mask in enumerate([same.any(2), same.any(1)]):
                idx = mask[count == 1].argmax(1)
                p = hull[shared[:, side]]
                origin = p[np.arange(len(p)), :, idx]
                order = (idx[:, None] + [1, 2]) % 3
                take = np.column_stack([order, np.broadcast_to([3, 4, 5], (len(p), 3))])
                v = p[np.arange(len(p))[:, None], :, take] - origin[:, None]
                vectors.append(v.reshape(len(p), -1, 3) * (-1) ** side)
            raw = np.concatenate(vectors, axis=1)
            v = unit(raw)
            direction = v.sum(1)
            for _ in range(64):
                values = dot(raw, unit(direction))
                bad = np.where(values.min(1) <= tol)[0]
                if not len(bad):
                    break
                direction[bad] += v[bad, values[bad].argmin(1)]
            if len(bad):
                fail(shared[bad[0]])
        ids = batch[count == 2]
        if not len(ids):
            continue
        # In projection onto the initial edge chord, bound the common
        # quadratic edge's slope by its two Bernstein derivative controls.
        # Each patch must depart from that curve on a different side.
        controls2 = []
        mids = []
        for side, mask in enumerate([same.any(2), same.any(1)]):
            ix = ids[:, side]
            order = np.argsort(
                np.where(mask[count == 2], tri[ix, :3], np.iinfo(np.int64).max), axis=1
            )
            take = matrix[order[:, :, None], order[:, None, :]]
            mids.append(tri[ix, take[:, 0, 1]])
            controls2.append(hull[ix[:, None, None], :, take].transpose(0, 3, 1, 2, 4))
        if (mids[0] != mids[1]).any():
            fail(ids[mids[0] != mids[1]][0])
        left, right = controls2
        chord = unit(left[:, 0, 1, 1] - left[:, 0, 0, 0])

        def transverse(q):
            v = q[:, 0, 2, 2] - q[:, 0, 0, 0]
            return unit(v - dot(v[:, None], chord) * chord)

        normal = unit(transverse(left) - transverse(right))
        tangent = np.diff(left[:, :, :2, :2], axis=2).reshape(len(ids), -1, 3)
        dx = dot(tangent, chord)
        if (dx <= tol).any():
            fail(ids[(dx <= tol).any(1)][0])
        slope = (np.abs(dot(tangent, normal)) / dx).max(1)
        for side, q in enumerate(controls2):
            # Transfer barycentric weight from either endpoint to the
            # opposite vertex. Derivatives are affine in space and time.
            departure = q[:, :, 2] - q[:, :, 0]
            departure2 = q[:, :, 2] - q[:, :, 1]
            valid = np.zeros(len(ids), bool)
            for alpha in (0, 0.5, 1):
                vec = ((1 - alpha) * departure + alpha * departure2).reshape(
                    len(ids), -1, 3
                )
                valid |= (
                    dot(vec, normal) * (-1) ** side
                    > tol + slope[:, None] * abs(dot(vec, chord))
                ).all(1)
            if not valid.all():
                fail(ids[~valid][0])


def gap_interval(nodes, triangles, roots, components, check_budget=2000000):
    """Bracket the minimum shell distance with control boxes and actual nodes."""
    from scipy.spatial import cKDTree

    p = nodes[triangles]
    hull = controls(p)
    lo, hi = hull.min(1), hull.max(1)
    # A nearest node pair provides a witness. Filter by the longest box
    # radius before computing the box lower bound for each possible pair.
    centers = (lo + hi) / 2
    radii = np.linalg.norm(hi - lo, axis=1) / 2
    best = np.inf
    lower = np.inf
    for root in components[:-1]:
        left, right = np.flatnonzero(roots == root), np.flatnonzero(roots > root)
        rightpoints = p[right].reshape(-1, 3)
        leftpoints = p[left].reshape(-1, 3)
        dist, index = cKDTree(rightpoints).query(leftpoints)
        i = dist.argmin()
        if dist[i] < best:
            best = float(dist[i])
            witness = dict(
                triangles=[int(left[i // 6]), int(right[index[i] // 6])],
                points=[leftpoints[i].tolist(), rightpoints[index[i]].tolist()],
            )
        tree = cKDTree(centers[right])
        maxradius = radii[right].max()
        for j in left:
            near = tree.query_ball_point(centers[j], best + maxradius + radii[j] + 1e-9)
            check_budget -= len(near)
            if check_budget < 0:
                raise ValueError("shell clearance budget")
            if near:
                k = right[near]
                gap = np.maximum(0, np.maximum(lo[j] - hi[k], lo[k] - hi[j]))
                lower = min(lower, np.linalg.norm(gap, axis=1).min())
    return dict(lowerMm=float(lower), upperMm=best, **witness)


def shell_gap(nodes, triangles, shift, tolerance=1e-7, budget=50000, audit=None):
    parent = {}

    def find(a):
        parent.setdefault(a, a)
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    for a, b, c in triangles[:, :3]:
        root = find(a)
        parent[find(b)] = root
        parent[find(c)] = root
    roots = np.array([find(i) for i in triangles[:, 0]])
    components = np.unique(roots)
    if len(components) > 64:
        raise ValueError("shell count")
    paths = np.stack([nodes[triangles], (nodes + shift)[triangles]], axis=1)
    hull = controls(paths)
    low, high = hull.min(axis=(1, 2)), hull.max(axis=(1, 2))
    weights = split_weights()

    def verify(a, b, depth):
        nonlocal budget
        budget -= 1
        if budget < 0:
            raise ValueError("shell clearance budget")
        ha, hb = controls(a), controls(b)
        gap = np.maximum(
            ha.min((0, 1)) - hb.max((0, 1)), hb.min((0, 1)) - ha.max((0, 1))
        )
        if gap.max() > tolerance:
            return
        if depth == 0:
            raise ValueError("shell contact or unresolved gap")
        for w in weights:
            verify(b, w @ a, depth - 1)

    # Sweep along the longest axis. Check incident pairs separately
    # since the shared seam itself must remain in contact.
    axis = np.ptp(nodes, axis=0).argmax()
    order = np.argsort(low[:, axis])
    starts = low[order, axis]
    pairs = []
    for index, j in enumerate(order):
        budget -= 1
        if budget < 0:
            raise ValueError("shell clearance budget")
        stop = np.searchsorted(starts, high[j, axis] + tolerance, side="right")
        other = order[index + 1 : stop]
        overlap = (
            (low[other] <= high[j] + tolerance) & (high[other] >= low[j] - tolerance)
        ).all(axis=1)
        candidates = other[overlap]
        incident = (triangles[candidates, :3, None] == triangles[j, :3]).any(
            axis=(1, 2)
        )
        pairs.extend((j, k) for k in candidates[incident])
        for k in candidates[~incident]:
            try:
                verify(paths[j], paths[k], 12)
            except ValueError as error:
                raise ValueError(f"{error}: triangles {j}, {k}") from error
    incident_check(hull, triangles, pairs, tolerance)
    if audit is not None:
        audit.update(shells=len(components), incidentPairs=len(pairs))
        if len(components) > 1:
            audit.update(
                before=gap_interval(nodes, triangles, roots, components),
                after=gap_interval(nodes + shift, triangles, roots, components),
            )
    return len(components)
