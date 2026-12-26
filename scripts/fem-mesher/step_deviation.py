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
from step_match import identical_faces
from surface_deviation import Rectangle, compare
from deviation_spline import Spline, spline


def rectangle(face, index):
    if face.geomType() != "PLANE" or not face.isValid():
        raise ValueError("unsupported surface")
    outer = face.outerWire()
    edges = outer.Edges()
    points = [tuple(map(Q, v.toTuple())) for v in outer.Vertices()]
    if len(edges) != 4 or len(points) != 4 or not outer.IsClosed():
        raise ValueError("unsupported perimeter")
    box = tuple(bounds(points))
    rect = Rectangle(index, box)
    normal = face._geomAdaptor().Position().Axis().Direction().Coord()
    if any(normal[i] != 0 for i in rect.axes):
        raise ValueError("non axial plane")
    corners = set(points)
    if len(corners) != 4 or any(
        x not in interval for p in points for x, interval in zip(p, box)
    ):
        raise ValueError("not four distinct rectangle corners")
    for e in edges:
        if e.geomType() != "LINE" or len(e.Vertices()) != 2:
            raise ValueError("unsupported edge")
        a, b = (v.toTuple() for v in e.Vertices())
        direction = e._geomAdaptor().Line().Direction().Coord()
        if sum(x != y for x, y in zip(a, b)) != 1 or any(
            x == y and d != 0 for x, y, d in zip(a, b, direction)
        ):
            raise ValueError("non axial support")
    if len(face.Wires()) == 1:
        return rect
    holes = face.innerWires()
    if len(holes) != 1 or len(holes[0].Edges()) != 1:
        raise ValueError("unsupported trims")
    edge = holes[0].Edges()[0]
    if edge.geomType() != "CIRCLE" or not edge.IsClosed():
        raise ValueError("expected full circle")
    circle = edge._geomAdaptor().Circle()
    if any(circle.Axis().Direction().Coord()[i] != 0 for i in rect.axes):
        raise ValueError("tilted circle")
    return Rectangle(
        index, box, (tuple(map(Q, circle.Location().Coord())), Q(circle.Radius()))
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


def read(path):
    reader = transfer_step(path, audit=check_weights)
    shapes = [cq.Shape.cast(reader.Shape(i)) for i in range(1, reader.NbShapes() + 1)]
    shape = cq.Compound.makeCompound(shapes)
    faces = shape.Faces()
    if not faces or not shape.isValid():
        raise ValueError("invalid face set")
    domains = []
    for i, face in enumerate(faces, 1):
        try:
            domains.append(
                spline(face, i) if face.geomType() == "BSPLINE" else rectangle(face, i)
            )
        except ValueError as exc:
            raise ValueError(f"face {i}: {exc}") from exc
    return shape, domains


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
        models = []
        for side, data in payloads.items():
            tmp = Path(directory) / (side + ".step")
            tmp.write_bytes(data)
            try:
                models.append(read(tmp))
            except (
                ValueError,
                RuntimeError,
                TypeError,
                IndexError,
                ArithmeticError,
            ) as error:
                return dict(result, reason=str(error), side=side)
    (a, x), (b, y) = models
    result["splineDomains"] = [
        [face.audit() for face in faces if isinstance(face, Spline)] for faces in (x, y)
    ]
    try:
        matched = identical_faces(a, b)
    except (ValueError, RuntimeError, KeyError):
        matched = []
    # A correspondence is metadata, never a shortcut over a missing face.
    result["identicalPairs"] = [[r["sourceFace"], r["stepFace"]] for r in matched]
    policy = protection(
        models, protected, {tuple(pair) for pair in result["identicalPairs"]}
    )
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
