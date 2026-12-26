"""Lower bound for the distance between all opposing regular surface points.

Treat the exported positive-weight rational Bezier nets as the geometry.
Use exact rational boxes, including the normal cones, throughout subdivision.
No trimming or material-side exclusion is needed for a sufficient bound.
"""

from fractions import Fraction as Q
from itertools import combinations_with_replacement
import wall_frame
from functools import cached_property, lru_cache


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


def bernstein_tangent(rows, *, coefficients=False):
    """Bound W*dX-X*dW as one tensor-product Bernstein polynomial.

    The common positive degree multiplier cancels in normal cone tests.
    Multiplication before taking bounds preserves cancellation in weighted nets.
    """
    from math import comb

    m, n = len(rows) - 1, len(rows[0]) - 1
    coeff = {}
    for i, row in enumerate(rows):
        for j, (a, b) in enumerate(zip(row, row[1:])):
            d = [y - x for x, y in zip(a, b)]
            for k, other in enumerate(rows):
                u = Q(comb(m, i) * comb(m, k), comb(2 * m, i + k))
                for l, p in enumerate(other):
                    w = u * Q(comb(n - 1, j) * comb(n, l), comb(2 * n - 1, j + l))
                    entry = coeff.setdefault((i + k, j + l), [Q(0)] * 3)
                    for t in range(3):
                        entry[t] += w * (p[3] * d[t] - p[t] * d[3])
    return coeff if coefficients else bounds(coeff.values())


