"""Lower and upper bounds of the work of each load case, hence of a mean displacement.

The work J = load x displacement of a clamped body is bounded from both sides:

* below by any continuous displacement u that is zero on the clamp: 2 l(u) - a(u, u) <= J;
* above by any symmetric stress in balance with the load: the integral of s : C^-1 s >= J.

The displacement is the cubic one of the other solves. The stress is the linear Johnson-Mercier
element: each tetrahedron is split into four at its centroid, and the traction is continuous
across every face. J divided by the force is the mean displacement of the loaded face along the
force. J divided by the moment is its mean rotation about the moment. Neither is the largest
displacement, and nothing here bounds a stress.

The bounds hold for the body with straight edges between the corner nodes, not for the curved
one. They do not depend on how far either system was solved: any displacement gives a lower
bound, and what the iterations leave of the balance is carried to the clamp by a second stress.
Rounding is measured, not proven; both bounds are moved outwards by far more than that.
"""

from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as sl

from graded import check, read
from load_cases import affine, read_cases, spread

# The three corners of the face opposite to each corner.
FACES = np.array([[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]])
# Integrals of products of the corner functions over a triangle and a tetrahedron of size one.
ON_FACE = (np.ones((3, 3)) + np.eye(3)) / 12
IN_TET = (np.ones((4, 4)) + np.eye(4)) / 20
# Conditions on the 4 x 4 x 6 stress values of one split tetrahedron: no body force in each
# part (12), and continuous traction across the six inner faces (54).
CONDITIONS, VALUES = 66, 96
RESIDUAL, STEPS = 1e-10, 3000
# Both bounds are moved outwards by this part of themselves. It has to stay ten times above the
# rounding that is measured, or there is no answer.
GUARD = 1e-9
# What an answer says of itself, word for word, so that nobody reads more into it.
SCOPE = dict(
    geometry="straight-tetrahedra",
    quantities=["work", "mean-displacement", "mean-rotation"],
    bounded=["discretization", "solver-residual"],
    measured=["rounding"],
    excluded=["shape", "maximum-displacement", "maximum-stress", "safety-factor"],
)


@dataclass
class Body:
    """The tetrahedra with straight edges, and their faces as sorted corner triples."""

    xyz: np.ndarray
    tets: np.ndarray
    faces: np.ndarray
    of_tet: np.ndarray
    clamped: np.ndarray
    loaded: np.ndarray

    @property
    def points(self):
        return self.xyz[self.faces]

    @property
    def areas(self):
        p = self.points
        return np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1) / 2


def straight_body(msh, clamped, loaded):
    """The corner nodes of a quadratic mesh. `clamped` and `loaded` are its face tags."""
    xyz, cells = read(msh)
    used, tets = np.unique(cells[:, :4], return_inverse=True)
    xyz, tets = xyz[used], np.sort(tets.reshape(-1, 4), axis=1)
    faces, of_tet, count = np.unique(
        tets[:, FACES].reshape(-1, 3), axis=0, return_inverse=True, return_counts=True
    )
    rows = [line.split() for line in msh.read_text().split("$Elements")[1].splitlines()[2:-1]]
    skin = [(int(r[4]), [int(x) - 1 for x in r[-6:-3]]) for r in rows if r[1] == "9"]
    index = {tuple(f): i for i, f in enumerate(faces.tolist())}
    masks = []
    for tags in (clamped, loaded):
        mask = np.zeros(len(faces), dtype=bool)
        for tag, corners in skin:
            if tag in tags:
                mask[index[tuple(sorted(np.searchsorted(used, corners).tolist()))]] = True
        masks.append(mask)
    if len(skin) != (count == 1).sum() or count.max() > 2 or any(not m.any() for m in masks):
        raise ValueError("open or non-manifold skin")
    if (masks[0] & masks[1]).any():
        raise ValueError("a face is both clamped and loaded")
    return Body(xyz, tets, faces, of_tet.reshape(-1, 4), *masks)


