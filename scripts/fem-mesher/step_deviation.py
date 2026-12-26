"""Restricted STEP adapter. Compare reconstructed face sets, not raw STEP tolerances."""

from fractions import Fraction as Q
from math import isfinite
from pathlib import Path
from hashlib import sha256
from tempfile import TemporaryDirectory

import cadquery as cq
from wall_certificate import bounds
from wall_transfer import transfer_step
from protected_faces import protection
from step_match import proven_face_pairs
from surface_deviation import Rectangle, compare
from deviation_spline import Spline, spline


def outer_rectangle(face, index):
    if face.geomType() != "PLANE" or not face.isValid():
        raise ValueError("unsupported surface")
    outer = face.outerWire()
    edges = outer.Edges()
    points = [tuple(map(Q, v.toTuple())) for v in outer.Vertices()]
    if len(edges) < 4 or len(edges) != len(points) or not outer.IsClosed():
        raise ValueError("unsupported perimeter")
    box = tuple(bounds(points))
    rect = Rectangle(index, box)
    normal = face._geomAdaptor().Position().Axis().Direction().Coord()
    if any(normal[i] != 0 for i in rect.axes):
        raise ValueError("non axial plane")

    # A neighbouring step can split a side without changing its support.
    # Every edge must partition one of the four sides exactly once.
    sides = {(i, t): [] for i, j in (rect.axes, rect.axes[::-1]) for t in box[j]}
    for e in edges:
        if e.geomType() != "LINE" or len(e.Vertices()) != 2:
            raise ValueError("unsupported edge")
        a, b = (tuple(map(Q, v.toTuple())) for v in e.Vertices())
        axes = [k for k in rect.axes if a[k] != b[k]]
        if len(axes) != 1:
            raise ValueError("non axial edge")
        i = axes[0]
        j = next(k for k in rect.axes if k != i)
        direction = e._geomAdaptor().Line().Direction().Coord()
        if (i, a[j]) not in sides or any(direction[k] != 0 for k in range(3) if k != i):
            raise ValueError("non rectangular perimeter")
        sides[i, a[j]].append(sorted((a[i], b[i])))
    for (i, _), spans in sides.items():
        cursor, end = box[i]
        for lo, hi in sorted(spans):
            if lo != cursor:
                raise ValueError("overlapping or missing edge")
            cursor = hi
        if cursor != end:
            raise ValueError("incomplete perimeter")
    return rect


def rectangle(face, index):
    rect = outer_rectangle(face, index)
    if len(face.Wires()) == 1:
        return rect
    holes = face.innerWires()
    if len(holes) != 1 or len(holes[0].Edges()) != 1:
        raise ValueError("unsupported trims")
    return Rectangle(index, rect.box, circular_trim(holes[0], rect))


def circular_trim(wire, rect):
    if len(wire.Edges()) != 1:
        raise ValueError("split circle")
    edge = wire.Edges()[0]
    if edge.geomType() != "CIRCLE" or not edge.IsClosed():
        raise ValueError("expected full circle")
    circle = edge._geomAdaptor().Circle()
    if any(circle.Axis().Direction().Coord()[i] != 0 for i in rect.axes):
        raise ValueError("tilted circle")
    return tuple(map(Q, circle.Location().Coord())), Q(circle.Radius())


def planar_boundary(face, index):
    """The floating signature only locates a candidate. Check all loops separately."""
    rect = outer_rectangle(face, index)
    circles = []
    for wire in face.innerWires():
        c, r = circular_trim(wire, rect)
        Rectangle(index, rect.box, (c, r))
        if any(
            sum((a - b) ** 2 for a, b in zip(c, d)) <= (r + q) ** 2 for d, q in circles
        ):
            raise ValueError("overlapping holes")
        circles.append((c, r))
    return dict(
        signature=[*face.Center().toTuple(), face.Area()],
        normal=face.normalAt().toTuple(),
        edges=sorted(
            sorted(v.toTuple() for v in e.Vertices()) for e in face.outerWire().Edges()
        ),
        circles=sorted([*map(float, c), float(r)] for c, r in circles),
    )


