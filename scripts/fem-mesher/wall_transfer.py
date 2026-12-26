"""Bind STEP EDGE_LOOP successors to the actual OCCT uses, before healing evidence is lost."""


def traced_step(path):
    import cadquery as cq
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader

    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone:
        raise ValueError("STEP File could not be loaded")
    for i in range(reader.NbRootsForTransfer()):
        if not reader.TransferRoot(i + 1):
            raise ValueError("incomplete STEP transfer")
    if reader.NbShapes() != 1:
        raise ValueError("single STEP root required")
    body = cq.Shape.cast(reader.Shape(1))
    solids = body.Solids()
    if len(solids) != 1 or not body.isValid():
        raise ValueError("one valid solid required")
    return solids[0], reader


def canonical(order):
    if not order or sorted(order) != list(range(1, len(order) + 1)):
        return None
    pivot = order.index(1)
    return order[pivot:] + order[:pivot]


def loop_order(face, wire, entity):
    from OCP.BRep import BRep_Tool
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FORWARD, TopAbs_REVERSED
    from OCP.TopExp import TopExp, TopExp_Explorer
    from OCP.TopoDS import TopoDS

    raw_face = entity(face.wrapped)
    loop = entity(wire.wrapped)
    if (
        not raw_face
        or not loop
        or not hasattr(loop, "NbEdgeList")
        or not hasattr(raw_face, "NbBounds")
    ):
        return None
    bounds = [
        raw_face.BoundsValue(i)
        for i in range(1, raw_face.NbBounds() + 1)
        if raw_face.BoundsValue(i).Bound() == loop
    ]
    if len(bounds) != 1 or not 0 < loop.NbEdgeList() <= 128:
        return None
    # A void shell reverses the uses relative to the underlying face.
    # Compare the imported occurrence with ADVANCED_FACE.same_sense.
    sense = face.wrapped.Orientation() == TopAbs_FORWARD
    forward = bounds[0].Orientation() == (sense == raw_face.SameSense())
    visit = TopExp_Explorer(wire.wrapped, TopAbs_EDGE)
    uses = []
    poles = []
    while visit.More():
        edge = TopoDS.Edge_s(visit.Current())
        visit.Next()
        if edge.Orientation() not in (TopAbs_FORWARD, TopAbs_REVERSED):
            return None
        row = (
            entity(edge),
            entity(TopExp.FirstVertex_s(edge, True)),
            entity(TopExp.LastVertex_s(edge, True)),
        )
        if not row[1] or not row[2] or len(uses) >= 128:
            return None
        if not row[0]:
            if (
                not BRep_Tool.Degenerated_s(edge)
                or row[1] != row[2]
                or not TopExp.FirstVertex_s(edge, True).IsSame(
                    TopExp.LastVertex_s(edge, True)
                )
            ):
                return None
            poles.append(len(uses) + 1)
        uses.append((*row, edge.Orientation() == TopAbs_FORWARD))
    if len(uses) - len(poles) != loop.NbEdgeList():
        return None
    ordered = []
    for i in range(1, loop.NbEdgeList() + 1):
        oe = loop.EdgeListValue(i)
        if not oe:
            return None
        a, b = oe.EdgeStart(), oe.EdgeEnd()
        if not forward:
            a, b = b, a
        key = (oe.EdgeElement(), a, b, oe.Orientation() == forward)
        hits = [k for k, use in enumerate(uses, 1) if use == key]
        if len(hits) != 1:
            return None
        ordered.extend(hits)
    if not forward:
        ordered.reverse()
    # OCCT inserts a zero-length use at a pole, absent from EDGE_LOOP.
    # Only a unique occurrence of its source vertex permits insertion.
    for idx in poles:
        slots = [
            i
            for i, (left, right) in enumerate(zip(ordered[-1:] + ordered[:-1], ordered))
            if uses[left - 1][2] == uses[idx - 1][1] == uses[right - 1][1]
        ]
        if len(slots) != 1:
            return None
        ordered.insert(slots[0], idx)
    result = canonical(ordered)
    if not result or not all(
        uses[i - 1][2] == uses[j - 1][1]
        for i, j in zip(result, result[1:] + result[:1])
    ):
        return None
    return result


class InputOrders(dict):
    """Orders witnessed by the inspected STEP alone, without a separate reference."""


def orders(body, reader, *, inspected_only=False):
    transfer = reader.WS().TransferReader()

    def entity(shape):
        return transfer.EntityFromShapeResult(shape, 1)

    evidence = InputOrders() if inspected_only else {}
    for i, face in enumerate(body.Faces(), 1):
        for j, wire in enumerate(face.Wires(), 1):
            try:
                if inspected_only and not entity(wire.wrapped):
                    # No transfer record: a unique OCCT vertex cycle may
                    # still supply independent evidence of the interior.
                    continue
                evidence[i, j] = loop_order(face, wire, entity)
            except (RuntimeError, ValueError, AttributeError, TypeError):
                # A generated or repaired edge can have no source entity.
                evidence[i, j] = None
    return evidence