def tractions(body, cases):
    """The centroid of the loaded face and the t and w of each case (see `spread`)."""
    p, area = body.points[body.loaded], body.areas[body.loaded]
    centre = np.einsum("f,fia->a", area / 3, p) / area.sum()
    r = p - centre
    second = np.einsum("f,ij,fia,fjb->ab", area, ON_FACE, r, r)
    return centre, {
        key: spread(area.sum(), centre, second, force, moment)
        for key, (force, moment) in cases.items()
    }


def on_normal(normal):
    """The matrices that take the stress xx, yy, zz, yz, xz, xy to the traction on a normal."""
    out = np.zeros((*normal.shape[:-1], 3, 6))
    x, y, z = np.moveaxis(normal, -1, 0)
    for row, column, value in (
        (0, 0, x), (0, 5, y), (0, 4, z),
        (1, 5, x), (1, 1, y), (1, 3, z),
        (2, 4, x), (2, 3, y), (2, 2, z),
    ):  # fmt: skip
        out[..., row, column] = value
    return out


def compliance(E, nu):
    c = np.diag([1 / E] * 3 + [2 * (1 + nu) / E] * 3)
    c[:3, :3] -= nu / E * (1 - np.eye(3))
    return c


def conditions(p):
    """What the 4 x 4 x 6 stress values of one split tetrahedron have to meet, as equations.

    A stress is linear on each part. The part i has the corners FACES[i] and the centroid.
    """
    centre = p.mean(axis=0)
    rows = np.zeros((CONDITIONS, 4, 4, 6))
    row = 0
    for part, corners in enumerate(FACES):
        points = np.vstack([p[corners], centre])
        gradients = np.linalg.inv(np.column_stack([np.ones(4), points]))[1:].T
        rows[row : row + 3, part] = np.swapaxes(on_normal(gradients), 0, 1)
        row += 3
    for one in range(4):
        for two in range(one):
            shared = [k for k in range(4) if k not in (one, two)]
            normal = np.cross(p[shared[0]] - centre, p[shared[1]] - centre)
            across = on_normal(normal / np.linalg.norm(normal))
            for corner in [*shared, None]:
                for part, sign in ((one, 1), (two, -1)):
                    at = 3 if corner is None else FACES[part].tolist().index(corner)
                    rows[row : row + 3, part, at] = sign * across
                row += 3
    return rows


def balanced_stresses(p):
    """The 30 stresses of one split tetrahedron that meet them, 4 x 4 x 6 values each."""
    _, singular, right = np.linalg.svd(conditions(p).reshape(CONDITIONS, VALUES))
    if singular[-1] < 1e-6 * singular[0]:
        raise ValueError("dependent conditions")
    return right[CONDITIONS:].T.reshape(4, 4, 6, -1)


REFERENCE = np.array([[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]], dtype=float)
BASIS = balanced_stresses(REFERENCE)
PAIRS = ((0, 0), (1, 1), (2, 2), (1, 2), (0, 2), (0, 1))


def pushed(F):
    """The 6 x 6 matrices of s -> F s F'. An affine map that is applied to the body and to a
    stress in this way keeps symmetry, zero body force and continuous traction."""
    out = np.empty((len(F), 6, 6))
    for row, (i, j) in enumerate(PAIRS):
        for column, (k, m) in enumerate(PAIRS):
            out[:, row, column] = F[:, i, k] * F[:, j, m]
            if k != m:
                out[:, row, column] += F[:, i, m] * F[:, j, k]
    return out