def check_weights(model):
    # Transfer can normalize or replace invalid data. Check declared weights
    # before transfer, as well as the actual homogeneous nets afterwards.
    for i in range(1, model.NbEntities() + 1):
        e = model.Value(i)
        if e is None:
            raise ValueError("missing STEP entity")
        if hasattr(e, "NbWeightsDataI"):
            weights = (
                e.WeightsDataValue(a, b)
                for a in range(1, e.NbWeightsDataI() + 1)
                for b in range(1, e.NbWeightsDataJ() + 1)
            )
        elif hasattr(e, "NbWeightsData"):
            weights = (e.WeightsDataValue(a) for a in range(1, e.NbWeightsData() + 1))
        else:
            continue
        if any(not isfinite(w) or w <= 0 for w in weights):
            raise ValueError(f"invalid STEP weight at entity {i}")


def read_shape(path):
    reader = transfer_step(path, audit=check_weights)
    shapes = [cq.Shape.cast(reader.Shape(i)) for i in range(1, reader.NbShapes() + 1)]
    shape = cq.Compound.makeCompound(shapes)
    faces = shape.Faces()
    if not faces or not shape.isValid():
        raise ValueError("invalid face set")
    return shape


def read(path):
    return reconstruct(read_shape(path))


def reconstruct(shape):
    faces = shape.Faces()
    domains = []
    for i, face in enumerate(faces, 1):
        try:
            domains.append(
                spline(face, i) if face.geomType() == "BSPLINE" else rectangle(face, i)
            )
        except ValueError as exc:
            raise ValueError(f"face {i}: {exc}") from exc
    return shape, domains


def boundary_data(shape, domains):
    """Exact STEP-local edge endpoints, never preview triangles or sampled centres."""
    solids = shape.Solids()
    if len(solids) != 1 or len(solids[0].Faces()) != len(domains):
        return None
    result = {}
    for face, domain in zip(shape.Faces(), domains, strict=True):
        if not isinstance(domain, Rectangle) or domain.hole:
            continue
        # Area and centre must round-trip exactly for this initial contract.
        a, b = domain.axes
        box = domain.box
        area = (box[a][1] - box[a][0]) * (box[b][1] - box[b][0])
        signature = [(u + v) / 2 for u, v in box] + [area]
        if any(Q(float(x)) != x for x in signature):
            continue
        result[domain.face] = dict(
            signature=list(map(float, signature)),
            normal=face.normalAt().toTuple(),
            edges=sorted(
                sorted(v.toTuple() for v in e.Vertices()) for e in face.Edges()
            ),
        )
    return result


