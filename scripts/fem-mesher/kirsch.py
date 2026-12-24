"""Circular notch control, Kirsch (1898). Unit remote X tension, mm and MPa."""

import json
import numpy as np
import ngsolve as n
from netgen.occ import WorkPlane, OCCGeometry, X, Y


def solve(h):
    # Quarter plate, R=1. Exact traction on the artificial exterior.
    face = WorkPlane().Rectangle(4, 4).Face() - WorkPlane().Circle(1).Face()
    face.edges.Min(X).name = "symX"
    face.edges.Min(Y).name = "symY"
    face.edges.Max(X).name = "outer"
    face.edges.Max(Y).name = "outer"
    mesh = n.Mesh(OCCGeometry(face, dim=2).GenerateMesh(maxh=h))
    mesh.Curve(3)
    V = n.H1(mesh, order=2, dirichlet="symX") * n.H1(mesh, order=2, dirichlet="symY")
    u, v = V.TnT()

    def stress(w):
        return 210000 * n.Sym(n.CF((n.grad(w[0]), n.grad(w[1])), dims=(2, 2)))

    K = n.BilinearForm(n.InnerProduct(stress(u), stress(v)) / 210000 * n.dx)
    x, y = n.x, n.y
    k = 1 / (x * x + y * y)
    c = (x * x - y * y) * k
    s = 2 * x * y * k
    rr = (1 - k + (1 - 4 * k + 3 * k * k) * c) / 2
    tt = (1 + k - (1 + 3 * k * k) * c) / 2
    rt = -(1 + 2 * k - 3 * k * k) * s / 2
    shear = (rr - tt) * s / 2 + rt * c
    tensor = n.CF(
        (
            (rr + tt + (rr - tt) * c) / 2 - rt * s,
            shear,
            shear,
            (rr + tt - (rr - tt) * c) / 2 + rt * s,
        ),
        dims=(2, 2),
    )
    force = n.LinearForm(
        n.InnerProduct(tensor * n.specialcf.normal(2), n.CF(tuple(v))) * n.ds("outer")
    )
    K.Assemble()
    force.Assemble()
    field = n.GridFunction(V)
    field.vec.data = K.mat.Inverse(V.FreeDofs(), inverse="sparsecholesky") * force.vec
    point = (0.0, 1.001)

    def measure(t):
        p, q = np.linalg.eigvalsh(np.asarray(t(mesh(*point))).reshape(2, 2))
        return np.array([np.sqrt(p * p + q * q - p * q), q])

    reference = measure(tensor)
    values = measure(stress(field.components))
    print(
        json.dumps(
            dict(
                h=h,
                elements=mesh.ne,
                point=point,
                reference=reference.tolist(),
                values=values.tolist(),
            )
        ),
        flush=True,
    )
    return values, reference


if __name__ == "__main__":
    previous = None
    changes = []
    for h in [0.4, 0.2, 0.1, 0.05, 0.035]:
        values, ref = solve(h)
        if previous is not None:
            changes.append(abs(values / previous - 1).max())
        previous = values
    if (
        not np.isfinite(changes).all()
        or max(*changes[-2:], abs(values / ref - 1).max()) > 0.02
    ):
        raise ValueError("unresolved notch")
