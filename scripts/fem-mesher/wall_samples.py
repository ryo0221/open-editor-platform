"""Inward normal chords on a P2 boundary linearised into four facets per face.
Only sampled chords are reported. Separation is checked on the curved patches
by shell_clearance, independently of this diagnostic.
"""

import numpy as np


def wall_samples(x, tri, tets, tags):
    # The opposite vertex identifies the material side even on cavity walls.
    inside = {tuple(sorted(t)): None for t in tri[:, :3]}
    for tet in tets:
        for i, v in enumerate(tet):
            key = tuple(sorted(tet[j] for j in range(4) if j != i))
            if key in inside:
                if inside[key] is not None:
                    raise ValueError("non-exterior triangle")
                inside[key] = v
    if len(inside) != len(tri) or None in inside.values():
        raise ValueError("missing exterior")
    corners = x[tri[:, :3]]
    inward = x[list(inside.values())] - corners[:, 0]
    cross = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    sign = np.sign((inward * cross).sum(1))
    f = x[tri[:, [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]].reshape(-1, 3)]
    center = f.mean(1)
    a, b, c = f.transpose(1, 0, 2)
    u, v = b - a, c - a
    n = np.cross(u, v) * np.repeat(sign, 4)[:, None]
    norm = np.linalg.norm(n, axis=1)
    if norm.min() <= 1e-14:
        raise ValueError("degenerate facet")
    n /= norm[:, None]
    # Traverse a bounding volume hierarchy for all rays together.
    inverse = np.divide(1, n, out=np.full_like(n, 1e30), where=abs(n) > 1e-30)
    best = np.full(len(f), np.inf)
    hits = np.full(len(f), -1, int)
    budget = 30000000

    def visit(ids, rays):
        nonlocal budget
        lo = f[ids].min((0, 1)) - 1e-9
        hi = f[ids].max((0, 1)) + 1e-9
        l = (lo - center[rays]) * inverse[rays]
        h = (hi - center[rays]) * inverse[rays]
        rays = rays[
            np.maximum(0, np.minimum(l, h).max(1))
            <= np.minimum(best[rays], np.maximum(l, h).min(1))
        ]
        if not len(rays):
            return
        if len(ids) > 24:
            axis = np.argmax(hi - lo)
            mid = len(ids) // 2
            ids = ids[np.argpartition(center[ids, axis], mid)]
            visit(ids[:mid], rays)
            visit(ids[mid:], rays)
            return
        budget -= len(ids) * len(rays)
        if budget < 0:
            raise ValueError("wall sampling budget")
        for start in range(0, len(rays), 2048):
            r = rays[start : start + 2048]
            d = n[r, None]
            s = center[r, None] - a[ids]
            p = np.cross(d, v[ids])
            q = np.cross(s, u[ids])
            det = (u[ids] * p).sum(2)
            det[abs(det) <= 1e-14] = np.nan
            with np.errstate(divide="ignore", invalid="ignore"):
                alpha = (s * p).sum(2) / det
                beta = (d * q).sum(2) / det
                dist = (q * v[ids]).sum(2) / det
            valid = (
                (abs(det) > 1e-14)
                & (alpha >= -1e-9)
                & (beta >= -1e-9)
                & (alpha + beta <= 1 + 1e-9)
                & (dist > 1e-8)
            )
            dist[~valid] = np.inf
            k = dist.argmin(1)
            update = dist.min(1) < best[r]
            best[r[update]] = dist.min(1)[update]
            hits[r[update]] = ids[k[update]]

    all_ids = np.arange(len(f))
    visit(all_ids, all_ids)
    valid = (hits >= 0) & ((n * n[hits]).sum(1) < -0.5)
    out = dict(
        samples=len(f),
        unresolved=int((hits < 0).sum()),
        oblique=int(((hits >= 0) & ~valid).sum()),
    )
    if valid.any():
        i = np.where(valid, best, np.inf).argmin()
        pair = [int(i // 4), int(hits[i] // 4)]
        out.update(
            sampleMm=float(best[i]),
            triangles=pair,
            faces=tags[pair].tolist(),
            points=[center[i].tolist(), (center[i] + n[i] * best[i]).tolist()],
        )
    return out
