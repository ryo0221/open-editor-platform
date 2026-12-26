"""Directed Hausdorff enclosures for trimmed splines and closed rectangles.

Geometry here is exact rational input, independent of STEP, render meshes and
solver nodes. A rectangle can have one strictly interior open circular cut.
"""

from dataclasses import dataclass
from fractions import Fraction as Q
from itertools import product
from heapq import heappush, heappop
from math import isqrt, nextafter, inf

from line_setback import root
from deviation_spline import Spline
from wall_certificate import Patch


def sqrt_bounds(x):
    # A rational square can be exact even off the dyadic grid used by root.
    p, q = isqrt(x.numerator), isqrt(x.denominator)
    if p * p == x.numerator and q * q == x.denominator:
        a = Q(p, q)
        return a, a
    return root(x)


def outward(x, up):
    v = float(x)
    if (up and Q(v) < x) or (not up and Q(v) > x):
        return nextafter(v, inf if up else -inf)
    return v


def delta(x, a, b):
    return max(a - x, x - b, Q(0))


@dataclass(frozen=True)
class Rectangle:
    face: int
    box: tuple
    hole: tuple | None = None

    def __post_init__(self):
        object.__setattr__(self, "box", tuple((Q(a), Q(b)) for a, b in self.box))
        if self.hole is not None:
            center, radius = self.hole
            object.__setattr__(self, "hole", (tuple(map(Q, center)), Q(radius)))
        if len(self.box) != 3 or any(a > b for a, b in self.box) or len(self.axes) != 2:
            raise ValueError("expected nonempty axis-aligned rectangle")
        if self.hole:
            c, r = self.hole
            if (
                len(c) != 3
                or r <= 0
                or any(
                    not (a < x - r and x + r < b) if a != b else x != a
                    for x, (a, b) in zip(c, self.box)
                )
            ):
                raise ValueError("invalid disk")

    @property
    def axes(self):
        return [k for k, (a, b) in enumerate(self.box) if a != b]

    def patch(self):
        i, j = self.axes

        def control(u, v):
            return tuple(
                Q(axis[u if k == i else v if k == j else 0])
                for k, axis in enumerate(self.box)
            ) + (Q(1),)

        return Patch([[control(u, v) for v in range(2)] for u in range(2)], self.face)

    def radial2(self, p):
        c, _ = self.hole
        return sum((p[i] - c[i]) ** 2 for i in self.axes)

    def contains(self, p):
        # Called only with points on the source control rectangle.
        return not self.hole or self.radial2(p) >= self.hole[1] ** 2

    def lower2(self, p):
        d = sum(delta(x, a, b) ** 2 for x, (a, b) in zip(p, self.box))
        if self.hole:
            _, r = self.hole
            # The planar projection lies inside the disk only when it
            # already lies in the rectangle. Use an upper radius here.
            d += max(Q(0), r - sqrt_bounds(self.radial2(p))[1]) ** 2
        return d

    def upper2(self, box):
        # Max squared distance to the uncut rectangle over the entire box.
        d = sum(
            max(delta(x, a, b) for x in span) ** 2
            for span, (a, b) in zip(box, self.box)
        )
        if self.hole:
            c, r = self.hole
            nearest = sum(delta(c[i], *box[i]) ** 2 for i in self.axes)
            d += max(Q(0), r - sqrt_bounds(nearest)[0]) ** 2
        return d


def planar_children(face, patch, targets, align):
    if align:
        # A split across the full cell at a target boundary avoids a staircase
        # of dyadic cells on both sides of a non-dyadic seam.
        cuts = []
        for target in targets:
            if not isinstance(target, Rectangle):
                continue
            for i in face.axes:
                l, r = patch.box[i]
                for cut in target.box[i]:
                    if l < cut < r:
                        cuts.append((abs((cut - l) / (r - l) - Q(1, 2)), i, cut))
        if cuts:
            _, i, cut = min(cuts)
            a, b = patch.box[i]
            for interval in ((a, cut), (cut, b)):
                box = list(patch.box)
                box[i] = interval
                yield Rectangle(face.face, tuple(box)).patch()
            return
    yield from patch.children


