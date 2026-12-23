"""Manufacturing study for the 60 x 20 x 20 SIMP reference bar. Units mm."""

if not __debug__:
    raise RuntimeError("Verification requires enabled assertions")

import json, sys
from pathlib import Path
import numpy as np
from scipy.interpolate import BSpline
from scipy.optimize import brentq
from scipy.ndimage import gaussian_filter
import cadquery as cq
from OCP.gp import gp_Pnt
from OCP.Geom import Geom_BSplineSurface
from OCP.TColgp import TColgp_Array2OfPnt
from OCP.TColStd import TColStd_Array1OfReal, TColStd_Array1OfInteger
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace


def basis(length, n):
    k = np.linspace(0, length, n + 1)
    t = np.r_[[0] * 3, k, [length] * 3]
    b = BSpline(t, np.eye(len(t) - 4), 3)
    return k, b, np.array([t[i + 1 : i + 4].mean() for i in range(n + 3)])


X, U, x = basis(60, 24)
Y, V, y = basis(20, 8)
corners = np.array([[-1, -1], [1, -1], [1, 1], [-1, 1]])
directions = np.array(
    [
        a + (b - a) * y[:, None] / 20
        for a, b in zip(corners, np.roll(corners, -1, axis=0))
    ]
)


def profile(shell):
    v = np.array(shell["vertices"])
    f = np.array(shell["triangles"])
    a, b, c = v[f].transpose(1, 0, 2)
    e = b - a
    g = c - a
    n = np.cross(e, g)

    def ray(x, d):
        o = np.array([x, 10, 10])
        r = np.r_[0, d]
        den = n @ r
        safe = np.where(abs(den) > 1e-10, den, 1)
        t = np.sum(n * (a - o), axis=1) / safe
        cross = np.cross(o - a, r)
        u = -(cross * g).sum(1) / safe
        w = (cross * e).sum(1) / safe
        hits = t[
            (abs(den) > 1e-10)
            & (t > 0)
            & (u >= -1e-8)
            & (w >= -1e-8)
            & (u + w <= 1 + 1e-8)
        ]
        return hits.min()

    depths = np.array(
        [[10 - ray(z, d) for d in directions[:, :-1].reshape(-1, 2)] for z in x]
    )
    raw = gaussian_filter(depths, (0.9, 1.4), mode=("nearest", "wrap"))
    depth = np.column_stack([raw, raw[:, 0]])
    D = np.array([depth[:, 10 * i : 10 * i + 11] for i in range(4)])
    D[:, [0, -1]] = 0
    # A tangent relief at the fixture rim avoids a fixed/free right-angle corner.
    D[:, 1] = x[1] * 0.55
    D[:, -2] = 0
    D[:, :, 1] = D[:, :, 0]
    D[:, :, -2] = D[:, :, -1]
    for j, k in [(2, 0), (-3, -1)]:
        D[:, :, j] = np.clip(D[:, :, j], D[:, :, k] - 0.35, D[:, :, k] + 0.35)
    return D


def poles(D):
    p = np.empty((*D.shape, 3))
    p[:, :, :, 0] = x[None, :, None]
    p[:, :, :, 1:] = 10 + (10 - D[:, :, :, None]) * directions[:, None, :, :]
    p[:, :, 1, 1:] = 0.5 * (p[:, :, 0, 1:] + p[:, :, 2, 1:])
    p[:, :, -2, 1:] = 0.5 * (p[:, :, -1, 1:] + p[:, :, -3, 1:])
    return p


def grid(P, A, B):
    return np.stack([A @ q @ B.T for q in P.transpose(2, 0, 1)], axis=-1)


def quad(K):
    p, w = np.polynomial.legendre.leggauss(6)
    h = K[1] / 2
    return (K[:-1, None] + (p + 1) * h).flatten(), np.tile(w * h, len(K) - 1)


u, wu = quad(X)
v, wv = quad(Y)


def volume(P):
    total = 0
    for p in P:
        a = grid(p, U(u), V(v))[:, :, 1:] - 10
        b = grid(p, U(u), V(v, 1))[:, :, 1:]
        total += wu @ (a[:, :, 0] * b[:, :, 1] - a[:, :, 1] * b[:, :, 0]) @ wv / 2
    return total


def array(cls, items):
    a = cls(1, len(items))
    for i, z in enumerate(items):
        a.SetValue(i + 1, z)
    return a


