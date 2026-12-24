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
from shell_clearance import shell_gap


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def vector(x):
    a = np.asarray(x, dtype=float)
    require(a.shape == (3,) and np.isfinite(a).all(), "invalid vector")
    return a


class ContactError(ValueError):
    def __init__(self, a, b, tags, tri, xyz, shift):
        super().__init__(
            f"境界接触または分離未確認。面 {tags[a]}, {tags[b]}、三角形 {a}, {b}"
        )
        ids = tri[[a, b]].reshape(-1)
        self.patch = dict(
            faces=[int(tags[a]), int(tags[b])],
            triangles=[a, b],
            start=xyz[ids].tolist(),
            end=(xyz[ids] + shift[ids]).tolist(),
        )


def contract(msh, limit, groups, shear=False, audit=None):
    """Smooth transverse contraction of a quadratic mesh with two protected X ends."""
    require(limit in (0.05, 0.1, 0.3), "boundary limit")
    lines = msh.read_text().splitlines()
    start = lines.index("$Nodes") + 2
    count = int(lines[start - 1])
    rows = np.array([line.split() for line in lines[start : start + count]], float)
    require(np.array_equal(rows[:, 0], np.arange(1, count + 1)), "node order")
    xyz = rows[:, 1:]
    lo, hi = xyz.min(axis=0), xyz.max(axis=0)
    require(np.min(hi - lo) > 4 * limit, "part too small")
    surface = [
        line.split()
        for line in lines[lines.index("$Elements") + 2 : -1]
        if line.split()[1] == "9"
    ]
    tri = np.array([row[-6:] for row in surface], int) - 1
    tags = np.array([row[4] for row in surface], int)
    protected = np.zeros(count, dtype=bool)
    for _, ids in groups:
        for tag in ids:
            nodes = tri[tags == tag]
            require(nodes.size, "missing target face")
            protected[nodes] = True
    shift = (lo + hi) / 2 - xyz
    shift[:, 0] = 0
    if shear:
        # y += f(x)*(z-midZ) preserves each continuum section area.
        shift[:, 1] = -shift[:, 2]
        shift[:, 2] = 0
    shift *= np.sin(np.pi * (xyz[:, 0:1] - lo[0]) / (hi[0] - lo[0])) ** 2
    shift[np.minimum(xyz[:, 0] - lo[0], hi[0] - xyz[:, 0]) < 1e-7] = 0
    shift[protected] = 0
    # P2 triangle Bernstein coefficients bound the norm everywhere by convexity.
    v = shift[tri[:, :3]]
    edge = 2 * shift[tri[:, 3:]] - (v + np.roll(v, -1, axis=1)) / 2
    peak = max(np.linalg.norm(a, axis=2).max() for a in (v, edge))
    require(peak > 0, "no movable surface")
    shift *= limit * (1 - 1e-10) / peak
    try:
        shell_gap(xyz, tri, shift, audit=audit)
    except ValueError as exc:
        if "triangles " in str(exc):
            a, b = map(int, str(exc).split("triangles ")[-1].split(","))
            raise ContactError(a, b, tags, tri, xyz, shift) from exc
        raise ValueError("殻の分離検査上限。未評価領域あり") from exc
    if audit is not None:
        from wall_samples import wall_samples

        tets = (
            np.array(
                [
                    line.split()[-10:-6]
                    for line in lines[lines.index("$Elements") + 2 : -1]
                    if line.split()[1] == "11"
                ],
                int,
            )
            - 1
        )
        if len(tets):
            audit["wall"] = [
                wall_samples(x, tri, tets, tags) for x in (xyz, xyz + shift)
            ]
    deviation = np.linalg.norm(shift[tri], axis=2).max()
    for i, point in enumerate(xyz + shift):
        lines[start + i] = str(i + 1) + " " + " ".join(map(str, point))
    msh.write_text("\n".join(lines) + "\n")
    return deviation


def placement(request):
    """STEP-local to world, quaternion xyzw and millimetres."""
    pose = request.get("placement", dict(rotation=[0, 0, 0, 1], translation=[0, 0, 0]))
    q = np.array(pose["rotation"], float)
    require(q.shape == (4,) and abs(np.linalg.norm(q) - 1) < 1e-7, "invalid rotation")
    x, y, z, w = q / np.linalg.norm(q)
    cross = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + 2 * (w * cross + cross @ cross), vector(pose["translation"])


