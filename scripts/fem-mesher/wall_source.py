"""Conditional source-to-STEP bound for matched convex planar trims.

Matching a bijection of all vertices and the face incidence graph lets us
transport every convex combination in both directions. Coordinates are the
imported vertices. OCCT tolerance and representation errors beyond that
model must be covered separately by the numerical allowance.
"""

import base64
import hashlib
import math
from fractions import Fraction as Q


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def cross(a, b):
    return tuple(a[i - 2] * b[i - 1] - a[i - 1] * b[i - 2] for i in range(3))


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def model(solid):
    vertices = solid.Vertices()
    if not solid.isValid() or not 4 <= len(vertices) <= 512:
        raise ValueError("invalid solid or vertex budget")
    points = [tuple(map(Q, v.toTuple())) for v in vertices]
    indices = {v: i for i, v in enumerate(vertices)}
    faces = {}
    for i, face in enumerate(solid.Faces(), 1):
        edges = face.Edges()
        if (
            face.geomType() != "PLANE"
            or len(face.Wires()) != 1
            or len(edges) > 64
            or any(e.geomType() != "LINE" for e in edges)
        ):
            raise ValueError("unsupported face or trim")
        ids = frozenset(indices[v] for v in face.Vertices())
        if len(ids) != len(edges) or len(ids) < 3 or ids in faces:
            raise ValueError("ambiguous face")
        # Every line segment must support the entire convex polygon.
        for e in edges:
            a, b = [points[indices[v]] for v in e.Vertices()]
            d = sub(b, a)
            rays = [cross(d, sub(points[k], a)) for k in ids]
            axis = next((r for r in rays if any(r)), None)
            if axis is None or any(
                any(cross(axis, r)) or dot(axis, r) < 0 for r in rays
            ):
                raise ValueError("nonconvex or nonplanar trim")
        faces[ids] = i
    return points, faces


def compare(path, solid, encoded, allowance):
    import cadquery as cq
    import numpy as np
    from scipy.spatial import cKDTree

    if not isinstance(encoded, str) or len(encoded) > 6000000:
        raise ValueError("invalid reference size")
    payload = base64.b64decode(encoded, validate=True)
    path.write_bytes(payload)
    imported = cq.importers.importStep(str(path))
    if imported.size() != 1:
        raise ValueError("single source required")
    source = imported.val()
    if len(source.Solids()) != 1 or not source.isValid():
        raise ValueError("single source solid required")
    x, a = model(source.Solids()[0])
    y, b = model(cq.Shape.cast(solid))
    if len(x) != len(y) or len(a) != len(b):
        raise ValueError("topology changed")
    dist, near = cKDTree(np.asarray(y, float)).query(np.asarray(x, float), k=2)
    match = near[:, 0].tolist()
    if len(set(match)) != len(x) or np.any(dist[:, 0] >= dist[:, 1]):
        raise ValueError("ambiguous vertex correspondence")

    def upper(i):
        delta = sub(x[i], y[match[i]])
        sq = dot(delta, delta)
        if not sq:
            return 0.0
        from line_setback import root

        v = float(root(sq)[1])
        if Q(v) ** 2 < sq:
            v = math.nextafter(v, math.inf)
        return v

    bounds = list(map(upper, range(len(x))))
    rows = []
    for ids, index in a.items():
        other = b.get(frozenset(match[k] for k in ids))
        if other is None:
            raise ValueError("face correspondence changed")
        rows.append(
            dict(sourceFace=index, stepFace=other, upperMm=max(bounds[k] for k in ids))
        )
    return dict(
        mode="convex-planar",
        sourceHash="sha256:" + hashlib.sha256(payload).hexdigest(),
        upperMm=max(bounds),
        withinAllowance=max(bounds) <= allowance,
        faces=rows,
    )