def face(p):
    pts = TColgp_Array2OfPnt(1, len(x), 1, len(y))
    for i, row in enumerate(p):
        for j, z in enumerate(row):
            pts.SetValue(i + 1, j + 1, gp_Pnt(*z))
    args = [array(TColStd_Array1OfReal, k) for k in [X, Y]] + [
        array(TColStd_Array1OfInteger, [4] + [1] * (len(k) - 2) + [4]) for k in [X, Y]
    ]
    return cq.Face(
        BRepBuilderAPI_MakeFace(Geom_BSplineSurface(pts, *args, 3, 3), 1e-7).Face()
    )


def make(P):
    faces = [face(p) for p in P]
    for z in [0, 60]:
        wire = cq.Wire.makePolygon(
            [cq.Vector(z, *(10 + 10 * q)) for q in corners], close=True
        )
        faces.append(cq.Face.makeFromWires(wire))
    return cq.Solid.makeSolid(cq.Shell.makeShell(faces))


def curvature(P):
    vals = []
    a = np.linspace(0, 60, 601)
    b = np.linspace(0, 20, 201)
    for p in P:

        def der(i, j):
            return grid(p, U(a, i), V(b, j))

        def dot(x, y):
            return np.sum(x * y, axis=-1)

        r, s = der(1, 0), der(0, 1)
        n = np.cross(s, r)
        n /= np.linalg.norm(n, axis=-1, keepdims=True)
        E, F, G = dot(r, r), dot(r, s), dot(s, s)
        L, M, N = [dot(n, der(i, 2 - i)) for i in (2, 1, 0)]
        H = (E * N + G * L - 2 * F * M) / (2 * (E * G - F * F))
        K = (L * N - M * M) / (E * G - F * F)
        vals.append(np.max(abs(H) + np.sqrt(np.maximum(0, H * H - K))))
    return 1 / max(vals)


def patches(P):
    # Recover each tensor cubic Bezier net from 4x4 samples on a knot span.
    z = np.linspace(0, 1, 4)
    T = np.linalg.inv(
        np.array([(1 - z) ** 3, 3 * z * (1 - z) ** 2, 3 * z * z * (1 - z), z**3]).T
    )

    def extract(K, S):
        return (T @ S(K[:-1, None] + z * K[1])).reshape(-1, len(S.c))

    return np.concatenate(
        [
            grid(p, extract(X, U), extract(Y, V))
            .reshape(24, 4, 8, 4, 3)
            .transpose(0, 2, 1, 3, 4)
            .reshape(-1, 4, 4, 3)
            for p in P
        ]
    )


def certify(P, R):
    # For every span require g +/- R*II positive definite. The derivatives
    # lie in the convex hulls of the differenced Bezier control nets.
    a = patches(P)
    L = np.array(
        [
            [1, 0, 0, 0],
            [0.5, 0.5, 0, 0],
            [0.25, 0.5, 0.25, 0],
            [0.125, 0.375, 0.375, 0.125],
        ]
    )

    def split(a):
        return np.concatenate(
            [
                np.einsum("ia,nbac->nbic", m, a).transpose(0, 2, 1, 3)
                for m in (L, L[::-1, ::-1])
            ]
        )

    def dot(a, b):
        return np.sum(a * b, axis=-1)

    def norm(a):
        return np.linalg.norm(a, axis=-1)

    def ball(c):
        center = c.mean((1, 2))
        return center, norm(c - center[:, None, None]).max((1, 2)) + 1e-12

    for depth in range(11):
        s = 3 * 2**depth / 2.5
        u, v = np.diff(a, axis=1) * s, np.diff(a, axis=2) * s
        r, dr = ball(u)
        t, dt = ball(v)
        n = np.cross(r, t)
        ell = norm(n)
        diff = norm(r) * dt + norm(t) * dr + dr * dt
        dn = 2 * diff / np.maximum(ell, 1e-20)
        n = n / np.maximum(ell[:, None], 1e-20)

        def form(x, y, dx, dy, c):
            z, dz = ball(c)
            return (
                dot(x, y),
                R * dot(n, z),
                norm(x) * dy + norm(y) * dx + dx * dy + R * (norm(z) * dn + dz) + 1e-9,
            )

        E, l, e = form(r, r, dr, dr, np.diff(u, axis=1) * (s * 2 / 3))
        F, m, f = form(r, t, dr, dt, np.diff(u, axis=2) * s)
        G, o, g = form(t, t, dt, dt, np.diff(v, axis=2) * (s * 2 / 3))
        ok = (ell > diff) & (E - abs(l) > e) & (G - abs(o) > g)
        for k in (-1, 1):
            ok &= (E + k * l - e) * (G + k * o - g) > (abs(F + k * m) + f) ** 2
        if ok.all():
            return depth
        if (~ok).sum() > 100000:
            break
        a = split(split(a[~ok]))
    raise ValueError("curvature bound unresolved")


