"""Lower bound for the distance between all opposing regular surface points.

Treat the exported positive-weight rational Bezier nets as the geometry.
Use exact rational boxes, including the normal cones, throughout subdivision.
No trimming or material-side exclusion is needed for a sufficient bound.
"""

from fractions import Fraction as Q
from itertools import combinations_with_replacement
from functools import cached_property


def mul(a, b):
    p = [x * y for x in a for y in b]
    return min(p), max(p)


def sub(a, b):
    return a[0] - b[1], a[1] - b[0]


def bounds(rows):
    return [(min(c), max(c)) for c in zip(*rows)]


def diff(rows):
    return bounds(
        [
            tuple(y - x for x, y in zip(a, b))
            for row in rows
            for a, b in zip(row, row[1:])
        ]
    )


def square(a):
    return a * a


def norm_lower(box):
    return sum(square(max(0, a, -b)) for a, b in box)


def halve(row):
    left, right = [], []
    while row:
        left.append(row[0])
        right.append(row[-1])
        row = [tuple((x + y) / 2 for x, y in zip(a, b)) for a, b in zip(row, row[1:])]
    return left, right[::-1]


class Patch:
    def __init__(self, net, face, reverse=False, depth=0):
        self.net, self.face, self.reverse, self.depth = net, face, reverse, depth
        self.box = bounds([tuple(x / p[3] for x in p[:3]) for row in net for p in row])
        self.size = max(b - a for a, b in self.box)

    @cached_property
    def normal(self):
        # d(X/W) has numerator W*dX-X*dW. Positive scales do not affect angles.
        mid = [(a + b) / 2 for a, b in self.box]
        local = [
            [
                tuple(x - w * m for x, m in zip((x, y, z), mid)) + (w,)
                for x, y, z, w in row
            ]
            for row in self.net
        ]
        h = bounds([p for row in local for p in row])

        def tangent(d):
            return [sub(mul(h[3], d[i]), mul(h[i], d[3])) for i in range(3)]

        u, v = tangent(diff(list(zip(*local)))), tangent(diff(local))
        if self.reverse:
            u, v = v, u
        return [
            sub(mul(u[i], v[j]), mul(u[j], v[i])) for i, j in [(1, 2), (2, 0), (0, 1)]
        ]

    @cached_property
    def children(self):
        # Bisect the direction with the larger control polygon span.
        def span(rows):
            return max(
                sum(
                    b - a
                    for a, b in bounds([tuple(x / p[3] for x in p[:3]) for p in row])
                )
                for row in rows
            )

        transpose = list(zip(*self.net))
        flip = span(transpose) > span(self.net)
        rows = transpose if flip else self.net
        return [
            Patch(
                list(zip(*side)) if flip else list(side),
                self.face,
                self.reverse,
                self.depth + 1,
            )
            for side in zip(*(halve(row) for row in rows))
        ]


def certify(patches, minimum, budget=100000):
    threshold = Q(minimum)
    if not patches or threshold <= 0:
        raise ValueError("positive threshold and surface required")
    count = 0

    def check(a, b):
        nonlocal count
        count += 1
        if count > budget:
            raise ValueError("pair budget")
        delta = [sub(x, y) for x, y in zip(a.box, b.box)]
        if norm_lower(delta) >= square(threshold):
            return
        # Opposing means outward normals at least 120 degrees apart.
        lo = sum(mul(x, y)[0] for x, y in zip(a.normal, b.normal))
        if 4 * square(min(0, lo)) < norm_lower(a.normal) * norm_lower(b.normal):
            return

        # Split the less resolved normal cone first. A long cylinder has
        # constant normals along its axis.
        def priority(p):
            if isinstance(p, RoundPatch):
                a1, b1, c1, d1 = p.uv
                return max(b1 - a1, (d1 - c1) if p.ball else 0) * p.geom.Radius()
            return p.size

        if priority(a) < priority(b):
            a, b = b, a
        if a.depth >= 24:
            raise ValueError(f"unresolved faces {a.face}, {b.face}")
        if a is b:
            for x, y in combinations_with_replacement(a.children, 2):
                check(x, y)
        else:
            for child in a.children:
                check(child, b)

    try:
        for a, b in combinations_with_replacement(patches, 2):
            check(a, b)
    except ValueError as exc:
        return dict(status="unresolved", reason=str(exc), pairs=count)
    return dict(
        status="certified",
        lowerMm=float(threshold),
        pairs=count,
        patches=len(patches),
        scope="opposing normals >=120 degrees, analytic round and exported rational Bezier surfaces",
    )


