"""Restricted STEP adapter. Compare reconstructed face sets, not raw STEP tolerances."""

from fractions import Fraction as Q
from pathlib import Path
from hashlib import sha256
from tempfile import TemporaryDirectory

import cadquery as cq
from wall_certificate import bounds
from step_match import identical_faces
from surface_deviation import Rectangle, compare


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


def read(path):
    shapes = cq.importers.importStep(str(path)).vals()
    shape = cq.Compound.makeCompound(shapes)
    faces = shape.Faces()
    if not faces or not shape.isValid():
        raise ValueError("invalid face set")
    rectangles = []
    for i, face in enumerate(faces, 1):
        try:
            rectangles.append(rectangle(face, i))
        except ValueError as exc:
            raise ValueError(f"face {i}: {exc}") from exc
    return shape, rectangles


def assess(before, after, **options):
    result = dict(
        schema="step-face-deviation/1",
        domain="reconstructed axial planar faces (mm)",
        status="held",
        inputs=[],
    )
    with TemporaryDirectory() as directory:
        models = []
        for side, path in (("before", before), ("after", after)):
            data = Path(path).read_bytes()
            result["inputs"].append(sha256(data).hexdigest())
            tmp = Path(directory) / (side + ".step")
            tmp.write_bytes(data)
            try:
                models.append(read(tmp))
            except (ValueError, RuntimeError, TypeError, IndexError) as error:
                return dict(result, reason=str(error), side=side)
    (a, x), (b, y) = models
    try:
        matched = identical_faces(a, b)
    except (ValueError, RuntimeError, KeyError):
        matched = []
    # A correspondence is metadata, never a shortcut over a missing face.
    result["identicalPairs"] = [[r["sourceFace"], r["stepFace"]] for r in matched]
    return {**result, **compare(x, y, **options)}
