"""Interval bounds on transverse clearance for a clipped positive-weight spline."""

from fractions import Fraction as Q
from heapq import heappop, heappush
from itertools import count
from wall_certificate import halve


def projected(edge, mid, axis, cross, half, budget=4096):
    from OCP.BRepAdaptor import BRepAdaptor_Curve
    from OCP.GeomConvert import GeomConvert_BSplineCurveToBezierCurve

    curve = BRepAdaptor_Curve(edge.wrapped)

    def coord(p, v):
        return sum(
            (Q(x) - Q(y)) * Q(z)
            for x, y, z in zip(p.Coord(), mid.toTuple(), v.toTuple())
        )

    if edge.geomType() in ("BSPLINE", "CIRCLE"):
        if edge.geomType() == "CIRCLE":
            from OCP.Geom import Geom_Circle, Geom_TrimmedCurve
            from OCP.GeomConvert import GeomConvert

            trimmed = Geom_TrimmedCurve(
                Geom_Circle(curve.Circle()),
                curve.FirstParameter(),
                curve.LastParameter(),
            )
            spline = GeomConvert.CurveToBSplineCurve_s(trimmed)
        else:
            spline = curve.BSpline()
            spline.Segment(curve.FirstParameter(), curve.LastParameter())
        arcs = GeomConvert_BSplineCurveToBezierCurve(spline)
        if arcs.NbArcs() > 512:
            return None
        pieces = [arcs.Arc(i) for i in range(1, arcs.NbArcs() + 1)]
    else:
        bez = curve.Bezier()
        bez.Segment(curve.FirstParameter(), curve.LastParameter())
        pieces = [bez]
    heap = []
    serial = count()
    best = None

    def add(row):
        nonlocal best
        pts = [(x / w, y / w) for x, y, w in row]
        xs, ys = zip(*pts)
        if min(xs) > half or max(xs) < -half:
            return
        for x, y in (pts[0], pts[-1]):
            if abs(x) <= half and (best is None or abs(y) < best[0]):
                best = abs(y), x
        lo = max(0, min(ys), -max(ys))
        if best is None or lo < best[0]:
            heappush(heap, (lo, next(serial), row))

    for b in pieces:
        row = []
        for i in range(1, b.NbPoles() + 1):
            w = Q(b.Weight(i))
            if w <= 0:
                return None
            p = b.Pole(i)
            row.append((coord(p, axis) * w, coord(p, cross) * w, w))
        add(row)
    while heap:
        lower, _, row = heappop(heap)
        if best is not None and best[0] - lower <= Q(1, 1000000):
            return float(best[1]), float(best[0]), float(max(0, best[0] - lower))
        budget -= 1
        if budget < 0:
            return None
        for child in halve(row):
            add(child)
    if best is not None:
        return float(best[1]), float(best[0]), 0.0