def element_matrices(p, c):
    """For the 30 stresses of each tetrahedron: the force on its four faces (3 corners x 3 axes
    each), and the complementary energy (twice, as the work)."""
    edges = np.swapaxes(p[:, 1:] - p[:, :1], 1, 2)
    F = edges @ np.linalg.inv((REFERENCE[1:] - REFERENCE[0]).T)
    size = np.cbrt(np.abs(np.linalg.det(F)))
    volumes = np.abs(np.linalg.det(edges)) / 6
    T = pushed(F / size[:, None, None])
    products = np.einsum("vw,ivap,iwbq->abpq", IN_TET, BASIS, BASIS, optimize=True) / 4
    energy = np.einsum(
        "n,nab,abpq->npq", volumes, np.swapaxes(T, 1, 2) @ c @ T, products, optimize=True
    )
    loads = []
    for part, corners in enumerate(FACES):
        q = p[:, corners]
        normal = np.cross(q[:, 1] - q[:, 0], q[:, 2] - q[:, 0]) / 2
        normal *= np.sign(np.einsum("na,na->n", normal, q[:, 0] - p[:, part]))[:, None]
        # The length of this normal is the area of the face.
        moments = np.einsum("vw,wbp->vbp", ON_FACE, BASIS[part, :3])
        traction = np.einsum("ncb,vbp->nvcp", on_normal(normal) @ T, moments, optimize=True)
        loads.append(traction.reshape(len(p), 9, -1))
    loads = np.concatenate(loads, axis=1)
    return loads, energy


def conjugate_gradients(K, b, precondition, enough=RESIDUAL):
    """All right-hand sides at once, until the largest relative residual is small."""
    x, r = np.zeros_like(b), b.copy()
    z = precondition(r)
    p, rz = z.copy(), (r * z).sum(axis=0)
    size = np.linalg.norm(b, axis=0)
    for step in range(STEPS):
        q = K @ p
        alpha = rz / (p * q).sum(axis=0)
        x += alpha * p
        r -= alpha * q
        if (np.linalg.norm(r, axis=0) / size).max() < enough:
            break
        z = precondition(r)
        previous, rz = rz, (r * z).sum(axis=0)
        p = z + rz / previous * p
    residual = np.linalg.norm(b - K @ x, axis=0) / size
    if residual.max() > 10 * enough:
        raise ValueError("equilibrium residual")
    return x, residual, step + 1


def upper_bounds(body, loads, centre, c, enough=RESIDUAL):
    """The complementary energy of a stress in balance with each load.

    The unknowns are the displacements of the faces: they are the multipliers that make the
    traction continuous, so the stress itself never has to be assembled.
    """
    free = ~body.clamped
    number = np.cumsum(free) - 1
    faces, unknowns = body.of_tet, 9 * free.sum()
    rows, columns, entries = [], [], []
    for start in range(0, len(faces), 1000):
        at = faces[start : start + 1000]
        forces, energy = element_matrices(body.xyz[body.tets[start : start + 1000]], c)
        # Force on the faces per displacement of the faces.
        local = forces @ np.linalg.solve(energy, np.swapaxes(forces, 1, 2))
        dof = (9 * number[at][:, :, None] + np.arange(9)).reshape(-1, 36)
        kept = np.repeat(free[at], 9, axis=1)
        both = kept[:, :, None] & kept[:, None, :]
        rows.append(np.broadcast_to(dof[:, :, None], both.shape)[both])
        columns.append(np.broadcast_to(dof[:, None, :], both.shape)[both])
        entries.append(local[both])
    K = sp.csr_matrix(
        (np.concatenate(entries), (np.concatenate(rows), np.concatenate(columns))),
        shape=(unknowns, unknowns),
    )
    p, area = body.points[body.loaded], body.areas[body.loaded]
    b = np.zeros((len(body.faces), 9, len(loads)))
    for i, (t, w) in enumerate(loads.values()):
        traction = t + np.cross(w, p - centre)
        b[body.loaded, :, i] = np.einsum("f,ij,fja->fia", area, ON_FACE, traction).reshape(-1, 9)
    b = b[free].reshape(unknowns, -1)

    # Each face on its own, and continuous displacements for what reaches across the body.
    blocks = K.tobsr((9, 9))
    owner = np.repeat(np.arange(len(blocks.indptr) - 1), np.diff(blocks.indptr))
    diagonal = blocks.indices == owner
    inverse = np.zeros((free.sum(), 9, 9))
    inverse[owner[diagonal]] = np.linalg.inv(blocks.data[diagonal])
    corners = body.faces[free]
    moving = np.setdiff1d(corners, body.faces[body.clamped])
    nodal = sp.csr_matrix(
        (np.ones(corners.size), (np.arange(corners.size), corners.ravel())),
        shape=(corners.size, len(body.xyz)),
    )
    nodal = sp.kron(nodal[:, moving], sp.eye(3)).tocsr()
    coarse = sl.splu(
        (nodal.T @ K @ nodal).tocsc(),
        permc_spec="MMD_AT_PLUS_A",
        options=dict(SymmetricMode=True),
        diag_pivot_thresh=0,
    )

    def precondition(r):
        each = np.einsum("nij,njk->nik", inverse, r.reshape(len(inverse), 9, -1))
        return each.reshape(r.shape) + nodal @ coarse.solve(nodal.T @ r)

    x, residual, steps = conjugate_gradients(K, b, precondition, enough)
    moved, load = (np.zeros((len(body.faces), 9, len(loads))) for _ in range(2))
    moved[free], load[free] = x.reshape(-1, 9, len(loads)), b.reshape(-1, 9, len(loads))
    work, share, rounding = closed_energy(body, c, moved, load)
    return (
        work,
        dict(residual=residual, closure=share, rounding=rounding),
        dict(unknowns=int(unknowns), iterations=steps),
    )


