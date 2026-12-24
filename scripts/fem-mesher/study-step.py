"""Single, independently generated quadratic mesh and elastic solve for one editor load case."""

import base64
import contextlib
import json
from pathlib import Path
import sys
import tempfile
import gmsh as g
import numpy as np
import ngsolve as n
from netgen.read_gmsh import ReadGmsh
from graded import check, digest


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def vector(x):
    a = np.asarray(x, dtype=float)
    require(a.shape == (3,) and np.isfinite(a).all(), "invalid vector")
    return a


def run(request, root):
    path = root / "body.step"
    path.write_bytes(base64.b64decode(request["bytes"], validate=True))
    require("sha256:" + digest(path) == request["hash"], "STEP digest")
    h, minimum = request["size"], request["minSize"]
    require(0 < minimum <= h < 1e6, "size")
    material = request["material"]
    E, nu, rho = (
        material["youngsModulus"],
        material["poissonsRatio"],
        material["density"],
    )
    require(0 < E < 1e12 and -1 < nu < 0.5 and 0 < rho < 1e6, "material")
    g.initialize()
    g.option.setNumber("General.Terminal", 0)
    g.option.setNumber("General.NumThreads", 1)
    m = g.model
    m.occ.importShapes(str(path))
    m.occ.synchronize()
    solids = m.getEntities(3)
    require(len(solids) == 1 and len(m.getEntities(2)) <= 8192, "expected one solid")
    volume = m.occ.getMass(*solids[0])
    require(0 < volume / h**3 < 20000, "size budget")
    faces = {
        t: np.array([*m.occ.getCenterOfMass(2, t), m.occ.getMass(2, t)])
        for _, t in m.getEntities(2)
    }

    def resolve(key):
        require(len(key) == 4, "face signature")
        matches = [
            t for t, pos in faces.items() if np.allclose(key, pos, rtol=1e-7, atol=1e-6)
        ]
        require(len(matches) == 1, "missing or ambiguous face")
        return matches[0]

    groups = []
    for action in request["actions"]:
        ids = [resolve(k) for k in action["faces"]]
        require(
            len(ids) == len(set(ids)) and (ids or action["kind"] == "gravity"),
            "empty or duplicate face",
        )
        groups.append((action, ids))
    fixed = set(t for a, ids in groups if a["kind"] == "fixed" for t in ids)
    require(fixed, "fixed face required")
    for t in faces:
        m.addPhysicalGroup(2, [t], name=f"face{t}")
    m.addPhysicalGroup(3, [solids[0][1]], name="body")
    for key, val in [
        ("Mesh.MeshSizeMax", h),
        ("Mesh.MeshSizeMin", minimum),
        ("Mesh.Algorithm3D", 10),
        ("Mesh.OptimizeThreshold", 0.45),
        ("Mesh.HighOrderThresholdMin", 0.45),
        ("Mesh.MshFileVersion", 2.2),
    ]:
        g.option.setNumber(key, val)
    M = m.mesh
    M.generate(3)
    require(len(M.getElementsByType(4)[0]) <= 80000, "element budget")
    M.setOrder(2)
    M.optimize("HighOrder")
    msh = root / "volume.msh"
    g.write(str(msh))
    g.finalize()
    xyz, cells, quality = check(msh)
    mesh = n.Mesh(ReadGmsh(str(msh)))
    require(mesh.ne == len(cells), "mesh mismatch")
    measured = n.Integrate(1, mesh, order=6)
    require(abs(measured / volume - 1) < 0.001, "CAD volume mismatch")

    def region(ids):
        return "|".join(f"face{t}" for t in sorted(ids))

    space = n.VectorH1(mesh, order=2, dirichlet=region(fixed))
    u, v = space.TnT()

    def sigma(w):
        eps = n.Sym(n.Grad(w))
        return E / (1 + nu) * (eps + nu / (1 - 2 * nu) * n.Trace(eps) * n.Id(3))

    K = n.BilinearForm(space, symmetric=True)
    K += n.InnerProduct(sigma(u), n.Sym(n.Grad(v))) * n.dx
    F = n.LinearForm(space)
    mapping = []
    for a, ids in groups:
        kind = a["kind"]
        if kind == "gravity":
            F += n.InnerProduct(n.CF(tuple(rho * vector(a["value"]))), v) * n.dx
            continue
        reg = region(ids)
        area = n.Integrate(1, mesh, definedon=mesh.Boundaries(reg), order=8)
        require(
            abs(area / sum(faces[t][3] for t in ids) - 1) < 0.002, "surface mismatch"
        )
        mapping.append(dict(owner=a["id"], faces=ids, area=area))
        if kind == "fixed":
            continue
        require(not fixed.intersection(ids), "load on fixed face")
        if kind == "force":
            traction = n.CF(tuple(vector(a["value"]) / area))
        elif kind == "pressure":
            traction = -float(a["value"]) * n.specialcf.normal(3)
        else:
            raise ValueError("unsupported action")
        F += n.InnerProduct(traction, v) * n.ds(reg)
    pre = n.Preconditioner(K, "bddc")
    K.Assemble()
    F.Assemble()
    field = n.GridFunction(space)
    inv = n.CGSolver(
        K.mat,
        pre.mat,
        tol=min(1e-11, request["tolerance"]),
        maxiter=min(10000, request["iterations"]),
    )
    field.vec.data = inv * F.vec
    R = F.vec.CreateVector()
    R.data = K.mat * field.vec - F.vec
    free = np.array(list(space.FreeDofs()), dtype=bool)
    res = np.linalg.norm(R.FV().NumPy()[free]) / n.Norm(F.vec)
    require(res <= min(1e-8, request["tolerance"]), "residual")
    applied = []
    reaction = []
    test = n.GridFunction(space)
    for axis in range(3):
        test.Set(n.CF(tuple(int(i == axis) for i in range(3))))
        applied.append(n.InnerProduct(test.vec, F.vec))
        reaction.append(n.InnerProduct(test.vec, R))
    require(
        np.linalg.norm(np.add(applied, reaction))
        < 1e-6 * max(1, np.linalg.norm(applied)),
        "equilibrium",
    )
    pts = [
        (i / 2, j / 2, k / 2)
        for i in range(3)
        for j in range(3 - i)
        for k in range(3 - i - j)
    ]
    mp = mesh.MapToAllElements(n.IntegrationRule(pts, [1] * 10), n.VOL)
    stress = sigma(field)(mp).reshape(-1, 3, 3)
    eig = np.linalg.eigvalsh(stress)
    vm = np.sqrt(0.5 * np.sum((eig - np.roll(eig, 1, axis=1)) ** 2, axis=1))
    disp = np.linalg.norm(field(mp).reshape(-1, 3), axis=1).max()
    coords = n.CF((n.x, n.y, n.z))(mp).reshape(-1, 3)
    peak = coords[vm.argmax()]
    local = coords.reshape(-1, 10, 3)[vm.argmax() // 10]
    radius = np.linalg.norm(local - peak, axis=1).max()
    return dict(
        hash=request["hash"],
        mesh=digest(msh),
        nodes=len(xyz),
        quality=quality,
        volume=measured,
        cadVolume=volume,
        mapping=mapping,
        applied=applied,
        reaction=reaction,
        residual=res,
        trace=[
            *peak,
            radius,
            eig.max(),
            eig.min(),
            np.linalg.norm(field(mp).reshape(-1, 3)[vm.argmax()]),
        ],
        principalPoint=coords[eig[:, 2].argmax()].tolist(),
        vm=vm.max(),
        disp=disp,
        solver=n.__version__,
        mesher=g.__version__,
    )


if __name__ == "__main__":
    n.SetNumThreads(1)
    with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(sys.stderr):
        result = run(json.load(sys.stdin), Path(tmp))
    print(json.dumps(result, allow_nan=False))