def mesh_volume(m, solids, h, minimum, msh):
    for _, t in m.getEntities(2):
        m.addPhysicalGroup(2, [t], name=f"face{t}")
    for i, (_, tag) in enumerate(solids):
        m.addPhysicalGroup(3, [tag], name=f"body{i}")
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
    g.write(str(msh))


def run(request, root, audit=False):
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
    joint = request.get("joint")
    seam = None
    if joint is not None:
        require(not request.get("compare"), "bonded movement unsupported")
        from scipy.spatial.transform import Rotation

        R, O = placement(request)
        parts = [joint, *joint.get("extra", [])]
        require(len(parts) <= 63, "body budget")
        for i, part in enumerate(parts):
            path2 = root / f"other{i}.step"
            path2.write_bytes(base64.b64decode(part["bytes"], validate=True))
            require("sha256:" + digest(path2) == part["hash"], "second STEP digest")
            other = m.occ.importShapes(str(path2))
            require(len(other) == 1 and other[0][0] == 3, "expected second solid")
            if "placement" in part:
                r, o = placement(part)
                axis = Rotation.from_matrix(R.T @ r).as_rotvec()
                theta = np.linalg.norm(axis)
                if theta > 1e-14:
                    m.occ.rotate(other, 0, 0, 0, *(axis / theta), theta)
                m.occ.translate(other, *(R.T @ (o - O)))
            solids.extend(other)
        m.occ.synchronize()
        before = [m.occ.getMass(*part) for part in solids]
        _, owners = m.occ.fragment(solids[:1], solids[1:])
        m.occ.synchronize()
        require(
            len(owners) == len(before) and all(len(a) == 1 for a in owners),
            "overlapping solids",
        )
        solids = [a[0] for a in owners]
        require(
            len(set(solids)) == len(before) == len(m.getEntities(3))
            and len(m.getEntities(2)) <= 8192,
            "invalid union",
        )
        require(
            np.allclose(before, [m.occ.getMass(*part) for part in solids], rtol=1e-9),
            "volume changed",
        )
        sides = [
            {t for _, t in m.getBoundary([part], oriented=False)} for part in solids
        ]
        shared = {
            face: (i, j)
            for i, a in enumerate(sides)
            for j in range(i)
            for face in a & sides[j]
        }
        require(shared, "one coincident joint required")
        seam = min(shared)
    volume = sum(m.occ.getMass(*part) for part in solids)
    require(0 < volume / h**3 < 20000, "size budget")
    faces = {
        t: np.array([*m.occ.getCenterOfMass(2, t), m.occ.getMass(2, t)])
        for _, t in m.getEntities(2)
    }

    rotation, origin = placement(request)

    def resolve(key):
        require(len(key) == 4, "face signature")
        key = [*(rotation.T @ (vector(key[:3]) - origin)), key[3]]
        matches = [
            t
            for t, pos in faces.items()
            if np.allclose(key[:3], pos[:3], rtol=0, atol=1e-6)
            and np.isclose(key[3], pos[3], rtol=1e-7, atol=1e-6)
        ]
        require(len(matches) == 1, "missing or ambiguous face")
        return matches[0]

    if joint is not None:
        bonds = joint.get("bonds") or [dict(owners=[0, 1], faces=joint["faces"])]
        order = []
        for bond in bonds:
            ids = [resolve(f) for f in bond["faces"]]
            require(
                len(ids) == 2
                and ids[0] == ids[1]
                and ids[0] in shared
                and sorted(bond["owners"]) == sorted(shared[ids[0]]),
                "joint faces differ",
            )
            order.append(ids[0])
        require(
            len(order) == len(shared) and set(order) == set(shared),
            "unconfirmed interface",
        )
        connected = {0}
        for _ in solids:
            for a, b in shared.values():
                if a in connected or b in connected:
                    connected.update([a, b])
        require(len(connected) == len(solids), "unbonded body")
    groups = []
    for action in request["actions"]:
        ids = [resolve(k) for k in action["faces"]]
        if joint is not None:
            require(
                len(ids) == len(action["owners"])
                and all(
                    i not in shared
                    and owner in range(len(solids))
                    and i in sides[owner]
                    for i, owner in zip(ids, action["owners"])
                ),
                "incorrect load body",
            )
        require(
            len(ids) == len(set(ids)) and (ids or action["kind"] == "gravity"),
            "empty or duplicate face",
        )
        groups.append((action, ids))
    fixed = set(t for a, ids in groups if a["kind"] == "fixed" for t in ids)
    require(fixed, "fixed face required")
    msh = root / "volume.msh"
    mesh_volume(m, solids, h, minimum, msh)
    if joint is not None:
        nodes = [set(m.mesh.getElementsByType(11, t)[1].tolist()) for _, t in solids]
        interfaces = {
            t: set(m.mesh.getElementsByType(9, t)[1].tolist()) for t in shared
        }
        for i, a in enumerate(nodes):
            for j in range(i):
                expected = set().union(
                    *(interfaces[t] for t, pair in shared.items() if pair == (i, j))
                )
                require(a & nodes[j] == expected, "interface mesh mismatch")
        seam_points = [m.mesh.getNodes(2, t, True)[1].reshape(-1, 3) for t in order]
        require(
            all(len(x) == len(interfaces[t]) >= 6 for x, t in zip(seam_points, order)),
            "missing interface nodes",
        )
    if audit:
        from cad_samples import sample

        samples = sample()
    g.finalize()
    original = digest(msh)

    def trial(limit, base_volume=None, shear=False):
        path = root / f"trial-{limit}.msh"
        path.write_bytes(msh.read_bytes())
        clearance = {}
        deviation = contract(path, limit, groups, shear, clearance) if limit else 0
        result = solve(
            request,
            path,
            groups,
            fixed,
            faces,
            volume,
            E,
            nu,
            rho,
            original,
            limit,
            deviation,
            base_volume,
            seam_points if seam is not None else None,
        )

        if limit:
            result["clearance"] = clearance
        return result

    ref = trial(0)
    if joint is not None:
        ref["joint"] = dict(
            **ref.pop("interfaceValues"),
            hash=joint["hash"],
            nodes=len(set().union(*interfaces.values())),
            area=sum(faces[t][3] for t in order),
            face=seam,
            hashes=[p["hash"] for p in parts],
            faces=order,
        )
    if audit:
        ref["cadSamples"] = samples
    if request.get("compare") is True:
        trials = []
        for limit, shear in ((0.1, False), (0.3, False), (0.05, False), (0.3, True)):
            try:
                trials.append(dict(trial(limit, ref["volume"], shear), shear=shear))
            except (ValueError, RuntimeError, ArithmeticError) as exc:
                trials.append(
                    dict(
                        limit=limit,
                        shear=shear,
                        contact=getattr(exc, "patch", None),
                        error=(
                            str(exc)
                            if str(exc).startswith(("境界接触", "殻の分離"))
                            else "境界面・要素品質・求解の検査に失敗"
                        ),
                    )
                )
        ref["trials"] = trials
    return ref


