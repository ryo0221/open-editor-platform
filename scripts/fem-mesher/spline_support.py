"""Local interval certificate for a rolling ball on a regular rational support.

Intersect one to three offset rational surfaces and remaining planes. A floating point solve only proposes an interval. A strict
Krawczyk inclusion certifies a local root in one selected Bezier span.
"""

from mpmath import iv
import numpy as np
from OCP.BRep import BRep_Tool
from OCP.TopAbs import TopAbs_REVERSED
from wall_certificate import exact_spline_patches, uv_exclusion
from curved_corner import dot, vector, unit


def add(a, b):
    return [x + y for x, y in zip(a, b)]


def scale(a, t):
    return [x * t for x in a]


def cross(a, b):
    return [a[i - 2] * b[i - 1] - a[i - 1] * b[i - 2] for i in range(3)]


def difference(grid):
    if len(grid) == 1:
        return [[[0] * 4 for _ in grid[0]]]
    return [
        [[(len(grid) - 1) * (y - x) for x, y in zip(p, q)] for p, q in zip(a, b)]
        for a, b in zip(grid, grid[1:])
    ]


def transpose(grid):
    return list(zip(*grid))


def value(grid, u, v):
    def curve(row, t):
        while len(row) > 1:
            row = [add(scale(a, 1 - t), scale(b, t)) for a, b in zip(row, row[1:])]
        return row[0]

    return curve([curve(row, v) for row in grid], u)


def field(net, orientation, r):
    from corner_bound import interval

    g = [[[interval(t) for t in p] for p in row] for row in net]
    a = difference(g)
    b = transpose(difference(transpose(g)))
    grids = (g, a, b, difference(a), difference(b), transpose(difference(transpose(b))))

    def evaluate(uv):
        p, u, v, uu, uv2, vv = [value(z, *uv) for z in grids]
        if p[3].a <= 0:
            raise ValueError("nonpositive rational denominator")
        x = scale(p[:3], 1 / p[3])

        def partial(t):
            return scale(add(t[:3], scale(x, -t[3])), 1 / p[3])

        xu, xv = partial(u), partial(v)

        def second(t, i, j, wi, wj):
            return add(partial(t), scale(add(scale(i, wj), scale(j, wi)), -1 / p[3]))

        xuu = second(uu, xu, xu, u[3], u[3])
        xuv = second(uv2, xu, xv, u[3], v[3])
        xvv = second(vv, xv, xv, v[3], v[3])
        raw = cross(xu, xv)
        length = iv.sqrt(sum(t**2 for t in raw))
        if length.a <= 0:
            raise ValueError("singular spline support")
        n = scale(raw, orientation / length)

        def tangent(t, left, right):
            w = add(cross(left, xv), cross(xu, right))
            dn = scale(add(w, scale(n, -dot(w, n))), orientation / length)
            return add(t, scale(dn, r))

        return add(x, scale(n, r)), n, [tangent(xu, xuu, xuv), tangent(xv, xuv, xvv)]

    return evaluate


def solve(splines, planes, vertex, r):
    from scipy.optimize import root
    from corner_surface import interval as ends
    from itertools import product
    from math import prod

    if not splines or len(splines) + len(planes) != 3:
        return None
    options = []
    for face in splines:
        geom = BRep_Tool.Surface_s(face.wrapped)
        if geom.IsUPeriodic() or geom.IsVPeriodic():
            return None
        trims = uv_exclusion(face)
        if not trims:
            return None
        sign = -1 if face.wrapped.Orientation() == TopAbs_REVERSED else 1
        spans = list(exact_spline_patches(geom))
        if len(spans) > 64:
            return None
        options.append(
            [
                (net, sign, limits, trims)
                for net, limits in spans
                if len(net) * len(net[0]) <= 64
            ]
        )
    if prod(map(len, options)) > 64:
        return None
    normals = [unit(vector(f.normalAt().toTuple())) for f in planes]
    origins = [
        vector(BRep_Tool.Surface_s(f.wrapped).Location().Coord()) for f in planes
    ]

    def inside(span, pair):
        _, _, (a, b, c, d), trim = span
        uv = tuple(a + t * (b - a) for t in ends(pair[0])) + tuple(
            c + t * (d - c) for t in ends(pair[1])
        )
        return trim(uv, inside=True)

    candidates = []
    for spans in product(*options):
        fields = [field(net, sign, iv.mpf(r)) for net, sign, _, _ in spans]
        dim = 2 * len(fields)

        def offsets(z):
            return [f(z[i : i + 2]) for i, f in zip(range(0, dim, 2), fields)]

        def equations(z):
            values = offsets(z)
            center, _, deriv = values[0]
            residual = [
                dot(n, add(center, scale(o, -1))) - iv.mpf(r)
                for n, o in zip(normals, origins)
            ]
            jacobian = [[dot(n, d) for d in deriv] + [0] * (dim - 2) for n in normals]
            for i, (pos, _, tangents) in enumerate(values[1:], 1):
                residual.extend(add(center, scale(pos, -1)))
                for k in range(3):
                    row = [d[k] for d in deriv] + [0] * (dim - 2)
                    row[2 * i : 2 * i + 2] = [-d[k] for d in tangents]
                    jacobian.append(row)
            return residual, jacobian

        def floats(z):
            if not np.isfinite(z).all() or max(abs(z)) > 4:
                raise ValueError("iterate outside support")
            f, j = equations(list(map(iv.mpf, z.tolist())))
            return np.array([float(x.mid) for x in f]), np.array(
                [[float(iv.mpf(x).mid) for x in row] for row in j]
            )

        try:
            x = root(floats, [0.5] * dim, jac=True, tol=1.0e-11).x
            if not np.all((0 < x) & (x < 1)):
                continue
            B = np.linalg.inv(floats(x)[1])
            if not np.isfinite(B).all():
                continue
            m = list(map(iv.mpf, x.tolist()))
            f, _ = equations(m)
            B = [vector(row.tolist()) for row in B]
            # A strict contraction of I-BJ below also certifies nonsingularity.
            box = [p + iv.mpf([-1e-8, 1e-8]) for p in m]
            if any(z.a <= 0 or z.b >= 1 for z in box):
                continue
            _, J = equations(box)
            M = [
                [int(i == j) - dot(row, col) for j, col in enumerate(zip(*J))]
                for i, row in enumerate(B)
            ]
            if any(sum(abs(k).b for k in row) >= 1 for row in M):
                continue
            y = [
                p - dot(b, f) + dot(row, [u - v for u, v in zip(box, m)])
                for p, b, row in zip(m, B, M)
            ]
            if not all(p.a > q.a and p.b < q.b for p, q in zip(y, box)):
                continue
            if not all(
                inside(span, y[2 * i : 2 * i + 2]) for i, span in enumerate(spans)
            ):
                continue
            values = offsets(y)
            center = values[0][0]
            dist = sum((p - q) ** 2 for p, q in zip(center, vector(vertex.toTuple())))
            if dist.b < (iv.mpf(r) * 4) ** 2:
                candidates.append((center, normals + [v[1] for v in values]))
        except (ValueError, ArithmeticError, np.linalg.LinAlgError):
            continue
    return candidates[0] if len(candidates) == 1 else None
