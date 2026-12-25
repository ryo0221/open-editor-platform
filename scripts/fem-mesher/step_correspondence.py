"""Whole-patch bidirectional displacement bound for the four-sided SIMP loft.
Only full rectangular parameter domains of the compare-cad.py construction.
"""

from fractions import Fraction as Q
from bisect import bisect_right
from pathlib import Path
import math, json, sys
import cadquery as cq
from OCP.BRep import BRep_Tool
from OCP.BRepTools import BRepTools


def data(path):
    shape = cq.importers.importStep(str(path)).val()
    if not shape.isValid() or len(shape.Solids()) != 1 or len(shape.Faces()) != 6:
        raise ValueError("loft topology")
    patches = {}
    ends = []
    for face in shape.Faces():
        if len(face.Wires()) != 1 or len(face.Edges()) != 4:
            raise ValueError("trim")
        if face.geomType() == "PLANE":
            if not all(e.geomType() == "LINE" for e in face.Edges()):
                raise ValueError("end")
            ends.append(sorted(v.toTuple() for v in face.Vertices()))
            continue
        s = BRep_Tool.Surface_s(face.wrapped)
        if (
            face.geomType() != "BSPLINE"
            or s.Bounds() != (0.0, 60.0, 0.0, 20.0)
            or BRepTools.UVBounds_s(face.wrapped) != s.Bounds()
            or s.IsURational()
            or s.IsVRational()
            or s.IsUPeriodic()
            or s.IsVPeriodic()
            or (s.UDegree(), s.VDegree()) != (3, 3)
        ):
            raise ValueError("basis")

        edges = {BRepTools.UVBounds_s(face.wrapped, e.wrapped) for e in face.Edges()}
        # STEP round trips can trim a nominal side slightly inside the
        # support rectangle. Bound a common interior rectangle explicitly.
        sides = [(0, 0, 0, 20), (60, 60, 0, 20), (0, 60, 0, 0), (0, 60, 20, 20)]
        eps = Q(1, 10**7)
        if len(edges) != 4 or any(
            not any(
                all(abs(Q(z) - t) <= eps for z, t in zip(edge, side)) for edge in edges
            )
            for side in sides
        ):
            raise ValueError(f"nonrectangular patch {edges}")

        def knots(k, m, n):
            return [Q(k(i)) for i in range(1, n + 1) for _ in range(m(i))]

        u = knots(s.UKnot, s.UMultiplicity, s.NbUKnots())
        v = knots(s.VKnot, s.VMultiplicity, s.NbVKnots())
        net = [
            [tuple(map(Q, s.Pole(i, j).Coord())) for j in range(1, s.NbVPoles() + 1)]
            for i in range(1, s.NbUPoles() + 1)
        ]
        patches[net[0][0]] = (net, u, v)
    if len(patches) != 4 or len(ends) != 2:
        raise ValueError("ambiguous")
    return patches, sorted(ends)


def refine(rows, knots):
    knots = knots[:]
    spans = sorted(set(knots))
    for a, b in zip(spans, spans[1:]):
        x = (a + b) / 2
        k = bisect_right(knots, x) - 1
        mid = []
        for i in range(k - 2, k + 1):
            t = (x - knots[i]) / (knots[i + 3] - knots[i])
            mid.append(
                [
                    tuple((1 - t) * z + t * w for z, w in zip(p, q))
                    for p, q in zip(rows[i - 1], rows[i])
                ]
            )
        rows = rows[: k - 2] + mid + rows[k:]
        knots.insert(k + 1, x)
    return rows


def speed(net, knots):
    # First derivative control polygon. Use an L1 upper bound on speed.
    return max(
        3 * sum(abs(x - y) for x, y in zip(p, q)) / (knots[i + 4] - knots[i + 1])
        for i, (left, right) in enumerate(zip(net, net[1:]))
        for p, q in zip(left, right)
    )


def evaluate(q, knots, t):
    """One interior cubic B-spline point via exact de Boor recursion."""
    k = bisect_right(knots, t) - 1
    p = list(q[k - 3 : k + 1])
    for stage in range(1, 4):
        for j in range(3, stage - 1, -1):
            i = k - 3 + j
            a = Q(t - knots[i]) / (knots[i + 4 - stage] - knots[i])
            p[j] = tuple((1 - a) * x + a * y for x, y in zip(p[j - 1], p[j]))
    return p[3]


def compare(base, changed, limit):
    nets, ends = data(base)
    updates, tips = data(changed)
    if ends != tips or nets.keys() != updates.keys():
        raise ValueError("end mismatch")
    worst = extra = witness = Q(0)
    for key, (a, u, v) in nets.items():
        b, r, s = updates[key]
        if (u, v) != (r, s) or a[0] != b[0] or a[-1] != b[-1]:
            raise ValueError("basis or fixed edge")
        for net in (a, b):
            extra = max(
                extra, (speed(net, u) + speed(list(zip(*net)), v)) * Q(2, 10**7)
            )
        diff = [
            [tuple(x - y for x, y in zip(p, q)) for p, q in zip(i, j)]
            for i, j in zip(a, b)
        ]
        # Exhibit actual movement at material-coordinate pairs, distinct
        # from the minimum distance to a surface in physical space.
        for i in (15, 30, 45):
            section = [evaluate(line, u, i) for line in zip(*diff)]
            for j in (Q(1, 100), 5, 10, 15, Q(1999, 100)):
                d = evaluate(section, v, j)
                witness = max(witness, sum(x * x for x in d))
        # Exact knot insertion preserves the difference field, tightening
        # its convex hull. Corresponding points exist in both directions.
        refined = refine(list(zip(*refine(diff, u))), v)
        worst = max(worst, max(sum(z * z for z in p) for line in refined for p in line))
    mm = math.nextafter(math.sqrt(float(worst)), math.inf) if worst else 0
    while Q(mm) ** 2 < worst:
        mm = math.nextafter(mm, math.inf)
    if base == changed:
        extra = Q(0)
    total = Q(mm) + extra
    bound = float(total)
    if Q(bound) < total:
        bound = math.nextafter(bound, math.inf)
    lower = math.sqrt(float(witness))
    while Q(lower) ** 2 > witness:
        lower = math.nextafter(lower, 0.0)
    return dict(
        case=changed.name,
        correspondenceLowerMm=lower,
        upperMm=bound,
        trimAllowanceMm=float(extra),
        limitMm=limit,
        within=total <= Q(str(limit)),
        scope="compare-cad.py full rectangular spline patches only, excludes FE mesh",
    )


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    for p in sorted(folder.glob("*.step")):
        print(
            json.dumps(
                compare(folder / "0-shrink.step", p, float(p.stem.split("-")[0]))
            ),
            flush=True,
        )
