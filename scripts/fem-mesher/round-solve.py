"""Solve the rounded STEP on a fresh curved Netgen mesh. N, mm, MPa."""

if not __debug__:
    raise RuntimeError("Verification requires enabled assertions")

from netgen.occ import OCCGeometry
import ngsolve as n
import numpy as np
import sys, json

n.SetNumThreads(2)
from pathlib import Path
import hashlib

file = Path(sys.argv[1])
h = int(sys.argv[2])
p = 2
if h not in [1, 2, 3]:
    raise ValueError("level")
path = str(file)
record = next(
    c
    for c in json.loads((file.parent / "cad.json").read_text())
    if c["name"] == file.stem
)
for target, key in [(file, "stepHash"), (file.with_suffix(".npy"), "polesHash")]:
    if hashlib.sha256(target.read_bytes()).hexdigest() != record[key]:
        raise ValueError("STEP / pole mismatch")

shape = OCCGeometry(path).shape
assert len(shape.solids) == 1
for f in shape.faces:
    f.name = (
        "fixed"
        if abs(f.center.x) < 1e-6
        else "tip" if abs(f.center.x - 60) < 1e-6 else "free"
    )
    if f.name != "free":
        assert abs(f.mass - 400) < 1e-5
from ngsolve.meshes import MakeStructured3DMesh

if abs(shape.mass - record["volume"]) > 1e-3:
    raise ValueError("volume")
P = np.load(file.with_suffix(".npy"))


def curve(t, length, coefs):
    knots = [0] * 3 + list(np.arange(0, length + 1, 2.5)) + [length] * 3
    return n.BSpline(4, knots, list(coefs) + [0] * 4)(t)


def face(p, t):
    return sum(
        curve(n.x, 60, vec) * curve(t, 20, row) for vec, row in zip(p.T, np.eye(11))
    )


Y = n.y / 20
Z = n.z / 20


def coons(k):
    a, b, c, d = P[:, :, :, k]
    return (
        (1 - Z) * face(a, n.y)
        + Z * face(c[:, ::-1], n.y)
        + Y * face(b, n.z)
        + (1 - Y) * face(d[:, ::-1], n.z)
        - (
            (1 - Y) * (1 - Z) * curve(n.x, 60, a[:, 0])
            + Y * (1 - Z) * curve(n.x, 60, b[:, 0])
            + Y * Z * curve(n.x, 60, c[:, 0])
            + (1 - Y) * Z * curve(n.x, 60, d[:, 0])
        )
    )


mapping = n.CF((0, coons(1) - n.y, coons(2) - n.z)).Compile()


def axis(n, selection):
    a = list(np.arange(n + 1) * 2.5)
    for inds in selection[: int(h)]:
        a = sorted(a + [t + step for t, step in inds])
    return a


A = axis(
    24,
    [
        [(i * 2.5, 1.25) for i in (0, 1, 2, 3, 4, 5)],
        [(i * 1.25, 0.625) for i in (0, 1, 6, 7, 8, 9)],
        [(i * 0.625, 0.3125) for i in (0, 1, 2, 3, 13, 14, 15, 16)],
    ],
)
B = axis(
    8,
    [
        [(i * 2.5, 1.25) for i in (0, 7)],
        [(i * 1.25, 0.625) for i in (0, 15)],
        [(i * 0.625, 0.3125) for i in (0, 31)],
    ],
)
mesh = MakeStructured3DMesh(
    nx=len(A) - 1,
    ny=len(B) - 1,
    nz=len(B) - 1,
    mapping=lambda x, y, z: tuple(
        t[round(q * (len(t) - 1))] for t, q in zip([A, B, B], [x, y, z])
    ),
)
deform = n.GridFunction(n.VectorH1(mesh, order=3))
deform.Set(mapping)


def samplepoints(m):
    pts = [
        (i / m, j / m, k / m)
        for i in range(m + 1)
        for j in range(m + 1)
        for k in range(m + 1)
    ]
    return mesh.MapToAllElements(n.IntegrationRule(pts, [1] * len(pts)), n.VOL)


mp = samplepoints(3)
jac = n.Det(n.specialcf.JacobianMatrix(3))
base = jac(mp).copy()
mesh.SetDeformation(deform)
det = jac(mp)
ratio = det / base
print(
    "map",
    det.min(),
    det.max(),
    n.Integrate(1, mesh, order=10),
    flush=True,
    file=sys.stderr,
)
assert ratio.min() > 0 and abs(n.Integrate(1, mesh, order=10) - shape.mass) < 1e-3
space = n.VectorH1(mesh, order=p, dirichlet="back")
print(mesh.ne, space.ndof, flush=True, file=sys.stderr)
E = 210000
nu = 0.3
mu = E / (2 * (1 + nu))
lam = E * nu / ((1 + nu) * (1 - 2 * nu))


def sigma(u):
    e = n.Sym(n.Grad(u))
    return 2 * mu * e + lam * n.Trace(e) * n.Id(3)


u, v = space.TnT()
K = n.BilinearForm(space, symmetric=True)
K += n.InnerProduct(sigma(u), n.Sym(n.Grad(v))) * n.dx
F = n.LinearForm(space)
F += 1.25 * v[0] * n.ds("front")
g = n.GridFunction(space)
pre = n.Preconditioner(K, "bddc")
with n.TaskManager():
    K.Assemble()
    F.Assemble()
    print("assembled", flush=True, file=sys.stderr)
    inv = n.CGSolver(K.mat, pre.mat, tol=1e-11, maxiter=1200)
    g.vec.data = inv * F.vec
    print("solved", inv.GetSteps(), flush=True, file=sys.stderr)
r = F.vec.CreateVector()
r.data = K.mat * g.vec - F.vec
mask = np.array(list(space.FreeDofs()), dtype=bool)
res = np.linalg.norm(r.FV().NumPy()[mask]) / n.Norm(F.vec)
q = n.GridFunction(space)
q.Set(n.CF((1, 0, 0)))
reaction = n.InnerProduct(q.vec, r)


def sample(m):
    mp = samplepoints(m)
    S = sigma(g)(mp).reshape(-1, 3, 3)
    pr = np.linalg.eigvalsh(S)
    vm = np.sqrt(0.5 * np.sum((pr - np.roll(pr, 1, axis=1)) ** 2, axis=1))
    xyz = n.CF((n.x, n.y, n.z))(mp).reshape(-1, 3)
    return dict(
        vm=vm.max(),
        principal=pr[:, 2].max(),
        compression=pr[:, 0].min(),
        vmAt=xyz[vm.argmax()].tolist(),
        principalAt=xyz[pr[:, 2].argmax()].tolist(),
        displacement=np.linalg.norm(g(mp).reshape(-1, 3), axis=1).max(),
    )


assert res < 1e-8 and abs(reaction + 500) < 1e-5
print(
    json.dumps(
        dict(
            level=h,
            order=p,
            shape=record["name"],
            stepHash=record["stepHash"],
            minJacobianRatio=ratio.min(),
            elements=mesh.ne,
            dof=space.ndof,
            cad=shape.mass,
            volume=n.Integrate(1, mesh, order=10),
            reaction=reaction,
            residual=res,
            **sample(4)
        )
    )
)
