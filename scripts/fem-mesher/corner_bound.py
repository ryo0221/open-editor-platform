"""Outward-rounded radial error on post-STEP trihedral rolling-ball patches."""

from collections import defaultdict
import math
from mpmath import iv
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.TopAbs import TopAbs_REVERSED


def determinant(A):
    a, b, c = A
    return sum(
        a[i] * (b[(i + 1) % 3] * c[(i + 2) % 3] - b[(i + 2) % 3] * c[(i + 1) % 3])
        for i in range(3)
    )


def target(faces, r):
    # N x = N p + r |N|. The plane coefficients are the input doubles.
    A = []
    rhs = []
    for face in faces:
        plane = BRepAdaptor_Surface(face.wrapped).Plane()
        p = list(map(iv.mpf, plane.Location().Coord()))
        n = list(map(iv.mpf, face.normalAt().toTuple()))
        A.append(n)
        rhs.append(
            sum(x * y for x, y in zip(n, p)) + iv.mpf(r) * iv.sqrt(sum(t**2 for t in n))
        )
    d = determinant(A)
    if 0 in d:
        return None
    return [
        determinant(
            [[rhs[i] if j == k else A[i][j] for j in range(3)] for i in range(3)]
        )
        / d
        for k in range(3)
    ]


def interval(q):
    return iv.mpf(q.numerator) / iv.mpf(q.denominator)


def spline_radial_bound(face, center, r):
    """One-sided error of the full supporting rational surface, including trims."""
    from OCP.BRep import BRep_Tool
    from wall_certificate import exact_spline_patches

    surface = BRep_Tool.Surface_s(face.wrapped)
    if surface.DynamicType().Name() != "Geom_BSplineSurface":
        return None
    if (
        surface.UDegree() > 9
        or surface.VDegree() > 9
        or surface.NbUKnots() * surface.NbVKnots() > 100
    ):
        return None
    radius = iv.mpf(r)
    error = 1e-12

    def pieces():
        from wall_certificate import halve

        for net, _ in exact_spline_patches(surface):
            if max(surface.UDegree(), surface.VDegree()) <= 5:
                yield net
            else:
                for half in zip(*(halve(row) for row in net)):
                    for quarter in zip(*(halve(row) for row in zip(*half))):
                        yield list(zip(*quarter))

    for net in pieces():
        m, n = len(net) - 1, len(net[0]) - 1
        terms = []
        for i, line in enumerate(net):
            for j, pole in enumerate(line):
                w = pole[-1]
                p = [interval(x / w) - y for x, y in zip(pole[:-1], center)]
                terms.append((i, j, p, interval(w) * math.comb(m, i) * math.comb(n, j)))
        # Squared radius is a rational Bernstein polynomial. The common
        # binomial denominator cancels in each numerator/weight ratio.
        sums = {}
        for i, j, p, a in terms:
            for k, l, q, b in terms:
                key = (i + k, j + l)
                num, den = sums.get(key, (0, 0))
                sums[key] = (
                    num + a * b * sum(x * y for x, y in zip(p, q)),
                    den + a * b,
                )
        for num, den in sums.values():
            # The radius squared is a convex combination of the
            # coefficient ratios. The monotone square root is tighter
            # than dividing the squared residual by r. Negative lower
            # coefficients need a conservative fallback at zero.
            ratio = num / den
            residual = (
                abs(iv.sqrt(ratio) - radius)
                if ratio.a >= 0
                else abs(ratio - radius**2) / radius
            )
            error = max(error, math.nextafter(float(residual.b), math.inf))
    return error


