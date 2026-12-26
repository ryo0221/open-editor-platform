"""Exact contact certificates for moving roots on a trimmed tensor patch."""

from fractions import Fraction as Q
from itertools import product
from math import comb


def plane(corners):
    """A supporting plane through all endpoint boxes, including fixed lines."""
    origin = corners[0]
    directions = [tuple(x - y for x, y in zip(pt, origin)) for pt in corners]
    d = directions[-1]
    for v in directions + [(1, 0, 0), (0, 1, 0)]:
        n = tuple(d[i] * v[j] - d[j] * v[i] for i, j in ((1, 2), (2, 0), (0, 1)))
        if any(n):
            if all(sum(x * y for x, y in zip(n, w)) == 0 for w in directions):
                return n
            break
    return None


def plane_miss(net, a, b):
    """One open chord on one side refutes contact of the entire family.

    This is not evidence of clearance of all chords or of material side.
    Only use the plane if all four positive-weight poles lie on it exactly.
    """
    if len(net) != 2 or len(net[0]) != 2:
        return None
    if any(pt[3] <= 0 for row in net for pt in row):
        return None
    pts = [tuple(Q(x) / pt[3] for x in pt[:3]) for row in net for pt in row]
    n = plane(pts)
    if n is None:
        return None
    for sign in (1, -1):

        def extreme(box):
            return tuple(interval[sign * d > 0] for interval, d in zip(box, n))

        endpoints = [extreme(box) for box in (a, b)]
        offsets = [
            sign * sum(d * (x - c) for d, x, c in zip(n, point, pts[0]))
            for point in endpoints
        ]
        if min(offsets) >= 0 and max(offsets) > 0:
            return dict(
                method="plane-separation",
                reason="one open chord misses the supporting plane",
                missedChordMm=[list(map(str, point)) for point in endpoints],
            )
    return None


def transform(net, func):
    """Apply the same univariate basis transform in each parameter."""
    rows = [list(func(row)) for row in net]
    return list(zip(*(list(func(col)) for col in zip(*rows))))


def bernstein(values):
    n = len(values) - 1
    return [
        sum(c * Q(comb(k, j), comb(n, j)) for j, c in enumerate(values[: k + 1]))
        for k in range(n + 1)
    ]


def factors(residual):
    from wall_certificate import power_coefficients

    try:
        import sympy as sp
    except ImportError:
        return

    coeffs = transform(residual, power_coefficients)
    u, v = sp.symbols("u v")
    poly = sp.Poly.from_dict(
        {(i, j): x for i, row in enumerate(coeffs) for j, x in enumerate(row) if x},
        (u, v),
        domain=sp.QQ,
    )
    if poly.is_zero or poly.is_ground:
        return
    # Removing repeated factors restores a sign change, without moving
    # their zeros. No numerical root clustering or distance tolerance.
    for f, multiplicity in reversed(poly.sqf_list()[1]):
        m, n = f.degree_list()
        yield transform(
            [[Q(f.nth(i, j)) for j in range(n + 1)] for i in range(m + 1)], bernstein
        ), multiplicity


def clip(net, spans):
    from wall_certificate import trim_interval

    for lo, hi in reversed(spans):
        net = list(zip(*(trim_interval(row, lo, hi) for row in net)))
    return net


def straddle(first, last):
    return max(first) <= 0 <= min(last) or max(last) <= 0 <= min(first)


def regions():
    # Overlapping rectangles also cover roots on dyadic grid lines.
    for k in (1, 2, 4):
        for x, y in product(range(k), repeat=2):
            for i, j in ((2, 1), (1, 2), (3, 2), (2, 3), (3, 3)):
                yield tuple(
                    (Q(8 * a + 4 - d, 8 * k), Q(8 * a + 4 + d, 8 * k))
                    for a, d in ((x, i), (y, j))
                )