class RoundPatch:
    """Regular radial normals, including limits at the poles of a sphere."""

    def __init__(self, geom, face, reverse, uv, depth=0):
        from mpmath import iv

        self.geom, self.face, self.reverse, self.uv, self.depth = (
            geom,
            face,
            reverse,
            uv,
            depth,
        )
        u = iv.mpf(list(uv[:2]))
        v = iv.mpf(list(uv[2:]))
        ax = geom.Position()
        self.ball = geom.DynamicType().Name() == "Geom_SphericalSurface"
        x, y, z = (
            ax.XDirection().Coord(),
            ax.YDirection().Coord(),
            ax.Direction().Coord(),
        )
        radial = [iv.cos(u) * a + iv.sin(u) * b for a, b in zip(x, y)]
        if self.ball:
            radial = [iv.cos(v) * a + iv.sin(v) * b for a, b in zip(radial, z)]
        sign = 1 if ax.Direct() != reverse else -1

        def interval(t):
            # Keep both endpoints as exact dyadic fractions.
            return tuple((-1) ** s * mant * Q(2) ** e for s, mant, e, _ in t._mpi_)

        self.normal = [interval(sign * a) for a in radial]
        self.box = [
            interval(a * geom.Radius() + o + (0 if self.ball else v * b))
            for a, o, b in zip(radial, ax.Location().Coord(), z)
        ]
        self.size = max(b - a for a, b in self.box)

    @cached_property
    def children(self):
        a, b, c, d = self.uv
        if not self.ball or b - a >= d - c:
            mid = (a + b) / 2
            regions = [(a, mid, c, d), (mid, b, c, d)]
        else:
            mid = (c + d) / 2
            regions = [(a, b, c, mid), (a, b, mid, d)]
        return [
            RoundPatch(self.geom, self.face, self.reverse, uv, self.depth + 1)
            for uv in regions
        ]


def load_step(path):
    import cadquery as cq
    from OCP.GeomConvert import GeomConvert, GeomConvert_BSplineSurfaceToBezierSurface
    from OCP.Geom import Geom_RectangularTrimmedSurface
    from OCP.BRep import BRep_Tool
    from OCP.BRepTools import BRepTools
    from OCP.TopAbs import TopAbs_FORWARD, TopAbs_REVERSED

    solids = cq.importers.importStep(str(path)).solids().vals()
    if len(solids) != 1 or not solids[0].isValid():
        raise ValueError("one valid solid required")
    patches = []
    for face_id, face in enumerate(solids[0].Faces(), 1):
        f = face.wrapped
        if f.Orientation() not in (TopAbs_FORWARD, TopAbs_REVERSED):
            raise ValueError("orientation")
        geom = BRep_Tool.Surface_s(f)
        if geom.DynamicType().Name() not in {
            "Geom_Plane",
            "Geom_CylindricalSurface",
            "Geom_ConicalSurface",
            "Geom_SphericalSurface",
            "Geom_ToroidalSurface",
            "Geom_BezierSurface",
            "Geom_BSplineSurface",
        }:
            raise ValueError("unsupported conversion")
        if geom.DynamicType().Name() in {
            "Geom_SphericalSurface",
            "Geom_CylindricalSurface",
        }:
            patches.append(
                RoundPatch(
                    geom,
                    face_id,
                    f.Orientation() == TopAbs_REVERSED,
                    BRepTools.UVBounds_s(f),
                )
            )
            continue
        surface = Geom_RectangularTrimmedSurface(geom, *BRepTools.UVBounds_s(f))
        spline = GeomConvert.SurfaceToBSplineSurface_s(surface)
        pieces = GeomConvert_BSplineSurfaceToBezierSurface(spline)
        if len(patches) + pieces.NbUPatches() * pieces.NbVPatches() > 4096:
            raise ValueError("patch budget")
        for i in range(1, pieces.NbUPatches() + 1):
            for j in range(1, pieces.NbVPatches() + 1):
                s = pieces.Patch(i, j)

                def pole(u, v):
                    w = Q(s.Weight(u, v))
                    if w <= 0:
                        raise ValueError("weight")
                    return tuple(Q(x) * w for x in s.Pole(u, v).Coord()) + (w,)

                net = [
                    [pole(u, v) for v in range(1, s.NbVPoles() + 1)]
                    for u in range(1, s.NbUPoles() + 1)
                ]
                patches.append(Patch(net, face_id, f.Orientation() == TopAbs_REVERSED))
    return patches


if __name__ == "__main__":
    import json, sys

    try:
        result = certify(load_step(sys.argv[1]), float(sys.argv[2]))
    except Exception as exc:
        result = dict(status="unresolved", reason=str(exc))
    print(json.dumps(result, allow_nan=False))
    if result["status"] != "certified":
        raise SystemExit(1)
