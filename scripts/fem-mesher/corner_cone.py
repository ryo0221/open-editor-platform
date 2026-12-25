"""Enclose the projected STEP spline in the ideal spherical triangle plus a disk."""

from mpmath import iv
from OCP.BRep import BRep_Tool
from wall_certificate import exact_spline_patches, halve


def projected_gap(face, center, h, directions):
    from corner_bound import interval
    from corner_surface import dot

    geom = BRep_Tool.Surface_s(face.wrapped)
    if geom.DynamicType().Name() != "Geom_BSplineSurface":
        return None

    def cross(a, b):
        return [a[i - 2] * b[i - 1] - a[i - 1] * b[i - 2] for i in range(3)]

    det = dot(directions[0], cross(*directions[1:]))
    if 0 in det:
        return None
    dual = [
        [x / det for x in cross(directions[i - 2], directions[i - 1])] for i in range(3)
    ]

    # Central projection of a positive rational net is inside the convex
    # hull of projected poles if all depths are positive. Clamp the three
    # cone coordinates to construct a witness on the ideal filled triangle.
    def bound(p):
        v = [interval(x / p[3]) - y for x, y in zip(p, center)]
        depth = dot(h, v)
        if depth.a <= 0:
            return None
        weights = [dot(a, v) for a in dual]
        if all(x.a >= 0 for x in weights):
            return iv.mpf(0)
        weights = [x if x.a > 0 else iv.mpf(0) for x in weights]
        q = [dot(weights, row) for row in zip(*directions)]
        z = dot(h, q)
        if z.a <= 0:
            return None
        return iv.sqrt(sum((x / depth - y / z) ** 2 for x, y in zip(v, q))).b

    gap = iv.mpf(0)
    count = 0
    for net, _ in exact_spline_patches(geom):
        stack = [(net, 0)]
        while stack:
            rows, depth = stack.pop()
            count += 1
            if count > 512:
                return None
            errors = [bound(p) for row in rows for p in row]
            valid = all(x is not None for x in errors)
            if valid and (max(errors) < 0.0002 or depth == 6):
                gap = max(gap, max(errors))
            elif depth == 6:
                return None
            else:
                for half in zip(*(halve(row) for row in rows)):
                    stack.append((list(zip(*half)), depth + 1))
    return gap if count else None