def bivariate_contact(p, a, b):
    """Poincare-Miranda on a retained rectangle, uniformly over endpoints.

    On opposite sides, certify signs of a factor of the plane residual
    and, on the other two, signs of the projected line equation. Their
    simultaneous zero is on the chord because projection is injective
    in the plane and the whole rectangle lies in an open endpoint slab.
    """
    # OCCT supports degrees through 25 in each direction.
    if max(len(p.net), len(p.net[0])) > 26:
        return None
    corners = list(product(*a)) + list(product(*b))
    n = plane(corners)
    if not n:
        return None
    drop = max(range(3), key=lambda i: abs(n[i]))
    i, j = [k for k in range(3) if k != drop]
    origin = corners[0]

    def residual(q):
        return sum(n[k] * (Q(q[k]) - origin[k] * q[3]) for k in range(3))

    values = [[residual(q) for q in row] for row in p.net]
    flat = [x for row in values for x in row]
    if (
        min(flat) > 0
        or max(flat) < 0
        or max(max(x.numerator.bit_length(), x.denominator.bit_length()) for x in flat)
        > 256
    ):
        return None
    lines = set(product(a[i], a[j], b[i], b[j]))

    def signs(edge):
        # The determinant is multi-affine in the independent endpoints.
        return [
            (u - r) * (q[j] - s * q[3]) - (v - s) * (q[i] - r * q[3])
            for q in edge
            for r, s, u, v in lines
        ]

    for factor, multiplicity in factors(values):
        controls = [[(x,) for x in row] for row in factor]
        for count, spans in enumerate(regions(), 1):
            rect = clip(controls, spans)
            axes = [
                k
                for k, rows in enumerate((rect, list(zip(*rect))))
                if straddle([x[0] for x in rows[0]], [x[0] for x in rows[-1]])
            ]
            if not axes:
                continue
            net = clip(p.net, spans)
            points = [q for row in net for q in row]
            if any(q[3] <= 0 for q in points):
                return None
            if not any(
                all(s[k][1] * q[3] < q[k] < t[k][0] * q[3] for q in points)
                for k in (i, j)
                for s, t in ((a, b), (b, a))
            ):
                continue
            for k in axes:
                rows = net if k else list(zip(*net))
                if not straddle(signs(rows[0]), signs(rows[-1])):
                    continue
                uv = tuple(
                    Q(p.uv[h]) + (Q(p.uv[h + 1]) - Q(p.uv[h])) * x
                    for h, span in zip((0, 2), spans)
                    for x in span
                )
                if p.trim.inside(uv):
                    return dict(
                        proven=True,
                        method="bivariate-factor",
                        face=p.face,
                        uvRegions=[list(map(str, uv))],
                        parameterOpen=["0", "1"],
                        factorMultiplicity=multiplicity,
                        rectangleIndex=count,
                    )
    return None


def diagonal(net):
    """Bernstein controls of a tensor patch restricted to the main diagonal."""
    m, n = len(net) - 1, len(net[0]) - 1
    row = []
    for h in range(m + n + 1):
        weights = [
            (net[i][h - i], Q(comb(m, i) * comb(n, h - i), comb(m + n, h)))
            for i in range(max(0, h - n), min(m, h) + 1)
        ]
        row.append(
            tuple(sum(pt[k] * w for pt, w in weights) for k in range(len(net[0][0])))
        )
    return row


def line_controls(net, start, end):
    """Exact straight UV segment, including a reversed or constant parameter."""
    from wall_certificate import trim_interval

    for x, y in reversed(list(zip(start, end))):

        def span(row):
            if x == y:
                return [row[0] if x == 0 else trim_interval(row, Q(0), x)[-1]]
            sub = trim_interval(row, min(x, y), max(x, y))
            return sub if x < y else sub[::-1]

        net = list(zip(*(span(row) for row in net)))
    return diagonal(net)


def affine_frames(p):
    """Exact inverses of the affine coordinate pairs on a polynomial graph."""
    from itertools import combinations

    m, n = len(p.net) - 1, len(p.net[0]) - 1
    if min(m, n) < 1 or max(m, n) > 25:
        return None
    net = [[tuple(map(Q, pt)) for pt in row] for row in p.net]
    w = net[0][0][3]
    if w <= 0 or any(pt[3] != w for row in net for pt in row):
        return None
    o = net[0][0]
    x = [v - u for v, u in zip(net[-1][0], o)]
    y = [v - u for v, u in zip(net[0][-1], o)]
    axes = [
        k
        for k in range(3)
        if all(
            pt[k] == o[k] + x[k] * Q(i, m) + y[k] * Q(j, n)
            for i, row in enumerate(net)
            for j, pt in enumerate(row)
        )
    ]

    for i, j in combinations(axes, 2):
        det = x[i] * y[j] - x[j] * y[i]
        if not det:
            continue
        k = 3 - i - j

        def project(point, i=i, j=j, det=det):
            s, t = point[i] * w - o[i], point[j] * w - o[j]
            return ((s * y[j] - t * y[i]) / det, (t * x[i] - s * x[j]) / det)

        yield net, w, k, project


