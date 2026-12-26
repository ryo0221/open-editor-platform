"""Conditional source-to-STEP bounds for matched trims.

Exact OCCT face identity and translations of planar wire graphs also
cover nonconvex faces. For the convex planar case:

Matching a bijection of all vertices and the face incidence graph lets us
transport every convex combination in both directions. Coordinates are the
imported vertices. OCCT tolerance and representation errors beyond that
model must be covered separately by the numerical allowance.
"""

import base64
import hashlib
import math
from fractions import Fraction as Q
from step_match import identical_faces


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


def translated_topology(source, target):
    """Exact vertex translation, including nonconvex and multiply trimmed polygons."""

    def describe(solid):
        from OCP.TopExp import TopExp

        verts = solid.Vertices()
        if not 4 <= len(verts) <= 512:
            raise ValueError("vertex budget")
        points = [tuple(map(Q, v.toTuple())) for v in verts]
        base = min(points)
        coords = {v: sub(p, base) for v, p in zip(verts, points)}
        if len(set(points)) != len(points):
            raise ValueError("ambiguous vertex")
        ids = {p: i for i, p in enumerate(sorted(coords.values()))}
        faces = {}
        import cadquery as cq

        for i, f in enumerate(solid.Faces(), 1):
            if f.geomType() != "PLANE":
                raise ValueError("requires planar trims")
            pts = [coords[v] for v in f.Vertices()]
            vectors = [sub(p, pts[0]) for p in pts[1:]]
            normal = next(
                (cross(vectors[0], d) for d in vectors if any(cross(vectors[0], d))),
                None,
            )
            if not normal or any(dot(normal, d) for d in vectors):
                raise ValueError("nonplanar polygon")
            wires = {}
            for j, wire in enumerate(f.Wires(), 1):
                uses = []
                for e in wire.Edges():
                    if e.geomType() != "LINE":
                        raise ValueError("requires line trims")
                    use = tuple(
                        ids[coords[cq.Vertex(fn(e.wrapped, True))]]
                        for fn in (TopExp.FirstVertex_s, TopExp.LastVertex_s)
                    )
                    uses.append(use)
                if (
                    not uses
                    or len(set(uses)) != len(uses)
                    or len(set(a for a, _ in uses)) != len(uses)
                    or {a for a, _ in uses} != {b for _, b in uses}
                ):
                    raise ValueError("ambiguous wire")
                edges = dict(uses)
                v = min(edges)
                while v in edges:
                    v = edges.pop(v)
                if edges or tuple(sorted(uses)) in wires:
                    raise ValueError("disconnected or duplicate wire")
                wires[tuple(sorted(uses))] = j
            key = tuple(sorted(wires))
            if not key or key in faces:
                raise ValueError("ambiguous face")
            faces[key] = (i, wires)
        return base, ids, faces

    a, x, first = describe(source)
    b, y, last = describe(target)
    if x != y or first.keys() != last.keys():
        raise ValueError("nonuniform translation or wire change")
    delta = sub(a, b)
    from line_setback import root

    upper = (
        math.nextafter(float(root(dot(delta, delta))[1]), math.inf)
        if any(delta)
        else 0.0
    )
    rows = []
    for key, (i, wires) in first.items():
        j, other = last[key]
        rows.append(
            dict(
                sourceFace=i,
                stepFace=j,
                upperMm=upper,
                wires=[
                    dict(
                        sourceWire=wi,
                        stepWire=other[k],
                        candidates=1,
                        directedVertices=k,
                    )
                    for k, wi in wires.items()
                ],
            )
        )
    return rows, upper


def compare(
    path, solid, encoded, allowance, *, target_reader=None, verified_orders=None
):
    import cadquery as cq
    import numpy as np
    from scipy.spatial import cKDTree

    if not isinstance(encoded, str) or len(encoded) > 6000000:
        raise ValueError("invalid reference size")
    payload = base64.b64decode(encoded, validate=True)
    path.write_bytes(payload)
    from wall_transfer import traced_step, orders, bind_orders

    source, reader = traced_step(path)
    try:
        x, a = model(source)
        y, b = model(cq.Shape.cast(solid))
    except ValueError:
        try:
            rows, upper = translated_topology(source, cq.Shape.cast(solid))
        except ValueError:
            rows = identical_faces(source, cq.Shape.cast(solid))
            if target_reader is not None and verified_orders is not None:
                verified_orders.update(
                    bind_orders(
                        rows,
                        orders(source, reader),
                        orders(cq.Shape.cast(solid), target_reader),
                    )
                )
            return dict(
                mode="exact-trimmed-brep",
                sourceHash="sha256:" + hashlib.sha256(payload).hexdigest(),
                upperMm=0,
                withinAllowance=True,
                faces=rows,
            )
        return dict(
            mode="translated-polygons",
            sourceHash="sha256:" + hashlib.sha256(payload).hexdigest(),
            upperMm=upper,
            withinAllowance=upper <= allowance,
            faces=rows,
        )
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
