"""Independent decimal STEP audit for conflicting plane and circle supports.

Topology and surface semantics come from the STEP transfer reader. Decimal
tokens supply precision only. A non-unique conversion or unsupported unit
suppresses this optional diagnostic and never changes a thickness verdict.
"""

from fractions import Fraction as Q
import re

from wall_frame import dot
from wall_rim import sqrt_interval


def original_numbers(data, values):
    """Recover a number only when every matching literal means the same thing."""
    if len(data) > 6_000_000:
        return None
    required = set(values)
    numbers = {}
    for token in re.finditer(
        rb"[+-]?(?:[0-9]+[.]?[0-9]*|[.][0-9]+)(?:[Ee][+-]?[0-9]+)?", data
    ):
        raw = token.group()
        if len(raw) > 64:
            return None
        value = float(raw)
        if value not in required:
            continue
        s = raw.decode("ascii")
        if "e" in s.lower() and abs(int(s.lower().split("e")[1])) > 320:
            return None
        exact = Q(s)
        if numbers.setdefault(value, exact) != exact:
            return None
    return numbers if numbers.keys() == required else None


def declared_uncertainty(reader):
    """Keep file precision separate from user-selected error budgets."""
    model = reader.StepModel()
    if model.NbEntities() > 100000:
        return None
    values = set()
    for i in range(1, model.NbEntities() + 1):
        context = model.Value(i)
        if not hasattr(context, "NbUncertainty"):
            continue
        if context.NbUncertainty() != 1:
            return None
        entry = context.UncertaintyValue(1)
        unit = entry.UnitComponent().Value()
        if (
            unit.DynamicType().Name() != "StepBasic_SiUnitAndLengthUnit"
            or unit.Name().name != "StepBasic_sunMetre"
            or not unit.HasPrefix()
            or unit.Prefix().name != "StepBasic_spMilli"
            or not 0 <= entry.ValueComponent() < 1e6
        ):
            return None
        values.add(entry.ValueComponent())
    return values.pop() if len(values) == 1 else None


def input_supports(path, patches, rim, conflict):
    """Compare actual transferred face/edge entities before BRep conversion."""
    import cadquery as cq
    from OCP.TColStd import TColStd_SequenceOfAsciiString as Strings
    from OCP.BRep import BRep_Tool
    from wall_transfer import traced_step

    if path.stat().st_size > 6_000_000:
        return None
    body, reader = traced_step(path)
    units = Strings()
    reader.FileUnits(units, Strings(), Strings())
    if (
        reader.SystemLengthUnit() != 1
        or units.Size() != 1
        or units.Value(1).ToCString() != "millimetre"
    ):
        return None
    transfer = reader.WS().TransferReader()

    def entity(shape):
        return transfer.EntityFromShapeResult(shape.wrapped, 1)

    faces = body.Faces()
    original = cq.Shape.cast(patches.solid).Faces()
    side = faces[conflict["sideFace"] - 1]
    records = []
    for index in rim["faces"]:
        cap = faces[index - 1]
        shared = [e for e in cap.Edges() if any(e.isSame(s) for s in side.Edges())]
        if len(shared) != 1:
            return None
        plane = entity(cap).FaceGeometry()
        curve = entity(shared[0]).EdgeGeometry()
        if (
            plane.DynamicType().Name() != "StepGeom_Plane"
            or not hasattr(curve, "Curve3d")
            or curve.Curve3d().DynamicType().Name() != "StepGeom_Circle"
            or curve.NbAssociatedGeometry() != 2
            or {curve.AssociatedGeometryValue(i).Value().BasisSurface() for i in (1, 2)}
            != {plane, entity(side).FaceGeometry()}
        ):
            return None
        # Do not interpret assembly or unit changes as direct coordinates.
        for position, support in (
            (plane.Position(), BRep_Tool.Surface_s(original[index - 1].wrapped)),
            (
                curve.Curve3d().Position().Value(),
                BRep_Tool.Curve_s(shared[0].wrapped, 0.0, 0.0),
            ),
        ):
            center = tuple(position.Location().CoordinatesValue(i) for i in (1, 2, 3))
            axis = tuple(position.Axis().DirectionRatiosValue(i) for i in (1, 2, 3))
            if center != support.Position().Location().Coord():
                return None
            records.append((center, axis))
    numbers = original_numbers(
        path.read_bytes(), [x for pair in records for vec in pair for x in vec]
    )
    if not numbers:
        return None
    normal = tuple(numbers[x] for x in records[0][1])
    scale = dot(normal, normal)
    if not scale:
        return None
    heights = []
    for center, axis in records:
        n = tuple(numbers[x] for x in axis)
        if not any(n) or dot(n, normal) ** 2 != dot(n, n) * scale:
            return None
        heights.append(dot(normal, tuple(numbers[x] for x in center)))
    a, c, b, d = heights
    offset = a - c if conflict["capFace"] == rim["faces"][0] else b - d
    squared = [x * x / scale for x in (b - a, d - c, offset)]
    ranges = [sqrt_interval(q) for q in squared]
    if not all(ranges):
        return None
    return dict(
        scope="step-decimal-supports",
        planesMm=ranges[0],
        circlesMm=ranges[1],
        offsetMm=ranges[2],
        squaredMm=list(map(str, squared)),
        axisSquared=str(scale),
        projectedCoordinates=list(map(str, heights)),
        fileUncertaintyMm=declared_uncertainty(reader),
        coincidentAtZeroError=False,
    )
