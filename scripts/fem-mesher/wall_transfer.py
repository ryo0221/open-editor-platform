"""Bind STEP EDGE_LOOP successors to the actual OCCT uses, before healing evidence is lost."""


def transfer_step(path, *, audit=None):
    """Preserve the reader and reject incomplete roots before shape inspection."""
    from OCP.IFSelect import IFSelect_RetDone
    from OCP.STEPControl import STEPControl_Reader

    reader = STEPControl_Reader()
    if reader.ReadFile(str(path)) != IFSelect_RetDone:
        raise ValueError("STEP File could not be loaded")
    if audit is not None:
        audit(reader.StepModel())
    for i in range(reader.NbRootsForTransfer()):
        if not reader.TransferRoot(i + 1):
            raise ValueError("incomplete STEP transfer")
    return reader


def millimetres(reader):
    from OCP.TColStd import TColStd_SequenceOfAsciiString as Strings

    units = Strings()
    reader.FileUnits(units, Strings(), Strings())
    return (
        reader.SystemLengthUnit() == 1
        and units.Size() == 1
        and units.Value(1).ToCString() == "millimetre"
    )


def traced_step(path, *, audit=None, strict=False):
    import cadquery as cq

    reader = transfer_step(path, audit=audit)
    if strict and not millimetres(reader):
        raise ValueError("STEP millimetres required")
    if reader.NbShapes() != 1:
        raise ValueError("single STEP root required")
    body = cq.Shape.cast(reader.Shape(1))
    solids = body.Solids()
    if len(solids) != 1 or not body.isValid():
        raise ValueError("one valid solid required")
    if strict:
        # Don't silently drop stray sheets, wires, points or repeated bodies.
        while body.ShapeType() == "Compound":
            children = list(body)
            if len(children) != 1:
                raise ValueError("one solid without loose geometry required")
            body = children[0]
        if body.ShapeType() != "Solid" or not body.Volume() > 0:
            raise ValueError("positive solid volume required")
    return solids[0], reader


def canonical(order):
    if not order or sorted(order) != list(range(1, len(order) + 1)):
        return None
    pivot = order.index(1)
    return order[pivot:] + order[:pivot]


def loop_order(face, wire, entity, *, partial=None, bound_loop=None):
    from OCP.BRep import BRep_Tool
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FORWARD, TopAbs_REVERSED
    from OCP.TopExp import TopExp, TopExp_Explorer
    from OCP.TopoDS import TopoDS

    raw_face = entity(face.wrapped)
    loop = bound_loop if bound_loop is not None else entity(wire.wrapped)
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
        if not row[0] and BRep_Tool.Degenerated_s(edge):
            if row[1] != row[2] or not TopExp.FirstVertex_s(edge, True).IsSame(
                TopExp.LastVertex_s(edge, True)
            ):
                return None
            poles.append(len(uses) + 1)
        uses.append((*row, edge.Orientation() == TopAbs_FORWARD))
    if len(uses) - len(poles) != loop.NbEdgeList():
        return None
    ordered = []
    raw = []
    for i in range(1, loop.NbEdgeList() + 1):
        oe = loop.EdgeListValue(i)
        if not oe:
            return None
        a, b = oe.EdgeStart(), oe.EdgeEnd()
        if not forward:
            a, b = b, a
        key = (oe.EdgeElement(), a, b, oe.Orientation() == forward)
        if not key[0] or not a or not b:
            return None
        raw.append(key)
    if not forward:
        raw.reverse()
    if any(not e for e, *_ in uses) and not poles and partial is not None:
        slots = partial_slots(raw, uses)
        if slots:
            partial.extend(slots)
        return None
    for key in raw:
        hits = [k for k, use in enumerate(uses, 1) if use == key]
        if len(hits) != 1:
            return None
        ordered.extend(hits)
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


def partial_slots(raw, uses):
    """Necessary constraints from a closed STEP loop with lost edge bindings.

    Keep every possible location for an unbound use. A mapped edge has to
    match the directed raw use, including its two vertices. Never narrow a
    guard from an incomplete walk, or select one of several legal cycles.
    """
    if not raw or len(raw) != len(uses) or len(raw) > 128:
        return None
    if any(a[2] != b[1] for a, b in zip(raw, raw[1:] + raw[:1])):
        return None
    occupied = set()
    slots = []
    for key in raw:
        hits = [j for j, use in enumerate(uses) if use == key]
        if len(hits) > 1:
            return None
        if hits:
            if hits[0] in occupied:
                return None
            occupied.add(hits[0])
            slots.append(frozenset(hits))
        else:
            # A generated edge can have a different intrinsic direction.
            # Only the directed STEP vertices constrain its placement.
            loose = frozenset(
                j for j, use in enumerate(uses) if not use[0] and use[1:3] == key[1:3]
            )
            if not loose:
                return None
            slots.append(loose)
    if not occupied or any(use[0] and j not in occupied for j, use in enumerate(uses)):
        return None
    return slots


