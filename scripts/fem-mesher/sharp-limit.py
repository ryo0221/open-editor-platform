"""Fixed vertex convergence probe on a saved reference.py sequence, N/mm/MPa."""

import sys, json
import numpy as np
import ngsolve as n
import netgen.meshing as g
from reference import split, qual
from vertex_layers import layers


def probe(level, anchor, gauge=None):
    x = np.array(level["nodes"]).reshape(-1, 3)
    cells = np.array(level["tets"]).reshape(-1, 4)
    faces = np.array(level["triangles"]).reshape(-1, 3)
    r, d, _ = qual(x[cells])
    assert r.min() >= 0.05 and d.min() >= 2
    m = g.Mesh(dim=3)
    ids = [m.Add(g.MeshPoint(g.Pnt(*p))) for p in x]
    m.SetMaterial(1, "steel")
    for i, label in enumerate(["fixed", "pull", "free"]):
        m.Add(g.FaceDescriptor(surfnr=i + 1, domin=1, bc=i + 1))
        m.SetBCName(i, label)
    for t in cells:
        m.Add(g.Element3D(1, [ids[j] for j in t]))
    for f in faces:
        xs = x[f, 0]
        tag = 1 if max(abs(xs)) < 1e-7 else 2 if max(abs(xs - 60)) < 1e-7 else 3
        m.Add(g.Element2D(tag, [ids[j] for j in f]))
    mesh = n.Mesh(m)
    assert abs(n.Integrate(1, mesh) - 19104.37223) < 0.001
    for name in ("fixed", "pull"):
        assert abs(n.Integrate(1, mesh, definedon=mesh.Boundaries(name)) - 400) < 1e-6
    V = n.VectorH1(mesh, order=2, dirichlet="fixed")
    u, v = V.TnT()

    def stress(w):
        eps = n.Sym(n.Grad(w))
        return 210000 / 1.3 * (eps + 0.75 * n.Trace(eps) * n.Id(3))

    K = n.BilinearForm(V, symmetric=True)
    K += n.InnerProduct(stress(u), n.Sym(n.Grad(v))) * n.dx
    F = n.LinearForm(V)
    F += 1.25 * v[0] * n.ds("pull")
    pre = n.Preconditioner(K, "bddc")
    K.Assemble()
    F.Assemble()
    U = n.GridFunction(V)
    U.vec.data = n.CGSolver(K.mat, pre.mat, tol=1e-11, maxiter=10000) * F.vec
    R = F.vec.CreateVector()
    R.data = K.mat * U.vec - F.vec
    residual = np.linalg.norm(R.FV().NumPy()[list(V.FreeDofs())]) / n.Norm(F.vec)
    unit = n.GridFunction(V)
    unit.Set(n.CF((1, 0, 0)))
    reaction = n.InnerProduct(R, unit.vec)
    assert residual < 1e-8 and abs(reaction + 500) < 1e-4
    star = x[cells[np.linalg.norm(x[cells] - anchor, axis=2).min(axis=1) < 1e-8]]
    points = star.mean(axis=1)
    s = stress(U)
    t = np.array([s(mesh(*p)) for p in points]).reshape(-1, 3, 3)
    eig = np.linalg.eigvalsh(t)
    vm = np.linalg.norm(eig - eig.mean(axis=1, keepdims=True), axis=1) * np.sqrt(1.5)
    extra = {}
    if gauge is not None:
        if "ray" not in gauge:
            # Freeze the initial hot element direction across all refinements.
            ray = points[vm.argmax()] - anchor
            gauge["ray"] = ray / np.linalg.norm(ray)
        pos = anchor + gauge["ray"] * gauge["distance"]
        location = mesh(*pos)
        values = np.linalg.eigvalsh(np.array(s(location)).reshape(3, 3))
        cell = x[cells[location.nr]]
        size = float(np.linalg.norm(cell[:, None] - cell, axis=2).max())
        gauge["size"] = size
        extra["gauge"] = dict(
            point=pos.tolist(),
            elementDiameterMm=size,
            distance=gauge["distance"],
            source=gauge["source"],
            vm=float(np.linalg.norm(values - values.mean()) * np.sqrt(1.5)),
            principal=float(values[-1]),
        )
    print(
        json.dumps(
            dict(
                **extra,
                elements=len(cells),
                minAngle=d.min(),
                minRadius=r.min(),
                residual=residual,
                reaction=reaction,
                hLocal=np.linalg.norm(star[vm.argmax()] - anchor, axis=1).max(),
                distance=np.linalg.norm(points[vm.argmax()] - anchor),
                closest=np.linalg.norm(points - anchor, axis=1).min(),
                h=np.linalg.norm(star - anchor, axis=2).max(),
                anchor=anchor.tolist(),
                vm=vm.max(),
                principal=eig.max(),
                vmPoint=points[vm.argmax()].tolist(),
                principalPoint=points[eig[:, 2].argmax()].tolist(),
            )
        ),
        flush=True,
    )


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("quality assertions required")
    data = json.load(open(sys.argv[1]))
    point = np.array(data["shell"]["vertices"][24])
    if not np.allclose(point, [8.00059841, 5.5309348, 5.55915728], atol=1e-7, rtol=0):
        raise ValueError("expected the original SIMP vertex")
    level = data["levels"][int(sys.argv[2]) if len(sys.argv) > 2 else 0]
    if "--layers" in sys.argv:
        ratio, count = (0.2, 5) if int(sys.argv[2]) == 2 else (0.4, 10)
        gauge = None
        if "--gauge" in sys.argv:
            i = sys.argv.index("--gauge")
            length = float(sys.argv[i + 1])
            source = sys.argv[i + 2].strip()
            if not 0 < length < np.inf or not source:
                raise ValueError("physical distance and source required")
            gauge = dict(distance=length, source=source)
        if "--refine-gauge" in sys.argv:
            if gauge is None:
                raise ValueError("gauge required")
            stack = iter(layers(level, point, ratio, count))
            row = next(stack)
            probe(row, point, gauge)
            for row in stack:
                pass
            focus = point + gauge["distance"] * gauge["ray"]
            # split propagates surface labels. probe independently rebuilds them from x.
            xs = np.asarray(row["nodes"]).reshape(-1, 3)[
                np.asarray(row["triangles"]).reshape(-1, 3), 0
            ]
            row["tags"] = [
                1 if max(abs(x)) < 1e-7 else 2 if max(abs(x - 60)) < 1e-7 else 3
                for x in xs
            ]
            probe(row, point, gauge)
            for _ in range(6):
                diameter = gauge["size"]
                row = split(
                    row, focus, 0.65 * diameter, radius=1.05 * diameter, budget=26000
                )
                probe(row, point, gauge)
                if gauge["size"] >= diameter:
                    raise ValueError("gauge refinement stalled")
        else:
            for row in layers(level, point, ratio, count):
                probe(row, point, gauge)
        sys.exit(0)
    probe(level, point)
    for h in [
        0.4,
        0.2,
        0.1,
        0.05,
        0.025,
        0.0125,
        0.00625,
        0.003125,
        0.0015625,
        0.00078125,
    ]:
        level = split(level, point, h, radius=0.00001, budget=32000)
        probe(level, point)
