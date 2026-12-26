"""Bidirectional bound on reconstructed extrusions with relocated sections.

Map one coordinate by the increasing piecewise linear interpolant of the
section levels. Parallel generators stay straight. Cross sections translate.
A fixed transverse circle must lie entirely in an identity interval. The
result is a homeomorphism of each supported carrier, so matching all trim
loops covers the interiors too. The maximum displacement in either direction
is attained at a knot. This is not a lower bound or a raw CAD transfer bound.
"""

from fractions import Fraction as Q
from OCP.BRepAdaptor import BRepAdaptor_Surface
from rational_bounds import outward


def require(ok):
    if not ok:
        raise ValueError("unsupported section map")


def knots(shape, axis):
    levels = {Q(v.toTuple()[axis]) for v in shape.Vertices()}
    for e in shape.Edges():
        if e.geomType() == "CIRCLE":
            circle = e._geomAdaptor().Circle()
            if circle.Axis().Direction().Coord()[axis] == 0:
                center = Q(circle.Location().Coord()[axis])
                radius = Q(circle.Radius())
                levels.update((center - radius, center + radius))
    return sorted(levels)


def index(shape, axis, mapping):
    def move(point):
        coords = list(map(Q, point))
        coords[axis] = mapping[coords[axis]]
        return tuple(coords)

    def edge(e):
        points = [v.toTuple() for v in e.Vertices()]
        ends = tuple(sorted(map(move, points)))
        if e.geomType() == "LINE":
            require(len(points) == 2)
            a, b = points
            require(
                a[axis] == b[axis] or all(a[i] == b[i] for i in range(3) if i != axis)
            )
            return ("line", ends, int(e.wrapped.Orientation()))
        require(e.geomType() == "CIRCLE")
        curve = e._geomAdaptor()
        circle = curve.Circle()
        center = list(map(Q, circle.Location().Coord()))
        r = Q(circle.Radius())
        direction = circle.Axis().Direction().Coord()
        if direction[axis] == 0:
            c = center[axis]
            require(all(x == y for x, y in mapping.items() if c - r <= x <= c + r))
        else:
            require(abs(direction[axis]) == 1 and sum(v != 0 for v in direction) == 1)
            center[axis] = mapping[center[axis]]
        return (
            "circle",
            ends,
            int(e.wrapped.Orientation()),
            tuple(center),
            r,
            direction,
            circle.Position().XDirection().Coord(),
            curve.FirstParameter(),
            curve.LastParameter(),
        )

    result = {}
    for i, face in enumerate(shape.Faces(), 1):
        surface = BRepAdaptor_Surface(face.wrapped)
        if face.geomType() == "PLANE":
            plane = surface.Plane()
            normal = plane.Axis().Direction().Coord()
            require(normal[axis] == 0 or sum(v != 0 for v in normal) == 1)
            key = ("plane", normal)
        else:
            require(face.geomType() == "CYLINDER")
            cylinder = surface.Cylinder()
            direction = cylinder.Axis().Direction().Coord()
            require(sum(v != 0 for v in direction) == 1)
            if not direction[axis]:
                # The complete carrier must stay fixed in the transverse slab.
                c = Q(cylinder.Location().Coord()[axis])
                r = Q(cylinder.Radius())
                require(c - r in mapping and c + r in mapping)
                require(all(x == y for x, y in mapping.items() if c - r <= x <= c + r))
            center = cylinder.Location().Coord()
            key = (
                "cylinder",
                direction,
                cylinder.Radius(),
                tuple(x for x, d in zip(center, direction) if not d),
            )
        wires = []
        for wire in face.Wires():
            edges = tuple(sorted(edge(e) for e in wire.Edges()))
            require(edges)
            wires.append((wire.isSame(face.outerWire()), edges))
        signature = (key, int(face.wrapped.Orientation()), tuple(sorted(wires)))
        require(signature not in result)
        result[signature] = i
    return result


def section_bound(before, after):
    for axis in range(3):
        try:
            x, y = knots(before, axis), knots(after, axis)
            require(len(x) == len(y) and 2 <= len(x) <= 128 and x != y)
            change = dict(zip(x, y))
            a = index(before, axis, change)
            b = index(after, axis, dict(zip(y, y)))
            require(a and a.keys() == b.keys())
            upper = max(abs(i - j) for i, j in change.items())
            return dict(
                axis=axis,
                knots=[[str(i), str(j)] for i, j in change.items()],
                pairs=[[i, b[k]] for k, i in a.items()],
                upperExactMm=str(upper),
                upperMm=outward(upper, True),
            )
        except (ValueError, RuntimeError, KeyError, ArithmeticError, TypeError):
            continue
    return None