def bind_orders(rows, source, target):
    """Use only after the exact face and shared incidence bijection."""
    matched = {}
    for row in rows:
        for wire in row["wires"]:
            key = (row["stepFace"], wire["stepWire"])
            left = source.get((row["sourceFace"], wire["sourceWire"]))
            right = target.get(key)
            wire.update(sourceOrder=left, stepOrder=right)
            if not left or not right:
                wire["orderStatus"] = "missing"
            elif left != right:
                wire["orderStatus"] = "conflict"
            else:
                wire["orderStatus"] = "matched"
                matched[key] = right
    return matched


def vertex_cycle(uses):
    """A single directed cycle from OCCT vertex identity alone.

    Do not depend on the enumeration order or choose between branches.
    In particular, a CAD vertex repeated in a seam is not a unique successor.
    """
    if not 0 < len(uses) <= 128:
        return None
    edges = []
    for _, a, b in uses:
        if a[2] not in (-1, 1) or a[2] != -b[2] or a[1].IsNull() or b[1].IsNull():
            return None
        edges.append((a[1], b[1]) if a[2] > 0 else (b[1], a[1]))
    path = []
    i = 0
    while i + 1 not in path:
        path.append(i + 1)
        matches = [j for j, (start, _) in enumerate(edges) if edges[i][1].IsSame(start)]
        if len(matches) != 1:
            return None
        i = matches[0]
    return path if i == 0 and len(path) == len(uses) else None


def spatial_interior(patch, uses, order, arcs, record):
    """Recover a retained subdomain when projected p-curves disagree at a corner.

    A single tensor graph with two independent affine coordinates is
    injective. Prove all four sides coincide with the actual 3D line
    uses, including parameter limits. Protect the *entire* discrepancy
    strip of each projected edge. Never infer exterior from this test.
    """
    from fractions import Fraction as Q
    from OCP.BRep import BRep_Tool
    from wall_certificate import TRIM_JOIN_UV

    if len(uses) != 4 or sorted(order) != [1, 2, 3, 4]:
        return None
    net, uv = patch
    if any(q[3] != net[0][0][3] or q[3] <= 0 for row in net for q in row):
        return None
    xyz = [[tuple(Q(x) / q[3] for x in q[:3]) for q in row] for row in net]
    origin = xyz[0][0]
    basis = [[b - a for a, b in zip(origin, pt)] for pt in (xyz[-1][0], xyz[0][-1])]
    axes = [
        k
        for k in range(3)
        if all(
            pt[k]
            == origin[k]
            + basis[0][k] * Q(i, len(xyz) - 1)
            + basis[1][k] * Q(j, len(row) - 1)
            for i, row in enumerate(xyz)
            for j, pt in enumerate(row)
        )
    ]
    if not any(
        basis[0][i] * basis[1][j] != basis[0][j] * basis[1][i]
        for i in axes
        for j in axes
    ):
        return None

    limits = list(uv)
    sides = [xyz[0], xyz[-1], [row[0] for row in xyz], [row[-1] for row in xyz]]
    used = set()
    walk = []
    for idx in order:
        edge, a, b = uses[idx - 1]
        curve = BRep_Tool.Curve_s(edge, 0.0, 0.0)
        if (
            not curve
            or curve.DynamicType().Name() != "Geom_Line"
            or a[2] not in (-1, 1)
        ):
            return None
        pos = curve.Position()
        o, d = map(
            lambda v: tuple(map(Q, v.Coord())), (pos.Location(), pos.Direction())
        )
        ends = [
            tuple(p + Q(t) * v for p, v in zip(o, d)) for t in BRep_Tool.Range_s(edge)
        ]
        if any(
            tuple(map(Q, BRep_Tool.Pnt_s(vertex).Coord())) != pt
            for (_, vertex, _), pt in zip((a, b), ends)
        ):
            return None
        match = [k for k, row in enumerate(sides) if {row[0], row[-1]} == set(ends)]
        if len(match) != 1 or match[0] in used:
            return None
        k = match[0]
        used.add(k)
        line = sides[k]
        if any(
            x != p + (q - p) * Q(i, len(line) - 1)
            for i, pt in enumerate(line)
            for x, p, q in zip(pt, line[0], line[-1])
        ):
            return None
        walk.append((a, b) if a[2] == 1 else (b, a))
        axis = k // 2
        coords = [pt[axis] for arc in arcs[idx - 1] for pt in arc]
        # Include the true edge, all UV control hulls, and the local
        # vertex repair margin. Inside this rectangle neither projected
        # nor spatial boundary can cross or change the winding.
        limits[k] = (
            min(*coords, uv[k]) - TRIM_JOIN_UV
            if k % 2
            else max(*coords, uv[k]) + TRIM_JOIN_UV
        )
    if any(not b[1].IsSame(c[1]) for (_, b), (c, _) in zip(walk, walk[1:] + walk[:1])):
        return None
    l, r, s, t = limits
    if l >= r or s >= t:
        return None

    def outside(_):
        return False

    outside.inside = lambda box: l < box[0] <= box[1] < r and s < box[2] <= box[3] < t
    record.update(method="spatial-interior", interiorUv=list(map(str, limits)))
    if "orderEvidence" in record:
        record["sourceOrder"] = order
    else:
        record["orderEvidence"] = "vertex-cycle"
    return outside
