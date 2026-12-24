"""Local constrained tetrahedralization of an OCCT-verified planar shell.

Read a closed oriented indexed shell and protected triangle indices from stdin.
Never merge a protected face. Free neighbours share a marker only across
coplanar edges. stdout is reserved for the audited mesh.
"""

import json, sys, os
from itertools import combinations
import numpy as np
import tetgen
from scipy.sparse.csgraph import connected_components
from scipy.sparse import coo_matrix
from scipy.optimize import minimize


def qual(P):
    a, b, c = (P[:, 1:] - P[:, 0, None]).transpose(1, 0, 2)
    n = np.array([np.cross(a, b), np.cross(b, c), np.cross(c, a)])
    n = np.concatenate((n, [-n.sum(0)]))
    d = np.linalg.norm(n, axis=2)
    vol = abs((a * n[1]).sum(1))
    r = vol / d.sum(0)
    R = np.linalg.norm(
        np.linalg.solve(
            P[:, 1:] - P[:, 0, None],
            np.sum((P[:, 1:] - P[:, 0, None]) ** 2, axis=2)[..., None] / 2,
        ),
        axis=1,
    ).ravel()
    N = n / d[:, :, None]
    D = np.rad2deg(
        np.arccos(
            np.clip(
                np.max(
                    [-(N[i] * N[j]).sum(1) for i, j in combinations(range(4), 2)], 0
                ),
                -1,
                1,
            )
        )
    )
    return 3 * r / R, D, vol / 6


def condition(p, e, f):
    """Optimise one vertex star at a time in the null space of its face normals."""
    norm = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    norm /= np.linalg.norm(norm, axis=1)[:, None]
    adj = [[] for i in p]
    bd = [[] for i in p]
    for i, t in enumerate(e):
        for j in t:
            adj[j].append(i)
    for i, t in enumerate(f):
        for j in t:
            bd[j].append(i)
    basis = []
    for i, a in enumerate(bd):
        u, s, v = np.linalg.svd(norm[a], full_matrices=True)
        basis.append(v[sum(s > 1e-9) :])

    def val(t):
        P = p[t]
        r, d, v = qual(P)
        sign = np.linalg.det(P[:, 1:] - P[:, 0, None])
        return np.where(sign > 0, np.minimum(r, 0.025 * d), -1.0)

    for k in range(12):
        Q = val(e)
        bad = np.where(Q < 0.050001)[0]
        if not len(bad):
            break
        for i in bad[np.argsort(Q[bad])]:
            for j in sorted(e[i], key=lambda j: -len(basis[j])):
                B = basis[j]
                n = len(B)
                if not n:
                    continue
                t = e[adj[j]]
                cur = p[j].copy()
                orig = val(t).min()
                if orig >= 0.052:
                    continue
                size = np.max(np.linalg.norm(p[t] - cur, axis=2))

                def fun(z):
                    p[j] = cur + z @ B
                    return -val(t).min()

                r = minimize(
                    fun,
                    np.zeros(n),
                    method="Nelder-Mead",
                    options={
                        "initial_simplex": np.vstack(
                            (np.zeros(n), np.eye(n) * size * 0.002)
                        ),
                        "maxiter": 80,
                    },
                )
                p[j] = cur + r.x @ B if -r.fun > orig else cur
    if np.min(val(e)) < 0.05:
        raise ValueError("unresolved element quality")


def area(tri):
    return (
        np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
        / 2
    )


def generate(data, level):
    p = np.asarray(data["vertices"], dtype=float)
    f = np.asarray(data["triangles"], dtype=np.int32)
    protected = set(data["protected"])
    N = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
    N /= np.linalg.norm(N, axis=1)[:, None]
    edges = {(t[k], t[(k + 1) % 3]): i for i, t in enumerate(f) for k in range(3)}
    links = [
        (i, edges[b, a])
        for (a, b), i in edges.items()
        if i not in protected
        and edges[b, a] not in protected
        and np.linalg.norm(N[i] - N[edges[b, a]]) < 1e-10
    ]
    I, J = zip(*links) if links else ([], [])
    ng, tags = connected_components(
        coo_matrix((np.ones(len(I)), (I, J)), shape=(len(f), len(f))), directed=False
    )
    tags += 1
    engine = tetgen.TetGen(p, f, tags)
    q, e, *_ = engine.tetrahedralize(
        switches=["pzQq2/5", "pzQq2/5a22", "pzQq2/5a10"][level]
    )
    t = engine.trifaces[:, ::-1].copy()
    m = engine.triface_markers
    if not np.array_equal(np.unique(m), np.arange(1, ng + 1)):
        raise ValueError("missing facet")
    condition(q, e, t)
    # Confirm every patch lies on its original plane, faces out and still
    # covers the same area. Check its perimeter against the original segments.
    source = np.unique(tags, return_index=True)[1]
    normals = N[source[m - 1]]
    dev = np.max(
        abs(np.sum((q[t] - p[f[source[m - 1], 0], None]) * normals[:, None], axis=2))
    )
    err = np.max(abs(np.bincount(m, area(q[t])) - np.bincount(tags, area(p[f]))))
    if (
        dev > 1e-9
        or err > 1e-8
        or not np.all(
            (np.cross(q[t[:, 1]] - q[t[:, 0]], q[t[:, 2]] - q[t[:, 0]]) * normals).sum(
                1
            )
            > 0
        )
    ):
        raise ValueError("changed plane or area")
    boundary = {}
    for (a, b), i in edges.items():
        j = edges[b, a]
        if tags[i] != tags[j]:
            boundary.setdefault((tags[i], tags[j]), []).append((a, b))
    right = {
        (a, b): m[i] for i, tri in enumerate(t) for a, b in zip(tri, np.roll(tri, -1))
    }
    for (a, b), left in right.items():
        other = right[b, a]
        if other == left:
            continue

        def on(u, v):
            d = p[v] - p[u]
            x = q[[a, b]] - p[u]
            z = x @ d / (d @ d)
            return np.all(
                np.linalg.norm(x - np.clip(z, 0, 1)[:, None] * d, axis=1) < 1e-8
            )

        if not any(on(u, v) for u, v in boundary.get((left, other), [])):
            raise ValueError("changed ridge")
    idx = np.unique(t)
    reorder = np.r_[idx, np.setdiff1d(np.arange(len(q)), idx)]
    imap = np.argsort(reorder)
    return dict(
        nodes=q[reorder].flatten().tolist(),
        boundary=len(idx),
        triangles=imap[t].flatten().tolist(),
        tags=source[m - 1].tolist(),
        tets=imap[e].flatten().tolist(),
        planeErrorMm=dev,
        areaErrorMm2=err,
    )