def closed_energy(body, c, moved, load):
    """The work of a stress that is in balance with the load, whatever `moved` was solved to.

    The displacements of the faces give a stress that leaves a small force on the faces.
    `routed` carries that force to the clamp. Both stresses together are in balance, so the
    square of the sum of their norms is an upper bound.
    """
    chunks = [slice(i, i + 1000) for i in range(0, len(body.tets), 1000)]
    cases = load.shape[2]
    first, forces = np.zeros(cases), np.empty((len(body.tets), 36, cases))
    for at in chunks:
        L, H = element_matrices(body.xyz[body.tets[at]], c)
        q = np.linalg.solve(H, np.swapaxes(L, 1, 2) @ moved[body.of_tet[at]].reshape(-1, 36, cases))
        forces[at] = L @ q
        first += np.einsum("npk,npk->k", q, H @ q)
    tree = Tree(body)
    norms = []
    # The first pass closes what the iterations left. The second one meets only rounding.
    for _ in range(2):
        added = tree.route(forces, load)
        second = np.zeros(cases)
        for at in chunks:
            L, H = element_matrices(body.xyz[body.tets[at]], c)
            Q, R = np.linalg.qr(L)
            q = np.linalg.solve(R, np.swapaxes(Q, 1, 2) @ added[at])
            second += np.einsum("npk,npk->k", q, H @ q)
        forces += added
        norms.append(np.sqrt(second / first))
    return first * (1 + norms[0]) ** 2, 2 * norms[0], 2 * norms[1]


