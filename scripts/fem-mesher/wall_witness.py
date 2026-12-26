"""Strict counterexamples on OCCT's imported binary geometry, never pass evidence."""

from fractions import Fraction as Q
from wall_certificate import Patch, RoundPatch, uv_exclusion, polygon_exclusion


def directions():
    # Cardinal angles approached from both sides without evaluating trig
    # in floating point. Alternating series bounds for atan(t) on (0,1).
    pi = Q(3141592653589793238, 10**18)
    for k in range(5):
        lo = k * pi / 2
        hi = k * (pi + Q(1, 10**18)) / 2
        for power in (28, 32, 20):
            t = Q(1, 2**power)
            for side in (1, -1):
                a, b = sorted((2 * side * t, 2 * side * (t - t**3 / 3)))
                x, y = (1 - t * t) / (1 + t * t), side * 2 * t / (1 + t * t)
                for _ in range(k):
                    x, y = -y, x
                yield lo + a, hi + b, x, y


def cylinder_counterexample(patches, minimum, limit=256):
    """Find an opposing segment from a planar interior to a cylinder.

    Both endpoints are in retained, regular patches. The open chord
    starts inward, exits on the near cylinder branch and is disjoint
    from every competing boundary enclosure. Thus it stays in material.
    """
    import cadquery as cq
    from collections import Counter

    faces = cq.Shape.cast(patches.solid).Faces()
    count = Counter(p.face for p in patches)
    target = Q(minimum)
    for plane in patches:
        if not isinstance(plane, Patch) or count[plane.face] != 1:
            continue
        flat = [i for i, (x, y) in enumerate(plane.box) if x == y]
        if len(flat) != 1:
            continue
        i = flat[0]
        if faces[plane.face - 1].geomType() != "PLANE":
            continue
        z = plane.box[i][0]
        trim = polygon_exclusion(faces[plane.face - 1])
        if not trim or not hasattr(trim, "inside"):
            continue
        for p in patches:
            if (
                not isinstance(p, RoundPatch)
                or p.geom.DynamicType().Name() != "Geom_CylindricalSurface"
            ):
                continue
            if count[p.face] != 1:
                continue
            pos = p.geom.Position()
            if pos.Direct() != p.reverse:
                continue  # require a cavity-facing cylinder
            origin, x, y, axis = [
                list(map(Q, v.Coord()))
                for v in (
                    pos.Location(),
                    pos.XDirection(),
                    pos.YDirection(),
                    pos.Direction(),
                )
            ]
            if axis[i] or not all(
                sum(abs(k) for k in vec) == 1 and all(k in (-1, 0, 1) for k in vec)
                for vec in (x, y, axis)
            ):
                continue
            center = origin[i] - z
            sign = 1 if center > 0 else -1
            if sign * center <= Q(p.radius) or sign * center - Q(p.radius) >= target:
                continue
            if max(sign * value for value in plane.normal[i]) >= 0:
                continue
            limit -= 1
            if limit < 0:
                return None
            u0, u1, v0, v1 = map(Q, p.uv)
            v = (v0 + v1) / 2
            retained = uv_exclusion(faces[p.face - 1])
            if not retained or not hasattr(retained, "inside"):
                continue
            for lo, hi, c, s in directions():
                if not u0 < lo <= hi < u1:
                    continue
                normal = [-(c * r + s * t) for r, t in zip(x, y)]
                if sign * normal[i] < Q(1, 2):
                    continue
                b = [
                    o + v * d - Q(p.radius) * n for o, d, n in zip(origin, axis, normal)
                ]
                length = sign * (b[i] - z)
                if not 0 < length < target:
                    continue
                a = b.copy()
                a[i] = z
                box = [(min(r, t), max(r, t)) for r, t in zip(a, b)]
                if not trim.inside([(r, r) for r in a]) or not retained.inside(
                    (lo, hi, v, v)
                ):
                    continue
                if any(
                    not any(h < l2 or h2 < l for (l, h), (l2, h2) in zip(q.box, box))
                    for q in patches
                    if q is not plane and q is not p
                ):
                    continue
                return dict(
                    method="plane-cylinder-rational",
                    scope="imported-binary",
                    faces=[plane.face, p.face],
                    lengthMm=str(length),
                    shortfallMm=str(target - length),
                    displayShortfallMm=float(target - length),
                    displayPointsMm=[list(map(float, a)), list(map(float, b))],
                    pointsMm=[list(map(str, a)), list(map(str, b))],
                    normalDot=str(-sign * normal[i]),
                    cylinderUv=[str(lo), str(hi), str(v)],
                )
    return None