def trim_circle_error(face, edges, center, r):
    """Match three supporting circles to planes perpendicular to the input lines."""
    from itertools import permutations
    from OCP.BRepAdaptor import BRepAdaptor_Curve

    arcs = face.Edges()
    if len(arcs) != 3 or any(a.geomType() != "CIRCLE" for a in arcs):
        return None

    def unit(v):
        a = list(map(iv.mpf, v))
        length = iv.sqrt(sum(x**2 for x in a))
        return [x / length for x in a]

    def norm(v):
        return iv.sqrt(sum(x**2 for x in v))

    axes = [unit(e.tangentAt().toTuple()) for e in edges]
    costs = []
    for arc in arcs:
        circle = BRepAdaptor_Curve(arc.wrapped).Circle()
        axis = unit(circle.Axis().Direction().Coord())
        offset = norm(
            [x - iv.mpf(y) for x, y in zip(center, circle.Location().Coord())]
        )
        row = []
        for target_axis in axes:
            # The rotation carrying one unit normal to the other has
            # ||R-I||_2 = 2 sin(theta/2). Both signs define the same plane.
            rotation = min(
                float(norm([a - sign * b for a, b in zip(axis, target_axis)]).b)
                for sign in (-1, 1)
            )
            bound = (
                offset
                + abs(iv.mpf(circle.Radius()) - iv.mpf(r))
                + iv.mpf(r) * math.nextafter(rotation, math.inf)
            )
            row.append(max(1e-12, math.nextafter(float(bound.b), math.inf)))
        costs.append(row)
    return min(
        max(costs[i][k] for i, k in enumerate(p)) for p in permutations(range(3))
    )


def trim_arc_error(face, planes, center, r, normals=None):
    """Bidirectional bound on three minor arcs including both trim endpoints."""
    from itertools import permutations, combinations
    from OCP.BRepAdaptor import BRepAdaptor_Curve

    arcs = face.Edges()
    if len(arcs) != 3 or any(e.geomType() != "CIRCLE" for e in arcs):
        return None

    def norm(a):
        return iv.sqrt(sum(x**2 for x in a))

    def distance(a, b):
        return norm([x - y for x, y in zip(a, b)])

    ideal = []
    for n in normals or [list(map(iv.mpf, f.normalAt().toTuple())) for f in planes]:
        length = norm(n)
        ideal.append([-x / length for x in n])
    costs = []
    for edge in arcs:
        adaptor = BRepAdaptor_Curve(edge.wrapped)
        circle = adaptor.Circle()
        lo, hi = iv.mpf(adaptor.FirstParameter()), iv.mpf(adaptor.LastParameter())
        if not (0 < hi - lo < iv.pi):
            return None
        x = list(map(iv.mpf, circle.XAxis().Direction().Coord()))
        y = list(map(iv.mpf, circle.YAxis().Direction().Coord()))
        a, b = ([u * iv.cos(t) + v * iv.sin(t) for u, v in zip(x, y)] for t in (lo, hi))
        offset = distance(center, list(map(iv.mpf, circle.Location().Coord())))
        radius = iv.mpf(circle.Radius())
        row = []
        for p, q in combinations(ideal, 2):
            # Both minor arcs are normalized interpolants of their endpoint
            # directions. For the ideal unit endpoints the shortest chord
            # interpolant is at the midpoint. Apply the triangle inequality
            # before and after normalization, for every common parameter.
            length = norm([(u + v) / 2 for u, v in zip(p, q)])
            if 0 in length:
                return None
            mismatch = min(
                max(float(distance(a, u).b), float(distance(b, v).b))
                for u, v in ((p, q), (q, p))
            )
            bound = (
                offset
                + abs(radius - iv.mpf(r))
                + 2 * iv.mpf(r) * math.nextafter(mismatch, math.inf) / length
            )
            row.append(max(1e-12, math.nextafter(float(bound.b), math.inf)))
        costs.append(row)
    return min(
        max(costs[i][k] for i, k in enumerate(p)) for p in permutations(range(3))
    )