def enclosure(face):
    """Control points of straight trims and circumscribed squares of arcs.
    Only straight generators between circular end trims on cylinders."""
    points = [tuple(map(Q, v.toTuple())) for v in face.Vertices()]
    arcs = []
    for edge in face.Edges():
        if edge.geomType() == "LINE":
            continue
        require(edge.geomType() == "CIRCLE")
        circle = edge._geomAdaptor().Circle()
        normal = circle.Axis().Direction().Coord()
        require(sum(v != 0 for v in normal) == 1)
        center = tuple(map(Q, circle.Location().Coord()))
        radius = Q(circle.Radius())
        arcs.append((normal, center, radius))
        from itertools import product

        points.extend(
            product(
                *[
                    (c,) if n else (c - radius, c + radius)
                    for c, n in zip(center, normal)
                ]
            )
        )
    if face.geomType() == "CYLINDER":
        require(len(arcs) == 2)
        cyl = BRepAdaptor_Surface(face.wrapped).Cylinder()
        for normal, c, r in arcs:
            require(
                r == cyl.Radius()
                and tuple(map(abs, normal))
                == tuple(map(abs, cyl.Axis().Direction().Coord()))
            )
            require(
                all(n or a == b for n, a, b in zip(normal, c, cyl.Location().Coord()))
            )
    elif face.geomType() != "PLANE":
        raise ValueError("unknown carrier")
    return points


def separated(point, points, distance):
    # Axis and diagonal separating planes. No numerical nearest-point search.
    from itertools import product

    for n in product((-1, 0, 1), repeat=3):
        norm = sum(x * x for x in n)
        if norm:
            gap = min(sum(x * (a - b) for x, a, b in zip(n, point, q)) for q in points)
            if gap > 0 and gap**2 >= norm * distance**2:
                return True
    return False


def tight_direction(src, dst, bound, name):
    k = bound["axis"]
    a, b = [i for i in range(3) if i != k]
    distance = Q(bound["upperExactMm"])
    targets = [enclosure(f) for f in dst]
    cells = []
    witness = None
    for i, f in enumerate(src, 1):
        box = [(min(col), max(col)) for col in zip(*enclosure(f))]
        cells.append(
            dict(
                face=i,
                boxExactMm=[[str(x), str(y)] for x, y in box],
                upperMm=bound["upperMm"],
            )
        )
        if witness or f.geomType() != "PLANE" or box[k][0] != box[k][1]:
            continue
        # Intersect a section plane with a scan line missing all arc boxes and
        # vertices. The first pair of crossings brackets an interior point.
        t = sum(box[b]) / 2
        crossings = []
        for edge in f.Edges():
            if edge.geomType() == "CIRCLE":
                c = edge._geomAdaptor().Circle()
                if abs(Q(c.Location().Coord()[b]) - t) <= Q(c.Radius()):
                    break
                continue
            u, v = [tuple(map(Q, q.toTuple())) for q in edge.Vertices()]
            if t in (u[b], v[b]):
                break
            if min(u[b], v[b]) < t < max(u[b], v[b]):
                crossings.append(u[a] + (v[a] - u[a]) * (t - u[b]) / (v[b] - u[b]))
        else:
            if len(crossings) != 2 or crossings[0] == crossings[1]:
                continue
            p = [None] * 3
            p[a], p[b], p[k] = sum(crossings) / 2, t, box[k][0]
            if all(separated(p, points, distance) for points in targets):
                witness = dict(face=i, pointExactMm=list(map(str, p)))
    require(witness)
    source, target = ("before", "after") if name == "forward" else ("after", "before")
    return dict(
        direction=name,
        source=source,
        target=target,
        lowerWitness=witness,
        intervalExactMm=[str(distance)] * 2,
        lowerMm=outward(distance, False),
        upperMm=outward(distance, True),
        coveredCells=len(src),
        splits=0,
        resolved=cells,
        unresolved=[],
        reason=None,
    )