def matching_splines(edges, keys):
    """Disambiguate a complete group by its exact nonperiodic spline data."""
    from OCP.BRep import BRep_Tool as tool

    if not 1 < len(edges) == len(keys) <= 128:
        return []
    raw = {}
    for key in keys:
        curve = key.EdgeGeometry()
        if hasattr(curve, "Curve3d"):
            curve = curve.Curve3d()
        if (
            not key.SameSense()
            or curve.DynamicType().Name() != "StepGeom_BSplineCurveWithKnots"
            or not 2 <= curve.NbControlPointsList() <= 512
            or not 2 <= curve.NbKnots() <= 512
            or curve.NbKnots() != curve.NbKnotMultiplicities()
        ):
            return []
        signature = (
            curve.Degree(),
            tuple(
                tuple(
                    curve.ControlPointsListValue(i).CoordinatesValue(j)
                    for j in (1, 2, 3)
                )
                for i in range(1, curve.NbControlPointsList() + 1)
            ),
            tuple(
                (curve.KnotsValue(i), curve.KnotMultiplicitiesValue(i))
                for i in range(1, curve.NbKnots() + 1)
            ),
        )
        if signature in raw:
            return []
        raw[signature] = key
    pairs = []
    for edge in edges:
        curve = tool.Curve_s(edge.wrapped, 0.0, 0.0)
        if (
            not curve
            or curve.DynamicType().Name() != "Geom_BSplineCurve"
            or curve.IsRational()
            or curve.IsPeriodic()
            or curve.NbPoles() > 512
            or curve.NbKnots() > 512
        ):
            return []
        signature = (
            curve.Degree(),
            tuple(curve.Pole(i).Coord() for i in range(1, curve.NbPoles() + 1)),
            tuple(
                (curve.Knot(i), curve.Multiplicity(i))
                for i in range(1, curve.NbKnots() + 1)
            ),
        )
        if signature not in raw:
            return []
        pairs.append((edge, raw.pop(signature)))
    return pairs


def incidence_bindings(body, entity, *, spline_edges=None):
    """Rebind missing transfer records using both incident STEP faces.

    An edge must be unique for that face pair or belong to a verified
    spline bijection. Retain only forced vertex assignments. Never weld
    near points or override a transfer conflict.
    """
    from collections import defaultdict

    from OCP.TopExp import TopExp_Explorer
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopoDS import TopoDS
    import cadquery as cq

    source = defaultdict(list)
    target = defaultdict(list)
    faces = body.Faces()
    if not 1 <= len(faces) <= 2048:
        return {}
    known = set()
    for i, face in enumerate(faces):
        raw = entity(face.wrapped)
        if not raw or raw in known or not 1 <= raw.NbBounds() <= 32:
            return {}
        known.add(raw)
        for j in range(1, raw.NbBounds() + 1):
            loop = raw.BoundsValue(j).Bound()
            if not hasattr(loop, "NbEdgeList") or not 1 <= loop.NbEdgeList() <= 128:
                return {}
            for k in range(1, loop.NbEdgeList() + 1):
                edge = loop.EdgeListValue(k).EdgeElement()
                if not edge:
                    return {}
                source[edge].append(i)
        # Enumerate uses rather than unique edges, notably on a seam.
        uses = TopExp_Explorer(face.wrapped, TopAbs_EDGE)
        while uses.More():
            target[cq.Edge(TopoDS.Edge_s(uses.Current()))].append(i)
            uses.Next()
        if max(len(source), len(target)) > 16384:
            return {}

    def pairs(records):
        slots = defaultdict(list)
        for edge, ids in records.items():
            if len(ids) == 2 and ids[0] != ids[1]:
                slots[tuple(ids)].append(edge)
        return slots

    from OCP.TopExp import TopExp

    directed = {}
    raw = pairs(source)
    result = {}
    candidates = {}
    bindings = []
    for pair, adjacent in pairs(target).items():
        keys = raw.get(pair, ())
        if len(adjacent) == len(keys) == 1:
            bindings.append((adjacent[0], keys[0]))
        elif len(adjacent) > 1:
            spline_pairs = matching_splines(adjacent, keys)
            for edge, key in spline_pairs:
                # Identical ordered control nets with same_sense and both
                # unscaled endpoints confirmed give the intrinsic direction.
                for endpoint, raw_vertex in (
                    (TopExp.FirstVertex_s(edge.wrapped), key.EdgeStart()),
                    (TopExp.LastVertex_s(edge.wrapped), key.EdgeEnd()),
                ):
                    vertex = cq.Vertex(endpoint)
                    pos = raw_vertex.VertexGeometry()
                    if (
                        pos.DynamicType().Name() != "StepGeom_CartesianPoint"
                        or pos.NbCoordinates() != 3
                        or tuple(pos.CoordinatesValue(i) for i in (1, 2, 3))
                        != vertex.toTuple()
                        or directed.setdefault(vertex, raw_vertex) != raw_vertex
                    ):
                        return {}
            bindings.extend(spline_pairs)
            if spline_edges is not None:
                spline_edges.update(e for e, _ in spline_pairs)
    for edge, key in bindings:
        recorded = entity(edge.wrapped)
        if recorded and recorded != key:
            return {}
        result[edge] = key
        endpoints = {key.EdgeStart(), key.EdgeEnd()}
        for vertex in edge.Vertices():
            possible = candidates.setdefault(vertex, set(endpoints))
            possible.intersection_update(endpoints)
            if not possible:
                return {}
    for vertex, possible in candidates.items():
        given = entity(vertex.wrapped)
        if given and given not in possible:
            return {}
        if vertex in directed:
            if directed[vertex] not in possible or (
                given and given != directed[vertex]
            ):
                return {}
            result[vertex] = directed[vertex]
        if len(possible) == 1:
            result[vertex] = next(iter(possible))
    if len(set(result.values())) != len(result):
        return {}
    return result


