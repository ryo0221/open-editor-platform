"""Exact affine coordinates for polyhedral voids with three edge directions."""

from fractions import Fraction as Q


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def cross(a, b):
    return tuple(a[i - 2] * b[i - 1] - a[i - 1] * b[i - 2] for i in range(3))


def frame(shell):
    # No angular snapping. A single non-parallel edge invalidates this shortcut.
    directions = set()
    for edge in shell.Edges():
        ends = edge.Vertices()
        if edge.geomType() != "LINE" or len(ends) != 2:
            return None
        d = [Q(x) - Q(y) for x, y in zip(*(v.toTuple() for v in ends))]
        pivot = next((x for x in d if x), None)
        if not pivot:
            return None
        directions.add(tuple(x / pivot for x in d))
        if len(directions) > 3:
            return None
    if len(directions) != 3:
        return None
    basis = sorted(directions, reverse=True)
    dual = [cross(basis[i - 2], basis[i - 1]) for i in range(3)]
    volume = dot(basis[0], dual[0])
    if not volume:
        return None
    if volume < 0:
        basis[0], basis[1] = basis[1], basis[0]
        dual = [cross(basis[i - 2], basis[i - 1]) for i in range(3)]
    return tuple(basis), tuple(tuple(x / abs(volume) for x in row) for row in dual)


def transform(rows, p):
    return tuple(dot(row, p) for row in rows)


def vertex(v, axes):
    p = tuple(map(Q, v.toTuple()))
    return transform(axes[1], p) if axes else p


def local_box(patch, dual):
    # Transform the actual positive-weight control hull. Rotating its
    # axis-aligned world box instead loses the shared plane at a void wall.
    if hasattr(patch, "net"):
        rows = [
            transform(dual, [v / Q(p[3]) for v in p[:3]])
            for line in patch.net
            for p in line
        ]
    else:
        from itertools import product

        rows = [transform(dual, p) for p in product(*patch.box)]
    return [(min(x), max(x)) for x in zip(*rows)]