def reentrant_rim_counterexample(patches, minimum, stopped):
    """A chord cutting through the material of a cylindrical reentrant rim.

    Check both real circular edges and the cap p-curves, including their
    exact location on the cylinder. The open chord between distinct angles
    lies strictly inside the circular disk throughout. A retained radial
    anchor on the convex material side fixes the side of the whole chord.
    """
    import cadquery as cq
    from OCP.BRep import BRep_Tool as tool
    from wall_frame import dot
    from wall_rim import sqrt_interval

    def point(p):
        return tuple(map(Q, p.Coord()))

    def translate(o, x, d):
        return tuple(a + x * b for a, b in zip(o, d))

    def basis(geom):
        pos = geom.Position()
        return tuple(
            point(d)
            for d in (
                pos.Location(),
                pos.XDirection(),
                pos.YDirection(),
                pos.Direction(),
            )
        )

    ids = [q["face"] for q in stopped]
    if len(set(ids)) != 2:
        return None
    caps = [p for p in patches if p.face in ids]
    if len(caps) != 2 or not all(isinstance(c, Patch) and c.trim for c in caps):
        return None
    faces = cq.Shape.cast(patches.solid).Faces()
    ends = [faces[c.face - 1] for c in caps]
    if not all(f.geomType() == "PLANE" and len(f.Wires()) == 1 for f in ends):
        return None

    # A pair of distinct rational points. Bound 2 atan(t) by truncating
    # its alternating series on opposite sides. No approximate trig tests.
    def direction(t):
        lo = 2 * sum((-1) ** j * t ** (2 * j + 1) / (2 * j + 1) for j in range(20))
        hi = lo + 2 * t**41 / 41
        return lo, hi, (1 - t * t) / (1 + t * t), 2 * t / (1 + t * t)

    first = Q(1, 2)
    angles = [direction(first), direction(first + Q(1, 512))]
    circles = [[e for e in f.Edges() if e.geomType() == "CIRCLE"] for f in ends]
    if max(map(len, circles)) > 128:
        return None
    pi = Q(3141592653589793238, 10**18)
    for p in patches:
        if (
            not isinstance(p, RoundPatch)
            or p.geom.DynamicType().Name() != "Geom_CylindricalSurface"
        ):
            continue
        pos = p.geom.Position()
        if pos.Direct() == p.reverse or not hasattr(p.trim, "inside"):
            continue
        origin, x, y, axis = basis(p.geom)
        if any(
            dot(a, b) != int(i == j)
            for i, a in enumerate((x, y, axis))
            for j, b in enumerate((x, y, axis))
        ):
            continue
        radius = Q(p.geom.Radius())
        normals = [tuple(l for l, h in c.normal if l == h) for c in caps]
        if (
            any(
                len(n) != 3 or not dot(n, axis) or dot(n, x) or dot(n, y)
                for n in normals
            )
            or dot(*normals) >= 0
        ):
            continue
        side = faces[p.face - 1]
        edges = side.Edges()
        points = []
        heights = []
        for f, arcs, (lo, hi, cs, sn) in zip(ends, circles, angles):
            shared = [arc for arc in arcs if any(arc.isSame(e) for e in edges)]
            if len(shared) != 1:
                break
            e = shared[0].wrapped
            curve = tool.Curve_s(e, 0.0, 0.0)
            if (
                not curve
                or curve.DynamicType().Name() != "Geom_Circle"
                or Q(curve.Radius()) != radius
            ):
                break
            center, u, v, _ = basis(curve)
            h = dot(axis, [b - a for a, b in zip(origin, center)])
            if (
                translate(origin, h, axis) != center
                or u != x
                or v != tuple(-d for d in y)
            ):
                break
            # Check the same point is represented by the actual cap trim.
            plane = tool.Surface_s(f.wrapped)
            if plane.DynamicType().Name() != "Geom_Plane":
                break
            base, A, B, _ = basis(plane)

            def lift(coord, offset):
                i, j = point(coord)
                return translate(translate(offset, i, A), j, B)

            trim = tool.CurveOnSurface_s(e, f.wrapped, 0.0, 0.0)
            if (
                not trim
                or trim.DynamicType().Name() != "Geom2d_Circle"
                or Q(trim.Radius()) != radius
            ):
                break
            zero = (Q(0),) * 3
            if (
                lift(trim.Location(), base) != center
                or lift(trim.XAxis().Direction(), zero) != u
                or lift(trim.YAxis().Direction(), zero) != v
            ):
                break
            if not all(
                Q(l) < lo < hi < Q(r)
                for l, r in [tool.Range_s(e), tool.Range_s(e, f.wrapped)]
            ):
                break
            heights.append(h)
            points.append(translate(translate(center, radius * cs, u), radius * sn, v))
        if len(points) != 2 or heights[0] == heights[1]:
            continue
        length2 = sum((a - b) ** 2 for a, b in zip(*points))
        if length2 >= Q(minimum) ** 2:
            continue
        interval = sqrt_interval(length2)
        if not interval or Q(interval[1]) >= Q(minimum):
            continue
        mid = sum(heights) / 2
        lo, hi = angles[0][:2]
        u0, u1 = 2 * pi - hi, 2 * (pi + Q(1, 10**18)) - lo
        l, h, bot, top = map(Q, p.uv)
        if not (
            l < u0 < u1 < h and bot < mid < top and p.trim.inside((u0, u1, mid, mid))
        ):
            continue
        # The segment from the mid-height radial anchor to the chord
        # midpoint also lies in the open disk (except for the anchor).
        anchor = translate(points[0], mid - heights[0], axis)
        box = [(min(v), max(v)) for v in zip(*points, anchor)]
        if any(
            not any(hi < l or lo > h for (lo, hi), (l, h) in zip(q.box, box))
            for q in patches
            if q not in caps and q is not p
        ):
            continue
        return dict(
            method="reentrant-rim",
            scope="imported-binary",
            faces=[c.face for c in caps],
            sideFace=p.face,
            lengthSquaredMm=str(length2),
            lengthBoundsMm=interval,
            displayShortfallMm=float(Q(minimum) - Q(interval[1])),
            displayPointsMm=[list(map(float, pt)) for pt in points],
            pointsMm=[list(map(str, pt)) for pt in points],
            anchorMm=list(map(str, anchor)),
        )
    return None


