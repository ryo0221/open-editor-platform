"""Symmetric upper bound for parallel planar trims and axial cylinder strips.

Reconstruct lines between vertices and circular trims from their analytic
carriers. Match cyclic edge uses, never independently nearest vertices.
For parallel planes project both loops onto the target plane. Outside their
straight homotopy winding is unchanged. Inside it a target boundary point
is at most the certified tangential displacement away. The normal gap is
constant, hence the same 3D bound works on the filled face in both directions.
Cylinder strips use linear interpolation between their two circular ends.
This enclosure alone never certifies ownership, tolerance or strength.
"""

from fractions import Fraction as Q
from itertools import permutations
import cadquery as cq
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepTools import BRepTools_WireExplorer
from rational_bounds import outward
from section_bound import require, enclosure
from surface_deviation import sqrt_bounds


def displacement(a, b):
    return sqrt_bounds(sum((Q(x) - Q(y)) ** 2 for x, y in zip(a, b, strict=True)))[1]


def loop(face, wire):
    walk = BRepTools_WireExplorer(wire.wrapped, face.wrapped)
    uses = []
    while walk.More():
        e = cq.Edge(walk.Current())
        point = cq.Vertex(walk.CurrentVertex()).toTuple()
        if e.geomType() == "LINE":
            uses.append((("line",), point, 0, point))
        else:
            require(e.geomType() == "CIRCLE")
            curve = e._geomAdaptor()
            c = curve.Circle()
            key = (
                "arc",
                c.Axis().Direction().Coord(),
                c.Position().XDirection().Coord(),
                curve.FirstParameter(),
                curve.LastParameter(),
                int(e.wrapped.Orientation()),
            )
            uses.append((key, c.Location().Coord(), Q(c.Radius()), point))
        walk.Next()
    require(wire.IsClosed() and 0 < len(uses) == len(wire.Edges()) <= 32)
    return uses


def loop_bound(a, b):
    if len(a) != len(b):
        return None
    candidates = []
    for i in range(len(b)):
        shifted = b[i:] + b[:i]
        if all(u[0] == v[0] for u, v in zip(a, shifted)):
            # Lines also need the following endpoint, which can start an arc.
            candidates.append(
                max(
                    max(displacement(x, y) + abs(r - s), displacement(p, q))
                    for (_, x, r, p), (_, y, s, q) in zip(a, shifted)
                )
            )
    return min(candidates, default=None)


def describe(f):
    s = BRepAdaptor_Surface(f.wrapped)
    if f.geomType() == "PLANE":
        key = ("plane", s.Plane().Axis().Direction().Coord())
        wires = [f.outerWire(), *f.innerWires()]
        require(len(wires) <= 4)
        return key, [loop(f, w) for w in wires]
    require(f.geomType() == "CYLINDER" and len(f.Wires()) == 1)
    c = s.Cylinder()
    axis = c.Axis().Direction().Coord()
    require(sum(v != 0 for v in axis) == 1)
    k = next(i for i, d in enumerate(axis) if d)
    ends = []
    for e in f.Edges():
        if e.geomType() == "LINE":
            require(abs(e._geomAdaptor().Line().Direction().Coord()[k]) == 1)
            continue
        require(e.geomType() == "CIRCLE")
        circle = e._geomAdaptor().Circle()
        require(
            abs(circle.Axis().Direction().Coord()[k]) == 1
            and circle.Radius() == c.Radius()
        )
        center = circle.Location().Coord()
        require(
            all(i == k or v == c.Location().Coord()[i] for i, v in enumerate(center))
        )
        ends.append(center)
    require(len(ends) == 2 and len(f.Edges()) in (3, 4))
    return ("strip", axis, c.Position().XDirection().Coord(), f.uvBounds()[:2]), (
        sorted(ends),
        Q(c.Radius()),
    )


def face_bound(left, right):
    key, a = left
    other, b = right
    if key != other or len(a) != len(b):
        return None
    if key[0] == "strip":
        return max(displacement(x, y) for x, y in zip(a[0], b[0])) + abs(a[1] - b[1])
    options = []
    for holes in permutations(b[1:]):
        limits = [loop_bound(x, y) for x, y in zip(a, [b[0], *holes])]
        if None not in limits:
            options.append(max(limits))
    return min(options, default=None)


def lower(src, dst):
    # Midpoints of reconstructed straight edges are feasible witnesses.
    # Containing boxes give lower bounds even for a nonconvex target.
    boxes = [[(min(v), max(v)) for v in zip(*enclosure(f))] for f in dst]
    best = None
    for i, f in enumerate(src, 1):
        for edge in f.Edges():
            if edge.geomType() != "LINE":
                continue
            x, y = [v.toTuple() for v in edge.Vertices()]
            p = [(Q(a) + Q(b)) / 2 for a, b in zip(x, y)]
            d2 = min(
                sum(max(lo - v, 0, v - hi) ** 2 for v, (lo, hi) in zip(p, box))
                for box in boxes
            )
            if best is None or d2 > best[0]:
                best = d2, i, p
    require(best)
    return dict(
        face=best[1],
        pointExactMm=list(map(str, best[2])),
        lowerExactMm=str(sqrt_bounds(best[0])[0]),
    )


def cover(left, right):
    try:
        require(0 < len(left) == len(right) <= 32)
        src, dst = ([describe(f) for f in faces] for faces in (left, right))
        pairs = []
        for i, a in enumerate(src, 1):
            choices = [
                (u, j)
                for j, b in enumerate(dst, 1)
                if (u := face_bound(a, b)) is not None
            ]
            require(choices)
            limit, j = min(choices)
            pairs.append((i, j, limit))
        require(len({j for _, j, _ in pairs}) == len(src))
        upper = max(u for _, _, u in pairs)
        return dict(
            forward=lower(left, right),
            reverse=lower(right, left),
            upperMm=outward(upper, True),
            upperExactMm=str(upper),
            pairs=[[i, j, str(u)] for i, j, u in pairs],
        )
    except (ValueError, KeyError, RuntimeError, TypeError, ArithmeticError, IndexError):
        return None