def graph_contact(p, a, b):
    """Bound moving roots along an oblique pencil of projected chords.

    Two affine coordinates turn every open chord into a straight UV path.
    At two interior stations bound the surface height over the entire
    endpoint boxes. Either residuals straddle zero directly, or a factor of
    the limiting height crosses between the stations. In the latter case
    every chord reaches the opposite weak sign somewhere on its own path.
    No common parameter or rectangular projected slab is necessary.
    """

    def bounds(row, box):
        if any(l == h for l, h in box):
            poles = line_controls(row, *zip(*box))
        else:
            poles = [v for line in clip(row, box) for v in line]
        return min(x[0] for x in poles), max(x[0] for x in poles)

    for net, w, k, project in affine_frames(p):

        def footprint(t):
            corners = [
                project(point)
                for point in product(
                    *[[(1 - t) * l + t * r for l, r in zip(u, v)] for u, v in zip(a, b)]
                )
            ]
            return [(min(row), max(row)) for row in zip(*corners)]

        left, right = footprint(Q(0)), footprint(Q(1))
        # Axis-aligned strips already have dedicated lower-cost certificates.
        if any(max(l, s) <= min(r, t) for (l, r), (s, t) in zip(left, right)):
            continue
        height = [[(point[k] / w,) for point in line] for line in net]
        factored_level = None
        decomposition = ()
        for attempt, t in enumerate((Q(1, 4), Q(1, 8)), 1):
            times = (t, 1 - t)
            strips = [footprint(s) for s in times]
            region = [(min(l, s), max(r, h)) for (l, r), (s, h) in zip(*strips)]
            if any(l < 0 or h > 1 for l, h in region):
                continue
            uv = tuple(
                Q(p.uv[i]) + x * (Q(p.uv[i + 1]) - Q(p.uv[i]))
                for i, span in zip((0, 2), region)
                for x in span
            )
            if not p.trim.inside(uv):
                continue
            residuals = []
            for s, box in zip(times, strips):
                lo, hi = bounds(height, box)
                residuals.append(
                    (
                        lo - (1 - s) * a[k][1] - s * b[k][1],
                        hi - (1 - s) * a[k][0] - s * b[k][0],
                    )
                )
            hit = dict(
                proven=True,
                face=p.face,
                method="graph-crossing",
                projectionAxis=k,
                parameterOpen=["0", "1"],
                contactRange=list(map(str, times)),
                uvRegions=[list(map(str, uv))],
                sectionResidualMm=[list(map(str, x)) for x in residuals],
                rectangleIndex=attempt,
            )
            positive = any(lo >= 0 for lo, hi in residuals)
            negative = any(hi <= 0 for lo, hi in residuals)
            if positive and negative:
                return hit
            if not (positive or negative):
                continue
            level = min(a[k][0], b[k][0]) if positive else max(a[k][1], b[k][1])
            # One square-free decomposition per projection. Roots can
            # lie outside the first strip even when both residuals are
            # strictly positive. Reuse the factors on the wider strip.
            if factored_level is None:
                controls = [[pt[0] - level for pt in row] for row in height]
                if any(
                    max(x.numerator.bit_length(), x.denominator.bit_length()) > 256
                    for row in controls
                    for x in row
                ):
                    continue
                decomposition = tuple(factors(controls))
                factored_level = level
            if level != factored_level:
                continue
            for factor, mult in decomposition:
                tensor = [[(q,) for q in row] for row in factor]
                sides = [bounds(tensor, box) for box in strips]
                if straddle(*sides):
                    return dict(
                        **hit,
                        factorMultiplicity=mult,
                        levelMm=str(level),
                        factorIntervals=[list(map(str, s)) for s in sides],
                    )
    return None


