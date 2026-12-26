"""Exact oriented OCCT face correspondence for STEP comparisons.

Match equal faces only. No nearest-neighbour search, subdivision, or
inference about a changed surface belongs in this identity test.
"""

import io
from OCP.BinTools import BinTools_Curve2dSet, BinTools_CurveSet, BinTools_SurfaceSet
from OCP.BRep import BRep_Tool as Tool
from OCP.TopExp import TopExp


def binary(geometry, table):
    if geometry is None:
        raise ValueError("missing geometry")
    items = table()
    items.Add(geometry)
    buf = io.BytesIO()
    items.Write(buf)
    return buf.getvalue()


def use_key(face, edge):
    # Capture just this occurrence's p-curve. Serializing the entire
    # edge here would encode the order in which adjacent faces arrived.
    curve = Tool.Curve_s(edge, 0.0, 0.0)
    if not curve and not Tool.Degenerated_s(edge):
        raise ValueError("missing edge curve")
    return (
        int(edge.Orientation()),
        Tool.Degenerated_s(edge),
        binary(curve, BinTools_CurveSet) if curve else b"",
        Tool.Range_s(edge),
        binary(Tool.CurveOnSurface_s(edge, face, 0.0, 0.0), BinTools_Curve2dSet),
        Tool.Range_s(edge, face),
        tuple(
            Tool.Pnt_s(fn(edge, True)).Coord()
            for fn in (TopExp.FirstVertex_s, TopExp.LastVertex_s)
        ),
    )


def aligned(keys):
    if not 1 <= len(keys) <= 128 or len(set(keys)) != len(keys):
        raise ValueError("ambiguous edge occurrence")
    start = keys.index(min(keys))
    return tuple(keys[start:] + keys[:start]), start


class FaceMismatch(ValueError):
    pass


def match_faces(source, target, *, cyclic=False):
    """Match complete OCCT BReps, without assuming face enumeration order.

    An exact binary match includes the trimmed support and p-curves. Do
    not infer an ordering from near-coincident vertices. Check that shared
    edge and vertex uses induce bijections across all matched faces.
    """
    from OCP.BinTools import BinTools
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FORWARD, TopAbs_REVERSED
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS
    import cadquery as cq

    def index(shape):
        vertices = {v: i for i, v in enumerate(shape.Vertices(), 1)}
        from OCP.TopTools import TopTools_IndexedMapOfShape

        edges = TopTools_IndexedMapOfShape()
        TopExp.MapShapes_s(shape.wrapped, TopAbs_EDGE, edges)
        faces = {}
        size = 0
        for i, face in enumerate(shape.Faces(), 1):
            buf = io.BytesIO()
            BinTools.Write_s(face.wrapped, buf)
            data = buf.getvalue()
            size += len(data)
            if size > 16000000 or i > 2048 or data in faces:
                raise ValueError("ambiguous face or topology budget")
            wires = []
            signatures = []
            for wire in face.Wires():
                visit = TopExp_Explorer(wire.wrapped, TopAbs_EDGE)
                uses = []
                keys = []
                while visit.More():
                    edge = TopoDS.Edge_s(visit.Current())
                    visit.Next()
                    sign = {TopAbs_FORWARD: 1, TopAbs_REVERSED: -1}.get(
                        edge.Orientation()
                    )
                    if not sign:
                        raise ValueError("unsupported orientation")
                    if cyclic:
                        keys.append(use_key(face.wrapped, edge))
                    index_edge = edges.FindIndex(edge)
                    if not index_edge:
                        raise ValueError("unknown edge")
                    uses.append(
                        (
                            index_edge,
                            sign,
                            vertices[cq.Vertex(TopExp.FirstVertex_s(edge, True))],
                            vertices[cq.Vertex(TopExp.LastVertex_s(edge, True))],
                        )
                    )
                if not uses:
                    raise ValueError("empty wire")
                start = 0
                if cyclic:
                    signature, start = aligned(keys)
                    signatures.append((int(wire.wrapped.Orientation()), signature))
                wires.append((uses, start))
            if cyclic:
                data = (
                    int(face.wrapped.Orientation()),
                    binary(Tool.Surface_s(face.wrapped), BinTools_SurfaceSet),
                    tuple(signatures),
                )
                if data in faces:
                    raise ValueError("ambiguous face")
            faces[data] = (i, wires)
        return faces, edges.Extent(), len(vertices)

    left, ne, nv = index(source)
    right, me, mv = index(target)
    if not left or left.keys() != right.keys() or (ne, nv) != (me, mv):
        raise FaceMismatch("trimmed reference faces differ")
    rows = []
    emap, vmap = {}, {}
    for data, (i, first) in left.items():
        j, second = right[data]
        wires = []
        for k, ((a, x0), (b, y0)) in enumerate(zip(first, second, strict=True), 1):
            shift = (y0 - x0) % len(b)
            rotated = b[shift:] + b[:shift]
            for (e, d, x, y), (f, h, u, v) in zip(a, rotated, strict=True):
                if (
                    d != h
                    or emap.setdefault(e, f) != f
                    or vmap.setdefault(x, u) != u
                    or vmap.setdefault(y, v) != v
                ):
                    raise ValueError("inconsistent incidence")
            wires.append(
                dict(
                    sourceWire=k,
                    stepWire=k,
                    sourceUses=a,
                    stepUses=b,
                    candidates=1,
                    **({"useShift": shift} if cyclic else {})
                )
            )
        rows.append(dict(sourceFace=i, stepFace=j, upperMm=0, wires=wires))
    for mapping, n in ((emap, ne), (vmap, nv)):
        if len(mapping) != n or len(set(mapping.values())) != n:
            raise ValueError("ambiguous incidence")
    return rows


def identical_faces(source, target):
    try:
        return match_faces(source, target)
    except FaceMismatch:
        return match_faces(source, target, cyclic=True)


def proven_face_pairs(source, target):
    """Exact oriented pairs if the whole supplied shape matches, else none.
    Also accepts individual faces. This does not establish protected identity.
    """
    try:
        return [
            (row["sourceFace"], row["stepFace"])
            for row in identical_faces(source, target)
        ]
    except (ValueError, RuntimeError, KeyError):
        return []