def spline_arc_error(face, planes, center, r, normals=None):
    """Hausdorff bound for three clamped rational minor-arc images."""
    from itertools import permutations, combinations
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from wall_certificate import rational_trim

    def dot(a, b):
        return sum(x * y for x, y in zip(a, b))

    def norm(a):
        return iv.sqrt(sum(x**2 for x in a))

    def distance(a, b):
        return norm([x - y for x, y in zip(a, b)])

    edges = face.Edges()
    if len(edges) != 3 or any(e.geomType() != "BSPLINE" for e in edges):
        return None
    unit = []
    for n in normals or [list(map(iv.mpf, f.normalAt().toTuple())) for f in planes]:
        length = norm(n)
        unit.append([-x / length for x in n])
    radius = iv.mpf(r)
    costs = []
    for edge in edges:
        adapter = BRepAdaptor_Curve(edge.wrapped)
        curve = adapter.BSpline()
        if (
            curve.IsPeriodic()
            or curve.Degree() > 16
            or curve.NbKnots() > 64
            or curve.Multiplicity(1) != curve.Degree() + 1
            or curve.Multiplicity(curve.NbKnots()) != curve.Degree() + 1
            or adapter.FirstParameter() < curve.FirstParameter()
            or adapter.LastParameter() > curve.LastParameter()
            or any(
                curve.Multiplicity(i) > curve.Degree()
                for i in range(2, curve.NbKnots())
            )
        ):
            return None
        # Clip first. Conversion of the entire support includes dangling
        # extensions; clipping a converted float net rounds the endpoints.
        try:
            arcs = list(
                rational_trim(curve, adapter.FirstParameter(), adapter.LastParameter())
            )
        except (ValueError, ArithmeticError):
            return None
        if not arcs or any(a[-1] != b[0] for a, b in zip(arcs, arcs[1:])):
            return None
        points = []
        radial = 0.0
        for arc in arcs:
            m = len(arc) - 1
            terms = []
            for j, pole in enumerate(arc):
                w = pole[-1]
                p = [interval(x / w) - c for x, c in zip(pole[:-1], center)]
                terms.append((p, interval(w) * math.comb(m, j)))
                points.append(p)
            for k in range(2 * m + 1):
                num = den = 0
                for j in range(max(0, k - m), min(k, m) + 1):
                    a, w = terms[j]
                    b, v = terms[k - j]
                    den += w * v
                    num += w * v * dot(a, b)
                radial = max(
                    radial,
                    math.nextafter(
                        float((abs(num / den - radius**2) / radius).b), math.inf
                    ),
                )
        ends = [points[0], points[-1]]
        row = []
        for u, v in combinations(unit, 2):
            c = dot(u, v)
            det = 1 - c**2
            if not det.a > 0:
                return None
            # Clip negative cone coordinates of each pole. Positive
            # rational bases then bound distance to this convex wedge.
            gap = 0.0
            for p in points:
                a = (dot(p, u) - c * dot(p, v)) / det
                b = (dot(p, v) - c * dot(p, u)) / det
                off = norm([x - a * y - b * z for x, y, z in zip(p, u, v)])
                err = off + max(0, -a.a) + max(0, -b.a)
                gap = max(gap, math.nextafter(float(err.b), math.inf))
            # Nearest wedge projection is continuous. Normalization onto
            # the arc costs at most radial + twice the projection gap.
            # Its connected image covers the interval between projected
            # endpoints; the omitted tails are bounded by endpoint chords.
            if iv.mpf(gap) + radial >= radius:
                row.append(math.inf)
                continue
            endpoint = min(
                max(
                    float(distance(ends[i], [radius * x for x in vec]).b)
                    for i, vec in [(0, a), (-1, b)]
                )
                for a, b in [(u, v), (v, u)]
            )
            bound = 2 * (iv.mpf(radial) + 2 * iv.mpf(gap)) + iv.mpf(endpoint)
            row.append(math.nextafter(float(bound.b), math.inf))
        costs.append(row)
    result = min(
        max(costs[i][k] for i, k in enumerate(p)) for p in permutations(range(3))
    )
    return result if math.isfinite(result) else None