def samples(face, patch):
    if isinstance(face, Spline):
        return list(face.samples(patch))
    points = set(product(*patch.box))
    points.add(tuple((a + b) / 2 for a, b in patch.box))
    return [(p, {}) for p in sorted(points) if face.contains(p)]


def distance2(p, box):
    return sum(delta(x, a, b) ** 2 for x, (a, b) in zip(p, box))


def far2(p, box):
    return sum(max(abs(x - a), abs(x - b)) ** 2 for x, (a, b) in zip(p, box))


def cell_info(p):
    cell = dict(face=p.face, boxExactMm=[[str(a), str(b)] for a, b in p.box])
    if p.uv:
        cell["uvExact"] = list(map(str, p.uv))
        if not p.trim.inside(p.uv):
            # If the trim intersects this cell, the entire image, including
            # any excess due to the conservative cover, fits this diameter.
            cell["boundaryBoxDiameterMm"] = outward(
                sqrt_bounds(sum((b - a) ** 2 for a, b in p.box))[1], True
            )
    return cell


class Targets:
    """Outer boxes give nearest-distance lower bounds. Only actual
    surface points may give upper bounds, never arbitrary control points."""

    def __init__(self, faces, align):
        self.planes = [t for t in faces if isinstance(t, Rectangle)]
        self.splines = [t for t in faces if isinstance(t, Spline)]
        self.leaves = {}
        self.near_cache = {}
        self.anchors = set()
        self.splits = 0
        self.align = align
        for t in self.splines:
            for p in t.roots:
                self.add(t, p)
        if self.splines and not self.anchors:
            raise ValueError("no verified target point")

    def add(self, t, p):
        if p.trim(p.uv):
            return
        self.leaves[p] = t
        self.anchors.update(x for x, _ in t.samples(p))

    def upper(self, face, p):
        caps = [Q(0) if face == t else t.upper2(p.box) for t in self.planes]
        if isinstance(face, Spline):
            for t in self.splines:
                cap = face.paired_upper(p, t)
                if cap is not None:
                    caps.append(cap)
        caps.extend(far2(x, p.box) for x in self.anchors)
        return min(caps)

    def nearest(self, x):
        # Child hulls lie in their parent. A minimum from a surviving
        # leaf cannot change when a different leaf is subdivided.
        hit = self.near_cache.get(x)
        if hit and (hit[1] is None or hit[1] in self.leaves):
            return hit
        d = min((t.lower2(x) for t in self.planes), default=None)
        chosen = None
        for p in self.leaves:
            v = distance2(x, p.box)
            if d is None or v < d:
                d, chosen = v, p
        if d is None:
            raise ValueError("empty target")
        if self.splines:
            self.near_cache[x] = (d, chosen)
        return d, chosen

    def refine(self, p, source):
        t = self.leaves.pop(p)
        # Matching trims share useful knot and hull limits. For a changed
        # domain keep balanced target boxes around the nearest boundary.
        shared = isinstance(source, Spline) and source.signature == t.signature
        for child in p.partition(self.align and shared):
            self.add(t, child)
        self.splits += 1


