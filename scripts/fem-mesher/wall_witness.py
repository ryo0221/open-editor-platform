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
