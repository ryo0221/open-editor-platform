"""Export only sampled exterior P2 faces. Keep owner-specific stresses at seams."""

import hashlib

import numpy as np


def surface(mesh, points, coordinates, displacement, mises, principal):
    import ngsolve as ng

    # Interpolation points are local to the element. Use topological IDs for
    # boundary membership, never spatial proximity to a neighbouring element.
    boundary = {tuple(sorted(v.nr for v in e.vertices)) for e in mesh.Elements(ng.BND)}
    if not boundary or len(boundary) > 11000:
        return None
    rule = np.array(points)
    corners = [points.index(tuple(v)) for v in np.eye(4)[:, :3]]
    xyz = coordinates.reshape(-1, len(rule), 3)
    samples, triangles, owners = [], [], []
    topology = hashlib.sha256()
    for element in mesh.Elements(ng.VOL):
        ids = [v.nr for v in element.vertices]
        for opposite in range(4):
            f = [i for i in range(4) if i != opposite]
            key = tuple(sorted(ids[i] for i in f))
            if key not in boundary:
                continue
            boundary.remove(key)
            # Bind each occurrence to its ordered owner tetrahedron AND oriented face.
            topology.update(np.asarray([element.nr, *ids, opposite], dtype="<i8").tobytes())
            p = xyz[element.nr, corners]
            expected = [mesh[v].point for v in element.vertices]
            if not np.allclose(p, expected, rtol=0, atol=1e-7):
                return None
            a, b, c = f
            if np.dot(np.cross(p[b] - p[a], p[c] - p[a]), p[opposite] - p[a]) > 0:
                b, c = c, b
            owners.append(element.nr)
            base = len(samples)
            for i, j in [(a, a), (b, b), (c, c), (a, b), (b, c), (c, a)]:
                local = points.index(tuple((rule[corners[i]] + rule[corners[j]]) / 2))
                samples.append(element.nr * len(rule) + local)
            triangles.extend(base + i for i in (0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5))
    if boundary:
        return None
    topology.update(np.asarray(samples, dtype="<i8").tobytes())
    topology.update(np.asarray(rule, dtype="<f8").tobytes())
    return dict(
        owners=owners,
        sampleMap=topology.hexdigest(),
        nodes=coordinates[samples].ravel().tolist(),
        displacement=displacement[samples].ravel().tolist(),
        mises=mises[samples].tolist(),
        principal=principal[samples].tolist(),
        triangles=triangles,
    )