def graph_miss(p, a, b):
    """Certify a missing member of an independent chord family on a graph.

    With two exactly affine coordinates the UV preimage of a segment is
    a single line. Restrict the height residual to that line and prove a
    strict sign on its open interval. This refutes universal contact only.
    """
    from wall_certificate import halve

    if not any(l != r for l, r in (*a, *b)):
        return None

    def separated(co):
        # A weak sign on all controls and a strict sign on one imply
        # strict separation on the open interval. Check internal split
        # points explicitly so that even a tangency exactly at 1/2 fails.
        todo = [[(c,) for c in co]]
        count = 0
        while todo:
            count += 1
            if count > 48:
                return False
            row = todo.pop()
            if (
                min(row) >= (0,)
                and max(row) > (0,)
                or max(row) <= (0,)
                and min(row) < (0,)
            ):
                continue
            if row[0][0] * row[-1][0] < 0:
                return False
            left, right = halve(row)
            if left[-1][0] == 0:
                return False
            todo.extend((left, right))
        return count

    for net, w, k, project in affine_frames(p):
        for corner in (0, 1):
            A, B = [[Q(span[corner]) for span in box] for box in (a, b)]
            u, v = project(A), project(B)
            if A == B or not all(0 <= q <= 1 for q in u + v):
                continue
            row = line_controls(net, u, v)
            degree = len(row) - 1
            co = (
                [
                    point[k] - w * (A[k] + (B[k] - A[k]) * Q(r, degree))
                    for r, point in enumerate(row)
                ]
                if degree
                else [row[0][k] - w * end[k] for end in (A, B)]
            )
            count = separated(co)
            if count:
                return dict(
                    method="graph-separation",
                    reason="one open chord misses the supporting graph",
                    missedChordMm=[list(map(str, pt)) for pt in (A, B)],
                    residualAxis=k,
                    checkedIntervals=count,
                )
    return None


def extremal_factors(net, k, left, right):
    """Factors of extremal chord equations.

    These are search hints. The edge bounds for *all* chords are still required.
    """
    for d in range(3):
        if d == k:
            continue
        for h in (0, 1):
            x, y = left[k][h], right[k][h]
            a, b = left[d][h], right[d][h]
            residual = [
                [(y - x) * (q[d] - a * q[3]) - (b - a) * (q[k] - x * q[3]) for q in row]
                for row in net
            ]
            values = [q for row in residual for q in row]
            if (
                min(values) > 0
                or max(values) < 0
                or any(
                    max(q.numerator.bit_length(), q.denominator.bit_length()) > 256
                    for q in values
                )
            ):
                continue
            for f, mult in factors(residual):
                yield d, h, f, mult


def repeated_graphs(decomposed):
    for _, _, f, mult in decomposed:
        if mult < 2:
            continue
        for flip, coeff in ((False, f), (True, list(zip(*f)))):
            if len(coeff) != 2:
                continue
            # f(0,v) + u (f(1,v) - f(0,v)) = 0. Move the
            # dependent parameter along the rational graph P/W.
            yield flip, tuple((-x, y - x) for x, y in zip(*coeff))


def graph_controls(net, graph, start, end):
    """Homogeneous tensor patch restricted to (P(v)/W(v), v).

    Replace each de Casteljau lerp by (W-P) * left + P * right,
    using exact Bernstein products in the independent parameter.
    """
    from wall_certificate import trim_interval

    rows = [trim_interval(row, start, end) for row in net]
    m = len(graph) - 1
    while len(rows) > 1:
        n = len(rows[0]) - 1
        result = [[] for _ in rows[:-1]]
        for k in range(n + m + 1):
            terms = []
            for i in range(max(0, k - n), min(k, m) + 1):
                p, w = graph[i]
                factor = Q(comb(m, i) * comb(n, k - i), comb(m + n, k))
                terms.append((k - i, (w - p) * factor, p * factor))
            for row, a, b in zip(result, rows, rows[1:]):
                row.append(
                    tuple(
                        sum(x * a[j][h] + y * b[j][h] for j, x, y in terms)
                        for h in range(4)
                    )
                )
        rows = result
    return tuple(rows[0])


