"""Compare coexisting analytic supports and 3D rim data in a STEP solid."""

from fractions import Fraction as Q
import math


def sqrt_interval(value):
    """Outward binary bounds checked by rational squaring."""
    if value <= 0 or value > Q(10**40) or value < Q(1, 10**100):
        return None
    x = math.sqrt(float(value))
    lo, hi = x, x
    for _ in range(3):
        if Q(lo) ** 2 > value:
            lo = math.nextafter(lo, 0)
        elif Q(hi) ** 2 < value:
            hi = math.nextafter(hi, math.inf)
        else:
            return [lo, hi]
    return None


def rim_interval(patches, indices, threshold):
    """Detect competing values of the same axial gap on two parallel caps.

    Compare the support gap to the projection of paired edges on the same
    cylinder. Also enclose all edge projections, including vertices. Neither
    the support gap nor a rim span is a witness to material thickness.
    """
    import cadquery as cq
    from OCP.BRep import BRep_Tool
    from wall_certificate import Patch

    if len(set(indices)) != 2:
        return None
    faces = cq.Shape.cast(patches.solid).Faces()
    pair = [p for p in patches if p.face in indices]
    if len(pair) != 2 or not all(
        isinstance(p, Patch) and p.trim and faces[p.face - 1].geomType() == "PLANE"
        for p in pair
    ):
        return None
    a, b = pair
    axis = tuple(x for x, y in a.normal if x == y)
    if len(axis) != 3 or not any(axis):
        return None

    def dot(v):
        return sum(Q(x) * d for x, d in zip(v, axis))

    length2 = dot(axis)

    def height(p):
        values = {dot(row[:3]) / row[3] for line in p.net for row in line}
        if len(values) == 1:
            return values.pop()

    start, end = height(a), height(b)
    if (
        start is None
        or end is None
        or start >= end
        or any(x != y for x, y in b.normal)
        or dot([x for x, y in b.normal]) >= 0
    ):
        return None
    gap2 = (end - start) ** 2 / length2
    if not sqrt_interval(gap2) or gap2 >= Q(threshold) ** 2:
        return None
    sides = [(i, f) for i, f in enumerate(faces, 1) if f.geomType() == "CYLINDER"]
    if len(sides) > 128:
        return None

    def rim(p, h):
        f = faces[p.face - 1]
        values = [h, *[dot(v.toTuple()) for v in f.Vertices()]]
        circles = {}
        for edge in f.Edges():
            curve = BRep_Tool.Curve_s(edge.wrapped, 0.0, 0.0)
            if not curve:
                return None
            kind = curve.DynamicType().Name()
            if kind not in ("Geom_Line", "Geom_Circle"):
                return None
            pos = curve.Position()
            z = dot(pos.Location().Coord())
            if kind == "Geom_Line":
                if dot(pos.Direction().Coord()):
                    return None
            else:
                if dot(pos.XDirection().Coord()) or dot(pos.YDirection().Coord()):
                    return None
                adjacent = [
                    i for i, side in sides if any(e.isSame(edge) for e in side.Edges())
                ]
                if len(adjacent) != 1 or adjacent[0] in circles:
                    return None
                circles[adjacent[0]] = z
            values.append(z)
        return min(values), max(values), circles

    left, right = rim(a, start), rim(b, end)
    if not left or not right or right[0] <= left[1]:
        return None
    arcs = []
    for face in sorted(left[2].keys() & right[2].keys()):
        delta = right[2][face] - left[2][face]
        if delta <= 0:
            continue
        distance = delta**2 / length2
        if distance > Q(threshold) ** 2 and sqrt_interval(distance):
            arcs.append(
                dict(
                    sideFace=face,
                    squaredMm=str(distance),
                    spanMm=sqrt_interval(distance),
                )
            )
    if not arcs:
        return None
    floor2 = (right[0] - left[1]) ** 2 / length2
    bound = sqrt_interval(floor2)
    if not bound:
        return None
    return dict(
        faces=[a.face, b.face],
        planeSquaredMm=str(gap2),
        planeSpanMm=sqrt_interval(gap2),
        oppositeArcs=arcs,
        envelopeSquaredMm=str(floor2),
        envelopeLowerMm=bound[0],
    )


def check_rims(patches, proof, threshold, budget, oblique):
    """Recheck every pair at a lower threshold. Never promote the original request."""
    from wall_certificate import certify

    if proof.get("complete") or not proof.get("reason", "").startswith(
        "unresolved faces"
    ):
        return None
    stopped = proof.get("stoppedAt", [])
    if len(stopped) != 2:
        return None
    report = rim_interval(patches, [item["face"] for item in stopped], threshold)
    if not report:
        return None
    remaining = budget - proof["pairs"]
    candidate = report["envelopeLowerMm"]
    if remaining > 0 and 0 < candidate < threshold:
        lower = certify(
            patches, candidate, budget=remaining, material=True, oblique=oblique
        )
        report["recheckPairs"] = lower["pairs"]
        if (
            lower["status"] == "certified"
            and lower["complete"]
            and not lower["conditionalOnOcctSide"]
            and lower["lowerMm"] == candidate
        ):
            report.update(verifiedStepLowerMm=candidate, rootPairs=lower["rootPairs"])
        else:
            report.update(
                reason=lower.get("reason", "not certified"),
                stoppedAt=lower.get("stoppedAt", []),
            )
    return report