class Tree:
    """A path from every tetrahedron through faces to the clamp."""

    def __init__(self, body):
        self.body = body
        count = len(body.tets)
        sides = np.full((len(body.faces), 2), -1)
        flat = body.of_tet.ravel()
        order = np.argsort(flat, kind="stable")
        repeat = np.concatenate([[False], flat[order][1:] == flat[order][:-1]]).astype(int)
        sides[flat[order], repeat] = order  # 4 x tetrahedron + its own number of the face
        self.sides = sides
        slots = np.arange(4 * count).reshape(count, 4)
        both = sides[body.of_tet]
        self.across = np.where(both[..., 0] == slots, both[..., 1], both[..., 0])
        level = np.full(count, -1)
        self.exit = np.zeros(count, dtype=int)
        held = body.clamped[body.of_tet]
        level[held.any(axis=1)] = 0
        self.exit[held.any(axis=1)] = held.argmax(axis=1)[held.any(axis=1)]
        self.levels = [np.flatnonzero(level == 0)]
        while len(self.levels[-1]):
            open_ = np.flatnonzero(level < 0)
            near = self.across[open_]
            reached = (near >= 0) & (level[near // 4] == len(self.levels) - 1)
            found = open_[reached.any(axis=1)]
            self.exit[found] = reached.argmax(axis=1)[reached.any(axis=1)]
            level[found] = len(self.levels)
            self.levels.append(found)
        if (level < 0).any():
            raise ValueError("a part of the body does not reach the clamp")

    def route(self, forces, load):
        """Forces on the faces of each tetrahedron that, added to `forces`, meet the load on
        every free face and leave no resultant force or moment on any tetrahedron."""
        body, cases = self.body, load.shape[2]
        total = forces.reshape(-1, 4, 9, cases)
        missing = load.copy()
        np.subtract.at(missing, body.of_tet, total)
        missing[body.clamped] = 0
        added = np.zeros_like(total)
        first = self.sides[:, 0]
        added[first // 4, first % 4] = missing
        for level, tets in reversed(list(enumerate(self.levels))):
            if not len(tets):
                continue
            out = self.exit[tets]
            corners = body.xyz[body.faces[body.of_tet[tets]]]
            centre = corners[np.arange(len(tets)), out].mean(axis=1)
            arms = corners - centre[:, None, None]
            size = np.abs(arms).max(axis=(1, 2, 3))
            rigid = np.zeros((len(tets), 4, 3, 3, 6))
            rigid[..., range(3), range(3)] = 1
            for k in range(3):
                turn = np.cross(np.eye(3)[k], arms)
                rigid[..., 3 + k] = turn / size[:, None, None, None]
            rigid = rigid.reshape(len(tets), 4, 9, 6)
            left = np.einsum("nfip,nfik->npk", rigid, total[tets] + added[tets])
            leave = rigid[np.arange(len(tets)), out]
            carried = -leave @ np.linalg.solve(np.swapaxes(leave, 1, 2) @ leave, left)
            added[tets, out] += carried
            if level:
                beyond = self.across[tets, out]
                added[beyond // 4, beyond % 4] -= carried
        return added.reshape(forces.shape)


def straight_mesh(body, path):
    """The same body for NGSolve, with the regions `clamped`, `loaded` and `free`."""
    names = ["clamped", "loaded", "free", "body"]
    count = np.bincount(body.of_tet.ravel())
    skin = np.flatnonzero(count == 1)
    groups = np.where(body.clamped[skin], 1, np.where(body.loaded[skin], 2, 3))
    lines = ["$MeshFormat", "2.2 0 8", "$EndMeshFormat", "$PhysicalNames", str(len(names))]
    lines += [f'{3 if k == "body" else 2} {i + 1} "{k}"' for i, k in enumerate(names)]
    lines += ["$EndPhysicalNames", "$Nodes", str(len(body.xyz))]
    lines += [f"{i + 1} {x!r} {y!r} {z!r}" for i, (x, y, z) in enumerate(body.xyz.tolist())]
    lines += ["$EndNodes", "$Elements", str(len(skin) + len(body.tets))]
    cells = [(2, g, f) for g, f in zip(groups.tolist(), body.faces[skin].tolist())]
    # A tetrahedron has to be right-handed.
    p = body.xyz[body.tets]
    turned = np.linalg.det(p[:, 1:] - p[:, :1]) < 0
    tets = body.tets.copy()
    tets[turned] = tets[turned][:, [0, 2, 1, 3]]
    cells += [(4, 4, t) for t in tets.tolist()]
    for i, (kind, group, corners) in enumerate(cells):
        lines.append(" ".join(map(str, [i + 1, kind, 2, group, group, *(c + 1 for c in corners)])))
    path.write_text("\n".join([*lines, "$EndElements", ""]))


def lower_bounds(path, loads, centre, E, nu, order=3):
    """2 l(u) - a(u, u) of the finite element displacement. It holds for any u, solved or not."""
    import ngsolve as n
    from netgen.read_gmsh import ReadGmsh

    mesh = n.Mesh(ReadGmsh(str(path)))
    space = n.VectorH1(mesh, order=order, dirichlet="clamped")
    u, v = space.TnT()

    def strain(w):
        return n.Sym(n.Grad(w))

    K = n.BilinearForm(space, symmetric=True)
    K += E / (1 + nu) * n.InnerProduct(strain(u), strain(v)) * n.dx
    K += E * nu / (1 + nu) / (1 - 2 * nu) * n.div(u) * n.div(v) * n.dx
    pre = n.Preconditioner(K, "bddc")
    K.Assemble()
    solve = n.CGSolver(K.mat, pre.mat, tol=1e-11, maxiter=2000)
    held = ~np.array(list(space.FreeDofs()), dtype=bool)
    out, rounding = [], []
    for t, w in loads.values():
        F = n.LinearForm(space)
        F += n.InnerProduct(affine((n.x, n.y, n.z), centre, t, w), v) * n.ds(
            "loaded", bonus_intorder=2
        )
        F.Assemble()
        field = n.GridFunction(space)
        field.vec.data = solve * F.vec
        if field.vec.FV().NumPy()[held].any():
            raise ValueError("the displacement moves the clamp")
        image = F.vec.CreateVector()
        image.data = K.mat * field.vec
        e = strain(field)
        energies = [
            n.InnerProduct(field.vec, image),
            # The same integral as a sum of squares, for what rounding does to the first one.
            E / (1 + nu) * n.Integrate(n.InnerProduct(e, e), mesh, order=2 * order - 2)
            + E
            * nu
            / (1 + nu)
            / (1 - 2 * nu)
            * n.Integrate(n.Trace(e) ** 2, mesh, order=2 * order - 2),
        ]
        out.append(2 * n.InnerProduct(F.vec, field.vec) - max(energies))
        rounding.append(abs(energies[0] / energies[1] - 1))
    return np.array(out), np.array(rounding)


def mean(force, moment, work):
    """What the work says about the loaded face, where the load is one force or one moment."""
    sizes = np.linalg.norm(force), np.linalg.norm(moment)
    if all(sizes):
        return None
    kind = "displacement" if sizes[0] else "rotation"
    return dict(kind=kind, bounds=[float(x / max(sizes)) for x in work])


def work_bounds(msh, clamped, loaded, cases, E, nu):
    """The bounds for every case on the straight body of one quadratic mesh.

    Work in N mm, mean displacement in mm, mean rotation in rad. `cases` maps an id to a force
    and to a moment about the centroid of the loaded face, in the frame of the mesh.
    """
    body = straight_body(msh, clamped, loaded)
    centre, loads = tractions(body, cases)
    path = msh.with_suffix(".straight.msh")
    straight_mesh(body, path)
    lower, below = lower_bounds(path, loads, centre, E, nu)
    upper, checks, size = upper_bounds(body, loads, centre, compliance(E, nu))
    checks["rounding"] = np.maximum(checks["rounding"], below)
    if not (checks["rounding"] < GUARD / 10).all():
        raise ValueError("rounding is not small against the guard")
    lower, upper = lower * (1 - GUARD), upper * (1 + GUARD)
    p = body.xyz[body.tets]
    return dict(
        scope=SCOPE,
        volume=float(np.abs(np.linalg.det(p[:, 1:] - p[:, :1])).sum() / 6),
        elements=len(body.tets),
        **size,
        guard=GUARD,
        cases=[
            dict(
                id=key,
                work=[float(lower[i]), float(upper[i])],
                mean=mean(*cases[key], (lower[i], upper[i])),
                **{name: float(values[i]) for name, values in checks.items()},
            )
            for i, key in enumerate(cases)
        ],
    )


def answer(msh, groups, rotation, E, nu):
    """The bounds for the one clamp and the one `cases` action of a checked STEP request."""
    check(msh)
    faces = {action["kind"]: tags for action, tags in groups}
    if set(faces) != {"fixed", "cases"}:
        raise ValueError("one clamp and one set of load cases required")
    action = next(a for a, _ in groups if a["kind"] == "cases")
    cases = {
        key: (rotation.T @ force, rotation.T @ moment)
        for key, (force, moment) in read_cases(action).items()
    }
    return work_bounds(msh, faces["fixed"], faces["cases"], cases, E, nu)
