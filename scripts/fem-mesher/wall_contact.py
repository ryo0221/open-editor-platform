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