def directed(source, target, accuracy, budget, align=True):
    if (
        not source
        or not target
        or accuracy <= 0
        or not isinstance(budget, int)
        or budget < 0
    ):
        raise ValueError("invalid domain or refinement settings")
    heap = []
    serial = splits = 0
    best = None
    witness = None
    targets = Targets(target, align)

    def cover(face, patch, parent=None, points=None):
        nonlocal serial, best, witness
        if points is None:
            if isinstance(face, Spline) and patch.trim(patch.uv):
                return
            points = samples(face, patch)
            if not points and isinstance(face, Rectangle):
                return
        for x, meta in points:
            lower, _ = targets.nearest(x)
            if best is None or lower > best:
                best = lower
                witness = dict(face=face.face, pointExactMm=list(map(str, x)), **meta)
        upper = targets.upper(face, patch)
        if parent is not None:
            upper = min(upper, parent)
        serial += 1
        heappush(heap, (-upper, serial, face, patch, points, targets.splits))

    for face in source:
        for p in (face.roots if isinstance(face, Spline) else [face.patch()]):
            cover(face, p)
    if not heap or best is None:
        raise ValueError("no verified source point")
    while True:
        lo = sqrt_bounds(best)[0]
        hi = sqrt_bounds(-heap[0][0])[1]
        if hi < lo:
            raise ArithmeticError("inconsistent bounds")
        if hi - lo <= accuracy or splits + targets.splits >= budget:
            break
        neg, _, face, patch, points, revision = heappop(heap)
        if revision != targets.splits:
            cover(face, patch, -neg, points)
            continue
        chosen = None
        if targets.splines and points:
            # Tighten the nearest-distance proof for the most promising
            # witness before splitting the source. Old bounds remain valid.
            # Do not refine a nearest-point search much more accurately
            # than the current outer enclosure of the global maximum.
            goal = max(accuracy / 2, (hi - lo) / 4)
            threshold = (lo + goal) ** 2
            for x, _ in points:
                cap = min(
                    sum((a - b) ** 2 for a, b in zip(x, y)) for y in targets.anchors
                )
                lower, near = targets.nearest(x)
                if (
                    near is not None
                    and cap > threshold
                    and cap > (sqrt_bounds(lower)[0] + goal) ** 2
                ):
                    chosen = near
                    threshold = cap
        if chosen is not None:
            targets.refine(chosen, face)
            cover(face, patch, -neg, points)
        else:
            children = (
                patch.partition(align)
                if isinstance(face, Spline)
                else planar_children(face, patch, target, align)
            )
            for child in children:
                cover(face, child, -neg)
            splits += 1
        if not heap:
            raise ValueError("lost source coverage")
    pending, covered = [], []
    for neg, _, face, patch, _, _ in heap:
        cap = sqrt_bounds(-neg)[1]
        group = pending if cap > lo + accuracy else covered
        group.append(dict(**cell_info(patch), upperMm=outward(cap, True)))
    return dict(
        lowerMm=outward(lo, False),
        upperMm=outward(hi, True),
        lowerWitness=witness,
        coveredCells=len(heap),
        resolved=covered,
        targetCover=[cell_info(p) for p in targets.leaves],
        intervalExactMm=[str(lo), str(hi)],
        splits=splits + targets.splits,
        sourceSplits=splits,
        targetSplits=targets.splits,
        reason="split budget" if pending else None,
        unresolved=pending,
    )


def compare(before, after, *, accuracy_mm, tolerance_mm, budget, align=True):
    accuracy, tolerance = Q(accuracy_mm), Q(tolerance_mm)
    if tolerance < 0:
        raise ValueError("negative tolerance")
    try:
        f = directed(before, after, accuracy, budget, align)
        b = directed(after, before, accuracy, budget, align)
    except (ArithmeticError, ValueError) as exc:
        return dict(status="held", reason=str(exc))
    status = "held"
    if not f["unresolved"] and not b["unresolved"]:
        # Use the certified rational intervals. Outward binary64 bounds are
        # for display and can straddle a decimal threshold.
        bounds = [tuple(map(Q, v["intervalExactMm"])) for v in (f, b)]
        if all(hi <= tolerance for _, hi in bounds):
            status = "within"
        elif any(lo > tolerance for lo, _ in bounds):
            status = "exceeds"
    return dict(
        reason=(
            "split budget"
            if f["unresolved"] or b["unresolved"]
            else "tolerance inside interval" if status == "held" else None
        ),
        status=status,
        forward=f,
        reverse=b,
        accuracyMm=str(accuracy),
        toleranceMm=str(tolerance),
        budgetPerDirection=budget,
    )