def solve(
    request,
    msh,
    groups,
    fixed,
    faces,
    volume,
    E,
    nu,
    rho,
    original,
    limit,
    deviation,
    base_volume,
    seam_points=None,
):
    xyz, cells, quality = check(msh)
    mesh = n.Mesh(ReadGmsh(str(msh)))
    require(mesh.ne == len(cells), "mesh mismatch")
    measured = n.Integrate(1, mesh, order=6)
    if not limit:
        base_volume = measured
        require(abs(measured / volume - 1) < 0.001, "CAD volume mismatch")

    def region(ids):
        return "|".join(f"face{t}" for t in sorted(ids))

    space = n.VectorH1(mesh, order=2, dirichlet=region(fixed))
    u, v = space.TnT()

    if seam_points is not None:
        j = request["joint"]
        mats = [request["material"]] + [
            p.get("material", request["material"]) for p in [j, *j.get("extra", [])]
        ]
        require(
            set(mesh.GetMaterials()) == {f"body{i}" for i in range(len(mats))},
            "material mapping",
        )

        def prop(k, lo, hi):
            vals = {f"body{i}": float(m[k]) for i, m in enumerate(mats)}
            require(all(lo < v < hi for v in vals.values()), "invalid material")
            return mesh.MaterialCF(vals)

        E, nu, rho = (
            prop("youngsModulus", 0, 1e12),
            prop("poissonsRatio", -1, 0.5),
            prop("density", 0, 1e6),
        )

    def sigma(w):
        eps = n.Sym(n.Grad(w))
        return E / (1 + nu) * (eps + nu / (1 - 2 * nu) * n.Trace(eps) * n.Id(3))

    K = n.BilinearForm(space, symmetric=True)
    K += n.InnerProduct(sigma(u), n.Sym(n.Grad(v))) * n.dx
    F = n.LinearForm(space)
    rotation, origin = placement(request)
    mapping = []
    for a, ids in groups:
        kind = a["kind"]
        if kind == "gravity":
            F += (
                n.InnerProduct(rho * n.CF(tuple(rotation.T @ vector(a["value"]))), v)
                * n.dx
            )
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
            traction = n.CF(tuple((rotation.T @ vector(a["value"])) / area))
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
    moments = []
    for field_test in [(0, -n.z, n.y), (n.z, 0, -n.x), (-n.y, n.x, 0)]:
        test.Set(n.CF(field_test))
        moments.append([n.InnerProduct(test.vec, vec) for vec in (F.vec, R)])
    moments = rotation @ np.asarray(moments)
    applied = rotation @ applied
    reaction = rotation @ reaction
    require(
        np.linalg.norm(moments.sum(axis=1))
        < 1e-6
        * max(
            1,
            np.linalg.norm(applied) * np.linalg.norm(np.ptp(xyz, axis=0)),
            np.linalg.norm(moments),
        ),
        "moment equilibrium",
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
    interface_values = {}
    if seam_points is not None:
        from scipy.spatial import cKDTree

        owner = mesh.MaterialCF({f"body{i}": i for i in range(len(mats))})(mp).ravel()
        require(len(owner) == len(vm), "owner sampling")

        def extrema(mask):
            require(mask.any(), "missing material samples")
            return dict(
                vm=float(vm[mask].max()),
                principal=float(eig[mask, 2].max()),
                minimum=float(eig[mask, 0].min()),
            )

        interface = np.zeros(len(vm), dtype=bool)
        peaks = []
        tree = cKDTree(coords)
        for points in seam_points:
            matched = tree.query_ball_point(points, 1e-7)
            require(all(len(ids) >= 2 for ids in matched), "interface sampling")
            on = np.concatenate(matched)
            interface[on] = True
            peaks.append(
                dict(vm=float(vm[on].max()), principal=float(eig[on, 2].max()))
            )
        interface_values = dict(
            domains=[
                dict(bulk=extrema(owner == i), seam=extrema((owner == i) & interface))
                for i in range(len(mats))
            ],
            peaks=peaks,
            **{k: max(p[k] for p in peaks) for k in ("vm", "principal")},
        )
    coords = coords @ rotation.T + origin
    peak = coords[vm.argmax()]
    local = coords.reshape(-1, 10, 3)[vm.argmax() // 10]
    radius = np.linalg.norm(local - peak, axis=1).max()
    return dict(
        **(dict(interfaceValues=interface_values) if seam_points is not None else {}),
        hash=request["hash"],
        mesh=digest(msh),
        original=original,
        limit=limit,
        deviation=deviation,
        baseVolume=base_volume,
        nodes=len(xyz),
        quality=quality,
        volume=measured,
        cadVolume=volume,
        mapping=mapping,
        applied=applied.tolist(),
        reaction=reaction.tolist(),
        appliedMoment=(moments[:, 0] + np.cross(origin, applied)).tolist(),
        reactionMoment=(moments[:, 1] + np.cross(origin, reaction)).tolist(),
        displacementPoint=coords[
            np.linalg.norm(field(mp).reshape(-1, 3), axis=1).argmax()
        ].tolist(),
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
        result = run(
            json.load(sys.stdin), Path(tmp), sys.argv[1:] == ["--audit-control"]
        )
    print(json.dumps(result, allow_nan=False))