def graph_edges(net, graphs, flip, lo, hi, start, end):
    from wall_certificate import trim_interval

    for swap, controls in graphs:
        if swap != flip:
            continue
        graph = trim_interval(controls, start, end)
        if all(w < 0 for p, w in graph):
            graph = [(-p, -w) for p, w in graph]
        if any(w <= 0 or not lo * w <= p <= hi * w for p, w in graph):
            continue
        ratios = [p / w for p, w in graph]
        if len(graph) <= 2 and graph[0][1] == graph[-1][1]:
            yield (ratios[0], ratios[-1], None, None)
            continue
        oriented = list(zip(*net)) if flip else net
        if (len(oriented) - 1) * (len(graph) - 1) + len(oriented[0]) - 1 > 75:
            continue
        # The dependent coordinate must stay strictly to one side of
        # the base along the whole edge, not just at its endpoints.
        if not lo < min(ratios) <= max(ratios) < hi:
            continue
        yield (
            ratios[0],
            ratios[-1],
            tuple(graph),
            graph_controls(oriented, graph, start, end),
        )


def projected_frames(net, left, right, k):
    """Search hints from the endpoint footprint in a corner frame.

    Invert the 2D corner chord map (also useful on non-affine patches).
    It never supplies a proof. A candidate must pass the full trim, slab
    and edge sign tests on the actual homogeneous tensor net.
    """

    def point(p):
        return [Q(t) / p[3] for t in p[:3]]

    origin, u, v = map(point, (net[0][0], net[-1][0], net[0][-1]))
    for d in range(3):
        if d == k:
            continue
        a, b = u[k] - origin[k], v[k] - origin[k]
        c, e = u[d] - origin[d], v[d] - origin[d]
        det = a * e - b * c
        if not det:
            continue

        def project(box):
            return [
                ((e * x - b * y) / det, (a * y - c * x) / det)
                for r, s in product(box[k], box[d])
                for x, y in [(r - origin[k], s - origin[d])]
            ]

        yield d, project(left), project(right)


def projected_regions(net, left, right, k):
    for _, L, R in projected_frames(net, left, right, k):
        for direction in (0, 1):
            first, last = ([q[direction] for q in side] for side in (L, R))
            if max(last) < min(first):
                first, last = last, first
            l, r = max(Q(0), max(first)), min(Q(1), min(last))
            cross = [q[1 - direction] for q in L + R]
            h, j = min(cross), max(cross)
            if not (l < r and 0 < h <= j < 1):
                continue
            # Keep the standard central rectangle for centered strips.
            if h <= Q(1, 2) <= j and l < Q(1, 4) and r > Q(3, 4):
                continue
            pad = (r - l) / 32
            margin = min(h, 1 - j, Q(1, 4)) / 32
            result = ((l + pad, r - pad), (h - margin, j + margin))
            yield result[::-1] if direction else result


def slanted_strips(net, left, right, k):
    """Propose UV parallelograms following an oblique family of chords.

    The corner frame is a search heuristic only. Signs are checked on
    the real rational surface, with no injectivity or planarity assumption.
    """
    for d, start, end in projected_frames(net, left, right, k):
        if not (left[d][1] < right[d][0] or right[d][1] < left[d][0]):
            continue
        centers = [
            tuple((min(row) + max(row)) / 2 for row in zip(*group))
            for group in (start, end)
        ]
        delta = [y - x for x, y in zip(*centers)]
        if not all(delta):
            continue
        across = int(abs(delta[0]) >= abs(delta[1]))
        for t, margin in ((Q(1, 4), Q(1, 8)), (Q(1, 8), Q(1, 16))):
            quad = [
                tuple(
                    x + u * h + (v if j == across else 0)
                    for j, (x, h) in enumerate(zip(centers[0], delta))
                )
                for u, v in (
                    (t, -margin),
                    (t, margin),
                    (1 - t, margin),
                    (1 - t, -margin),
                )
            ]
            spans = tuple((min(row), max(row)) for row in zip(*quad))
            if all(0 < l < h < 1 for l, h in spans):
                yield spans, (d, quad)