class InputOrders(dict):
    """Orders witnessed by the inspected STEP alone, without a separate reference."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.adjacency = {}
        self.partial = {}
        self.from_bounds = set()


def orders(body, reader, *, inspected_only=False):
    transfer = reader.WS().TransferReader()

    import cadquery as cq
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_VERTEX

    def direct(shape):
        return transfer.EntityFromShapeResult(shape, 1)

    bindings = {}
    spline_edges = set()
    if inspected_only:
        try:
            bindings = incidence_bindings(body, direct, spline_edges=spline_edges)
        except (ValueError, TypeError, AttributeError, RuntimeError):
            pass

    def entity(shape):
        value = direct(shape)
        if bindings and shape.ShapeType() in (TopAbs_EDGE, TopAbs_VERTEX):
            matched = bindings.get(cq.Shape.cast(shape))
            if matched and not value:
                return matched
        return value

    evidence = InputOrders() if inspected_only else {}
    for i, face in enumerate(body.Faces(), 1):
        for j, wire in enumerate(face.Wires(), 1):
            try:
                if bindings:
                    verified = [e for e in wire.Edges() if e in bindings]
                    if verified:
                        evidence.adjacency[i, j] = dict(
                            edgeCount=len(verified),
                            recoveredEdges=sum(not direct(e.wrapped) for e in verified),
                            recoveredVertices=sum(
                                v in bindings and not direct(v.wrapped)
                                for v in wire.Vertices()
                            ),
                        )
                        spline_count = sum(e in spline_edges for e in verified)
                        if spline_count:
                            evidence.adjacency[i, j]["splineCount"] = spline_count
                partial = [] if inspected_only else None
                raw = entity(face.wrapped)
                recorded = entity(wire.wrapped)
                if (
                    inspected_only
                    and raw
                    and hasattr(raw, "NbBounds")
                    and raw.NbBounds() == 1
                ):
                    # The one FACE_BOUND supplies the slot sequence even
                    # if the wire was not transferred. Never override a
                    # contradictory transfer or infer from OCCT iteration.
                    loop = raw.BoundsValue(1).Bound()
                    if (
                        not loop
                        or recorded
                        and loop != recorded
                        or len(face.Wires()) != 1
                    ):
                        evidence[i, j] = None
                        continue
                    evidence[i, j] = loop_order(
                        face, wire, entity, partial=partial, bound_loop=loop
                    )
                    if evidence[i, j] or partial:
                        evidence.from_bounds.add((i, j))
                elif inspected_only and not recorded:
                    if not raw or not hasattr(raw, "NbBounds"):
                        continue
                    evidence[i, j] = None
                    if 0 < raw.NbBounds() <= 32:
                        matched = [
                            path
                            for k in range(1, raw.NbBounds() + 1)
                            if (
                                path := loop_order(
                                    face,
                                    wire,
                                    entity,
                                    bound_loop=raw.BoundsValue(k).Bound(),
                                )
                            )
                        ]
                        if len(matched) == 1:
                            evidence[i, j] = matched[0]
                            evidence.from_bounds.add((i, j))
                    continue
                else:
                    evidence[i, j] = loop_order(face, wire, entity, partial=partial)
                if partial:
                    evidence.partial[i, j] = partial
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
            if left and wire.get("useShift"):
                wire["originalOrder"] = left
                left = canonical(
                    [1 + (i - 1 + wire["useShift"]) % len(left) for i in left]
                )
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
