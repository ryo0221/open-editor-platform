"""Exact nonperiodic STEP spline patches with closed, rational UV trims.

The domain is defined by the imported p-curves (even-odd interior plus the
boundary). No projection, healing, guessed joins or sampling of the 3D edge.
"""

from fractions import Fraction as Q
from itertools import product

from wall_certificate import (
    Patch,
    exact_spline_patches,
    halve,
    rational_trim,
    trim_hulls,
    trim_segments,
    trim_interval,
)


def uv_arcs(face):
    from OCP.BRep import BRep_Tool as T
    from OCP.TopAbs import TopAbs_EDGE
    from OCP.TopExp import TopExp_Explorer
    from OCP.TopoDS import TopoDS

    for wire in face.Wires():
        if not wire.IsClosed():
            raise ValueError("open wire")
        uses = TopExp_Explorer(wire.wrapped, TopAbs_EDGE)
        while uses.More():
            e = TopoDS.Edge_s(uses.Current())
            uses.Next()
            if T.IsClosed_s(e, face.wrapped):
                raise ValueError("seam")
            p = T.CurveOnSurface_s(e, face.wrapped, 0.0, 0.0)
            if p is None:
                raise ValueError("missing p-curve")
            a, b = map(Q, T.Range_s(e, face.wrapped))
            if a >= b:
                raise ValueError("invalid trim range")
            kind = p.DynamicType().Name()
            if kind == "Geom2d_Line":
                line = p.Lin2d()
                x, y = map(Q, line.Location().Coord())
                u, v = map(Q, line.Direction().Coord())
                yield [(x + t * u, y + t * v, Q(1)) for t in (a, b)]
            elif (
                kind in ("Geom2d_BSplineCurve", "Geom2d_BezierCurve")
                and not p.IsPeriodic()
            ):
                yield from rational_trim(p, a, b)
            else:
                raise ValueError("unsupported p-curve " + kind)


def point(row, t):
    if t == 0:
        return row[0]
    if t == 1:
        return row[-1]
    if t == Q(1, 2):
        return halve(row)[0][-1]
    return trim_interval(row, Q(0), t)[-1]


def evaluate(p, u, v):
    a, b, c, d = p.uv
    x, y = (u - a) / (b - a), (v - c) / (d - c)
    h = point([point(row, y) for row in p.net], x)
    return tuple(k / h[3] for k in h[:3])


def restrict(p, uv):
    a, b, c, d = p.uv
    i, j, k, l = uv
    if not (a <= i < j <= b and c <= k < l <= d):
        return None
    rows = [trim_interval(row, (k - c) / (d - c), (l - c) / (d - c)) for row in p.net]
    return list(
        zip(
            *(
                trim_interval(list(col), (i - a) / (b - a), (j - a) / (b - a))
                for col in zip(*rows)
            )
        )
    )


class Spline:
    def __init__(self, index, nets, arcs):
        self.face = index
        self.arcs = tuple(tuple(row) for row in arcs)
        if not self.arcs or len(self.arcs) > 512:
            raise ValueError("trim arc budget")
        hulls = [h for row in self.arcs for h in trim_segments(row, depth=1)]
        trim = trim_hulls(hulls)
        if trim is None:
            raise ValueError("unverified trim closure")
        self.trim = trim
        self.boundary = {p for h in hulls for p in (h[0], h[-1])}
        # A closed four-sided axis-aligned UV box allows use of the
        # boundary as well as its strict interior for paired enclosures.
        self.rectangle = None
        if (
            len(self.arcs) == 4
            and all(len(row) == 2 for row in self.arcs)
            and len(self.boundary) == 4
        ):
            x, y = map(sorted, map(set, zip(*self.boundary)))
            if (
                len(x) == len(y) == 2
                and len({frozenset(h) for h in hulls}) == 4
                and all((a[0] == b[0]) != (a[1] == b[1]) for a, b in hulls)
            ):
                self.rectangle = (*x, *y)
        self.roots = []
        for net, uv in nets:
            if any(h[3] <= 0 for row in net for h in row):
                raise ValueError("nonpositive weight")
            if not trim(uv):
                self.roots.append(Patch(net, index, trim=trim, uv=uv))
        if not self.roots:
            raise ValueError("empty spline cover")
        self.signature = sorted(min(row, row[::-1]) for row in self.arcs)

    def samples(self, p):
        a, b, c, d = p.uv
        for u, v in sorted(
            self.boundary | set(product((a, (a + b) / 2, b), (c, (c + d) / 2, d)))
        ):
            if not (a <= u <= b and c <= v <= d):
                continue
            boundary = (u, v) in self.boundary
            if boundary or p.trim.inside((u, u, v, v)):
                yield evaluate(p, u, v), dict(
                    uvExact=list(map(str, (u, v))),
                    location="trim" if boundary else "interior",
                )

    def paired_upper(self, p, other):
        # Same trim and basis imply a feasible point with identical UV.
        # Equal rational weights turn the difference into a convex combination.
        a, b, c, d = p.uv
        if self.signature != other.signature:
            if other.rectangle:
                l, r, f, g = other.rectangle
                if not (l <= a < b <= r and f <= c < d <= g):
                    return None
            elif not other.trim.inside(p.uv):
                return None
        for root in other.roots:
            if len(root.net) != len(p.net) or len(root.net[0]) != len(p.net[0]):
                continue
            net = restrict(root, p.uv)
            if net is None:
                continue
            pairs = [(x, y) for row, col in zip(p.net, net) for x, y in zip(row, col)]
            if any(x[3] != y[3] for x, y in pairs):
                continue
            return max(
                sum(((x[i] - y[i]) / x[3]) ** 2 for i in range(3)) for x, y in pairs
            )
        return None

    def audit(self):
        return dict(
            face=self.face,
            rootPatches=len(self.roots),
            arcs=len(self.arcs),
            boundary="exact closed UV control hulls",
            uvJoinError="0",
            weightMin=str(
                min(p[3] for root in self.roots for row in root.net for p in row)
            ),
            boundarySamples=len(self.boundary),
        )


def spline(face, index):
    from OCP.BRep import BRep_Tool as T

    s = T.Surface_s(face.wrapped)
    if (
        not face.isValid()
        or s.DynamicType().Name() != "Geom_BSplineSurface"
        or s.IsUPeriodic()
        or s.IsVPeriodic()
    ):
        raise ValueError("unsupported or periodic surface")
    a, b, c, d = map(Q, s.Bounds())
    arcs = list(uv_arcs(face))
    if any(
        w <= 0 or not (a * w <= x <= b * w and c * w <= y <= d * w)
        for row in arcs
        for x, y, w in row
    ):
        raise ValueError("trim outside parameter domain or invalid weight")
    return Spline(index, exact_spline_patches(s), arcs)