def strip_contact(k, left, right, strip, signs, decomposed):
    """Miranda test including a movable zero of even multiplicity.

    G changes sign across the long sides. On one end let F (or -F)
    be nonnegative. Find a factor H changing sign between the ends
    whose zero set implies F <= 0 for *every* chord in the open slab.
    Orient H positive at the first end. Replace F on H < 0 by
    min(F, 0) + H. This remains continuous across H=0 and is strictly
    negative where changed. Thus a simultaneous zero with G exists,
    and every such zero also solves the original equations.
    """
    d, quad = strip
    e = 3 - k - d
    a, b, c, f = quad
    sides = [signs(d, a, f), signs(d, b, c)]
    if not straddle(*sides):
        return None
    ends = [signs(e, a, b), signs(e, f, c)]
    data = dict(
        transverseAxis=d,
        transverseBounds=[list(map(str, x)) for x in sides],
        endBounds=[list(map(str, x)) for x in ends],
    )
    if straddle(*ends):
        return data
    for axis, h, factor, mult in decomposed:
        if axis != e or not any(row[h] >= 0 if h == 0 else row[h] <= 0 for row in ends):
            continue
        # At any k in the open slab, the chosen support line must
        # bound all chord heights on the correct side. Check every
        # endpoint corner, including independent changes of k.
        x, y = left[k][h], right[k][h]
        u, v = left[e][h], right[e][h]
        if any(
            (1 - 2 * h) * ((y - x) * (s - u) - (v - u) * (r - x)) < 0
            for group in (left, right)
            for r, s in product(group[k], group[e])
        ):
            continue
        tensor = [[(z,) for z in row] for row in factor]
        intervals = []
        for z, w in ((a, b), (f, c)):
            values = [q[0] for q in line_controls(tensor, z, w)]
            intervals.append((min(values), max(values)))
        if straddle(*intervals):
            return dict(
                **data,
                factorMultiplicity=mult,
                factorIntervals=[list(map(str, x)) for x in intervals],
                supportSide="upper" if h else "lower",
                supportLine=[list(map(str, (x, u))), list(map(str, (y, v)))],
            )
    return None


def spatial_regions(net, left, right, k, coplanar):
    from itertools import islice

    yield from slanted_strips(net, left, right, k)
    if coplanar:
        return
    # Spend one trial on the projected location, keeping the same cap.
    hints = iter(projected_regions(net, left, right, k))
    yield from ((bounds, True) for bounds in islice(hints, 1))
    yield from ((bounds, False) for bounds in regions())


