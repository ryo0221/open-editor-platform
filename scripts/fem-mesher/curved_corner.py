"""Rolling ball tangent to two supporting planes and one spherical or cylindrical wall."""

from mpmath import iv
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.TopAbs import TopAbs_REVERSED


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def vector(v):
    return list(map(iv.mpf, v))


def unit(v):
    length = iv.sqrt(sum(x**2 for x in v))
    if 0 in length:
        raise ValueError("singular direction")
    return [x / length for x in v]


def solve(faces, vertex, r):
    planes = [f for f in faces if f.geomType() == "PLANE"]
    splines = [f for f in faces if f.geomType() == "BSPLINE"]
    if splines and len(planes) + len(splines) == 3:
        from spline_support import solve as spline

        return spline(splines, planes, vertex, r)
    walls = [f for f in faces if f.geomType() in ("CYLINDER", "SPHERE")]
    if len(planes) != 2 or len(walls) != 1:
        return None
    wall = walls[0]
    adaptor = BRepAdaptor_Surface(wall.wrapped)
    spherical = wall.geomType() == "SPHERE"
    support = adaptor.Sphere() if spherical else adaptor.Cylinder()
    sign = -1 if wall.wrapped.Orientation() == TopAbs_REVERSED else 1
    if not support.Position().Direct():
        sign = -sign
    radius = iv.mpf(support.Radius()) + sign * iv.mpf(r)
    if radius.a <= 0:
        return None
    origin = vector(support.Location().Coord())
    axis = None if spherical else unit(vector(support.Axis().Direction().Coord()))
    a, b = [unit(vector(f.normalAt().toTuple())) for f in planes]
    t = unit([a[i - 2] * b[i - 1] - a[i - 1] * b[i - 2] for i in range(3)])
    k = dot(a, b)
    rhs = []
    for f, n in zip(planes, [a, b]):
        point = vector(BRepAdaptor_Surface(f.wrapped).Plane().Location().Coord())
        rhs.append(dot(n, [x - y for x, y in zip(point, origin)]) + iv.mpf(r))
    p, q = rhs
    base = [((p - k * q) * x + (q - k * p) * y) / (1 - k**2) for x, y in zip(a, b)]

    def radial(v):
        if spherical:
            return v
        return [x - dot(axis, v) * z for x, z in zip(v, axis)]

    u, v = radial(base), radial(t)
    A, B, C = dot(v, v), dot(u, v), dot(u, u) - radius**2
    disc = B**2 - A * C
    if A.a <= 0 or disc.a <= 0:
        return None
    solutions = []
    for s in (-1, 1):
        along = (-B + s * iv.sqrt(disc)) / A
        offset = [x + along * y for x, y in zip(base, t)]
        point = [x + y for x, y in zip(origin, offset)]
        dist = sum((x - y) ** 2 for x, y in zip(point, vector(vertex.toTuple())))
        n = [sign * x for x in unit(radial(offset))]
        solutions.append((dist, point, [a, b, n]))
    first, second = solutions
    for left, right in ((first, second), (second, first)):
        if left[0].b < right[0].a:
            return left[1:]
    return None
