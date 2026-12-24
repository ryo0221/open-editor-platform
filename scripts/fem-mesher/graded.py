"""Generate and verify the six curved end-traction trials for a named STEP pair."""

from pathlib import Path
import sys, numpy as np, math, hashlib, json


def read(p):
    s = p.read_text().splitlines()
    start = s.index("$Nodes") + 2
    rows = np.array(
        [line.split() for line in s[start : start + int(s[start - 1])]], float
    )
    if not np.array_equal(rows[:, 0], np.arange(1, len(rows) + 1)):
        raise ValueError("node numbering")
    t = (
        np.array(
            [
                line.split()[-10:]
                for line in s[s.index("$Elements") + 2 : -1]
                if line.split()[1] == "11"
            ],
            int,
        )
        - 1
    )
    # MSH type 11 orders the last two midsides oppositely to geometry-fem.
    t[:, [8, 9]] = t[:, [9, 8]]
    return rows[:, 1:], t


def quality(nodes, t):
    x = nodes[t]
    a, b, c = (x[:, 1:4] - x[:, :1]).transpose(1, 0, 2)
    edges = x[:, 1:4] - x[:, :1]
    det = np.linalg.det(edges)
    if not np.all(det > 0):
        raise ValueError("inverted corner tet")
    faces = np.stack(
        [np.cross(b - a, c - a), np.cross(c, b), np.cross(a, c), np.cross(b, a)], axis=1
    )
    areas = np.linalg.norm(faces, axis=2)
    centers = np.linalg.solve(edges, ((edges**2).sum(axis=2) / 2)[:, :, None])[:, :, 0]
    radius = 3 * det / (areas.sum(axis=1) * np.linalg.norm(centers, axis=1))
    normals = faces / areas[:, :, None]
    from itertools import combinations

    cos = np.maximum.reduce(
        [
            -(normals[:, i] * normals[:, j]).sum(axis=1)
            for i, j in combinations(range(4), 2)
        ]
    )
    angle = np.degrees(np.arccos(np.clip(cos, -1, 1)))
    lattice = np.array(
        [
            (3 - i - j - k, i, j, k)
            for i in range(4)
            for j in range(4 - i)
            for k in range(4 - i - j)
        ]
    )
    mat = []
    values = []
    grad = np.vstack([-np.ones(3), np.eye(3)])
    for L in lattice / 3:
        mat.append(
            [np.prod(L**e) * 6 / math.prod(map(math.factorial, e)) for e in lattice]
        )
        G = np.vstack(
            [
                (4 * L[:, None] - 1) * grad,
                [
                    4 * (L[i] * grad[j] + L[j] * grad[i])
                    for i, j in [(0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3)]
                ],
            ]
        )
        values.append(np.linalg.det(G.T @ x) / det)
    # det J is cubic. Bound it over the entire element with its Bernstein coefficients.
    ratio = np.linalg.solve(np.array(mat), np.array(values)).min(axis=0)
    return dict(
        elements=len(t),
        radius=radius.min(),
        angle=angle.min(),
        jac=ratio.min(),
        bad=int(((radius < 0.05) | (angle < 2) | (ratio < 0.1)).sum()),
    )


def check(path):
    nodes, tets = read(path)
    q = quality(nodes, tets)
    if q["bad"] or not np.isfinite(list(q.values())).all():
        raise ValueError(q)
    return nodes, tets, q


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def solve(path, h, target):
    import ngsolve as n, importlib
    from netgen.read_gmsh import ReadGmsh

    n.SetNumThreads(1)
    check(target)
    rec = importlib.import_module("round-solids").solve(
        path,
        h,
        imported=n.Mesh(ReadGmsh(str(target))),
        field=target.with_suffix(".npz"),
    )
    rec.update(stepHash=digest(path), meshHash=digest(target))
    target.with_suffix(".json").write_text(json.dumps(rec))


def level(path, target):
    from scipy.spatial import cKDTree

    nodes, tets, q = check(target)
    rec = json.loads(target.with_suffix(".json").read_text())
    if (
        rec["meshHash"] != digest(target)
        or rec["stepHash"] != digest(path)
        or q["elements"] != rec["elements"]
    ):
        raise ValueError("mesh or STEP mismatch")
    with np.load(target.with_suffix(".npz")) as fields:
        xyz = fields["xyz"]
        u = fields["u"]
        dist, idx = cKDTree(nodes).query(xyz)
        field = np.zeros_like(nodes)
        field[idx] = u
        if (
            dist.max() > 1e-8
            or len(np.unique(idx)) != len(nodes)
            or np.abs(field[idx] - u).max() > 1e-10
        ):
            raise ValueError("discontinuous field")
        return dict(
            **rec,
            quality=q,
            nodes=nodes.ravel().tolist(),
            cells=tets.ravel().tolist(),
            u=field.ravel().tolist()
        )


def profile(root, part, suffix):
    if part not in ("multi0", "double0", "cross0") or suffix not in ("", "-offset"):
        raise ValueError("unsupported reference")
    result = json.loads((root / (part[:-1] + suffix + ".json")).read_text())
    if part == "multi0":
        result = result["parts"][0]
    path = root / (part + suffix + ".step")
    if result["sha256"] != digest(path) or result["radius"] != (
        1.01 if suffix else 1.0
    ):
        raise ValueError("STEP or fillet radius mismatch")
    return result["radius"], result["compensationRadius"]


def tool(name, *args):
    return [
        sys.executable,
        str(Path(__file__).with_name("graded-" + name + ".py")),
        *map(str, args),
    ]


if __name__ == "__main__":
    import subprocess

    root, out, part = Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3]
    out.mkdir(exist_ok=True)
    sizes = list(map(float, sys.argv[4:]))
    if (
        not 3 <= len(sizes) <= 10
        or not all(map(math.isfinite, sizes))
        or not all(0 < b < a for a, b in zip(sizes, sizes[1:]))
    ):
        raise ValueError("mesh levels")
    sides = []
    for suffix in ["", "-offset"]:
        profile(root, part, suffix)
        path = root / (part + suffix + ".step")
        runs = []
        for h in sizes:
            mesh = out / (path.stem + str(h) + ".msh")

            if suffix and part in ("multi0", "double0"):
                subprocess.run(
                    tool("pair", root, part, out / (part + str(h) + ".msh"), mesh),
                    check=True,
                )
            else:
                subprocess.run(tool("mesh", path, h, mesh), check=True)
            audit = json.loads(subprocess.check_output(tool("boundary", path, mesh)))
            if not 0 <= audit["maxMm"] < 1e-6:
                raise ValueError(audit)
            mesh.with_suffix(".audit.json").write_text(json.dumps(audit))
            solve(path, h, mesh)
            runs.append(level(path, mesh))
        sides.append(runs)
    (out / (part + ".graded.json")).write_text(
        json.dumps(
            dict(kind="free-wall-1", part=part, sides=sides),
            allow_nan=False,
            separators=(",", ":"),
        )
    )