def assess(before, after, *, protected=(), display=False, **options):
    payloads = {"before": Path(before).read_bytes(), "after": Path(after).read_bytes()}
    if any(type(i) is not int or i < 1 for i in protected) or len(
        set(protected)
    ) != len(protected):
        raise ValueError("invalid protected face IDs")
    result = dict(
        schema="step-face-deviation/2",
        domain="reconstructed rectangles and trimmed spline faces (mm)",
        status="held",
        inputs={k: "sha256:" + sha256(v).hexdigest() for k, v in payloads.items()},
        accuracyMm=str(Q(options["accuracy_mm"])),
        toleranceMm=str(Q(options["tolerance_mm"])),
        budgetPerDirection=options["budget"],
        requestedProtection=sorted(protected),
    )
    with TemporaryDirectory() as directory:
        shapes = []
        for side, data in payloads.items():
            tmp = Path(directory) / (side + ".step")
            tmp.write_bytes(data)
            try:
                shapes.append(read_shape(tmp))
            except (
                ValueError,
                RuntimeError,
                TypeError,
                IndexError,
                ArithmeticError,
            ) as error:
                return dict(result, reason=str(error), side=side)
    try:
        models = []
        for side, shape in zip(("before", "after"), shapes, strict=True):
            models.append(reconstruct(shape))
    except (ValueError, RuntimeError, TypeError, IndexError, ArithmeticError) as error:
        # Local pairs alone never authorize transfer.
        result.update(reason=str(error), side=side)
        left, right = (shape.Faces() for shape in shapes)
        if len(left) * len(right) <= 1024:
            from section_bound import section_bound

            bound = section_bound(*shapes)
            if bound:
                result["sectionBound"] = bound
            result["localPairs"] = [
                [i, j]
                for i, f in enumerate(left, 1)
                for j, g in enumerate(right, 1)
                if f.geomType() in ("PLANE", "CYLINDER")
                and f.geomType() == g.geomType()
                and proven_face_pairs(f, g)
            ]
            if not bound:
                from trim_cover import cover

                enclosure = cover(left, right)
                if enclosure:
                    result["trimCover"] = enclosure
            if protected and bound:
                try:
                    details = section_protection(
                        shapes,
                        bound,
                        protected,
                        result["localPairs"],
                        Q(options["tolerance_mm"]),
                    )
                except (
                    ValueError,
                    KeyError,
                    RuntimeError,
                    IndexError,
                    ArithmeticError,
                    TypeError,
                ):
                    return result
                if display:
                    from step_preview import preview

                    details["preview"] = dict(
                        before=preview(shapes[0]), after=preview(shapes[1])
                    )
                # The directed contract replaces the upper-only diagnostic.
                del result["localPairs"], result["sectionBound"]
                result.update(details)
        return result
    (a, x), (b, y) = models
    result["splineDomains"] = [
        [face.audit() for face in faces if isinstance(face, Spline)] for faces in (x, y)
    ]
    if protected:
        result["boundaries"] = dict(
            before=boundary_data(a, x), after=boundary_data(b, y)
        )
    pairs = proven_face_pairs(a, b)
    result["identicalPairs"] = [list(pair) for pair in pairs]
    policy = protection(models, protected, set(pairs))
    data = compare(x, y, **options)
    if "forward" in data:
        for key, src, dst in (
            ("forward", "before", "after"),
            ("reverse", "after", "before"),
        ):
            data[key].update(direction=key, source=src, target=dst)
        data["geometryStatus"] = data["status"]
        if not policy["verified"]:
            data.update(status="held", reason="unverified protection")
        elif not data["reason"]:
            data["reason"] = (
                "within tolerance"
                if data["status"] == "within"
                else "tolerance exceeded"
            )
    if display:
        from step_preview import preview

        result["preview"] = {"before": preview(a), "after": preview(b)}
    return {**result, **data, "regions": policy}


def section_protection(shapes, bound, protected, exact, tolerance):
    from section_bound import tight_direction, require

    src, dst = (s.Faces() for s in shapes)
    require(
        all(
            len(s.Solids()) == 1 and len(s.Solids()[0].Faces()) == len(s.Faces())
            for s in shapes
        )
    )
    pairs = dict(bound["pairs"])
    before, after = {}, {}
    matches = []
    for i in sorted(protected):
        j = pairs[i]
        require([i, j] in exact and sum(x == i or y == j for x, y in exact) == 1)
        for faces, index, out in ((src, i, before), (dst, j, after)):
            f = faces[index - 1]
            proof = planar_boundary(f, index)
            k = next(k for k, n in enumerate(proof["normal"]) if abs(n) == 1)
            z = f.Vertices()[0].toTuple()[k]
            # Reject other coplanar candidates, including split ownership.
            require(
                sum(
                    g.geomType() == "PLANE"
                    and all(v.toTuple()[k] == z for v in g.Vertices())
                    for g in faces
                )
                == 1
            )
            out[index] = proof
        require(before[i] == after[j])
        matches.append(dict(before=[i], after=[j], kind="same", reason=None))
    regions = dict(
        faceCounts=[len(src), len(dst)],
        matches=matches,
        verified=True,
        protectedBefore=sorted(before),
        allowedBefore=sorted(set(pairs) - before.keys()),
        allowedAfter=sorted(set(pairs.values()) - after.keys()),
    )
    within = Q(bound["upperExactMm"]) <= tolerance
    status = "within" if within else "exceeds"
    return dict(
        forward=tight_direction(src, dst, bound, "forward"),
        reverse=tight_direction(dst, src, bound, "reverse"),
        regions=regions,
        boundaries=dict(before=before, after=after),
        status=status,
        geometryStatus=status,
        domain="reconstructed axial sections and circular trims (mm)",
        reason="within tolerance" if within else "tolerance exceeded",
    )