def bernstein_normal(net, *, directions=False, grid=False):
    """Exact Bernstein coefficients of the oriented tangent cross product."""
    from math import comb, lcm

    # All poles use one positive common denominator. Carry Bernstein
    # binomials in the integer coefficients until both products are done.
    scale = lcm(*(x.denominator for row in net for p in row for x in p))
    integers = [[tuple(int(x * scale) for x in p) for p in row] for row in net]

    def tangent(rows):
        m, n = len(rows) - 1, len(rows[0]) - 1
        terms = {}
        for i, row in enumerate(rows):
            for j, (a, b) in enumerate(zip(row, row[1:])):
                d = [y - x for x, y in zip(a, b)]
                for k, other in enumerate(rows):
                    for l, q in enumerate(other):
                        w = comb(m, i) * comb(n - 1, j) * comb(m, k) * comb(n, l)
                        entry = terms.setdefault((i + k, j + l), [0] * 3)
                        for t in range(3):
                            entry[t] += w * (q[3] * d[t] - q[t] * d[3])
        return terms

    m, n = len(net) - 1, len(net[0]) - 1
    u = tangent(list(zip(*integers)))
    v = tangent(integers)
    result = {}
    for (j, i), a in u.items():
        for (k, l), b in v.items():
            p = result.setdefault((i + k, j + l), [0] * 3)
            for axis, (s, t) in enumerate(((1, 2), (2, 0), (0, 1))):
                p[axis] += a[s] * b[t] - a[t] * b[s]
    if directions:
        # At a fixed Bernstein index the denominator is strictly positive
        # and identical for all components. Keep primitive integer rays.
        # Normalizing by arbitrary rational lengths here makes the later
        # vector sum grow with the product of many unrelated denominators.
        from math import gcd

        return {tuple(t // g for t in p) for p in result.values() if (g := gcd(*p))}
    for (i, j), p in result.items():
        den = scale**4 * comb(4 * m - 1, i) * comb(4 * n - 1, j)
        result[i, j] = [Q(x, den) for x in p]
    if grid:
        return normal_grid(result, m, n)
    # Only directions are used. At a regular parameter the nonzero
    # coefficients have positive total Bernstein weight. Divide by this
    # sum to keep the same ray even beside a collapsed edge. The closed
    # cone also encloses all one-sided limiting directions at a pole.
    rays = [v for v in result.values() if any(v)]
    return bounds(rays or result.values())


def normal_grid(coefficients, m, n):
    """Enclose a homogeneous normal polynomial on an integer grid.

    Scale *all* coefficients by one common positive rational number. Round
    each interval out, then do de Casteljau on both endpoints. The integers
    fit in 51 bits, including the sum used for bisection. No floating point
    normal or rounded projection is used to reject a pair.
    """
    import numpy as np

    maximum = max(abs(x) for v in coefficients.values() for x in v)
    if not maximum:
        raise ValueError("degenerate normal net")
    scale = (1 << 48) / Q(maximum)
    data = np.empty((4 * m, 4 * n, 3, 2), dtype=np.int64)
    for ij, value in coefficients.items():
        for k, v in enumerate(value):
            x = v * scale
            data[(*ij, k, 0)] = x // 1
            data[(*ij, k, 1)] = -((-x) // 1)
    return data


def split_grid(grid, along_u):
    """Split the same parameter as the control net, including the midpoint."""
    import numpy as np

    row = grid if along_u else grid.swapaxes(0, 1)
    left, right = np.empty_like(row), np.empty_like(row)
    for i in range(len(left)):
        left[i], right[-i - 1] = row[0], row[-1]
        row = row[:-1] + row[1:]
        row[..., 1] += 1
        row >>= 1
    return (left, right) if along_u else (left.swapaxes(0, 1), right.swapaxes(0, 1))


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


def polygon_exclusion(face):
    """For a planar face with closed straight loops, project along the dominant normal.
    Work on exact dyadic vertex coordinates. Any uncertain boundary box is retained.
    """
    axis = max(range(3), key=lambda i: abs(face.normalAt().toTuple()[i]))

    def point(v):
        return tuple(Q(c) for i, c in enumerate(v.toTuple()) if i != axis)

    lines = []
    for wire in face.Wires():
        degree = {}
        for edge in wire.Edges():
            if edge.geomType() != "LINE" or len(edge.Vertices()) != 2:
                return None
            p, q = map(point, edge.Vertices())
            if p == q:
                return None
            for vertex in [p, q]:
                degree[vertex] = degree.get(vertex, 0) + 1
            lines.append((p, q))
        if not degree or set(degree.values()) != {2}:
            return None
    if not lines or len(lines) > 1024:
        return None

    def outside(box, *, retained=False):
        (l, r), (b, t) = [v for i, v in enumerate(box) if i != axis]
        x, y = (l + r) / 2, (b + t) / 2
        inside = False
        for (u, v), (w, z) in lines:
            # A connected box that misses all edges is wholly inside or outside.
            if max(u, w) >= l and min(u, w) <= r and max(v, z) >= b and min(v, z) <= t:
                # A separating line can also exclude a diagonal edge.
                vals = [
                    (w - u) * (j - v) - (z - v) * (i - u)
                    for i in (l, r)
                    for j in (b, t)
                ]
                if min(vals) <= 0 <= max(vals):
                    return False
            if (v > y) != (z > y) and x < u + (w - u) * (y - v) / (z - v):
                inside = not inside
        return inside == retained

    outside.inside = lambda box: outside(box, retained=True)
    return outside


def trim_hulls(curves, *, verified_wire=False):
    """Certify exclusion on closed positive-weight rational trim loops.

    Away from every control hull each arc may be homotoped to its chord
    without touching the cell. Even-odd parity then applies to the entire cell.
    Unclosed endpoint graphs disable exclusion, never bridge a gap.
    """
    if not curves or len(curves) > 1024:
        return None
    edges = []
    degree = {}
    for pts in curves:
        if len(pts) < 2:
            return None
        for p in (pts[0], pts[-1]):
            degree[p] = degree.get(p, 0) + 1
        # Exact separating-axis test against the entire UV control hull.
        # A chord normal alone misses the sides of a bowed trim.
        ordered = sorted(set(pts))
        if len(ordered) < 2:
            return None

        def chain(seq):
            stack = []
            for x, y in seq:
                while len(stack) > 1:
                    (a, b), (c, d) = stack[-2:]
                    if (c - a) * (y - b) > (d - b) * (x - a):
                        break
                    stack.pop()
                stack.append((x, y))
            return stack

        hull = chain(ordered)[:-1] + chain(reversed(ordered))[:-1]
        axes = []
        for (u, v), (w, z) in zip(hull, hull[1:] + hull[:1]):
            nx, ny = z - v, u - w
            axes.append((nx, ny, nx * u + ny * v))
        edges.append(
            (pts[0], pts[-1], bounds(pts), axes, getattr(pts, "controls", None))
        )
    # At a verified shared vertex the continuation of an even number
    # of arcs does not affect parity outside the vertex.
    if any(n % 2 or (n != 2 and not verified_wire) for n in degree.values()):
        return None

    @lru_cache(maxsize=512)
    def outside(uv, *, inside=False):
        l, r, b, t = uv
        x, y = (l + r) / 2, (b + t) / 2
        parity = False
        # Refine only ambiguous rational arcs. Each child needs its own
        # parity contribution; the original chord may cross the query box.
        remaining = 128

        def refine(row, depth):
            nonlocal remaining, parity
            remaining -= 1
            if remaining < 0:
                return False
            points = [(a / h, c / h) for a, c, h in row]
            (i, j), (k, m) = bounds(points)
            if j >= l and i <= r and m >= b and k <= t:
                # A contained endpoint is already a boundary witness.
                if not depth or any(
                    l <= a <= r and b <= c <= t for a, c in (points[0], points[-1])
                ):
                    return False
                return all(refine(child, depth - 1) for child in halve(row))
            (u, v), (w, z) = points[0], points[-1]
            if (v > y) != (z > y) and x < u + (w - u) * (y - v) / (z - v):
                parity = not parity
            return True

        for (u, v), (w, z), ((i, j), (k, m)), axes, controls in edges:
            if j >= l and i <= r and m >= b and k <= t:
                if (l <= u <= r and b <= v <= t) or (l <= w <= r and b <= z <= t):
                    return False
                if all(
                    min(nx * l, nx * r) + min(ny * b, ny * t) <= limit
                    for nx, ny, limit in axes
                ):
                    if controls is None or not refine(controls, 12):
                        return False
                    continue
            if (v > y) != (z > y) and x < u + (w - u) * (y - v) / (z - v):
                parity = not parity
        return parity == inside

    def split_at(uv, along_u):
        # Split at a trim control hull limit in the central half of the
        # current span. This is a partition hint only, never a side test.
        l, r, b, t = uv
        low, high = (l, r) if along_u else (b, t)
        mid = (low + high) / 2
        candidates = [
            value
            for _, _, ((i, j), (k, m)), _, _ in edges
            if j >= l and i <= r and m >= b and k <= t
            for value in ((i, j) if along_u else (k, m))
            if abs(value - mid) * 4 <= high - low
        ]
        return min(candidates, key=lambda x: abs(x - mid), default=mid)

    outside.split_at = split_at
    outside.inside = lambda uv: outside(uv, inside=True)
    return outside


class RationalTrimHull(list):
    """Projected hull retaining homogeneous controls for local subdivision."""

    def __init__(self, controls):
        if any(h <= 0 for _, _, h in controls):
            raise ValueError("trim weight")
        super().__init__((x / w, y / w) for x, y, w in controls)
        self.controls = tuple(controls) if len(controls) > 2 else None


def trim_segments(controls, depth=4):
    """Tighten rational trim hulls without sampling or rounding their endpoints."""
    if not depth or len(controls) == 2:
        yield RationalTrimHull(controls)
    else:
        for half in halve(controls):
            yield from trim_segments(half, depth - 1)


def trim_interval(controls, a, b):
    """De Casteljau clipping in homogeneous coordinates."""
    if not 0 <= a < b <= 1:
        raise ValueError("trim interval")

    def split(row, t):
        left, right = [], []
        while row:
            left.append(row[0])
            right.append(row[-1])
            row = [
                tuple(x + t * (y - x) for x, y in zip(p, q))
                for p, q in zip(row, row[1:])
            ]
        return left, list(reversed(right))

    if b < 1:
        controls = split(controls, b)[0]
    return split(controls, a / b)[1] if a else controls


def rational_trim(p, u, v):
    """Exact clipped homogeneous polygons for a 2D p-curve or 3D edge."""
    u, v = Q(u), Q(v)
    controls = []
    for i in range(1, p.NbPoles() + 1):
        w = Q(p.Weight(i))
        if w <= 0:
            raise ValueError("trim weight")
        controls.append(tuple(Q(x) * w for x in p.Pole(i).Coord()) + (w,))
    if p.DynamicType().Name() in ("Geom2d_BezierCurve", "Geom_BezierCurve"):
        yield trim_interval(controls, u, v)
        return
    knots = [Q(p.Knot(i)) for i in range(1, p.NbKnots() + 1)]
    mults = [p.Multiplicity(i) for i in range(1, p.NbKnots() + 1)]
    if len(knots) > 1025 or p.Degree() > 25:
        raise ValueError("trim curve budget")
    # OCCT evaluates a clamped linear p-curve by its end polynomial
    # when an edge range straddles the first or last knot. Preserve the
    # actual parameter range, without snapping either UV endpoint.
    if (
        p.Degree() == 1
        and not p.IsPeriodic()
        and len(knots) == 2
        and mults == [2, 2]
        and len(controls) == 2
        and controls[0][-1] == controls[1][-1]
        and knots[0] < knots[1]
        and u < v
        and u < knots[1]
        and v > knots[0]
        and (u < knots[0] or v > knots[1])
    ):
        if max(knots[0] - u, v - knots[1]) > TRIM_JOIN_UV:
            raise ValueError("linear trim range")
        yield [
            tuple(
                x + (y - x) * (t - knots[0]) / (knots[1] - knots[0])
                for x, y in zip(*controls)
            )
            for t in (u, v)
        ]
        return
    end = u
    for a, b, coefs in span_bases(
        len(controls), p.Degree(), knots, mults, p.IsPeriodic()
    ):
        start, stop = max(a, u), min(b, v)
        if stop <= start:
            continue
        if start != end:
            raise ValueError("missing trim span")
        pts = [
            tuple(
                sum(w * controls[i][j] for i, w in coef.items())
                for j in range(len(controls[0]))
            )
            for coef in coefs
        ]
        yield trim_interval(pts, (start - a) / (b - a), (stop - a) / (b - a))
        end = stop
    if end != v or u >= v:
        raise ValueError("trim out of domain")


def lifted_trim(curves, periods, base=None):
    """Exclude a periodic UV box only when every translated copy is outside."""
    from math import ceil, floor
    from itertools import product

    outside = base or trim_hulls(curves)
    if not outside or not any(periods):
        return outside
    support = bounds([p for curve in curves for p in curve])
    # Keep translated guard boxes even just beyond the last trim pole.
    if getattr(outside, "joins", 0):
        support = [(lo - TRIM_JOIN_UV, hi + TRIM_JOIN_UV) for lo, hi in support]

    def check(uv, *, inside=False):
        shifts = []
        for i, period in enumerate(periods):
            if not period:
                shifts.append([0])
                continue
            lo, hi = support[i]
            first = ceil((lo - uv[2 * i + 1]) / period)
            last = floor((hi - uv[2 * i]) / period)
            if last - first > 8:
                return False
            shifts.append([j * period for j in range(first, last + 1)])
        a, b, c, d = uv
        boxes = ((a + i, b + i, c + j, d + j) for i, j in product(*shifts))
        if inside:
            return any(outside.inside(box) for box in boxes)
        return all(outside(box) for box in boxes)

    check.inside = lambda uv: check(uv, inside=True)
    check.joins = getattr(outside, "joins", 0)
    return check


TRIM_JOIN_UV = Q(1, 10**10)


class TrimJoin(list):
    """One representative connection and the support of all alternatives."""

    def __init__(self, pair, component):
        super().__init__(pair)
        self.component = self.support = component


def wire_joins(ends, audit=None):
    """Pair incoming and outgoing uses of the same vertex on one wire."""
    from collections import defaultdict

    by_point = defaultdict(list)
    for point, vertex, *orientation in ends:
        if vertex.IsNull():
            return None
        by_point[point].append((vertex, orientation[0] if orientation else 0))
    singles = {}
    for point, uses in by_point.items():
        if len(uses) == 1:
            singles[point] = uses[0]
        elif (
            len(uses) % 2
            or any(not uses[0][0].IsSame(v) for v, _ in uses)
            or abs(sum(d for _, d in uses)) > sum(d == 0 for _, d in uses)
        ):
            return None
    if len(singles) > 128:
        return None
    links = {
        p: {
            q
            for q, (other, incoming) in singles.items()
            if p != q
            and vertex.IsSame(other)
            and direction * incoming <= 0
            and max(abs(x - y) for x, y in zip(p, q)) <= TRIM_JOIN_UV
        }
        for p, (vertex, direction) in singles.items()
    }
    if audit is not None:
        # Count complete repairs, not local neighbours. Cap the search separately
        # from the proof. Null is unknown, never evidence for a unique repair.
        visits = [4096]

        @lru_cache(maxsize=4096)
        def count(left):
            visits[0] -= 1
            if visits[0] < 0:
                raise OverflowError()
            if not left:
                return 1
            p = min(left, key=lambda p: (len(links[p] & left), p))
            return sum(count(left - {p, q}) for q in sorted(links[p] & left))

        try:
            audit["candidates"] = count(frozenset(links))
        except OverflowError:
            audit["candidates"] = None
    # A local choice can strand another end. Find a complete matching
    # before using any connection. Exhaustion cannot certify a closure.
    budget = 4096

    def match(left):
        nonlocal budget
        if not left:
            return []
        budget -= 1
        if budget < 0:
            return None
        first = min(left, key=lambda p: (len(links[p] & left), p))
        for other in sorted(links[first] & left):
            rest = match(left - {first, other})
            if rest is not None:
                return [sorted((first, other)), *rest]
        return None

    joins = []
    pending = set(links)
    while pending:
        component = {min(pending)}
        todo = list(component)
        while todo:
            more = links[todo.pop()] - component
            component.update(more)
            todo.extend(more)
        if len(component) % 2:
            return None
        if all(singles[p][1] for p in component):
            # Oriented OCCT uses form a bipartite graph. Augmenting paths
            # can reroute previous assignments without enumerating pairings.
            paired = {}

            def assign(p, seen):
                for q in sorted(links[p]):
                    if q in seen:
                        continue
                    seen.add(q)
                    if q not in paired or assign(paired[q], seen):
                        paired[q] = p
                        return True
                return False

            starts = sorted(p for p in component if singles[p][1] > 0)
            if 2 * len(starts) != len(component) or not all(
                assign(p, set()) for p in starts
            ):
                return None
            pairs = sorted(sorted((p, q)) for q, p in paired.items())
        else:
            pairs = match(component)
        if pairs is None:
            return None
        # The symmetric difference of two complete matchings consists
        # of cycles contained in the component box. Outside that box
        # their mod-two winding is zero, independently of pairing.
        # A link can participate in an alternative complete matching only
        # on an alternating cycle. Contract matched edges and direct the
        # others from outgoing to incoming. A one-way bridge between
        # strongly connected components cannot change the winding.
        local = [TrimJoin(pair, component) for pair in pairs]
        if all(singles[p][1] for p in component):
            owner = {p: i for i, pair in enumerate(pairs) for p in pair}
            reachable = [{i} for i in range(len(pairs))]
            for p in starts:
                reachable[owner[p]].update(owner[q] for q in links[p])
            for k, via in enumerate(reachable):
                for targets in reachable:
                    if k in targets:
                        targets.update(via)
            for i, join in enumerate(local):
                join.support = {
                    p for j in reachable[i] if i in reachable[j] for p in pairs[j]
                }
        if len(component) > 2 and len(singles) == len(ends):
            # All candidate endpoints are represented, including connections
            # excluded later by ordering. A superset remains conservative.
            graph = {point: links[point] for point in component}
            for join in local:
                join.repair_graph = graph
        joins.extend(local)
        pending -= component
    return joins


def cycle_consensus(uses, budget=4096, *, slots=None):
    """Enumerate directed single-wire cycles up to rotation, never guess on exhaustion."""
    if not uses or len(uses) > 128:
        return None
    ordered = []
    for _, a, b in uses:
        if not a[2] or a[2] != -b[2]:
            return None
        ordered.append((a, b) if a[2] > 0 else (b, a))
    links = [
        [
            j
            for j, (c, _) in enumerate(ordered)
            if b[1].IsSame(c[1])
            and all(abs(x - y) <= TRIM_JOIN_UV for x, y in zip(b[0], c[0]))
        ]
        for _, b in ordered
    ]
    pivot = 0
    if slots is not None:
        if len(slots) != len(uses):
            return None
        fixed = next((i for i, group in enumerate(slots) if len(group) == 1), None)
        if fixed is None:
            return None
        slots = slots[fixed:] + slots[:fixed]
        pivot = next(iter(slots[0]))
        if not 0 <= pivot < len(uses):
            return None
    stack = [([pivot], {pivot})]
    solutions = []
    while stack:
        budget -= 1
        if budget < 0:
            return None
        path, seen = stack.pop()
        successors = links[path[-1]]
        if len(path) == len(uses):
            if pivot in successors:
                solutions.append(path)
            continue
        for j in successors:
            if j not in seen and (slots is None or j in slots[len(path)]):
                stack.append((path + [j], seen | {j}))
    if not solutions:
        return None
    joins = successor_joins([ordered[i] for i in solutions[0]])
    if joins is None:
        return None
    if len(solutions) > 1:
        # The symmetric difference of two closed walks has even degree.
        # Bound each connected component of possible repairs separately.
        # A zero-length representative could hide an entire component.
        # Keep the original guard in that case.
        points = [end[0] for pair in ordered for end in pair]
        support = {p: {p} for p in points}
        for path in solutions:
            for i, j in zip(path, path[1:] + path[:1]):
                a, b = ordered[i][1][0], ordered[j][0][0]
                if support[a] is not support[b]:
                    group = support[a] | support[b]
                    for pt in group:
                        support[pt] = group
        # Repeated UV coordinates at ordinary, exactly connected vertices
        # need no guard. A nontrivial component must have a representative.
        represented = {id(support[edge[0]]) for edge in joins}
        if any(
            len(group) > 1 and id(group) not in represented
            for group in support.values()
        ):
            return None
        # Keep the correlations between connectors. An independent
        # Cartesian product could invent walks that never close.
        alternatives = tuple(
            tuple(
                (ordered[i][1][0], ordered[j][0][0])
                for i, j in zip(path, path[1:] + path[:1])
                if ordered[i][1][0] != ordered[j][0][0]
            )
            for path in solutions
        )
        for edge in joins:
            edge.support = support[edge[0]]
            edge.alternatives = alternatives
    return joins, len(solutions)


def unique_cycle(uses, budget=4096):
    result = cycle_consensus(uses, budget)
    return result[0] if result and result[1] == 1 else None


def ordered_wire_joins(wire, face, uses):
    """Recover actual successors only from a complete oriented OCCT walk."""
    from OCP.BRepTools import BRepTools_WireExplorer

    walk = BRepTools_WireExplorer(wire.wrapped, face.wrapped)
    ordered = []
    sequence = []
    indices = {id(edge): i for i, (edge, _, _) in enumerate(uses)}
    pending = list(uses)
    while walk.More():
        current = walk.Current()
        hits = [i for i, (edge, _, _) in enumerate(pending) if edge.IsEqual(current)]
        if len(hits) != 1:
            return None
        edge, first, last = pending.pop(hits[0])
        sequence.append(indices[id(edge)])
        if first[2] == 0:
            return None
        ordered.append((first, last) if first[2] > 0 else (last, first))
        walk.Next()
    if pending or not ordered:
        return None
    # A wire walker alone may choose a continuation at a branch.
    # Also require agreement with the oriented source sequence, up to
    # cyclic rotation and reversal of the complete wire.
    steps = {
        (b - a) % len(sequence) for a, b in zip(sequence, sequence[1:] + sequence[:1])
    }
    if steps != {1 % len(sequence)} and steps != {len(sequence) - 1}:
        return None
    return successor_joins(ordered)


def successor_joins(ordered):
    """Check the closing edge and every shared vertex before narrowing guards."""
    result = []
    for (_, end), (start, _) in zip(ordered, ordered[1:] + ordered[:1]):
        a, vertex, sign = end
        b, other, opposite = start
        if sign != -1 or opposite != 1 or not vertex.IsSame(other):
            return None
        if a != b:
            if any(abs(x - y) > TRIM_JOIN_UV for x, y in zip(a, b)):
                return None
            result.append(TrimJoin([a, b], (a, b)))
    return result


def repair_graph_side(uv, links):
    """Prove equal winding without enumerating endpoint permutations.

    The difference of any two perfect matchings is a union of cycles.
    Assign each vertex a bit such that the XOR across a connector equals
    its ray crossing parity. A consistent assignment forces even parity
    around every cycle. We check a superset of admissible connectors and
    protect the full uncertainty rectangle of each, not just its center.
    """
    l, r, b, t = map(Q, uv)
    x, y = (l + r) / 2, (b + t) / 2
    h = TRIM_JOIN_UV
    bits = {}
    for start in links:
        if start in bits:
            continue
        bits[start] = False
        stack = [start]
        while stack:
            p = stack.pop()
            u, v = p
            for q in links[p]:
                s, w = q
                if not (
                    r < min(u, s) - h
                    or l > max(u, s) + h
                    or t < min(v, w) - h
                    or b > max(v, w) + h
                ):
                    return False
                crossed = (v > y) != (w > y) and x < u + (s - u) * (y - v) / (w - v)
                bit = bits[p] != crossed
                if q in bits:
                    if bits[q] != bit:
                        return False
                else:
                    stack.append(q)
                    bits[q] = bit
    return bool(bits)


def common_repair_side(uv, alternatives):
    """Prove winding equality off all possible local connector repairs.

    Two walks use the same original arcs. Their symmetric difference
    consists of closed connector chains. Its parity is constant on a
    connected UV box disjoint from all local repair envelopes.
    """
    l, r, b, t = uv
    x, y = (Q(l) + Q(r)) / 2, (Q(b) + Q(t)) / 2
    parities = set()
    h = TRIM_JOIN_UV
    for walk in alternatives:
        odd = False
        for (u, v), (s, w) in walk:
            if not (
                r < min(u, s) - h
                or l > max(u, s) + h
                or t < min(v, w) - h
                or b > max(v, w) + h
            ):
                return False
            if (v > y) != (w > y) and x < u + (s - u) * (y - v) / (w - v):
                odd = not odd
        parities.add(odd)
        if len(parities) > 1:
            return False
    return len(parities) == 1


def guarded_trim(curves, periods, joins, *, verified_wire=False):
    test = trim_hulls(curves + joins, verified_wire=verified_wire)
    if not joins:
        return lifted_trim(curves, periods, test) if test else None
    if not test:
        return None
    # A connecting chord is usable for parity only away from the entire
    # uncertainty rectangle. Every connector inside has the same parity
    # there by homotopy. This explicitly assumes a local vertex repair.
    guards = [
        tuple(
            (l - TRIM_JOIN_UV, h + TRIM_JOIN_UV)
            for l, h in bounds(getattr(pair, "support", pair))
        )
        for pair in joins
    ]

    def clear(uv):
        l, r, b, t = uv
        checked = set()
        for pair, ((x, y), (u, v)) in zip(joins, guards):
            if r < x or l > y or t < u or b > v:
                continue
            alternatives = getattr(pair, "alternatives", None)
            graph = getattr(pair, "repair_graph", None)
            evidence = alternatives or graph
            if not evidence:
                return False
            if id(evidence) in checked:
                continue
            checked.add(id(evidence))
            if alternatives:
                if not common_repair_side(uv, alternatives):
                    return False
            elif not repair_graph_side(uv, graph):
                return False
        return True

    def outside(uv):
        return clear(uv) and test(uv)

    outside.inside = lambda uv: clear(uv) and test.inside(uv)

    def split_at(uv, along_u):
        l, r, b, t = uv
        lo, hi = (l, r) if along_u else (b, t)
        mid = (lo + hi) / 2
        cuts = [
            v
            for x, y in guards
            if x[0] <= r and x[1] >= l and y[0] <= t and y[1] >= b
            for v in (x if along_u else y)
            if abs(v - mid) * 4 <= hi - lo
        ]
        return (
            min(cuts, key=lambda v: abs(v - mid))
            if cuts
            else test.split_at(uv, along_u)
        )

    outside.split_at = split_at
    outside.joins = len(joins)
    return lifted_trim(curves + joins, periods, outside)


def source_joins(uses, order):
    """Recheck the certified successor permutation on the actual UV edge uses."""
    if not order or sorted(order) != list(range(1, len(uses) + 1)):
        return None
    walk = []
    for index in order:
        _, a, b = uses[index - 1]
        if not a[2] or a[2] != -b[2]:
            return None
        walk.append((a, b) if a[2] > 0 else (b, a))
    return successor_joins(walk)


def uv_exclusion(
    face,
    periods=(None, None),
    *,
    audit=None,
    face_id=None,
    verified_orders=None,
    graph=None,
):
    from OCP.Geom2d import Geom2d_TrimmedCurve
    from OCP.Geom2dConvert import Geom2dConvert, Geom2dConvert_BSplineCurveToBezierCurve
    from OCP.BRep import BRep_Tool

    curves = []
    joins = []
    try:
        from OCP.TopAbs import TopAbs_EDGE, TopAbs_FORWARD, TopAbs_REVERSED
        from OCP.TopExp import TopExp_Explorer, TopExp
        from OCP.TopoDS import TopoDS

        # Retain both oriented uses of seam edges. The shape-level Edges()
        # collection is unique and would drop one side of the lifted loop.
        for wire_id, wire in enumerate(face.Wires(), 1):
            record = dict(
                face=face_id, wire=wire_id, method="unresolved", candidates=None
            )
            if audit is not None:
                audit.append(record)
            uses = TopExp_Explorer(wire.wrapped, TopAbs_EDGE)
            seams = []
            ends = []
            oriented_uses = []
            arcs_by_use = []
            start = len(curves)
            while uses.More():
                edge = TopoDS.Edge_s(uses.Current())
                uses.Next()
                if BRep_Tool.IsClosed_s(edge, face.wrapped):
                    seams.append(edge)
                first = len(curves)
                p = BRep_Tool.CurveOnSurface_s(edge, face.wrapped, 0.0, 0.0)
                u, v = BRep_Tool.Range_s(edge, face.wrapped)
                if p.DynamicType().Name() in (
                    "Geom2d_BSplineCurve",
                    "Geom2d_BezierCurve",
                ):
                    for pts in rational_trim(p, u, v):
                        curves.extend(trim_segments(pts, depth=1))
                        if len(curves) > 1024:
                            return None
                else:
                    spline = Geom2dConvert.CurveToBSplineCurve_s(
                        Geom2d_TrimmedCurve(p, u, v)
                    )
                    arcs = Geom2dConvert_BSplineCurveToBezierCurve(spline)
                    if arcs.NbArcs() + len(curves) > 1024:
                        return None
                    for i in range(1, arcs.NbArcs() + 1):
                        arc = arcs.Arc(i)
                        pts = []
                        for j in range(1, arc.NbPoles() + 1):
                            if not arc.Weight(j) > 0:
                                return None
                            w = Q(arc.Weight(j))
                            x, y = map(Q, arc.Pole(j).Coord())
                            pts.append((x * w, y * w, w))
                        curves.extend(trim_segments(pts, depth=1))
                        if len(curves) > 1024:
                            return None
                if first == len(curves):
                    return None
                direction = {TopAbs_FORWARD: 1, TopAbs_REVERSED: -1}.get(
                    edge.Orientation(), 0
                )
                ends.extend(
                    (
                        (curves[first][0], TopExp.FirstVertex_s(edge), direction),
                        (curves[-1][-1], TopExp.LastVertex_s(edge), -direction),
                    )
                )
                oriented_uses.append((edge, ends[-2], ends[-1]))
                arcs_by_use.append(curves[first:])
            gaps = wire_joins(ends, record)
            record.update(
                uses=len(oriented_uses),
                seamUses=len(seams),
                degenerateUses=sum(
                    BRep_Tool.Degenerated_s(e) for e, _, _ in oriented_uses
                ),
            )
            if gaps is not None:
                record["method"] = "common-guard" if gaps else "closed-uv"
            if gaps and any(len(pair.component) > 2 for pair in gaps):
                consensus = cycle_consensus(oriented_uses)
                if consensus:
                    gaps, count = consensus
                    record["cycles"] = count
                    record["method"] = (
                        "unique-cycle" if count == 1 else "cycle-consensus"
                    )
                    if (
                        count == 1
                        and ordered_wire_joins(wire, face, oriented_uses) is not None
                    ):
                        record["method"] = "oriented-walk"
                # WireExplorer may simply choose one branch. Its order
                # alone cannot justify narrowing a multiple-solution guard.
            key = (face_id, wire_id)
            order = (verified_orders or {}).get(key)
            adjacency = getattr(verified_orders, "adjacency", {}).get(key)
            if adjacency:
                record["adjacency"] = adjacency
            if key in getattr(verified_orders, "from_bounds", ()):
                record["boundOrder"] = True
            slots = getattr(verified_orders, "partial", {}).get(key)
            if slots and gaps and not seams and not record["degenerateUses"]:
                record["fixedSlots"] = sum(len(group) == 1 for group in slots)
                matched = cycle_consensus(oriented_uses, slots=slots)
                if matched:
                    gaps, count = matched
                    record["matchedCycles"] = count
                    record["method"] = "partial-loop"
            # A missing transfer map is different from a rejected STEP loop.
            # The latter cannot silently regain authority through a healed walk.
            if (
                graph is not None
                and gaps is None
                and not seams
                and not record["degenerateUses"]
            ):
                from wall_transfer import InputOrders, vertex_cycle, spatial_interior

                absent = verified_orders is None or (
                    isinstance(verified_orders, InputOrders)
                    and key not in verified_orders
                )
                derived = vertex_cycle(oriented_uses)
                compatible = bool(
                    derived
                    and slots
                    and len(slots) == len(derived)
                    and any(
                        all(
                            (j - 1) in slots[(i + offset) % len(slots)]
                            for i, j in enumerate(derived)
                        )
                        for offset in range(len(slots))
                    )
                )
                if derived and (order == derived or absent or compatible):
                    if compatible:
                        record["fixedSlots"] = sum(len(group) == 1 for group in slots)
                        record["matchedCycles"] = 1
                    record["vertexOrder"] = derived
                    if order is None:
                        return spatial_interior(
                            graph, oriented_uses, derived, arcs_by_use, record
                        )
            if order is not None:
                from wall_transfer import InputOrders

                standalone = isinstance(verified_orders, InputOrders)
                record["orderEvidence"] = (
                    "inspected-step" if standalone else "paired-steps"
                )
                exact = source_joins(oriented_uses, order)
                if exact is not None:
                    record["sourceOrder"] = order
                    record["method"] = "input-loop" if standalone else "source-loop"
                    gaps = exact
                else:
                    record["sourceConflict"] = True
                    if (
                        gaps is None
                        and graph is not None
                        and not seams
                        and not record["degenerateUses"]
                    ):
                        from wall_transfer import spatial_interior

                        return spatial_interior(
                            graph, oriented_uses, order, arcs_by_use, record
                        )
            if gaps is None:
                return None
            if audit is not None:
                if any(hasattr(pair, "repair_graph") for pair in gaps):
                    record["connectionCheck"] = "cycle-parity"
                record["guardsUv"] = [
                    [
                        [str(a - TRIM_JOIN_UV), str(b + TRIM_JOIN_UV)]
                        for a, b in bounds(pair.support)
                    ]
                    for pair in gaps
                ]
                if (
                    gaps
                    and record["candidates"] == 1
                    and record["method"]
                    not in (
                        "cycle-consensus",
                        "unique-cycle",
                        "oriented-walk",
                        "source-loop",
                        "input-loop",
                        "partial-loop",
                    )
                ):
                    record["method"] = "unique-matching"
            joins.extend(gaps)
            if seams:
                if any(
                    sum(
                        e.IsSame(other) and e.Orientation() != other.Orientation()
                        for other in seams
                    )
                    != 1
                    for e in seams
                ):
                    return None
                if not trim_hulls(curves[start:] + gaps, verified_wire=True):
                    return None
    except Exception:
        return None
    return guarded_trim(curves, periods, joins, verified_wire=True)


class Patch:
    def __init__(
        self, net, face, reverse=False, depth=0, exclude=None, trim=None, uv=None
    ):
        self.trim, self.uv = trim, uv
        self.exclude = exclude
        self.net, self.face, self.reverse, self.depth = net, face, reverse, depth
        self.box = bounds([tuple(x / p[3] for x in p[:3]) for row in net for p in row])
        self.size = max(b - a for a, b in self.box)

    @cached_property
    def grid(self):
        if 36 < len(self.net) * len(self.net[0]) <= 100:
            return bernstein_normal(self.net, grid=True)
        return None

    @cached_property
    def rays(self):
        """Retain coefficient correlations lost in a componentwise hull."""
        if len(self.net) * len(self.net[0]) > 36:
            return None
        rays = bernstein_normal(self.net, directions=True)
        if self.reverse:
            return {tuple(-x for x in v) for v in rays}
        return rays

    @cached_property
    def normal(self):
        if self.grid is not None:
            # Preserve zeros in the subdivision grid, but omit identically
            # zero vector coefficients from the direction hull at poles.
            # An interval merely containing zero must stay in the hull.
            active = self.grid[self.grid.any(axis=(2, 3))]
            if not len(active):
                raise ValueError("degenerate normal net")
            lo = active[..., 0].min(axis=0).tolist()
            hi = active[..., 1].max(axis=0).tolist()
            return [(-y, -x) if self.reverse else (x, y) for x, y in zip(lo, hi)]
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

        # Compare homogeneous coordinates exactly, including nonuniform weights.
        def collapsed(edge):
            p = edge[0]
            return all(
                all(x[i] * p[3] == p[i] * x[3] for i in range(3)) for x in edge[1:]
            )

        pole = any(
            collapsed(edge)
            for edge in (
                local[0],
                local[-1],
                [row[0] for row in local],
                [row[-1] for row in local],
            )
        )
        if len(local) * len(local[0]) <= 36 and (
            pole or (h[3][0] != h[3][1] and self.depth == 0)
        ):
            cone = bernstein_normal(local)
            return [(-hi, -lo) for lo, hi in cone] if self.reverse else cone
        if h[3][0] != h[3][1] and len(local) * len(local[0]) <= 9:
            u, v = bernstein_tangent(list(zip(*local))), bernstein_tangent(local)
        else:
            u, v = tangent(diff(list(zip(*local)))), tangent(diff(local))
        if self.reverse:
            u, v = v, u
        return [
            sub(mul(u[i], v[j]), mul(u[j], v[i])) for i, j in [(1, 2), (2, 0), (0, 1)]
        ]

    @cached_property
    def children(self):
        # Preserve exact dyadic extrema in the distance calculation.
        return self.partition(False)

    @cached_property
    def trim_children(self):
        if not hasattr(self.trim, "split_at"):
            return self.children
        return self.partition(True)

    def partition(self, follow_trim):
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
        regions = [None, None]
        fraction = Q(1, 2)
        if self.trim:
            a, b, c, d = self.uv
            if follow_trim:
                cut = self.trim.split_at(self.uv, flip)
                fraction = (cut - a) / (b - a) if flip else (cut - c) / (d - c)
            if flip:
                mid = a + fraction * (b - a)
                regions = [(a, mid, c, d), (mid, b, c, d)]
            else:
                mid = c + fraction * (d - c)
                regions = [(a, b, c, mid), (a, b, mid, d)]

        def split(row):
            if fraction == Q(1, 2):
                return halve(row)
            return trim_interval(row, Q(0), fraction), trim_interval(
                row, fraction, Q(1)
            )

        rows = transpose if flip else self.net
        children = [
            Patch(
                list(zip(*side)) if flip else list(side),
                self.face,
                self.reverse,
                self.depth + 1,
                self.exclude,
                self.trim,
                regions[index],
            )
            for index, side in enumerate(zip(*(split(row) for row in rows)))
        ]
        if fraction == Q(1, 2) and self.grid is not None:
            for child, grid in zip(children, split_grid(self.grid, flip)):
                child.grid = grid
        return children


def normal_slab(p, box):
    """Exact support intervals of a positive-weight net and a query box."""
    axis = tuple(Q(lo) + Q(hi) for lo, hi in p.normal)
    values = [
        sum(x * y for x, y in zip(pt[:3], axis)) / Q(pt[3])
        for row in p.net
        for pt in row
    ]
    intervals = [sorted((x * d, y * d)) for (x, y), d in zip(box, axis)]
    return (min(values), max(values)), tuple(map(sum, zip(*intervals)))


def clear_parameters(a, b, patches, remaining, *, whole_open=False):
    """Complement of the union of possible chord/boundary intersections."""
    hits = []

    def visit(p, depth):
        remaining[0] -= 1
        if remaining[0] < 0:
            return False
        start, end = Q(0), Q(1)
        for (x, y), (u, v), (lo, hi) in zip(a, b, p.box):
            # The varying interval must overlap this patch along every axis.
            for slope, rhs in ((u - x, hi - x), (y - v, y - lo)):
                if slope > 0:
                    end = min(end, Q(rhs) / slope)
                elif slope < 0:
                    start = max(start, Q(rhs) / slope)
                elif rhs < 0:
                    return True
            if start > end:
                return True
        if isinstance(p, Patch) and p.exclude and p.exclude(p.box):
            return True
        if p.trim and p.trim(tuple(map(Q, p.uv))):
            return True
        if isinstance(p, Patch):
            # Intersect the chord parameter interval with an oblique slab.
            (lo, hi), (x, y) = normal_slab(p, a)
            _, (u, v) = normal_slab(p, b)
            for slope, rhs in ((u - x, hi - x), (y - v, y - lo)):
                if slope > 0:
                    end = min(end, rhs / slope)
                elif slope < 0:
                    start = max(start, rhs / slope)
                elif rhs < 0:
                    return True
            if start > end:
                return True
        if depth == 0 or end - start <= Q(1, 4096):
            hits.append((start, end))
            return True
        return all(visit(child, depth - 1) for child in p.children)

    if not all(visit(p, 12) for p in patches):
        return
    if whole_open:
        # No sheet can meet any chord for 0 < t < 1. A single interior
        # station then certifies its entire open segment, even if both
        # endpoints are on the boundary. A lone root in (0,1) blocks it.
        if all(end <= 0 or start >= 1 for start, end in hits):
            yield Q(1, 2)
        return
    last = Q(0)
    for start, end in sorted(hits):
        if last < start:
            yield (last + start) / 2
        last = max(last, end)
    if last < 1:
        yield (last + 1) / 2


def crosses_void(a, b, patches, remaining):
    # A single common parameter outside material excludes every segment
    # in the family. Share the subdivision budget across all witnesses.
    for k in (4, 2, 6, 1, 7, 3, 5):
        if remaining[0] <= 0:
            break
        if outside_midpoints(a, b, patches, remaining, Q(k, 8)):
            return True
    # Test thin cavities falling between all seven stations. Recheck the
    # floating-point representative and its margin before any exclusion.
    return any(
        outside_midpoints(a, b, patches, remaining, t)
        for t in clear_parameters(a, b, patches, remaining)
        if remaining[0] > 0
    )


def outside_midpoints(a, b, patches, remaining, t=Q(1, 2)):
    """Bound *all* points at parameter t away from the boundary before one OCCT side test."""
    from OCP.BRepClass3d import BRepClass3d_SolidClassifier
    from OCP.TopAbs import TopAbs_OUT
    from OCP.gp import gp_Pnt

    center = [
        (x * (1 - t) + u * t, y * (1 - t) + v * t) for (x, y), (u, v) in zip(a, b)
    ]
    margin = Q(1, 1000000)
    point = [float((x + y) / 2) for x, y in center]
    query = [
        (min(x, Q(p)) - margin, max(y, Q(p)) + margin)
        for (x, y), p in zip(center, point)
    ]

    def clear(p, depth):
        remaining[0] -= 1
        if remaining[0] < 0:
            return False
        if any(x > v or y < u for (x, y), (u, v) in zip(p.box, query)):
            return True
        if isinstance(p, Patch):
            (lo, hi), (x, y) = normal_slab(p, query)
            if x > hi or y < lo:
                return True
        if depth == 0:
            return False
        if isinstance(p, Patch) and p.exclude and p.exclude(p.box):
            return True
        if p.trim and p.trim(tuple(map(Q, p.uv))):
            return True
        return all(clear(c, depth - 1) for c in p.children)

    if not all(clear(p, 12) for p in patches):
        return False
    classifier = BRepClass3d_SolidClassifier(patches.solid, gp_Pnt(*point), 1e-7)
    return classifier.State() == TopAbs_OUT and not classifier.IsOnAFace()


def separated_hulls(a, b, threshold):
    """Sufficient separation of two whole trimmed positive-weight nets.

    A trial direction need not be a unit vector or an exact surface normal.
    Homogeneous control projections bound every trimmed subset. Compare
    squared distances to avoid rounding a normalized oblique direction.
    """
    if not isinstance(a, Patch) or not isinstance(b, Patch) or a is b:
        return False

    # Any close pair of control points proves that the containing hulls
    # cannot have a separating projection of the requested width.
    if max(len(a.net) * len(a.net[0]), len(b.net) * len(b.net[0])) > 12:
        for i in (0, -1):
            for j in (0, -1):
                p, q = a.net[i][j], b.net[i][j]
                if (
                    sum((x / Q(p[3]) - y / Q(q[3])) ** 2 for x, y in zip(p[:3], q[:3]))
                    < threshold**2
                ):
                    return False

    def interval(p, axis):
        values = [
            sum(x * y for x, y in zip(pt[:3], axis)) / Q(pt[3])
            for row in p.net
            for pt in row
        ]
        return min(values), max(values)

    for patch in (a, b):
        axis = tuple(Q(lo) + Q(hi) for lo, hi in patch.normal)
        length2 = sum(x * x for x in axis)
        if not length2:
            continue
        x, y = interval(a, axis)
        u, v = interval(b, axis)
        if max(0, x - v, u - y) ** 2 >= threshold**2 * length2:
            return True
    # Search for a separating direction between edges or corners even when
    # neither normal is separating. The trial point is only a heuristic.
    # The supporting planes are always evaluated with exact rational arithmetic.
    if max(a.depth, b.depth) <= 3:

        def vertices(p):
            return [tuple(Q(x) / Q(v[3]) for x in v[:3]) for row in p.net for v in row]

        left, right = vertices(a), vertices(b)

        def dot(x, y):
            return sum(u * v for u, v in zip(x, y))

        def minus(x, y):
            return tuple(u - v for u, v in zip(x, y))

        trial = minus(left[0], right[0])
        for _ in range(10):
            scale = max(map(abs, trial))
            if not scale:
                break
            axis = tuple((v / scale).limit_denominator(10000) for v in trial)
            support = minus(
                min(left, key=lambda x: dot(x, axis)),
                max(right, key=lambda x: dot(x, axis)),
            )
            distance = dot(axis, support)
            if distance > 0 and distance**2 >= threshold**2 * dot(axis, axis):
                return True
            delta = minus(support, trial)
            if not any(delta):
                break
            step = max(0, min(1, -dot(trial, delta) / dot(delta, delta)))
            if not step:
                break
            trial = tuple(
                (x + step * y).limit_denominator(10**8) for x, y in zip(trial, delta)
            )
    return False


def cone_axis(rays):
    # Only a candidate. Both cone predicates still check every original
    # generator against this axis exactly. Rounding may miss a separation,
    # never certify one on rounded data.
    terms = []
    for v in rays:
        scale = max(map(abs, v))
        if scale:
            terms.append(tuple((x * (1 << 26)) // scale for x in v))
    return tuple(map(sum, zip(*terms))) if terms else (0, 0, 0)


def common_cap(a, b, oblique):
    """Strict spherical cap enclosing both positive Bernstein normal cones."""
    if not a or not b:
        return False
    axis = cone_axis((*a, *b))

    def dot(x, y):
        return sum(i * j for i, j in zip(x, y))

    # cos(2 theta) > -cut rules out every opposed pair, including limits.
    factor = dot(axis, axis) * (3 if oblique else 2)
    for rays in (a, b):
        for v in rays:
            t = dot(axis, v)
            if t <= 0 or 8 * t * t <= factor * dot(v, v):
                return False
    return True


def projected_cones(a, b, oblique):
    """Exclude opposition with a separate supporting direction per normal cone."""
    if not a or not b or len(a) * len(b) > 4096:
        return False

    def dot(x, y):
        return sum(u * v for u, v in zip(x, y))

    x, y = cone_axis(a), cone_axis(b)
    left = [(u, dot(u, x)) for u in a]
    right = [(v, dot(v, y)) for v in b]
    if any(t <= 0 for _, t in left + right):
        return False
    # ||U|| >= U.x/||x|| by Cauchy. Prove u.v > -cut*(u.x)*(v.y)/
    # (||x||*||y||) for all generators. Summing with nonnegative
    # Bernstein weights gives the same strict inequality for U,V.
    scale = (16 if oblique else 4) * dot(x, x) * dot(y, y)
    return all(
        min(dot(u, v), 0) ** 2 * scale < (p * q) ** 2 for u, p in left for v, q in right
    )


def strictly_outward(p, direction, *, allow_tangent=False):
    """Require positive projection, or nonnegative on a whole incident piece."""

    def accepts(value):
        return value > 0 or (allow_tangent and value == 0)

    if accepts(sum(mul(d, n)[0] for d, n in zip(direction, p.normal))):
        return True
    # Component bounds lose correlations on rotating tangent planes.
    # With mixed signs in the box, minimize separately for each exact
    # Bernstein generator. Strict positivity also separates the closed cone.
    if not isinstance(p, Patch) or not p.rays:
        return False
    return all(
        accepts(sum((lo if c >= 0 else hi) * c for (lo, hi), c in zip(direction, ray)))
        for ray in p.rays
    )


def outward_family(a, b, patches, remaining, threshold):
    """Exclude chords that cannot enter the open material from a.

    At a reentrant edge it is insufficient to use the normal of one face.
    Check the limits of *all* patches whose closures may meet a, including
    seams, corners and pieces of the same patch. For each fixed chord d
    we require n.d >= 0 on WHOLE incident pieces, not just at the endpoint.
    The finite closed cover then gives a neighborhood with this sign. For
    a regular solid the distributional derivative of its indicator along d
    is -n.d times boundary area, hence nonpositive there. An interior point
    immediately ahead would translate an open ball back into the solid,
    contradicting that the start is a boundary point. This includes sliding
    on a plane. A tangent at one point of a curved face alone is insufficient.
    """
    # Only a chord shorter than the target can violate the bound. Clip
    # the separation componentwise before testing the outward normal cone.
    direction = [
        (max(-threshold, x), min(threshold, y))
        for x, y in (sub(v, u) for u, v in zip(a.box, b.box))
    ]

    if not strictly_outward(a, direction, allow_tangent=True):
        return False

    def check(p, depth):
        # Disjoint boxes require no cone test. Keep touching seams.
        if any(hi < x or lo > y for (lo, hi), (x, y) in zip(p.box, a.box)):
            return True
        remaining[0] -= 1
        if remaining[0] < 0:
            return False
        # A competing sheet can only contribute at a shared endpoint.
        clipped = [
            (max(lo, x - v), min(hi, y - u))
            for (lo, hi), (x, y), (u, v) in zip(direction, b.box, p.box)
        ]
        if any(lo > hi for lo, hi in clipped) or strictly_outward(
            p, clipped, allow_tangent=True
        ):
            return True
        if isinstance(p, Patch) and p.exclude and p.exclude(p.box):
            return True
        if p.trim and p.trim(tuple(map(Q, p.uv))):
            return True
        if not depth or all(lo == hi for lo, hi in p.normal):
            return False
        return all(check(c, depth - 1) for c in p.children)

    return all(check(p, min(15, a.depth + 2)) for p in patches)


def plane_cut(a, b, axis, position):
    """Enclose crossings of an interior plane, with a separate t per chord."""
    x, y = a[axis]
    u, v = b[axis]
    if v < position < x:
        return plane_cut(b, a, axis, position)
    if not y < position < u:
        return None
    # (position-start)/(end-start) decreases in both endpoint coordinates.
    lo = Q(position - y) / (v - y)
    hi = Q(position - x) / (u - x)
    box = [
        (min(l + t * (r - l) for t in (lo, hi)), max(h + t * (k - h) for t in (lo, hi)))
        for (l, h), (r, k) in zip(a, b)
    ]
    box[axis] = (position, position)
    return box, min(hi, 1 - lo, Q(1, 2))


def cuts_void_cell(a, b, cells):
    # Cartesian decompositions repeat the same plane across many cells.
    seen = set()
    for cell in cells:
        for axis, (l, h) in enumerate(cell):
            key = (axis, Q(l + h) / 2)
            if key in seen:
                continue
            seen.add(key)
            cut = plane_cut(a, b, *key)
            if cut and covered(cut[0], cells, [128]):
                return True
    return False


def exterior_section(a, b, patches, threshold, remaining, t=Q(1, 2)):
    """Exclude a whole chord family by a necessary closest-boundary condition.

    A section point of a short chord lies within min(t,1-t)*threshold
    of the boundary (one endpoint). If inside a regular solid, its nearest
    boundary point admits an interior tangent ball. The center cannot lie
    strictly on the exterior side of every incident limiting tangent plane:
    the direction to it would locally exit at that nearest point. Include
    edges, seams and all competing sheets, even on other cavities.
    """
    if not 0 < t < 1 or threshold <= 0:
        return False
    box = [(x * (1 - t) + u * t, y * (1 - t) + v * t) for (x, y), (u, v) in zip(a, b)]
    limit = (min(t, 1 - t) * threshold) ** 2

    return exterior_box(box, patches, limit, remaining)


def exterior_box(box, patches, limit, remaining, *, interior=False):
    """Exclude all possible nearest boundary points within a strict squared limit."""

    def check(p, depth):
        remaining[0] -= 1
        if remaining[0] < 0:
            return False
        delta = [sub(x, y) for x, y in zip(box, p.box)]
        if norm_lower(delta) >= limit:
            return True
        # Reverse the boundary orientation for the complement when
        # excluding points outside the material. Zero distance is never
        # separated by either strict tangent test.
        direction = [(-hi, -lo) for lo, hi in delta] if interior else delta
        if strictly_outward(p, direction):
            return True
        if isinstance(p, Patch) and p.exclude and p.exclude(p.box):
            return True
        if p.trim and p.trim(tuple(map(Q, p.uv))):
            return True
        if not depth:
            return False
        return all(check(c, depth - 1) for c in p.children)

    return bool(patches) and all(check(p, 14) for p in patches)


def common_nonpositive(controls):
    """Find a common nonpositive slice, even if it is a single multiple root."""
    # Each column bounds one homogeneous coefficient along the other
    # parameter. A positive constant sign column rules out this test.
    columns = [col for col in zip(*controls) if max(col) > 0]
    if not columns:
        return True
    if any(min(col) > 0 for col in columns):
        return False
    from math import comb
    from sympy import Poly, QQ, symbols, intervals

    t = symbols("t")
    n = len(controls) - 1
    base = [comb(n, i) * t**i * (1 - t) ** (n - i) for i in range(n + 1)]
    polynomials = [
        Poly(sum(x * b for x, b in zip(col, base)), t, domain=QQ) for col in columns
    ]
    # Every connected feasible set starts at 0 or at a root. Isolate
    # all roots jointly. Non-vanishing polynomials have constant sign
    # across the isolating interval, including for irrational roots.
    if all(poly.eval(0) <= 0 for poly in polynomials):
        return True
    for (l, r), zeros in intervals(polynomials, inf=0, sup=1, strict=True):
        if all(
            i in zeros or poly.eval((l + r) / 2) <= 0
            for i, poly in enumerate(polynomials)
        ):
            return True
    return False


def transverse_hit(p, a, b):
    """Certify an open chord/boundary intersection for every endpoint pair.

    Project along each chord. Opposite weak signs on opposite parameter
    edges for two linear forms give a common zero by Poincare-Miranda.
    The forms must be independent, and the entire patch must lie strictly
    between the endpoints on at least one axis. No normal sign is needed.
    """
    if not any(
        y < l <= h < u or v < l <= h < x for (x, y), (u, v), (l, h) in zip(a, b, p.box)
    ):
        return False

    def xyz(q):
        return tuple(x / Q(q[3]) for x in q[:3])

    def vector(q, r):
        return tuple(x - y for x, y in zip(xyz(q), xyz(r)))

    d = [sub(y, x) for x, y in zip(a, b)]
    net = p.net
    u = vector(net[-1][0], net[0][0])
    v = vector(net[0][-1], net[0][0])

    def cross(s, t):
        return [
            sub(mul(s[i], t[j]), mul(s[j], t[i])) for i, j in ((1, 2), (2, 0), (0, 1))
        ]

    def dot(s, t):
        return tuple(map(sum, zip(*(mul(x, y) for x, y in zip(s, t)))))

    def fixed(v):
        return [(x, x) for x in v]

    # The midpoint lies on the same line. Centering reduces dependency
    # between the unknown endpoint and the range of possible directions.
    center = [(Q(l + x) / 2, Q(h + y) / 2) for (l, h), (x, y) in zip(a, b)]

    def opposite(rows, tangent, allow_slice=False):
        axis = cross(d, fixed(tangent))

        def coefficients(row):
            # Positive homogeneous weights preserve signs and give
            # polynomial bounds even for a rational isoparametric curve.
            return [
                dot(
                    axis,
                    [(x - q[3] * h, x - q[3] * l) for x, (l, h) in zip(q[:3], center)],
                )
                for q in row
            ]

        first, last = coefficients(rows[0]), coefficients(rows[-1])
        if max(h for _, h in first) <= 0 <= min(l for l, _ in last) or max(
            h for _, h in last
        ) <= 0 <= min(l for l, _ in first):
            return True
        if allow_slice and 3 < len(rows):
            data = [first, *[coefficients(row) for row in rows[1:-1]], last]
            for sign in (1, -1):
                if any(
                    all((lo if sign == 1 else -hi) >= 0 for lo, hi in edge)
                    for edge in (first, last)
                ):
                    if common_nonpositive(
                        [[hi if sign == 1 else -lo for lo, hi in line] for line in data]
                    ):
                        return True
        if not allow_slice or len(rows) != 3:
            return False
        middle = coefficients(rows[1])
        # Find a common slice on which every projected control value
        # has the opposite weak sign. This includes a double root where
        # the slice merely touches zero. Restricting the other pair of
        # edges to the smaller rectangle preserves its sign bounds.
        for sign in (1, -1):

            def lower(row):
                return [l if sign == 1 else -h for l, h in row]

            if min(lower(first)) < 0 and min(lower(last)) < 0:
                continue
            lo, hi = Q(0), Q(1)
            for left, mid, right in zip(first, middle, last):
                f, g, h = [b if sign == 1 else -x for x, b in (left, mid, right)]
                # Convex quadratic <=0. Retain a common candidate at
                # the minimum for a repeated root, then recheck exactly.
                den = f - 2 * g + h
                if den > 0 and g * g == f * h:
                    lo = max(lo, Q(f - g) / den)
                    hi = min(hi, Q(f - g) / den)
            if lo > hi:
                continue
            t = (lo + hi) / 2
            if 0 < t < 1 and all(
                (1 - t) ** 2 * f + 2 * t * (1 - t) * g + t * t * h <= 0
                for f, g, h in zip(
                    *(
                        [b if sign == 1 else -x for x, b in row]
                        for row in (first, middle, last)
                    )
                )
            ):
                return True
        return False

    transposed = list(zip(*net))
    # Even an independent secant basis can give overlapping intervals
    # for a steep patch. Retry with a coordinate direction in each role.
    axes = [tuple(int(i == j) for i in range(3)) for j in range(3)]
    for x, y in [(u, v)] + [(e, v) for e in axes] + [(u, e) for e in axes]:
        lo, hi = dot(d, cross(fixed(x), fixed(y)))
        if lo <= 0 <= hi:
            continue
        if opposite(net, y):
            if opposite(transposed, x, True):
                return True
        elif opposite(transposed, x) and opposite(net, y, True):
            return True
    return False


def algebraic_contact(p, origin, d, k, evidence=None):
    """Isolate isolated line/surface contacts over Q, including multiple roots.

    Eliminate both parameters separately. Adding the square-free eliminants
    preserves the common zero set and removes multiplicity. In separating
    coordinates the radical ideal has shape (u-h(w), g(w)), w=v+c*u.
    Check both original equations modulo g before using any real root.
    """
    from math import comb
    from sympy import Poly, QQ, groebner, symbols

    u, v, w = symbols("u v w")
    m, n = len(p.net) - 1, len(p.net[0]) - 1

    def basis(t, degree):
        return [
            comb(degree, i) * t**i * (1 - t) ** (degree - i) for i in range(degree + 1)
        ]

    bu, bv = basis(u, m), basis(v, n)

    def coordinate(axis):
        return sum(
            bu[i] * bv[j] * q[axis]
            for i, row in enumerate(p.net)
            for j, q in enumerate(row)
        ).expand()

    weight = coordinate(3)
    offset = [(coordinate(i) - origin[i] * weight).expand() for i in range(3)]
    equations = [
        (offset[i] * d[k] - offset[k] * d[i]).expand() for i in range(3) if i != k
    ]

    def eliminate(x, y):
        basis = groebner(equations, x, y, domain=QQ, order="lex")
        if not basis.is_zero_dimensional:
            return None
        return Poly(basis[-1], y, domain=QQ).sqf_part().as_expr()

    ev = eliminate(u, v)
    if ev is None:
        return False
    eu = eliminate(v, u)
    if eu is None:
        return False

    def enclosure(poly, box):
        lo = hi = Q(0)
        for c in poly.all_coeffs():
            lo, hi = mul((lo, hi), box)
            lo += Q(c)
            hi += Q(c)
        return lo, hi

    for shift in (0, 1, -1, 2, -2, 3, -3):
        reduced = groebner(
            [f.subs(v, w - shift * u) for f in (*equations, eu, ev)],
            u,
            w,
            domain=QQ,
            order="lex",
        )
        if len(reduced) != 2:
            continue
        h = (u - reduced[0]).expand()
        if h.has(u) or reduced[1].has(u):
            continue
        g = Poly(reduced[1], w, domain=QQ).sqf_part()
        if g.degree() < 1:
            return False

        def project(f):
            return Poly(f.subs({u: h, v: w - shift * h}), w, domain=QQ).rem(g)

        if any(not project(f).is_zero for f in equations):
            continue
        x, y = project(u), project(v)
        # Positive weights. Strict inequalities exclude both chord endpoints.
        start = project(offset[k] / d[k])
        end = project(weight) - start
        l, r, s, t = p.uv
        for (left, right), _ in g.intervals(eps=QQ(1, 2**96)):
            interval = (Q(left), Q(right))
            a, b = enclosure(x, interval)
            c, e = enclosure(y, interval)
            if not (0 <= a <= b <= 1 and 0 <= c <= e <= 1):
                continue
            if min(enclosure(poly, interval)[0] for poly in (start, end)) <= 0:
                continue
            if p.trim.inside(
                (l + a * (r - l), l + b * (r - l), s + c * (t - s), s + e * (t - s))
            ):
                return True
        return False
    return False


def power_coefficients(values):
    """Exact Bernstein to power conversion; preserve cancellations after elevation."""
    from math import comb

    degree = len(values) - 1
    for i in range(degree + 1):
        yield values[0] * comb(degree, i)
        values = [b - a for a, b in zip(values, values[1:])]


def contact_witness(p, origin, direction, axis, evidence=None):
    """Find an open-segment contact even for a positive-dimensional solution set.

    A witness suffices to reject a material chord. Never certify clearance
    on timeout, unknown, a failed trim check or an unavailable solver.
    """
    try:
        import z3
    except ImportError:
        return False

    u, v = z3.Reals("wall_u wall_v")

    def horner(coefficients, variable):
        result = 0
        for c in reversed(list(coefficients)):
            result = result * variable + c
        return result

    def polynomial(index):
        rows = [list(power_coefficients([Q(q[index]) for q in row])) for row in p.net]
        # Convert both axes before building the SMT expression.
        columns = [list(power_coefficients(col)) for col in zip(*rows)]
        return horner([horner(col, u) for col in columns], v)

    weight = polynomial(3)
    delta = [polynomial(i) - origin[i] * weight for i in range(3)]
    numerator = delta[axis] / direction[axis]
    constraints = [
        u > 0,
        u < 1,
        v > 0,
        v < 1,
        weight > 0,
        numerator > 0,
        numerator < weight,
    ]
    constraints.extend(
        delta[i] == direction[i] * numerator for i in range(3) if i != axis
    )
    solver = z3.SolverFor("QF_NRA")
    solver.add(*constraints)

    def enclose(value):
        if z3.is_rational_value(value):
            val = value.as_fraction()
            return val, val
        if z3.is_algebraic_value(value):
            return (
                -z3.simplify(-value).approx(48).as_fraction(),
                value.approx(48).as_fraction(),
            )
        return None

    from time import monotonic

    deadline = monotonic() + 1
    l, r, s, t = p.uv
    for _ in range(24):
        ms = int((deadline - monotonic()) * 1000)
        if ms <= 0:
            break
        solver.set(timeout=ms)
        if solver.check() != z3.sat:
            break
        model = solver.model()
        x, y = enclose(model.eval(u)), enclose(model.eval(v))
        if not x or not y or not all(z3.is_true(model.eval(c)) for c in constraints):
            return False

        def region(a, b, c, d):
            return (l + a * (r - l), l + b * (r - l), s + c * (t - s), s + d * (t - s))

        if p.trim.inside(region(*x, *y)):
            if evidence is not None:
                evidence["uvRegions"] = [list(map(str, region(*x, *y)))]
            return True
        # Skip an exterior neighborhood to avoid repeating a point on
        # a discarded branch. These cuts are never used to prove absence.
        for depth in range(1, 33):
            h = Q(1, 2**depth)
            a, b = max(0, x[0] - h), min(1, x[1] + h)
            c, d = max(0, y[0] - h), min(1, y[1] + h)
            if p.trim(region(a, b, c, d)):
                break
        solver.add(z3.Or(u < a, u > b, v < c, v > d))
    return False


def fixed_chord_contact(p, a, b, evidence=None):
    """Find an exact point on the open chord, including isolated contacts.

    A plane containing the chord may pull back to a constant-u or
    constant-v line. For a quadratic section, a repeated root of the
    second plane is rational. All candidates are verified on the actual
    homogeneous surface and inside the retained trim.
    """
    if not p.trim or not hasattr(p.trim, "inside"):
        return False
    if any(l != h for l, h in (*a, *b)):
        # For collinear axis-aligned families, a point between the two
        # nearest ends lies strictly inside every chord, in either order.
        varying = [i for i, (x, y) in enumerate(zip(a, b)) if x != y or x[0] != x[1]]
        if len(varying) != 1:
            return False
        j = varying[0]
        if a[j][0] > b[j][1]:
            a, b = b, a
        if a[j][1] >= b[j][0]:
            return False
        a = [(hi, hi) for _, hi in a]
        b = [(lo, lo) for lo, _ in b]
    origin = [Q(x) for x, _ in a]
    d = [Q(u) - x for x, (u, _) in zip(origin, b)]
    k = max(range(3), key=lambda i: abs(d[i]))
    if not d[k]:
        return False

    def residual(q, i):
        return (q[i] - origin[i] * q[3]) * d[k] - (q[k] - origin[k] * q[3]) * d[i]

    def evaluate(row, t):
        while len(row) > 1:
            row = [
                tuple(x + t * (y - x) for x, y in zip(l, r))
                for l, r in zip(row, row[1:])
            ]
        return row[0]

    def candidates(rows):
        yield Q(1, 2)
        for row in rows:
            for i in range(3):
                if i == k:
                    continue
                f = [residual(q, i) for q in row]
                if len(f) == 2 or (len(f) == 3 and f[0] + f[2] == 2 * f[1]):
                    if f[0] != f[-1]:
                        yield f[0] / (f[0] - f[-1])
                elif len(f) == 3 and f[1] ** 2 == f[0] * f[2]:
                    yield (f[0] - f[1]) / (f[0] - 2 * f[1] + f[2])

    l, r, s, t = p.uv
    for flip, net in ((False, p.net), (True, list(zip(*p.net)))):
        for v in set(candidates(net)):
            if not 0 <= v <= 1:
                continue
            curve = [evaluate(row, v) for row in net]
            for u in set(candidates([curve])):
                if not 0 <= u <= 1:
                    continue
                q = evaluate(curve, u)
                if any(residual(q, i) for i in range(3)):
                    continue
                if not 0 < (q[k] / q[3] - origin[k]) / d[k] < 1:
                    continue
                x, y = (v, u) if flip else (u, v)
                x, y = l + x * (r - l), s + y * (t - s)
                if p.trim.inside((x, x, y, y)):
                    if evidence is not None:
                        evidence["uvRegions"] = [list(map(str, (x, x, y, y)))]
                    return True
    # Use elimination for smaller zero-dimensional systems and a
    # bounded real feasibility check for shared components or larger nets.
    if len(p.net) * len(p.net[0]) <= 64 and algebraic_contact(
        p, origin, d, k, evidence
    ):
        return True
    return contact_witness(p, origin, d, k, evidence)


def boundary_crossing(a, b, patches, remaining):
    """Only an intersection in the retained part of a face blocks a chord."""
    envelope = [(min(x, u), max(y, v)) for (x, y), (u, v) in zip(a, b)]

    def visit(p, depth):
        if remaining[0] <= 0 or any(
            r < x or l > y for (l, r), (x, y) in zip(p.box, envelope)
        ):
            return False
        remaining[0] -= 1
        if p.trim and hasattr(p.trim, "inside"):
            if p.trim(p.uv):
                return False
            retained = p.trim.inside(p.uv)
        elif p.exclude and hasattr(p.exclude, "inside"):
            if p.exclude(p.box):
                return False
            retained = p.exclude.inside(p.box)
        else:
            return False
        if depth == 12 and fixed_chord_contact(p, a, b):
            return True
        if retained and transverse_hit(p, a, b):
            return True
        if not depth:
            return False
        return any(visit(child, depth - 1) for child in p.trim_children)

    return any(visit(p, 12) for p in patches if isinstance(p, Patch))


def proven_void(a, b, patches, threshold, remaining):
    """One exterior section rules out every material chord in this family."""

    def sections():
        for k in (4, 2, 6, 1, 7, 3, 5):
            yield Q(k, 8)
        # Locate additional sections between possible boundary crossings.
        # Their location alone proves nothing about the material side.
        yield from clear_parameters(a, b, patches, remaining)

    for t in sections():
        if remaining[0] <= 0:
            break
        if exterior_section(a, b, patches, threshold, remaining, t):
            return True
        for axis, ((x, y), (u, v)) in enumerate(zip(a, b)):
            if remaining[0] <= 0:
                return False
            if (x, y) == (u, v) or (x == y and u == v):
                continue
            cut = plane_cut(a, b, axis, ((1 - t) * (x + y) + t * (u + v)) / 2)
            if cut and exterior_box(
                cut[0], patches, (cut[1] * threshold) ** 2, remaining
            ):
                return True
    return False


def cover_void(a, b, patches, threshold, remaining, depth=5, *, trace=None):
    """Cover independent endpoint boxes by exterior sections at different t.

    No assumption on shell convexity. Each child covers a closed half of
    one endpoint interval. The closest-boundary test includes every shell.
    """
    if remaining[0] <= 0:
        return False
    remaining[0] -= 1
    if norm_lower([sub(x, y) for x, y in zip(a, b)]) >= square(threshold):
        if trace is not None:
            trace.append("distance")
        return True
    for k in (4, 2, 6, 1, 7, 3, 5):
        if remaining[0] <= 0:
            return False
        if exterior_section(a, b, patches, threshold, remaining, Q(k, 8)):
            if trace is not None:
                trace.append(str(Q(k, 8)))
            return True
    if not depth:
        return False
    boxes = [*a, *b]
    # Prefer intervals that move the section along the chord instead of
    # repeatedly splitting a broad tangential direction.
    weight = [abs(sum(x) - sum(y)) for x, y in zip(a, b)]
    i = max(
        range(6),
        key=lambda j: (boxes[j][1] - boxes[j][0]) * (weight[j % 3] + threshold / 8),
    )
    l, r = boxes[i]
    if l == r:
        return False
    mid = (Q(l) + Q(r)) / 2
    for interval in ((l, mid), (mid, r)):
        boxes[i] = interval
        if not cover_void(
            boxes[:3], boxes[3:], patches, threshold, remaining, depth - 1, trace=trace
        ):
            return False
    return True


def certify(
    patches,
    minimum,
    budget=100000,
    *,
    oblique=False,
    inward=False,
    material=False,
    classify=False,
):
    threshold = Q(minimum)
    if not patches or threshold <= 0:
        raise ValueError("positive threshold and surface required")
    count = 0
    excluded = exterior = void_pairs = 0
    voids = getattr(patches, "voids", {}) if material else {}

    cells = getattr(patches, "cells", []) if material else []
    affine = getattr(patches, "affine_cells", []) if material else []
    if classify and (not material or not hasattr(patches, "solid")):
        raise ValueError("OCCT classification needs a loaded solid and material chords")
    remaining = [500000]
    classified = annular = 0
    incident = 0
    regular = material and hasattr(patches, "solid")
    cone_budget = [500000]
    intersection_budget = [4096]
    intersections = 0
    nearest_budget = [50000]
    cover_budget = [24000]
    gap_budget = [16000]
    covers = []
    early_budget = [40000]
    sections = []
    nearest = crossing = rings = projections = 0
    current_pair = None
    families = []

    def coverage(complete):
        return dict(
            complete=complete,
            patches=len(patches),
            rootPairs=len(patches) * (len(patches) + 1) // 2,
            familyChecks=families,
            exteriorCovers=covers,
            exteriorSections=sections,
            affineCavities=len(affine),
            trimWires=getattr(patches, "trim_wires", []),
        )

    def check(a, b):
        nonlocal projections, incident, nearest, current_pair, intersections
        current_pair = (a, b)
        nonlocal annular, classified, count, excluded, exterior, void_pairs, crossing, rings
        if count >= budget:
            raise ValueError("pair budget")
        count += 1
        # A chord of one convex cavity stays inside its closure. Its
        # open segment cannot lie entirely in the material interior.
        if a.face in voids and voids[a.face] == voids.get(b.face):
            void_pairs += 1
            return
        delta = [sub(x, y) for x, y in zip(a.box, b.box)]
        if norm_lower(delta) >= square(threshold):
            return
        # Compare signed dot to -1/2 or -1/4 times the normal magnitudes.
        lo = sum(mul(x, y)[0] for x, y in zip(a.normal, b.normal))

        def normal_length(p):
            if isinstance(p, RoundPatch):
                return max(norm_lower(p.normal), p.frame_lower)
            return norm_lower(p.normal)

        if (16 if oblique else 4) * square(min(0, lo)) < normal_length(
            a
        ) * normal_length(b):
            return

        if (
            isinstance(a, Patch)
            and isinstance(b, Patch)
            and (
                all(lo == hi for lo, hi in a.normal)
                or all(lo == hi for lo, hi in b.normal)
            )
            and projected_cones(a.rays, b.rays, oblique)
        ):
            return
        if separated_hulls(a, b, threshold):
            projections += 1
            return

        # A path in the material cannot go between the inner/outer
        # cylindrical walls without crossing the annular gap or a cap.
        # On one cylinder opposite normals imply chord² >= 2.5 r².
        # Cap-side normals are orthogonal, opposite caps separated by height.
        annuli = getattr(patches, "annuli", {})
        if material and a.face in annuli and annuli[a.face] == annuli.get(b.face):
            _, radius, height = annuli[a.face]
            if threshold <= height and 2 * threshold**2 <= 5 * radius**2:
                annular += 1
                return
        if material and a.face == b.face and a.face in getattr(patches, "rings", {}):
            # On a complete embedded ring torus p = R e + r n. For opposed
            # normals |(n1+n2)/2| <= sqrt(3/8) < 2/3. The radial directions
            # satisfy sin(theta/2) <= chord/(2*(R-r)). Thus the midpoint of
            # the two centerline points is at most R sin²(theta/2) from
            # the centerline. A further r/3 leaves the chord inside the void.
            R, r = patches.rings[a.face]
            if 3 * R * threshold**2 <= 4 * r * (R - r) ** 2:
                rings += 1
                return
        if cells and (
            in_cavity(a.box, b.box, cells) or cuts_void_cell(a.box, b.box, cells)
        ):
            crossing += 1
            return
        for dual, local_cells in affine:
            x, y = wall_frame.local_box(a, dual), wall_frame.local_box(b, dual)
            if in_cavity(x, y, local_cells) or cuts_void_cell(x, y, local_cells):
                crossing += 1
                return
        # delta = a-b. A material chord must enter the selected tangent
        # halfspace at each end. At nonsmooth points this is a restricted
        # definition, so it is only enabled by explicit request.
        if inward and (
            sum(mul(d, n)[1] for d, n in zip(delta, a.normal)) < 0
            or sum(mul(d, n)[0] for d, n in zip(delta, b.normal)) > 0
        ):
            exterior += 1
            return
        for patch in (a, b):
            if (
                isinstance(patch, RoundPatch)
                and patch.trim
                and patch.trim(tuple(map(Q, patch.uv)))
            ):
                excluded += 1
                return
            if isinstance(patch, Patch) and (
                (patch.exclude and patch.exclude(patch.box))
                or (patch.trim and patch.trim(patch.uv))
            ):
                excluded += 1
                return

        # Oblique bilinear faces have overlapping axis-aligned enclosures.
        # Resolve the endpoint family before recursively cutting both surfaces.
        if (
            regular
            and early_budget[0] > 0
            and a.face != b.face
            and a.depth + b.depth == 0
            and all(
                isinstance(q, Patch)
                and len(q.net) == len(q.net[0]) == 2
                and all(x < y for x, y in q.box)
                for q in (a, b)
            )
        ):
            trace = []
            if cover_void(a.box, b.box, patches, threshold, early_budget, trace=trace):
                covers.append([a.face, b.face])
                sections.append(trace)
                nearest += 1
                return
        if (
            regular
            and cone_budget[0] > 0
            and (
                outward_family(a, b, patches, cone_budget, threshold)
                or outward_family(b, a, patches, cone_budget, threshold)
            )
        ):
            incident += 1
            return

        if (
            classify
            and remaining[0] > 0
            and crosses_void(a.box, b.box, patches, remaining)
        ):
            classified += 1
            return

        # Split the less resolved normal cone first. A long cylinder has
        # constant normals along its axis.
        def priority(p):
            if isinstance(p, RoundPatch):
                a1, b1, c1, d1 = p.uv
                return max((b1 - a1) * p.radius, p.axial_span)
            return p.size

        if priority(a) < priority(b):
            a, b = b, a
        if a.depth >= 12 and isinstance(a, Patch) and isinstance(b, Patch):
            # Nonnegative generators imply nonnegative dots everywhere,
            # including at the limits of trimmed regular patches.
            if (
                a.rays
                and b.rays
                and all(
                    sum(x * y for x, y in zip(u, v)) >= 0
                    for u in a.rays
                    for v in b.rays
                )
            ):
                return
            if common_cap(a.rays, b.rays, oblique) or projected_cones(
                a.rays, b.rays, oblique
            ):
                return
        if (
            regular
            and a.depth >= 14
            and b.depth >= 8
            and nearest_budget[0] > 0
            and proven_void(a.box, b.box, patches, threshold, nearest_budget)
        ):
            nearest += 1
            return
        if (
            regular
            and a.depth >= 18
            and intersection_budget[0] > 0
            and boundary_crossing(a.box, b.box, patches, intersection_budget)
        ):
            intersections += 1
            return
        if regular and a.depth >= 20 and len(families) < 4:
            from wall_family import inspect

            trial = inspect(patches, a.box, b.box, limit=3)
            families.append(trial)
            if trial["proven"]:
                intersections += 1
                return
        trace = []
        if (
            regular
            and a.depth >= 20
            and cover_budget[0] > 0
            and cover_void(a.box, b.box, patches, threshold, cover_budget, trace=trace)
        ):
            covers.append([a.face, b.face])
            sections.append(trace)
            nearest += 1
            return
        if regular and a.depth >= 24 and gap_budget[0] > 0:
            from wall_family import adaptive_gap

            t = adaptive_gap(patches, a.box, b.box, gap_budget)
            if t is not None:
                covers.append([a.face, b.face])
                sections.append([str(t)])
                nearest += 1
                return
        if a.depth >= 24:
            raise ValueError(f"unresolved faces {a.face}, {b.face}")
        if a is b:
            for x, y in combinations_with_replacement(a.children, 2):
                check(x, y)
        else:
            for child in a.children:
                check(child, b)

    try:
        # Exact sweep-and-prune. Positive hull boxes include the whole patch.
        axis = max(
            range(3),
            key=lambda i: max(p.box[i][1] for p in patches)
            - min(p.box[i][0] for p in patches),
        )
        ordered = sorted(patches, key=lambda p: p.box[axis][0])
        for i, a in enumerate(ordered):
            end = a.box[axis][1] + threshold
            for j in range(i, len(ordered)):
                b = ordered[j]
                if j != i and b.box[axis][0] >= end:
                    break
                if any(
                    lo2 - hi >= threshold or lo - hi2 >= threshold
                    for (lo, hi), (lo2, hi2) in zip(a.box, b.box)
                ):
                    continue
                check(a, b)
    except ValueError as exc:
        import math

        regions = [
            dict(
                face=p.face,
                depth=p.depth,
                uv=list(
                    map(
                        str,
                        (
                            p.uv
                            if p.uv is not None
                            else getattr(patches, "face_uv", {}).get(p.face, ())
                        ),
                    )
                )
                or None,
                uvScope="patch" if p.uv is not None else "face",
                boxMm=[
                    [
                        math.nextafter(float(lo), -math.inf),
                        math.nextafter(float(hi), math.inf),
                    ]
                    for lo, hi in p.box
                ],
            )
            for p in current_pair or ()
        ]
        return dict(
            status="unresolved",
            reason=str(exc),
            pairs=count,
            stoppedAt=regions,
            **coverage(False),
        )
    return dict(
        status="certified",
        lowerMm=float(threshold),
        pairs=count,
        **coverage(True),
        trimExclusions=excluded,
        trimJoinGuardUv=float(TRIM_JOIN_UV),
        guardedTrimJoins=sum(
            getattr(f, "joins", 0) for f in set(p.trim for p in patches)
        ),
        inwardOnly=inward,
        materialOnly=material,
        incidentNormalExclusions=incident,
        closestBoundaryExclusions=nearest,
        intersectionExclusions=intersections,
        convexVoidExclusions=void_pairs,
        convexVoidFaces=voids,
        annularExclusions=annular,
        occtClassifiedPairs=classified,
        conditionalOnOcctSide=classified > 0,
        torusVoidExclusions=rings,
        obliqueHullExclusions=projections,
        nonconvexCells=len(cells) + sum(len(c) for _, c in affine),
        nonconvexExclusions=crossing,
        exteriorExclusions=exterior,
        scope="analytic round and exported rational Bezier surfaces",
        maximumNormalCosine=-0.25 if oblique else -0.5,
    )


@lru_cache(maxsize=256)
def frame_bound(x, y, z):
    v = [tuple(map(Q, a)) for a in (x, y, z)]
    gram = [[sum(i * j for i, j in zip(a, b)) for b in v] for a in v]
    return max(
        Q(0),
        min(
            row[i] - sum(abs(q) for j, q in enumerate(row) if j != i)
            for i, row in enumerate(gram)
        ),
    )


class RoundPatch:
    """Regular radial normals, including limits at the poles of a sphere."""

    def __init__(self, geom, face, reverse, uv, depth=0, trim=None):
        self.trim = trim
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
        if geom.DynamicType().Name() == "Geom_SurfaceOfLinearExtrusion":
            self.elliptic_extrusion(geom.BasisCurve(), u, v)
            return
        ax = geom.Position()
        self.ball = geom.DynamicType().Name() == "Geom_SphericalSurface"
        x, y, z = (
            ax.XDirection().Coord(),
            ax.YDirection().Coord(),
            ax.Direction().Coord(),
        )
        # Direction coefficients on an analytic round surface lie on
        # the unit sphere. A componentwise box across a quadrant contains
        # the origin; instead bound the Gram matrix of the imported frame.
        self.frame_lower = frame_bound(x, y, z)
        radial = [iv.cos(u) * a + iv.sin(u) * b for a, b in zip(x, y)]
        self.torus = geom.DynamicType().Name() == "Geom_ToroidalSurface"
        center = [iv.mpf(o) for o in ax.Location().Coord()]
        cone = geom.DynamicType().Name() == "Geom_ConicalSurface"
        if cone:
            angle = iv.mpf(geom.SemiAngle())
            radius = geom.RefRadius() + v * iv.sin(angle)
            if radius.a < 0:
                raise ValueError("cone apex or negative radius")
            self.radius = float(radius.b)
            center = [
                o + v * iv.cos(angle) * b + radius * a
                for o, a, b in zip(center, radial, z)
            ]
            radial = [iv.cos(angle) * a - iv.sin(angle) * b for a, b in zip(radial, z)]
        elif self.torus:
            if geom.MajorRadius() <= geom.MinorRadius():
                raise ValueError("singular torus")
            center = [o + a * geom.MajorRadius() for o, a in zip(center, radial)]
            self.radius = geom.MinorRadius()
        else:
            self.radius = geom.Radius()
        if self.ball or self.torus:
            radial = [iv.cos(v) * a + iv.sin(v) * b for a, b in zip(radial, z)]
        # A cylinder has constant normal along its axis, but chords across
        # skew fillets still depend on axial position. Resolve the angle
        # first, then let either physical span drive subdivision.
        self.axial_span = (uv[3] - uv[2]) * (
            self.radius
            if self.ball or self.torus
            else int(trim is not None or cone or self.depth >= 3)
        )
        sign = 1 if ax.Direct() != reverse else -1

        def interval(t):
            # Keep both endpoints as exact dyadic fractions.
            return tuple((-1) ** s * mant * Q(2) ** e for s, mant, e, _ in t._mpi_)

        self.normal = [interval(sign * a) for a in radial]
        self.box = [
            interval(
                o
                if cone
                else a * self.radius + o + (0 if self.ball or self.torus else v * b)
            )
            for a, o, b in zip(radial, center, z)
        ]
        self.size = max(b - a for a, b in self.box)

    def elliptic_extrusion(self, curve, u, v):
        """Bound the original conic, including arbitrary extrusion directions."""
        from mpmath import iv

        axis = curve.Position()
        a, b = curve.MajorRadius(), curve.MinorRadius()
        x, y = axis.XDirection().Coord(), axis.YDirection().Coord()
        d = self.geom.Direction().Coord()
        c = axis.Location().Coord()

        def interval(t):
            return tuple((-1) ** s * mant * Q(2) ** e for s, mant, e, _ in t._mpi_)

        self.box = [
            interval(iv.mpf(o) + iv.cos(u) * a * i + iv.sin(u) * b * j + v * k)
            for o, i, j, k in zip(c, x, y, d)
        ]
        tangent = [-iv.sin(u) * a * i + iv.cos(u) * b * j for i, j in zip(x, y)]
        sign = -1 if self.reverse else 1
        self.normal = [
            interval(sign * (tangent[i] * d[j] - tangent[j] * d[i]))
            for i, j in [(1, 2), (2, 0), (0, 1)]
        ]
        self.frame_lower = Q(0)
        self.radius = a
        # An endpoint repair must not force axial splitting before the
        # angular normal cone has separated. The unsplit axial range
        # remains in the enclosure and in every trim test.
        self.axial_span = (
            (self.uv[3] - self.uv[2])
            if self.trim and not getattr(self.trim, "joins", 0)
            else 0
        )
        self.ball = self.torus = False
        self.size = max(hi - lo for lo, hi in self.box)

    @cached_property
    def children(self):
        a, b, c, d = self.uv
        if (b - a) * self.radius >= self.axial_span:
            mid = (a + b) / 2
            regions = [(a, mid, c, d), (mid, b, c, d)]
        else:
            mid = (c + d) / 2
            regions = [(a, b, c, mid), (a, b, mid, d)]
        return [
            RoundPatch(
                self.geom, self.face, self.reverse, uv, self.depth + 1, self.trim
            )
            for uv in regions
        ]


class StepPatches(list):
    def __init__(self):
        super().__init__()
        self.voids = {}
        self.cells = []
        self.affine_cells = []
        self.trim_wires = []
        self.face_uv = {}
        self.rings = {}
        self.annuli = {}


def convex_cavity(shell):
    """Check convexity on the exported closed shell, with no near-plane snap."""
    if not shell.Closed() or not shell.isValid():
        return False
    faces = shell.Faces()
    if len(faces) == 1 and faces[0].geomType() == "SPHERE":
        return True
    if not 4 <= len(faces) <= 128 or any(
        f.geomType() != "PLANE" or any(e.geomType() != "LINE" for e in f.Edges())
        for f in faces
    ):
        return False

    def points(s):
        return [tuple(map(Q, v.toTuple())) for v in s.Vertices()]

    vertices = points(shell)
    if len(vertices) > 512:
        return False
    for face in faces:
        vs = points(face)
        if len(vs) < 3:
            return False

        def diff(p):
            return [x - y for x, y in zip(p, vs[0])]

        a = diff(vs[1])
        for v in vs[2:]:
            b = diff(v)
            n = [a[i] * b[j] - a[j] * b[i] for i, j in [(1, 2), (2, 0), (0, 1)]]
            if any(n):
                break
        if not any(n):
            return False

        def plane(p):
            return sum(x * y for x, y in zip(n, diff(p)))

        if any(plane(v) for v in vs):
            return False
        signs = [plane(v) for v in vertices]
        if not (min(signs) == 0 < max(signs) or min(signs) < 0 == max(signs)):
            return False
    return True


def annulus(shell):
    """Complete nested parallel cylindrical walls joined by two annular planes."""
    from OCP.BRepAdaptor import BRepAdaptor_Surface, BRepAdaptor_Curve

    fs = shell.Faces()
    sides = [f for f in fs if f.geomType() == "CYLINDER"]
    ends = [f for f in fs if f.geomType() == "PLANE"]
    if (
        not shell.isValid()
        or not shell.Closed()
        or len(fs) != 4
        or len(sides) != 2
        or len(ends) != 2
    ):
        return None
    cylinders = [BRepAdaptor_Surface(f.wrapped).Cylinder() for f in sides]
    radii = set(c.Radius() for c in cylinders)
    if len(radii) != 2:
        return None
    axis = tuple(abs(v) for v in cylinders[0].Axis().Direction().Coord())
    if 1 not in axis or axis.count(0) != 2:
        return None
    k = axis.index(1)

    def radial(p):
        return tuple(x for j, x in enumerate(p.Coord()) if j != k)

    centers = {c.Radius(): radial(c.Location()) for c in cylinders}
    a, b = centers.values()
    if (
        sum((Q(x) - Q(y)) ** 2 for x, y in zip(a, b))
        >= (Q(max(radii)) - Q(min(radii))) ** 2
    ):
        return None
    if any(
        radial(c.Location()) != centers[c.Radius()]
        or abs(c.Axis().Direction().Coord()[k]) != 1
        for c in cylinders
    ):
        return None
    for f in sides:
        if sorted(e.geomType() for e in f.Edges()) != ["CIRCLE", "CIRCLE", "LINE"]:
            return None
    heights = []
    for f in ends:
        edges = f.Edges()
        if len(edges) != 2 or any(
            e.geomType() != "CIRCLE" or not e.IsClosed() for e in edges
        ):
            return None
        circles = [BRepAdaptor_Curve(e.wrapped).Circle() for e in edges]
        if {c.Radius() for c in circles} != radii or any(
            radial(c.Location()) != centers[c.Radius()]
            or abs(c.Axis().Direction().Coord()[k]) != 1
            for c in circles
        ):
            return None
        z = {c.Location().Coord()[k] for c in circles}
        if len(z) != 1:
            return None
        heights.append(Q(z.pop()))
    return Q(min(radii)), abs(heights[0] - heights[1])


def cavity_cells(shell, axes_frame=None):
    """Closed cells inside an orthogonal polyhedral cavity by exact ray parity."""
    from itertools import product

    if not shell.Closed() or not shell.isValid():
        return []
    pts = [wall_frame.vertex(v, axes_frame) for v in shell.Vertices()]
    if not pts or len(pts) > 256:
        return []
    axes = [sorted(set(x)) for x in zip(*pts)]
    if (
        any(len(a) < 2 for a in axes)
        or len(axes[0]) * len(axes[1]) * len(axes[2]) > 4096
    ):
        return []
    walls = []
    for f in shell.Faces():
        if f.geomType() != "PLANE":
            return []
        edges = []
        for e in f.Edges():
            vs = [wall_frame.vertex(v, axes_frame) for v in e.Vertices()]
            if (
                e.geomType() != "LINE"
                or len(vs) != 2
                or sum(x != y for x, y in zip(*vs)) != 1
            ):
                return []
            edges.append(vs)
        flat = [i for i in range(3) if len({v[i] for edge in edges for v in edge}) == 1]
        if len(flat) != 1:
            return []
        if flat[0] == 0:
            walls.append((edges[0][0][0], edges))
    cells = []
    for (y0, y1), (z0, z1) in product(*(zip(a, a[1:]) for a in axes[1:])):
        y, z = (y0 + y1) / 2, (z0 + z1) / 2
        hits = sorted(
            x
            for x, edges in walls
            if sum((p[2] > z) != (q[2] > z) and p[1] > y for p, q in edges) % 2
        )
        if len(hits) % 2 or len(hits) != len(set(hits)):
            return []
        for lo, hi in zip(hits[::2], hits[1::2]):
            cells.append(((lo, hi), (y0, y1), (z0, z1)))
    return cells


def covered(box, cells, budget):
    budget[0] -= 1
    if budget[0] < 0:
        return False
    hits = []
    for cell in cells:
        if any(l > q or r < p for (l, r), (p, q) in zip(cell, box)):
            continue
        if all(l <= p <= q <= r for (l, r), (p, q) in zip(cell, box)):
            return True
        hits.append(cell)
    if len(hits) < 2:
        return False
    for axis, (low, high) in enumerate(box):
        cuts = sorted({t for cell in hits for t in cell[axis] if low < t < high})
        if cuts:
            cut = cuts[len(cuts) // 2]
            before, after = list(box), list(box)
            before[axis] = (low, cut)
            after[axis] = (cut, high)
            return covered(before, hits, budget) and covered(after, hits, budget)
    return False


def in_cavity(a, b, cells):
    # Clip the entire affine family of chord boxes against each void cell.
    # Solve all six linear inequalities for the same interior parameter.
    # No fixed sampling grid can detect every thin off-centre cavity.
    for cell in cells:
        start, end = Q(0), Q(1)
        for (x, y), (u, v), (lo, hi) in zip(a, b, cell):
            for slope, rhs in ((x - u, x - lo), (v - y, hi - y)):
                if slope > 0:
                    end = min(end, Q(rhs) / slope)
                elif slope < 0:
                    start = max(start, Q(rhs) / slope)
                elif rhs < 0:
                    start = Q(2)
            if start > end:
                break
        if start <= end and end > 0 and start < 1:
            return True
    # These extra tests cover boxes straddling multiple cells.
    for i in (2, 1, 3):
        box = [
            ((i * x + (4 - i) * u) / 4, (i * y + (4 - i) * v) / 4)
            for (x, y), (u, v) in zip(a, b)
        ]
        if covered(box, cells, [128]):
            return True
    return False


def rectangles(face, face_id, grid, axes_frame=None):
    """Partition an axis-aligned polygon into closed, material-side rectangles."""
    edges = [
        [wall_frame.vertex(v, axes_frame) for v in e.Vertices()] for e in face.Edges()
    ]
    if not edges or any(len(p) != 2 for p in edges):
        raise ValueError("degenerate polygon")
    limits = bounds([v for e in edges for v in e])
    (k,) = [i for i, (a, b) in enumerate(limits) if a == b]
    u, v = (k + 1) % 3, (k + 2) % 3
    normal = face.normalAt().toTuple()
    orientation = wall_frame.dot(normal, axes_frame[1][k]) if axes_frame else normal[k]
    if not orientation:
        raise ValueError("unresolved polygon orientation")
    reverse = orientation < 0

    def point(x, y):
        p = [Q(0)] * 3
        p[k] = limits[k][0]
        p[u] = x
        p[v] = y
        world = (
            wall_frame.transform(tuple(zip(*axes_frame[0])), p)
            if axes_frame
            else tuple(p)
        )
        return world + (Q(1),)

    result = []
    for x0, x1 in zip(grid[u], grid[u][1:]):
        x = (x0 + x1) / 2
        for y0, y1 in zip(grid[v], grid[v][1:]):
            y = (y0 + y1) / 2
            if sum((a[v] > y) != (b[v] > y) and a[u] > x for a, b in edges) % 2:
                net = [[point(s, t) for t in (y0, y1)] for s in (x0, x1)]
                rect = Patch(net, face_id, reverse)
                rect.retained_rectangle = True
                result.append(rect)
    if not result:
        raise ValueError("empty trim")
    return result


def extrusion_patches(face, geom, face_id, reverse, uv):
    """Rational tensor product of the generating curve and the extrusion interval."""
    from OCP.GeomConvert import GeomConvert_BSplineCurveToBezierCurve

    curve = geom.BasisCurve()
    if curve.DynamicType().Name() == "Geom_Ellipse":
        return [RoundPatch(geom, face_id, reverse, uv, trim=uv_exclusion(face))]
    if curve.DynamicType().Name() not in ("Geom_BSplineCurve", "Geom_BezierCurve"):
        return None
    if curve.IsPeriodic():
        return None
    trim = uv_exclusion(face)
    if curve.DynamicType().Name() == "Geom_BSplineCurve":
        if curve.NbKnots() > 4096:
            raise ValueError("extrusion budget")
        if (
            curve.Multiplicity(1) != curve.Degree() + 1
            or curve.Multiplicity(curve.NbKnots()) != curve.Degree() + 1
        ):
            return None
        pieces = GeomConvert_BSplineCurveToBezierCurve(curve)
        if pieces.NbArcs() != curve.NbKnots() - 1:
            return None
        spans = [
            (pieces.Arc(i), curve.Knot(i), curve.Knot(i + 1))
            for i in range(1, pieces.NbArcs() + 1)
        ]
    else:
        spans = [(curve, curve.FirstParameter(), curve.LastParameter())]
    direction = tuple(map(Q, geom.Direction().Coord()))
    low, high = map(Q, uv[2:])
    result = []
    for arc, a, b in spans:
        net = []
        for i in range(1, arc.NbPoles() + 1):
            w = Q(arc.Weight(i))
            if w <= 0:
                raise ValueError("extrusion weight")
            pole = tuple(map(Q, arc.Pole(i).Coord()))
            net.append(
                [
                    tuple(w * (x + t * d) for x, d in zip(pole, direction)) + (w,)
                    for t in (low, high)
                ]
            )
        result.append(
            Patch(net, face_id, reverse, trim=trim, uv=(Q(a), Q(b), low, high))
        )
    return result


def span_bases(count, degree, knots, mults, periodic):
    """Bézier ordinates from the polar form of a B-spline on each active span.

    OCCT's periodic representation stores the first pole once. Extend both
    knot tails using the *exact* period instead of floating point padding.
    Neither end of a non-periodic curve has to be clamped.
    """
    if (
        not 1 <= degree <= 25
        or len(knots) < 2
        or len(knots) != len(mults)
        or any(x >= y for x, y in zip(knots, knots[1:]))
        or any(n < 1 or n > degree for n in mults[1:-1])
        or not (1 <= mults[0] <= degree + 1 and 1 <= mults[-1] <= degree + 1)
    ):
        raise ValueError("unsupported knot vector")
    t = [k for k, n in zip(knots, mults) for _ in range(n)]
    end = count
    if periodic:
        if mults[0] != mults[-1] or mults[0] > degree or len(t) - mults[-1] != count:
            raise ValueError("periodic knot vector")
        pad = degree + 1 - mults[0]
        period = knots[-1] - knots[0]
        end += pad
        t = [
            t[j % count] + (j // count) * period
            for j in range(-pad, count + degree + 1)
        ]
    if len(t) != end + degree + 1 or end <= degree:
        raise ValueError("incomplete pole sequence")
    for i in range(degree, end):
        a, b = t[i : i + 2]
        if a == b:
            continue
        coefficients = []
        for j in range(degree + 1):
            basis = [{k % count: Q(1)} for k in range(i - degree, i + 1)]
            for r, parameter in enumerate([a] * (degree - j) + [b] * j, 1):
                for k in range(i, i - degree + r - 1, -1):
                    f = (parameter - t[k]) / (t[k + degree + 1 - r] - t[k])
                    index = k - i + degree
                    x, y = basis[index - 1 : index + 1]
                    if f == 0:
                        basis[index] = x
                    elif f != 1:
                        basis[index] = {
                            h: (1 - f) * x.get(h, 0) + f * y.get(h, 0)
                            for h in x.keys() | y.keys()
                        }
            coefficients.append(basis[-1])
        yield a, b, coefficients


def exact_spline_patches(surface):
    """Exact rational conversion of imported binary64 poles, weights and knots."""
    s = surface
    u, v = s.UDegree(), s.VDegree()
    nu, nv = s.NbUKnots(), s.NbVKnots()
    if (
        (nu - 1) * (u + 1) * (nv - 1) * (v + 1) > 180000
        or s.NbUPoles() * s.NbVPoles() > 100000
        or (nu - 1) * u**4 + (nv - 1) * v**4 > 2000000
    ):
        raise ValueError("exact spline pole budget")

    def pole(i, j):
        w = Q(s.Weight(i, j))
        if w <= 0:
            raise ValueError("weight")
        return tuple(w * Q(x) for x in s.Pole(i, j).Coord()) + (w,)

    def evaluate(coef, values):
        if len(coef) == 1:
            return values[next(iter(coef))]
        return tuple(sum(f * values[i][k] for i, f in coef.items()) for k in range(4))

    rows = [
        [pole(i, j) for j in range(1, s.NbVPoles() + 1)]
        for i in range(1, s.NbUPoles() + 1)
    ]
    first = span_bases(
        len(rows),
        u,
        [Q(s.UKnot(i)) for i in range(1, nu + 1)],
        [s.UMultiplicity(i) for i in range(1, nu + 1)],
        s.IsUPeriodic(),
    )
    second = list(
        span_bases(
            len(rows[0]),
            v,
            [Q(s.VKnot(i)) for i in range(1, nv + 1)],
            [s.VMultiplicity(i) for i in range(1, nv + 1)],
            s.IsVPeriodic(),
        )
    )
    columns = list(zip(*rows))
    for a, b, us in first:
        span = [[evaluate(coef, col) for col in columns] for coef in us]
        for c, d, vs in second:
            yield [[evaluate(coef, row) for coef in vs] for row in span], (a, b, c, d)


class UnsupportedFace(ValueError):
    """A conversion failure before patch pairing has no opposing face yet."""

    def __init__(self, face, uv, kind):
        self.region = dict(face=face, uv=list(map(str, uv)), surface=kind)
        super().__init__(f"unsupported conversion: face {face}, UV {uv}")


def load_step(path, *, body=None, verified_orders=None):
    from OCP.GeomConvert import GeomConvert, GeomConvert_BSplineSurfaceToBezierSurface
    from OCP.Geom import Geom_RectangularTrimmedSurface
    from OCP.BRep import BRep_Tool
    from OCP.BRepTools import BRepTools
    from OCP.TopAbs import TopAbs_FORWARD, TopAbs_REVERSED

    if body is None:
        from wall_transfer import orders, traced_step

        body, reader = traced_step(path)
        verified_orders = orders(body, reader, inspected_only=True)
    if not body.isValid():
        raise ValueError("one valid solid required")
    patches = StepPatches()
    patches.solid = body.wrapped
    grids = {}
    faces = body.Faces()
    for i, shell in enumerate(body.Shells()):
        if not shell.isSame(body.outerShell()) and convex_cavity(shell):
            for member in shell.Faces():
                for j, f in enumerate(faces, 1):
                    if member.isSame(f):
                        patches.voids[j] = i
        elif not shell.isSame(body.outerShell()):
            members = shell.Faces()
            dims = annulus(shell)
            if dims:
                for j, f in enumerate(faces, 1):
                    if any(v.isSame(f) for v in members):
                        patches.annuli[j] = (i, *dims)
            if shell.Closed() and shell.isValid() and len(members) == 1:
                geom = BRep_Tool.Surface_s(members[0].wrapped)
                if geom.DynamicType().Name() == "Geom_ToroidalSurface":
                    R, r = Q(geom.MajorRadius()), Q(geom.MinorRadius())
                    if R > r > 0:
                        for j, f in enumerate(faces, 1):
                            if members[0].isSame(f):
                                patches.rings[j] = (R, r)
            cells = cavity_cells(shell)
            axes_frame = None
            if not cells and len(shell.Vertices()) <= 256:
                axes_frame = wall_frame.frame(shell)
                if axes_frame:
                    cells = cavity_cells(shell, axes_frame)
            if cells:
                if axes_frame:
                    patches.affine_cells.append((axes_frame[1], cells))
                else:
                    patches.cells.extend(cells)
                grid = [
                    sorted(set(map(Q, axis)))
                    for axis in zip(
                        *(wall_frame.vertex(v, axes_frame) for v in shell.Vertices())
                    )
                ]
                for j, f in enumerate(faces, 1):
                    if any(v.isSame(f) for v in shell.Faces()):
                        grids[j] = (grid, axes_frame)
    for face_id, face in enumerate(faces, 1):
        if len(patches) >= 4096:
            raise ValueError("patch budget")
        f = face.wrapped
        patches.face_uv[face_id] = tuple(BRepTools.UVBounds_s(f))
        if f.Orientation() not in (TopAbs_FORWARD, TopAbs_REVERSED):
            raise ValueError("orientation")
        if face_id in grids:
            patches.extend(rectangles(face, face_id, *grids[face_id]))
            if len(patches) > 4096:
                raise ValueError("patch budget")
            continue
        geom = BRep_Tool.Surface_s(f)
        if geom.DynamicType().Name() == "Geom_SurfaceOfLinearExtrusion":
            result = extrusion_patches(
                face,
                geom,
                face_id,
                f.Orientation() == TopAbs_REVERSED,
                BRepTools.UVBounds_s(f),
            )
            if result:
                patches.extend(result)
                if len(patches) > 4096:
                    raise ValueError("patch budget")
                continue
        if geom.DynamicType().Name() not in {
            "Geom_SurfaceOfLinearExtrusion",
            "Geom_SurfaceOfRevolution",
            "Geom_Plane",
            "Geom_CylindricalSurface",
            "Geom_ConicalSurface",
            "Geom_SphericalSurface",
            "Geom_ToroidalSurface",
            "Geom_BezierSurface",
            "Geom_BSplineSurface",
        }:
            raise UnsupportedFace(
                face_id, patches.face_uv[face_id], geom.DynamicType().Name()
            )
        if geom.DynamicType().Name() in {
            "Geom_SphericalSurface",
            "Geom_ToroidalSurface",
            "Geom_CylindricalSurface",
            "Geom_ConicalSurface",
        }:
            patches.append(
                RoundPatch(
                    geom,
                    face_id,
                    f.Orientation() == TopAbs_REVERSED,
                    BRepTools.UVBounds_s(f),
                    trim=uv_exclusion(
                        face,
                        audit=patches.trim_wires,
                        face_id=face_id,
                        verified_orders=verified_orders,
                    ),
                )
            )
            continue
        if geom.DynamicType().Name() == "Geom_BSplineSurface":
            # A seam may be represented by parameter values outside the
            # fundamental rectangle. Never discard it by testing just one lift.
            periods = (
                (
                    Q(geom.UKnot(geom.NbUKnots())) - Q(geom.UKnot(1))
                    if geom.IsUPeriodic()
                    else None
                ),
                (
                    Q(geom.VKnot(geom.NbVKnots())) - Q(geom.VKnot(1))
                    if geom.IsVPeriodic()
                    else None
                ),
            )
            graph = None
            if (
                not any(periods)
                and geom.NbUKnots() == geom.NbVKnots() == 2
                and len(face.Wires()) == 1
            ):
                graph = next(exact_spline_patches(geom))
            trim = uv_exclusion(
                face,
                periods,
                graph=graph,
                audit=patches.trim_wires,
                face_id=face_id,
                verified_orders=verified_orders,
            )
            if len(patches) + (geom.NbUKnots() - 1) * (geom.NbVKnots() - 1) > 4096:
                raise ValueError("patch budget")
            for net, uv in ([graph] if graph else exact_spline_patches(geom)):
                patches.append(
                    Patch(
                        net,
                        face_id,
                        f.Orientation() == TopAbs_REVERSED,
                        trim=trim,
                        uv=uv if trim else None,
                    )
                )
            continue
        exclude = None
        if geom.DynamicType().Name() == "Geom_Plane":
            exclude = polygon_exclusion(face)
            if exclude is None:
                # A planar cap with curved loops must retain its p-curves.
                # Build the exact affine map in their native parameters,
                # without reparametrizing a converted spline.
                trim = uv_exclusion(
                    face,
                    audit=patches.trim_wires,
                    face_id=face_id,
                    verified_orders=verified_orders,
                )
                if trim:
                    origin, x_axis, y_axis = [
                        tuple(map(Q, vec.Coord()))
                        for vec in (
                            geom.Location(),
                            geom.Position().XDirection(),
                            geom.Position().YDirection(),
                        )
                    ]
                    uv = tuple(map(Q, patches.face_uv[face_id]))

                    def plane_point(u, v):
                        return tuple(
                            o + u * x + v * y for o, x, y in zip(origin, x_axis, y_axis)
                        ) + (Q(1),)

                    net = [[plane_point(u, v) for v in uv[2:]] for u in uv[:2]]
                    patches.append(
                        Patch(
                            net,
                            face_id,
                            f.Orientation() == TopAbs_REVERSED,
                            trim=trim,
                            uv=uv,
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
                patches.append(
                    Patch(
                        net,
                        face_id,
                        f.Orientation() == TopAbs_REVERSED,
                        exclude=exclude,
                    )
                )
    return patches


if __name__ == "__main__":
    import json, sys

    try:
        result = certify(
            load_step(sys.argv[1]),
            float(sys.argv[2]),
            oblique="--oblique" in sys.argv,
            inward="--inward" in sys.argv,
            material="--material" in sys.argv,
            classify="--classify" in sys.argv,
        )
    except Exception as exc:
        result = dict(status="unresolved", reason=str(exc))
    print(json.dumps(result, allow_nan=False))
    if result["status"] != "certified":
        raise SystemExit(1)
