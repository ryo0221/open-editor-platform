"""Tangent shortage for one projected linear trim on an imported planar wedge.

The two line segments and the two face normals are interpreted as supplied
binary64 numbers. No approximation to an OCCT radius or topology tolerance.
"""

from fractions import Fraction as Q
from math import isqrt, nextafter, inf


def root(x):
    if x < 0:
        raise ValueError("negative length")
    n = 1 << 96
    k = isqrt((x.numerator * n * n) // x.denominator)
    return Q(k, n), Q(k + 1, n)


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def sub(a, b):
    return tuple(x - y for x, y in zip(a, b))


def normal(v):
    return tuple(map(Q, v.toTuple()))


def line_shortage(edge, other, first, second, radius, opposite=None):
    a, b = normal(first), normal(second)
    p = normal(edge.startPoint())
    d = sub(normal(edge.endPoint()), p)
    cross = tuple(a[i] * d[j] - a[j] * d[i] for i, j in ((1, 2), (2, 0), (0, 1)))
    denominator = dot(cross, cross)
    if not denominator:
        return None
    ends = [normal(other.startPoint()), normal(other.endPoint())]
    coordinates = sorted(
        (dot(sub(q, p), d) / dot(d, d), dot(sub(q, p), cross), q) for q in ends
    )
    (x, y, s), (u, v, t) = coordinates
    lo, hi = max(Q(0), x), min(Q(1), u)
    if opposite is not None:
        # Opposed contours sharing a planar face must fit both tangent
        # offsets in the same span. Test the common interior station.
        if lo >= hi or y != v or not y:
            return None
        params = [(lo + hi) / 2]
        at = None
    elif x == u and 0 < x < 1:
        # Perpendicular trim in the open span, e.g. a slot end. Its
        # projected station is fixed, the transverse coordinate varies.
        at = x
        x, u, lo, hi = Q(0), Q(1), Q(0), Q(1)
    elif lo >= hi:
        return None
    else:
        at = None
    # The signed projected distance is affine. Extrema of its magnitude
    # occur at endpoints or a zero crossing, even for a very short edge.
    if opposite is None:
        params = [lo, hi]
    if v != y:
        z = x - y * (u - x) / (v - y)
        if lo < z < hi:
            params.append(z)
    dist, pos, f = min(
        (abs(y + h * (v - y)), q, h) for q in params for h in [(q - x) / (u - x)]
    )
    if at is not None:
        pos = at
    width = root(dist * dist / denominator)
    # tan(angle/2)=|a cross b| / (|a||b|+a dot b).
    product = dot(a, a) * dot(b, b)
    cosine = dot(a, b)
    low, high = root(product)
    if low + cosine <= 0:
        return None
    sin0, sin1 = root(product - cosine**2)
    left = Q(radius) * sin0 / (high + cosine) - width[1]
    right = Q(radius) * sin1 / (low + cosine) - width[0]
    if opposite is not None:
        c = normal(opposite)
        if dot(b, cross) * y <= 0 or dot(c, cross) * y >= 0:
            return None
        product = dot(a,a) * dot(c,c)
        cosine = dot(a,c)
        low,high = root(product)
        if low + cosine <= 0:
            return None
        sin0,sin1 = root(product-cosine**2)
        left += Q(radius) * sin0 / (high + cosine)
        right += Q(radius) * sin1 / (low + cosine)
    if left <= 0:
        return None
    guess = float((left + right) / 2)
    error = max(Q(guess) - left, right - Q(guess))
    return dict(
        availableMm=float(sum(width) / 2),
        shortageMm=guess,
        pointMm=tuple(float(r + pos * l) for r, l in zip(p, d)),
        trimPointMm=tuple(float(r + f * (l - r)) for r, l in zip(s, t)),
        uncertaintyMm=nextafter(float(error), inf),
        positiveShortage=left > 0,
    )
