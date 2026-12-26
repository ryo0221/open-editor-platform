"""Directed Hausdorff enclosures for finite unions of closed rectangular faces.

Geometry here is exact rational input, independent of STEP, render meshes and
solver nodes. A rectangle can have one strictly interior open circular cut.
"""

from dataclasses import dataclass
from fractions import Fraction as Q
from itertools import product
from heapq import heappush, heappop
from math import nextafter, inf

from line_setback import root
from wall_certificate import Patch


def sqrt_bounds(x):
    a, b = root(x)
    return (a, a) if a * a == x else (a, b)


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


def directed(source, target, accuracy, budget):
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

    def cover(face, patch):
        nonlocal serial, best, witness
        box = patch.box
        points = set(product(*box))
        points.add(tuple((a + b) / 2 for a, b in box))
        if face.hole:
            # A convex disk containing all corners strictly contains the cell.
            points = {p for p in points if face.contains(p)}
            if not points:
                return
        for p in sorted(points):
            lower = min(t.lower2(p) for t in target)
            if best is None or lower > best:
                best = lower
                witness = dict(face=face.face, pointExactMm=list(map(str, p)))
        # Identical cuts need no refinement along the removed disk.
        upper = min(
            Q(0) if face.box == t.box and face.hole == t.hole else t.upper2(box)
            for t in target
        )
        serial += 1
        heappush(heap, (-upper, serial, face, patch))

    for face in source:
        cover(face, face.patch())
    while True:
        lo = sqrt_bounds(best)[0]
        hi = sqrt_bounds(-heap[0][0])[1]
        if hi < lo:
            raise ArithmeticError("inconsistent bounds")
        if hi - lo <= accuracy or splits >= budget:
            break
        _, _, face, patch = heappop(heap)
        for child in patch.children:
            cover(face, child)
        splits += 1
    pending, covered = [], []
    for neg, _, face, patch in heap:
        cap = sqrt_bounds(-neg)[1]
        group = pending if cap > lo + accuracy else covered
        group.append(
            dict(
                face=face.face,
                boxExactMm=[[str(a), str(b)] for a, b in patch.box],
                upperMm=outward(cap, True),
            )
        )
    return dict(
        lowerMm=outward(lo, False),
        upperMm=outward(hi, True),
        lowerWitness=witness,
        coveredCells=len(heap),
        resolved=covered,
        intervalExactMm=[str(lo), str(hi)],
        splits=splits,
        reason="split budget" if pending else None,
        unresolved=pending,
    )


def compare(before, after, *, accuracy_mm, tolerance_mm, budget):
    accuracy, tolerance = Q(accuracy_mm), Q(tolerance_mm)
    if tolerance < 0:
        raise ValueError("negative tolerance")
    f = directed(before, after, accuracy, budget)
    b = directed(after, before, accuracy, budget)
    status = "held"
    if not f["unresolved"] and not b["unresolved"]:
        if max(f["upperMm"], b["upperMm"]) <= tolerance:
            status = "within"
        elif max(f["lowerMm"], b["lowerMm"]) > tolerance:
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
