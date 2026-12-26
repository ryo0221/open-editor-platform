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

    markers = {}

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
                markers[p.face, adjacent[0]] = (curve, BRep_Tool.Range_s(edge.wrapped))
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
                    offsetSquaredMm=[
                        str((left[2][face] - start) ** 2 / length2),
                        str((right[2][face] - end) ** 2 / length2),
                    ],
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
    # Mark the actual shared edge in the viewport, never a different
    # thickness sample. Display coordinates play no part in the proof.
    for row in arcs:
        row["displayArcsMm"] = []
        for face in (a.face, b.face):
            curve, (l, r) = markers[face, row["sideFace"]]
            row["displayArcsMm"].append(
                [list(curve.Value(l + (r - l) * i / 8).Coord()) for i in range(9)]
            )
    return dict(
        faces=[a.face, b.face],
        planeSquaredMm=str(gap2),
        planeSpanMm=sqrt_interval(gap2),
        oppositeArcs=arcs,
        envelopeSquaredMm=str(floor2),
        envelopeLowerMm=bound[0],
    )


def boundary_conflict(report, allowance):
    """Necessary displacement to make each edge incident on its cap plane.

    Each circular edge has constant axial coordinate. If the plane and
    edge are each displaced at most e, the axial discrepancy can shrink
    by at most 2e (triangle inequality). A violation rejects consistency
    of the representations at that budget. It cannot prove a thin wall.
    """
    worst = max(
        (
            (Q(value), face, row["sideFace"])
            for row in report["oppositeArcs"]
            for value, face in zip(row["offsetSquaredMm"], report["faces"])
        ),
        default=None,
    )
    if not worst or worst[0] <= (2 * Q(allowance)) ** 2:
        return None
    value, cap, side = worst
    offset = sqrt_interval(value)
    required = sqrt_interval(value / 4)
    if not offset or not required:
        return None
    row = next(r for r in report["oppositeArcs"] if r["sideFace"] == side)
    return dict(
        method="plane-circle-offset",
        capFace=cap,
        sideFace=side,
        displayArcMm=row["displayArcsMm"][report["faces"].index(cap)],
        offsetSquaredMm=str(value),
        offsetMm=offset,
        necessaryPerSideMm=required,
        allowedPerSideMm=str(allowance),
        thicknessStatus="unresolved",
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


def enclose_trim_thickness(patches, rim, witness, remaining, oblique):
    """Independently bound the infimum in the imported patch/trim model.

    A short trace supplies only an upper bound.  Require its two endpoints
    to belong to the very same plane patches on which we rerun the global
    lower-bound check. Never reuse the other rim or the OCCT sample bound.
    """
    from wall_certificate import certify
    from wall_frame import dot

    if (
        remaining <= 0
        or witness["scope"] != "imported-pcurves"
        or witness["faces"] != rim["faces"]
    ):
        return None
    ends = [tuple(map(Q, p)) for p in witness["pointsMm"]]
    for face, uv, point in zip(witness["faces"], witness["uv"], ends, strict=True):
        roots = [p for p in patches if p.face == face]
        if len(roots) != 1 or not roots[0].uv:
            return None
        root = roots[0]
        l, h, s, t = root.uv
        u, v = map(Q, uv)
        if not l <= u <= h or not s <= v <= t:
            return None
        # The cap representation must be planar at precisely this height.
        normal = tuple(x for x, y in root.normal if x == y)
        if (
            len(normal) != 3
            or not any(normal)
            or any(not a <= x <= b for x, (a, b) in zip(point, root.box))
            or any(
                dot(normal, q[:3]) != dot(normal, point) * q[3]
                for row in root.net
                for q in row
            )
        ):
            return None
    upper2 = sum((x - y) ** 2 for x, y in zip(*ends))
    lower2 = Q(rim["planeSquaredMm"])
    if upper2 != Q(witness["lengthSquaredMm"]) or not 0 < lower2 <= upper2:
        return None
    lo, hi = sqrt_interval(lower2)[0], sqrt_interval(upper2)[1]
    check = certify(patches, lo, budget=remaining, material=True, oblique=oblique)
    result = dict(scope="imported-pcurves", closedSolidVerified=False, proof=check)
    if (
        check["complete"]
        and check["status"] == "certified"
        and not check["conditionalOnOcctSide"]
        and check["lowerMm"] == lo
        and check["rootPairs"] == len(patches) * (len(patches) + 1) // 2
    ):
        result.update(
            boundsMm=[lo, hi],
            adjacentFloats=math.nextafter(lo, math.inf) == hi,
            widthMm=hi - lo,
        )
    return result