def adjusted(P, limit, target):
    # Smooth machining allowance around the observed notch, compensated at midspan.
    def bump(center, width):
        return np.where(
            abs(x - center) < width, np.cos((x - center) * np.pi / (2 * width)) ** 2, 0
        )

    def modify(b):
        Q = P.copy()
        Q[:, :, :, 1:] = (
            10
            + (P[:, :, :, 1:] - 10)
            * (1 - limit * bump(10, 7.5) / 14 + b * bump(27.5, 12.5))[
                None, :, None, None
            ]
        )
        return Q

    return modify(brentq(lambda b: volume(modify(b)) - target, 0, 0.05))


def check_edges(P):
    # Each incident tangent is a convex combination of its longitudinal
    # control vectors. Check every pair with overlapping cubic supports.
    for i, a in enumerate(P):
        b = P[(i + 1) % 4]
        assert np.allclose(a[:, -1], b[:, 0], atol=1e-10, rtol=0)
        u = a[:, -1, 1:] - a[:, -2, 1:]
        v = b[:, 1, 1:] - b[:, 0, 1:]
        for j, r in enumerate(u):
            for t in v[max(0, j - 3) : j + 4]:
                if r[0] * t[1] - r[1] * t[0] <= 1e-9:
                    raise ValueError("concave seam")


if __name__ == "__main__":
    import hashlib
    from OCP.BRep import BRep_Tool

    source = json.load(open(sys.argv[1]))["shell"]
    out = Path(sys.argv[2])
    out.mkdir(exist_ok=True, parents=True)
    a, b, c = np.array(source["vertices"])[source["triangles"]].transpose(1, 0, 2)
    target = np.sum(a * np.cross(b, c)) / 6
    if abs(target - 19104.372229797067) > 1e-6:
        raise ValueError("wrong SIMP fixture")
    D = profile(source)

    def at(s):
        d = D.copy()
        d[:, 2:-2] *= s
        return poles(d)

    P = at(brentq(lambda s: volume(at(s)) - target, 0.25, 2))
    trials = []
    for limit, name in [(0, "bar"), (0.05, "tight"), (0.1, "fine"), (0.3, "coarse")]:
        q = P if not limit else adjusted(P, limit, target)
        check_edges(q)
        assert q.min() >= -1e-10 and q[:, :, :, 1:].max() <= 20 + 1e-10
        depth = certify(q, 1)
        bound = np.max(np.linalg.norm(q - P, axis=-1))
        assert bound <= limit + 1e-10
        dev = max(np.linalg.norm(grid(p, U(u), V(v)), axis=2).max() for p in q - P)
        solid = make(q)
        assert solid.isValid() and len(solid.Faces()) == 6
        step = out / (name + ".step")
        solid.exportStep(str(step))
        reload = cq.importers.importStep(str(step)).val()
        assert reload.isValid() and len(reload.Solids()) == 1
        saved = []
        for face_ in reload.Faces():
            surface = BRep_Tool.Surface_s(face_.wrapped)
            if not hasattr(surface, "NbUPoles"):
                continue
            assert surface.UDegree() == surface.VDegree() == 3
            assert np.allclose([surface.UKnot(i + 1) for i in range(len(X))], X)
            assert np.allclose([surface.VKnot(i + 1) for i in range(len(Y))], Y)
            net = np.array(
                [
                    [surface.Pole(i + 1, j + 1).Coord() for j in range(len(y))]
                    for i in range(len(x))
                ]
            )
            saved.append(net)
        assert np.allclose(saved, q, atol=1e-8, rtol=0)
        np.save(out / (name + ".npy"), saved)
        report = dict(
            name=name,
            limit=limit,
            controlBound=bound,
            sampledDeviation=dev,
            volume=volume(q),
            fraction=volume(q) / 24000,
            minSampledR=curvature(q),
            radiusCheckDepth=depth,
            stepHash=hashlib.sha256(step.read_bytes()).hexdigest(),
            polesHash=hashlib.sha256((out / (name + ".npy")).read_bytes()).hexdigest(),
        )
        trials.append(report)
        print(report, flush=True)
    (out / "cad.json").write_text(json.dumps(trials, indent=2))