def space_contact(p, a, b):
    """Certify even the limiting tangent of a non-coplanar chord family.

    For a separating axis k use the two projected chord equations
    (B_k-A_k)(X_i-A_i W) - (B_i-A_i)(X_k-A_k W) = 0, i != k.
    Each is multi-affine in the endpoints. Bound all corners along the
    four edges of a retained UV quadrilateral, not just at its vertices.
    Opposite weak signs imply a simultaneous zero by Poincare-Miranda.
    A slanted or curved edge lets an even contact root move in both parameters.
    """
    coplanar = plane(list(product(*a)) + list(product(*b)))
    if max(len(p.net), len(p.net[0])) > 26:
        return None
    net = [[tuple(map(Q, pole)) for pole in row] for row in p.net]
    if any(q[3] <= 0 for row in net for q in row):
        return None

    def uv(u, v):
        l, r, s, t = map(Q, p.uv)
        return (l + (r - l) * u, s + (t - s) * v)

    checked = 0
    m, n = len(net), len(net[0])
    max_checks = min(64, max(2, 48000 // (m * n * (m + n))))
    from functools import lru_cache

    @lru_cache(maxsize=64)
    def edge(x, y):
        return line_controls(net, x, y)

    for k in range(3):
        if not (a[k][1] < b[k][0] or b[k][1] < a[k][0]):
            continue
        left, right = (a, b) if a[k][1] < b[k][0] else (b, a)
        i, j = [axis for axis in range(3) if axis != k]
        corners = {
            d: set(product(left[k], right[k], left[d], right[d])) for d in (i, j)
        }

        @lru_cache(maxsize=256)
        def signs(d, x, y, controls=None):
            values = [
                (r - l) * (pt[d] - u * pt[3]) - (v - u) * (pt[k] - l * pt[3])
                for pt in (controls or edge(x, y))
                for l, r, u, v in corners[d]
            ]
            return min(values), max(values)

        def spans_axis(d, x, y, z, w, controls=None):
            l, h = signs(d, x, y)
            if l < 0 < h:
                return False
            u, v = signs(d, z, w, controls)
            return h <= 0 <= u or v <= 0 <= l

        graphs = None
        for spans, targeted in spatial_regions(net, left, right, k, coplanar):
            if checked >= max_checks:
                return None
            (l, r), (s, t) = spans
            low = uv(l, s)
            high = uv(r, t)
            region = low[0], high[0], low[1], high[1]
            if not p.trim.inside(region):
                continue
            # Look at common open slabs first. The rectangle encloses
            # every quadrilateral tried below, including its interior.
            checked += 1
            sub = clip(net, spans)
            poles = [Q(q[k]) / q[3] for row in sub for q in row]
            if not left[k][1] < min(poles) <= max(poles) < right[k][0]:
                continue
            if graphs is None:
                decomposition = tuple(extremal_factors(net, k, left, right))
                graphs = sorted(set(repeated_graphs(decomposition)))

            def make_hit(quad):
                t0 = (min(poles) - left[k][1]) / (right[k][1] - left[k][1])
                t1 = (max(poles) - left[k][0]) / (right[k][0] - left[k][0])
                if left is b:
                    t0, t1 = 1 - t1, 1 - t0
                hit = dict(
                    proven=True,
                    method="spatial-chords",
                    face=p.face,
                    projectionAxis=k,
                    contactRange=[str(t0), str(t1)],
                    parameterOpen=["0", "1"],
                    uvRegions=[list(map(str, region))],
                    uvCorners=[list(map(str, uv(*pt))) for pt in quad],
                    rectangleIndex=checked,
                )
                return hit

            if isinstance(targeted, tuple):
                proof = strip_contact(k, left, right, targeted, signs, decomposition)
                if proof:
                    hit = make_hit(targeted[1])
                    # Round only the displayed enclosure, and only outwards.
                    l, h = map(Q, hit["contactRange"])
                    scaled = [l * 10**6 // 1, -(-h * 10**6 // 1)]
                    return dict(
                        **hit,
                        searchRegion="oblique-strip",
                        displayRange=[f"{n//10**6}.{n%10**6:06}" for n in scaled],
                        **proof,
                    )
                continue
            for flip in (False, True):
                (lo, hi), (u, v) = spans[::-1] if flip else spans
                mid = (lo + hi) / 2
                lines = [(lo, lo), (hi, hi), (mid, mid), (u, v), (1 - u, 1 - v)]
                candidates = [(x, y, None, None) for x, y in lines]
                candidates.extend(graph_edges(net, graphs, flip, lo, hi, u, v))
                for x, y, graph, controls in dict.fromkeys(candidates):
                    if not (lo <= x <= hi and lo <= y <= hi):
                        continue
                    for base in (lo, hi):
                        if not (base < min(x, y) or base > max(x, y)):
                            continue
                        if base == hi and x == y == lo:
                            continue
                        quad = [(base, u), (base, v), (y, v), (x, u)]
                        if flip:
                            quad = [(c, d) for d, c in quad]
                        for d, e in ((i, j), (j, i)):
                            p0, p1, p2, p3 = quad
                            if not spans_axis(
                                d, p0, p1, p2, p3, controls
                            ) or not spans_axis(e, p1, p2, p3, p0):
                                continue
                            hit = make_hit(quad)
                            if targeted:
                                hit["searchRegion"] = "endpoint-projection"
                            if graph:
                                # Normalized patch coordinates, from p3 to p2.
                                hit["edgeGraph"] = dict(
                                    dependent="v" if flip else "u",
                                    interval=[str(u), str(v)],
                                    homogeneous=[list(map(str, pt)) for pt in graph],
                                )
                            return hit
    return None