def trim_trace_counterexample(patches, minimum, stopped):
    """A short material segment between *unmodified* planar OCCT p-curves.

    At an inconsistent junction a planar trim can extend past the adjacent
    side, even when the associated space edge does not. Test the two actual
    parameter traces without snapping them to either the edge or the side.
    The result is specific to the face trims. It cannot certify a watertight
    solid or say which representation the designer intended.
    """
    import cadquery as cq
    from OCP.BRep import BRep_Tool as tool
    from wall_frame import dot
    from wall_rim import sqrt_interval

    def vec(direction):
        return tuple(map(Q, direction.Coord()))

    def sub(a, b):
        return tuple(x - y for x, y in zip(a, b))

    def frame(face):
        geom = tool.Surface_s(face.wrapped)
        if geom.DynamicType().Name() != "Geom_Plane":
            return None
        pos = geom.Position()
        origin, x, y, n = map(
            vec, (pos.Location(), pos.XDirection(), pos.YDirection(), pos.Direction())
        )
        if dot(x, y) or dot(y, n) or dot(x, n) or not all(dot(q, q) for q in (x, y, n)):
            return None
        return origin, x, y, n

    def value(plane, xyz):
        return dot(sub(xyz, plane[0]), plane[3])

    def trace(f, e, plane):
        # No endpoint samples, seam use, or degenerate edge. Take the
        # rational midpoint parameter of a regular, shared trim edge.
        edge = e.wrapped
        if tool.IsClosed_s(edge, f.wrapped) or tool.Degenerated_s(edge):
            return None
        c = tool.CurveOnSurface_s(edge, f.wrapped, 0.0, 0.0)
        if not c or c.DynamicType().Name() != "Geom2d_Line":
            return None
        l, h = map(Q, tool.Range_s(edge, f.wrapped))
        if l >= h:
            return None
        t = (l + h) / 2
        u, v = (x + t * y for x, y in zip(vec(c.Location()), vec(c.Direction())))
        pt = tuple(a + u * x + v * y for a, x, y in zip(*plane[:3]))
        return t, (u, v), pt

    ids = sorted(q["face"] for q in stopped)
    if len(ids) != 2 or ids[0] == ids[1]:
        return None
    faces = cq.Shape.cast(patches.solid).Faces()
    caps = [faces[i - 1] for i in ids]
    planes = [frame(f) for f in caps]
    if not all(planes) or not all(len(f.Wires()) == 1 for f in caps):
        return None
    roots = sorted((q for q in patches if q.face in ids), key=lambda q: q.face)
    if len(roots) != 2 or not all(isinstance(q, Patch) and q.trim for q in roots):
        return None
    normals = [tuple(a for a, b in q.normal if a == b) for q in roots]
    if (
        any(
            len(n) != 3 or not any(n) or dot(n, f[1]) or dot(n, f[2])
            for n, f in zip(normals, planes)
        )
        or dot(*normals) >= 0
        or dot(planes[0][3], planes[1][1])
        or dot(planes[0][3], planes[1][2])
    ):
        return None
    boundaries = [[e for e in f.Edges() if e.geomType() == "LINE"] for f in caps]
    if max(map(len, boundaries)) > 128:
        return None
    for side in patches:
        if side in roots or not isinstance(side, Patch):
            continue
        f = faces[side.face - 1]
        support = frame(f)
        if not support or len(f.Wires()) != 1:
            continue
        origin, x, y, n = support
        if dot(n, planes[0][3]):
            continue
        if side.reverse:
            n = tuple(-i for i in n)
        edges = f.Edges()
        hits = [
            [e for e in group if any(e.isSame(s) for s in edges)]
            for group in boundaries
        ]
        if any(len(group) != 1 for group in hits):
            continue
        traces = [
            trace(cap, group[0], plane) for cap, group, plane in zip(caps, hits, planes)
        ]
        if not all(traces):
            continue
        first, second = [row[2] for row in traces]
        d = sub(first, second)
        length2 = dot(d, d)
        if length2 >= Q(minimum) ** 2:
            continue
        interval = sqrt_interval(length2)
        if not interval or Q(interval[1]) >= Q(minimum):
            continue
        # Both points must lie strictly on the material side of the
        # analytic plane AND the converted patch's supporting plane.
        margins = [-dot(sub(p, origin), n) for p in (first, second)]
        normal = tuple(l for l, h in side.normal if l == h)
        if min(margins) <= 0 or len(normal) != 3 or dot(n, normal) <= 0:
            continue
        if any(
            dot(normal, sub(q[:3], [w * q[3] for w in point])) <= 0
            for row in side.net
            for q in row
            for point in (first, second)
        ):
            continue
        mid = tuple((a + b) / 2 for a, b in zip(first, second))
        u, v = (dot(sub(mid, origin), q) / dot(q, q) for q in (x, y))
        anchor = tuple(a + u * b + v * c for a, b, c in zip(origin, x, y))
        inside = uv_exclusion(f)
        if (
            not inside
            or not hasattr(inside, "inside")
            or not inside.inside((u, u, v, v))
        ):
            continue
        # From the retained anchor travel straight inward along -n.
        # The entire open chord and this connection stay strictly
        # between the two caps and miss every other patch enclosure.
        if any(
            value(pl, first if i == 0 else second) != 0
            or not value(pl, anchor)
            or value(pl, anchor) * value(pl, second if i == 0 else first) <= 0
            for i, pl in enumerate(planes)
        ):
            continue
        box = [(min(vs), max(vs)) for vs in zip(first, second, anchor)]
        if any(
            not any(hi < l or lo > h for (lo, hi), (l, h) in zip(q.box, box))
            for q in patches
            if q not in roots and q is not side
        ):
            continue
        # OCCT's tolerant classification is independent of the exact
        # p-curve calculation. ON must never be presented as interior.
        from OCP.BRepClass3d import BRepClass3d_SolidClassifier
        from OCP.gp import gp_Pnt
        from OCP.TopAbs import TopAbs_IN, TopAbs_ON

        classifier = BRepClass3d_SolidClassifier(patches.solid)
        tolerance = tool.Tolerance_s(f.wrapped)
        states = []
        for t in (Q(1, 4), Q(1, 2), Q(3, 4)):
            xyz = [(1 - t) * a + t * b for a, b in zip(first, second)]
            classifier.Perform(gp_Pnt(*map(float, xyz)), tolerance)
            state = classifier.State()
            if state not in (TopAbs_IN, TopAbs_ON):
                break
            states.append(dict(parameter=str(t), state=state.name))
        if len(states) != 3:
            continue
        return dict(
            method="planar-trim-traces",
            scope="imported-pcurves",
            closedSolidVerified=False,
            occt=dict(toleranceMm=tolerance, samples=states),
            faces=ids,
            sideFace=side.face,
            parameters=list(map(str, (q[0] for q in traces))),
            uv=[list(map(str, q[1])) for q in traces],
            pointsMm=[list(map(str, q[2])) for q in traces],
            displayPointsMm=[list(map(float, q[2])) for q in traces],
            anchorMm=list(map(str, anchor)),
            anchorUv=list(map(str, (u, v))),
            sideDistanceSquaredMm=[str(q * q / dot(n, n)) for q in margins],
            lengthBoundsMm=interval,
            lengthSquaredMm=str(length2),
        )
    return None