def split(mesh, point, h, radius=1.0, budget=17000):
    p = np.array(mesh["nodes"]).reshape(-1, 3).tolist()
    tet = np.array(mesh["tets"]).reshape(-1, 4).tolist()
    tri = np.array(mesh["triangles"]).reshape(-1, 3).tolist()
    tags = mesh["tags"][:]
    star = [set() for _ in p]
    bd = [set() for _ in p]
    candidates = {}
    for i, t in enumerate(tet):
        for j in t:
            star[j].add(i)
        if not any(
            sum((x - y) ** 2 for x, y in zip(p[j], point)) < radius**2 for j in t
        ):
            continue
        for a, b in combinations(sorted(t), 2):
            length = sum((x - y) ** 2 for x, y in zip(p[a], p[b]))
            if length > h * h:
                candidates[a, b] = length
    for i, t in enumerate(tri):
        for j in t:
            bd[j].add(i)
    for a, b in sorted(candidates, key=candidates.get, reverse=True):
        if len(tet) >= budget:
            break
        cells = sorted(star[a] & star[b])
        if not cells:
            continue
        m = len(p)
        p.append([(x + y) * 0.5 for x, y in zip(p[a], p[b])])

        def children(t):
            return [[m if k == v else k for k in t] for v in [a, b]]

        q = np.array(
            [[p[j] for j in child] for i in cells for child in children(tet[i])]
        )
        r, d, _ = qual(q)
        if r.min() < 0.05 or d.min() < 2:
            p.pop()
            continue
        for adjacent, items, ids in [
            (star, tet, cells),
            (bd, tri, sorted(bd[a] & bd[b])),
        ]:
            adjacent.append(set())
            for i in ids:
                for j in items[i]:
                    adjacent[j].remove(i)
                x, y = children(items[i])
                items[i] = x
                for j in x:
                    adjacent[j].add(i)
                for j in y:
                    adjacent[j].add(len(items))
                items.append(y)
                if items is tri:
                    tags.append(tags[i])
    order = sorted(range(len(p)), key=lambda j: not bd[j])
    rev = np.argsort(order)
    return dict(
        mesh,
        nodes=np.array(p)[order].flatten().tolist(),
        boundary=sum(bool(x) for x in bd),
        triangles=rev[tri].flatten().tolist(),
        tets=rev[tet].flatten().tolist(),
        tags=tags,
    )


if __name__ == "__main__":
    # Host supplies the untransformed shell and the source face indices of
    # all loads and supports. Only planar, free, adjacent facets are merged.
    data = json.load(sys.stdin)
    output = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    if len(sys.argv) == 2:
        level = int(sys.argv[1])
        if level not in range(3):
            raise ValueError("level")
        result = generate(data, level)
    else:
        levels = [generate(data, 0)]
        if "peak" in data:
            for size in data["sizes"]:
                finer = split(levels[-1], data["peak"], size)
                if len(finer["tets"]) <= len(levels[-1]["tets"]):
                    raise ValueError("refinement stalled")
                levels.append(finer)
        else:
            levels.extend(generate(data, i) for i in (1, 2))
        if "followPeak" in data:
            finer = split(
                levels[-1], data["followPeak"], 0.14, radius=0.45, budget=17700
            )
            if len(finer["tets"]) <= len(levels[-1]["tets"]):
                raise ValueError("follow-up refinement stalled")
            levels.append(finer)
        result = dict(
            shell=dict(vertices=data["vertices"], triangles=data["triangles"]),
            protected=data["protected"],
            levels=levels,
        )
    json.dump(result, output, allow_nan=False)
    output.close()
