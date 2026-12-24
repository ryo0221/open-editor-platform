"""Paired rounded solids in axial tension. Units mm, N, MPa."""

from netgen.occ import OCCGeometry
import ngsolve as n
import numpy as np
import json, sys, hashlib
from pathlib import Path


def solve(path, h, *, imported=None, field=None):
    geom = OCCGeometry(str(path))
    name = path.stem.split("-")[0]
    axis, lo, hi = {
        "multi1": (2, 0, 5),
        "multi0": (0, -15, 15),
        "double0": (0, -25, 25),
        "cross0": (0, -10, 10),
    }[name]
    for f in geom.shape.faces:
        x = tuple(f.center)[axis]
        f.name = (
            "fixed" if abs(x - lo) < 1e-6 else "tip" if abs(x - hi) < 1e-6 else "free"
        )
    patch = "--patch" in sys.argv
    affine = patch or "--affine" in sys.argv
    if imported is not None:
        if patch or affine:
            raise ValueError("expected curved end traction")
        mesh = imported
    else:
        mesh = n.Mesh(
            OCCGeometry(geom.shape).GenerateMesh(
                maxh=h, curvaturesafety=1 if affine and name != "multi1" else 1.5
            )
        )
        if not affine:
            mesh.Curve(2)
    area = n.Integrate(n.CF(1), mesh, definedon=mesh.Boundaries("tip"), order=8)
    if imported is not None:
        for boundary in ("fixed", "tip"):
            exact = [f.mass for f in geom.shape.faces if f.name == boundary]
            measured = n.Integrate(
                1, mesh, definedon=mesh.Boundaries(boundary), order=8
            )
            if len(exact) != 1 or abs(measured - exact[0]) > 1e-5:
                raise ValueError((boundary, exact, measured))
        if abs(n.Integrate(1, mesh, order=6) / geom.shape.mass - 1) > 1e-4:
            raise ValueError("STEP and mesh volumes disagree")
    load = 500 / area
    space = n.VectorH1(mesh, order=2, dirichlet="fixed")
    u, v = space.TnT()

    def sigma(w):
        return 210000 * n.Sym(n.Grad(w))

    K = n.BilinearForm(space, symmetric=True)
    K += n.InnerProduct(sigma(u), n.Sym(n.Grad(v))) * n.dx
    F = n.LinearForm(space)
    if patch:
        # Manufactured linear axial stress. Include cavity walls, no body forces.
        # u_axis=(x_axis-lo)*(1+y/40)*C/E, u_y=-(x_axis-lo)^2*C/(80*E).
        A = n.Integrate(1 + n.y / 40, mesh, definedon=mesh.Boundaries("fixed"))
        load = 500 / A
        F += (
            load
            * (1 + n.y / 40)
            * n.specialcf.normal(3)[axis]
            * v[axis]
            * n.ds("tip|free")
        )
    else:
        F += load * v[axis] * n.ds("tip")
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
    q.Set(n.CF(tuple(int(i == axis) for i in range(3))))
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
    if not (abs(reaction + 500) < 1e-4 and res < 1e-8):
        raise ValueError((reaction, res))
    expected = load * (1 + (15 if name == "multi1" else 10) / 40) if patch else None
    if (
        patch
        and max(abs(vm.max() / expected - 1), abs(eig.max() / expected - 1)) > 1e-5
    ):
        raise ValueError("patch mismatch")
    print(path.name, h, mesh.ne, vm.max(), eig.max(), disp, file=sys.stderr, flush=True)
    xyz = n.CF((n.x, n.y, n.z))(mp).reshape(-1, 3)
    if field is not None:
        np.savez(field, xyz=xyz, u=g(mp).reshape(-1, 3))
    return dict(
        vmAt=xyz[vm.argmax()].tolist(),
        principalAt=xyz[eig[:, 2].argmax()].tolist(),
        maxh=h,
        expected=expected,
        elements=mesh.ne,
        meshVolume=n.Integrate(1, mesh, order=6),
        area=area,
        reaction=reaction,
        residual=res,
        volume=geom.shape.mass,
        vm=vm.max(),
        principal=eig.max(),
        displacement=disp,
    )


if __name__ == "__main__":
    n.SetNumThreads(1)
    for arg in sys.argv[1:]:
        if arg in ("--patch", "--affine", "--refine"):
            continue
        path = Path(arg)
        runs = [
            solve(path, h)
            for h in ([1.75] if "--refine" in sys.argv else [5, 3.5, 2.5])
        ]
        print(
            json.dumps(
                dict(
                    affine="--affine" in sys.argv,
                    patch="--patch" in sys.argv,
                    step=path.name,
                    hash=hashlib.sha256(path.read_bytes()).hexdigest(),
                    levels=runs,
                )
            ),
            flush=True,
        )