def audit(solid, saved, r):
    edges = defaultdict(list)
    for f in solid.Faces():
        for e in f.Edges():
            edges[e].append(f)
    corners = defaultdict(list)
    unsupported = []
    faces_by_id = {face: i for i, face in enumerate(solid.Faces())}
    for index, (e, pair) in enumerate(edges.items()):
        if (
            len(pair) != 2
            or e.geomType() not in ("LINE", "CIRCLE", "BSPLINE", "ELLIPSE")
            or any(
                f.geomType() not in ("PLANE", "CYLINDER", "SPHERE", "BSPLINE")
                for f in pair
            )
        ):
            unsupported.append(
                dict(
                    edge=index,
                    faces=[faces_by_id[f] for f in pair],
                    verticesMm=[v.toTuple() for v in e.Vertices()],
                )
            )
            continue
        a, b = pair
        direction = e.tangentAt()
        if e.wrapped.Orientation() == TopAbs_REVERSED:
            direction = -direction
        mid = e.positionAt(0.5)
        if a.normalAt(mid).cross(b.normalAt(mid)).dot(direction) < -1e-8:
            for v in e.Vertices():
                corners[v].append(e)
    spherical_faces = [
        f
        for f in saved.Faces()
        if f.geomType() == "SPHERE"
        and (f.wrapped.Orientation() == TopAbs_REVERSED)
        == BRepAdaptor_Surface(f.wrapped).Sphere().Position().Direct()
    ]
    spheres = [BRepAdaptor_Surface(f.wrapped).Sphere() for f in spherical_faces]
    splines = [f for f in saved.Faces() if f.geomType() == "BSPLINE"]
    rows = []
    for v, items in corners.items():
        if len(items) < 3:
            continue
        faces = set(f for e in items for f in edges[e])
        center = None
        if (
            len(items) == len(faces) == 3
            and all(f.geomType() == "PLANE" for f in faces)
            and all(e.geomType() == "LINE" for e in items)
        ):
            center = target(faces, r)
        curved = any(f.geomType() != "PLANE" for f in faces)
        normals = (
            [list(map(iv.mpf, f.normalAt().toTuple())) for f in faces]
            if not curved
            else []
        )
        if curved and len(items) == len(faces) == 3:
            from curved_corner import solve

            try:
                solution = solve(faces, v, r)
                if solution:
                    center, normals = solution
            except (ArithmeticError, ValueError, RuntimeError):
                pass
        row = dict(
            curvedSupport=curved,
            sourceFaces=sorted(faces_by_id[f] for f in faces),
            localSplineRoot=any(f.geomType() == "BSPLINE" for f in faces),
            vertexMm=v.toTuple(),
            radialUpperMm=None,
            surfaceUpperMm=None,
        )
        rows.append(row)
        if center is None:
            continue
        candidates = []
        for i, s in enumerate(spheres):
            # Reverse triangle inequality bounds every point, including trims.
            error = iv.sqrt(
                sum((a - iv.mpf(b)) ** 2 for a, b in zip(center, s.Location().Coord()))
            ) + abs(iv.mpf(s.Radius()) - iv.mpf(r))
            upper = max(1e-12, math.nextafter(float(error.b), math.inf))
            if upper < r / 2:
                candidates.append((i, upper))
        if not candidates and len(splines) * len(corners) <= 512:
            for i, face in enumerate(splines, len(spheres)):
                if any(
                    abs(math.dist(v.toTuple(), [float(x.mid) for x in center]) - r)
                    > r / 2
                    for v in face.Vertices()
                ):
                    continue
                try:
                    upper = spline_radial_bound(face, center, r)
                except (ValueError, RuntimeError, ArithmeticError):
                    continue
                if upper is not None and upper < r / 2:
                    candidates.append((i, upper))
        if len(candidates) == 1:
            index, upper = candidates[0]
            row.update(patch=index, radialUpperMm=upper)
            patch = (spherical_faces + splines)[index]
            row["trimArcUpperMm"] = trim_arc_error(patch, faces, center, r, normals)
            row["trimCircleUpperMm"] = (
                None if curved else trim_circle_error(patch, items, center, r)
            )
            if row["trimArcUpperMm"] is None:
                row["trimArcUpperMm"] = spline_arc_error(
                    patch, faces, center, r, normals
                )
            from corner_surface import surface_error

            row["surfaceUpperMm"] = surface_error(
                patch, faces, center, r, upper, row["trimArcUpperMm"], normals
            )
    used = [z.get("patch") for z in rows]
    for z in rows:
        if used.count(z.get("patch")) != 1:
            z["radialUpperMm"] = None
            z["surfaceUpperMm"] = None
            z.pop("trimCircleUpperMm", None)
            z.pop("trimArcUpperMm", None)
    return dict(
        corners=rows,
        unclassifiedEdges=unsupported,
        scope="radial distance to ideal three-plane or cylinder or sphere with two-plane rolling sphere or local certified spline offset intersection (nearest offset root, minor geodesic arcs) and matching full supporting circles for planar supports; trimArcUpperMm covers three matched minor arcs only; surfaceUpperMm bounds the filled face in both directions given consistent disk topology and coincident STEP edges; tool tolerances excluded",
    )
