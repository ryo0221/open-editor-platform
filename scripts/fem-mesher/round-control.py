"""Independent Netgen/NGSolve control for a 5 mm extruded rounded profile."""

from netgen.occ import OCCGeometry
import ngsolve as n
import numpy as np
import json, sys, hashlib
from pathlib import Path


def solve(path, h):
    geom = OCCGeometry(str(path))
    for f in geom.shape.faces:
        f.name = (
            "fixed"
            if abs(f.center.z) < 1e-7
            else "tip" if abs(f.center.z - 5) < 1e-7 else "free"
        )
    mesh = n.Mesh(OCCGeometry(geom.shape).GenerateMesh(maxh=h, curvaturesafety=2))
    mesh.Curve(2)
    area = n.Integrate(n.CF(1), mesh, definedon=mesh.Boundaries("tip"), order=8)
    load = 500 / area
    space = n.VectorH1(mesh, order=2, dirichlet="fixed")
    u, v = space.TnT()

    def sigma(w):
        return 210000 * n.Sym(n.Grad(w))

    K = n.BilinearForm(space, symmetric=True)
    K += n.InnerProduct(sigma(u), n.Sym(n.Grad(v))) * n.dx
    F = n.LinearForm(space)
    F += load * v[2] * n.ds("tip")
    g = n.GridFunction(space)
    pre = n.Preconditioner(K, "bddc")
    K.Assemble()
    F.Assemble()
    inv = n.CGSolver(K.mat, pre.mat, tol=1e-11, maxiter=1000)
    g.vec.data = inv * F.vec
    residual = K.mat * g.vec - F.vec
    R = F.vec.CreateVector()
    R.data = residual
    mask = np.array(list(space.FreeDofs()), dtype=bool)
    res = np.linalg.norm(R.FV().NumPy()[mask]) / n.Norm(F.vec)
    q = n.GridFunction(space)
    q.Set(n.CF((0, 0, 1)))
    reaction = n.InnerProduct(q.vec, R)
    pts = [
        (i / 2, j / 2, k / 2)
        for i in range(3)
        for j in range(3 - i)
        for k in range(3 - i - j)
    ]
    mp = mesh.MapToAllElements(n.IntegrationRule(pts, [1] * len(pts)), n.VOL)
    stress = sigma(g)(mp).reshape(-1, 3, 3)
    eig = np.linalg.eigvalsh(stress)
    vm = np.sqrt(0.5 * np.sum((eig - np.roll(eig, 1, axis=1)) ** 2, axis=1))
    disp = np.linalg.norm(g(mp).reshape(-1, 3), axis=1).max()
    exact = 2500 / geom.shape.mass
    if not (
        abs(reaction + 500) < 1e-4
        and res < 1e-8
        and abs(vm.max() / exact - 1) < 0.02
        and abs(eig.max() / exact - 1) < 0.02
        and abs(disp * 210000 / (5 * exact) - 1) < 0.02
    ):
        raise ValueError((reaction, res, vm.max(), eig.max(), disp, exact))
    return dict(
        maxh=h,
        elements=mesh.ne,
        area=area,
        reaction=reaction,
        residual=res,
        exact=exact,
        vm=vm.max(),
        principal=eig.max(),
        displacement=disp,
    )


for arg in sys.argv[1:]:
    path = Path(arg)
    runs = [solve(path, h) for h in [4, 2.5, 1.6]]
    print(
        json.dumps(
            dict(
                step=path.name,
                hash=hashlib.sha256(path.read_bytes()).hexdigest(),
                levels=runs,
            )
        ),
        flush=True,
    )
