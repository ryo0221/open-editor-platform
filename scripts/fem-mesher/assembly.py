"""Small strain P1 solids with matching, independently displacing interface nodes.
mm/N/MPa, displacement control, fixed normals. Optional finite sliding with Coulomb friction.
"""

import numpy as np
from scipy import sparse as sp
from scipy.sparse.linalg import spsolve
import warnings


def require(ok, message):
    if not ok:
        raise ValueError(message)


def stiffness(x, cells, mat, *, element_data=False):
    E, nu = mat["youngsModulus"], mat["poissonsRatio"]
    require(0 < E < 1e12 and -1 < nu < 0.5, "elastic constants")
    mu = E / (2 * (1 + nu))
    lam = E * nu / ((1 + nu) * (1 - 2 * nu))
    p = x[cells]
    a = p[:, 1:] - p[:, :1]
    volume = np.linalg.det(a) / 6
    require(volume.min() > 1e-12, "inverted tetrahedron")
    g = np.linalg.inv(a).transpose(0, 2, 1)
    g = np.concatenate((-g.sum(axis=1, keepdims=True), g), axis=1)
    # K_ia,jb = V [lambda gi_a gj_b + mu (gi_b gj_a + delta_ab gi.gj)]
    k = lam * np.einsum("tia,tjb->tiajb", g, g) + mu * np.einsum("tib,tja->tiajb", g, g)
    k += mu * np.einsum("tic,tjc,ab->tiajb", g, g, np.eye(3))
    k = k.reshape(-1, 12, 12) * volume[:, None, None]
    if element_data:
        return k, volume, g
    d = (3 * cells[:, :, None] + np.arange(3)).reshape(-1, 12)
    return sp.coo_matrix(
        (k.ravel(), (np.repeat(d, 12, axis=1).ravel(), np.tile(d, (1, 12)).ravel())),
        shape=(3 * len(x),) * 2,
    ).tocsr()


def extract(m, solids, shared, order, groups, request, R, O):
    ids, xyz, _ = m.mesh.getNodes()
    coords = dict(zip(ids, xyz.reshape(-1, 3) @ R.T + O))
    parts = [request, request["joint"], *request["joint"].get("extra", [])]
    lookup = []
    blocks = []
    masses = []
    from release_motion import mass

    count = 0
    for (_, tag), part in zip(solids, parts, strict=True):
        tet = m.mesh.getElementsByType(11, tag)[1].reshape(-1, 10)[:, :4]
        nodes, indices = np.unique(tet, return_inverse=True)
        count += len(nodes)
        require(count <= 12000, "assembly node budget")
        lookup.append({int(v): i + count - len(nodes) for i, v in enumerate(nodes)})
        if "release" in request["assembly"]:
            masses.append(
                mass(
                    np.array([coords[i] for i in nodes]),
                    indices.reshape(-1, 4),
                    part.get("material", request["material"])["density"],
                )
            )
        blocks.append(
            stiffness(
                np.array([coords[i] for i in nodes]),
                indices.reshape(-1, 4),
                part.get("material", request["material"]),
            )
        )

    def triangles(t):
        return m.mesh.getElementsByType(9, t)[1].reshape(-1, 6)[:, :3]

    fixed = set()
    driven = set()
    for action, tags in groups:
        require(action["kind"] in ("fixed", "force"), "grip faces required")
        for tag, owner in zip(tags, action["owners"], strict=True):
            (fixed if action["kind"] == "fixed" else driven).update(
                lookup[owner][int(i)] for i in triangles(tag).ravel()
            )
    require(
        fixed and driven and not fixed & driven,
        "separate fixed and driven faces required",
    )
    connectivity = []
    seams = []
    for index, tag in enumerate(order):
        i, j = shared[tag]
        # Orient each triangle from body i towards j by its incident tetrahedron.
        nodes = triangles(tag)
        keys = {tuple(sorted(t)): k for k, t in enumerate(nodes)}
        normals = np.zeros((len(nodes), 3))
        tets = m.mesh.getElementsByType(11, solids[i][1])[1].reshape(-1, 10)[:, :4]
        for tet in tets:
            for a in range(4):
                key = tuple(sorted(tet[b] for b in range(4) if b != a))
                if key not in keys:
                    continue
                p, q, r = (coords[t] for t in key)
                v = np.cross(q - p, r - p) / 2
                normals[keys[key]] = v * np.sign(v @ (p - coords[tet[a]]))
        area = np.linalg.norm(normals, axis=1)
        require(area.min() > 0, "interface orientation")
        connectivity.extend(np.searchsorted(np.unique(nodes), nodes) + len(seams))
        for node in np.unique(nodes):
            incident = (nodes == node).any(axis=1)
            v = normals[incident].sum(axis=0)
            require(np.linalg.norm(v) > 0.9 * area[incident].sum(), "sharp seam")
            seams.append(
                (
                    lookup[i][int(node)],
                    lookup[j][int(node)],
                    coords[node],
                    v / np.linalg.norm(v),
                    area[incident].sum() / 3,
                    index,
                )
            )
    owners = np.concatenate(
        [np.full(len(mapping), i) for i, mapping in enumerate(lookup)]
    )
    tied = set()
    for i, mapping in enumerate(lookup):
        held = [coords[k] for k, v in mapping.items() if v in fixed | driven]
        if held and np.linalg.matrix_rank(np.array(held) - held[0], tol=1e-8) >= 2:
            tied.add(i)

    def project_cad(x, indices):
        xyz = np.empty_like(x)
        directions = np.empty_like(x)
        for k in np.unique(indices):
            tag = order[k]
            mask = indices == k
            local = ((x[mask] - O) @ R).ravel()
            projected, uv = m.getClosestPoint(2, tag, local)
            xyz[mask] = projected.reshape(-1, 3) @ R.T + O
            directions[mask] = m.getNormal(tag, uv).reshape(-1, 3) @ R.T
        require(
            np.isfinite(xyz).all()
            and np.allclose(np.linalg.norm(directions, axis=1), 1),
            "CAD projection",
        )
        return xyz, directions

    return (
        sp.block_diag(blocks, format="csr"),
        np.array(sorted(fixed)),
        np.array(sorted(driven)),
        seams,
        owners,
        tied,
        np.asarray(connectivity),
        project_cad,
        np.asarray([coords[k] for mapping in lookup for k in mapping]),
        masses,
    )


QUAD = np.eye(3) / 2 + 1 / 6


def project(points, normal, faces, a, b, u):
    """Search current master triangles along a fixed planar normal."""
    axis = np.eye(3)[np.argmin(abs(normal))]
    x = np.cross(normal, axis)
    basis = np.array([x, np.cross(normal, x)]).T
    disp = u.reshape(-1, 3)
    master = (points + disp[a]) @ basis
    slave = (QUAD @ (points + disp[b])[faces]).reshape(-1, 3) @ basis
    tri = master[faces]
    mat = tri[:, 1:] - tri[:, :1]
    original = (points @ basis)[faces]
    require(
        np.all(
            np.linalg.det(mat) * np.linalg.det(original[:, 1:] - original[:, :1]) > 0
        ),
        "folded contact projection",
    )
    inv = np.linalg.inv(mat)
    lo, hi = tri.min(axis=1) - 1e-10, tri.max(axis=1) + 1e-10
    indices = np.full(len(slave), -1)
    rows, cols, weights = [], [], []
    for i, p in enumerate(slave):
        candidates = np.flatnonzero(((lo <= p) & (hi >= p)).all(axis=1))
        for k in candidates:
            v, w = (p - tri[k, 0]) @ inv[k]
            local = [1 - v - w, v, w]
            if min(local) < -1e-9:
                continue
            require(indices[i] < 0 or min(local) < 1e-9, "ambiguous contact")
            if indices[i] >= 0:
                continue
            indices[i] = k
            rows.extend([i] * 6)
            cols.extend([*b[faces[i // 3]], *a[faces[k]]])
            weights.extend([*QUAD[i % 3], *(-np.array(local))])
    M = sp.csr_matrix((weights, (rows, cols)), shape=(len(slave), len(disp)))
    return sp.kron(M, sp.eye(3), format="csr"), indices


def ray_project(points, normals, faces, face_ids, a, b, u, project_cad, reference):
    """Intersect quadrature-point normal lines with current oriented facets."""
    disp = u.reshape(-1, 3)
    slave = (QUAD @ (points + disp[b])[faces]).reshape(-1, 3)
    tri = (points + disp[a])[faces]
    base = points[faces]
    edges = tri[:, 1:] - tri[:, :1]
    n = np.cross(edges[:, 0], edges[:, 1])
    n0 = np.cross(base[:, 1] - base[:, 0], base[:, 2] - base[:, 0])
    require(np.all((n * n0).sum(axis=1) > 0), "folded master")
    n *= np.sign((n0 * normals[::3]).sum(axis=1))[:, None]
    n /= np.linalg.norm(n, axis=1)[:, None]
    radius = np.linalg.norm(edges, axis=2).max(axis=1) + 1e-9
    indices = np.full(len(slave), -1)
    offsets = np.zeros(len(slave))
    matched = np.zeros_like(slave)
    rows, cols, weights = [], [], []
    for i, (p, d) in enumerate(zip(slave, normals)):
        vec = p - tri[:, 0]
        distance = np.linalg.norm(vec - (vec @ d)[:, None] * d, axis=1)
        candidates = np.flatnonzero(
            (face_ids == face_ids[i // 3]) & (n @ d > 0.5) & (distance <= radius)
        )
        for k in candidates:
            v, w, t = np.linalg.solve(np.column_stack((*edges[k], d)), vec[k])
            local = np.array([1 - v - w, v, w])
            if min(local) < -1e-9:
                continue
            if indices[i] >= 0:
                require(
                    min(local) <= 1e-9 and abs(old_t - t) < 1e-8, "ambiguous contact"
                )
                continue
            old_t = t
            indices[i] = k
            matched[i] = local @ base[k]
            rows.extend([i] * 6)
            cols.extend([*b[faces[i // 3]], *a[faces[k]]])
            weights.extend([*QUAD[i % 3], *-local])
    mask = indices >= 0
    if mask.any():
        master, _ = project_cad(matched[mask], face_ids[indices[mask]])
        offsets[mask] = np.sum(normals[mask] * (reference[mask] - master), axis=1)
    M = sp.csr_matrix((weights, (rows, cols)), shape=(len(slave), len(disp)))
    return sp.kron(M, sp.eye(3), format="csr"), indices, offsets


def solve(model, config):
    (
        K,
        fixed,
        driven,
        seams,
        owners,
        tied,
        faces,
        project_cad,
        reference_nodes,
        masses,
    ) = model
    a, b, points, normals, area, face = map(np.asarray, zip(*seams))
    search = any(law.get("largeSliding") for law in config["interfaces"])
    vertices = points
    if search:
        require(
            len(faces) <= 666
            and all(d.get("largeSliding") for d in config["interfaces"]),
            "all contact pairs must use finite sliding",
        )
        face_ids = face[faces[:, 0]]
        planar = (
            face.max() == 0
            and np.max(abs(normals - normals[0])) < 1e-8
            and np.ptp(points @ normals[0]) < 1e-8
        )
        tri = vertices[faces]
        points = (QUAD @ tri).reshape(-1, 3)
        area = np.repeat(
            np.linalg.norm(
                np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1
            )
            / 6,
            3,
        )
        facet = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        facet *= np.sign((facet * normals[faces[:, 0]]).sum(axis=1))[:, None]
        require(np.all(np.linalg.norm(facet, axis=1) > 1e-14), "singular facet")
        normals = np.repeat(facet / np.linalg.norm(facet, axis=1)[:, None], 3, axis=0)
        face = np.repeat(face_ids, 3)
        if not planar:
            points, smooth = project_cad(points, face)
            orientation = np.sum(smooth * normals, axis=1)
            require(np.min(abs(orientation)) > 0.9, "curved contact needs refinement")
            normals = smooth * np.sign(orientation)[:, None]
    N = len(points)

    def dofs(rows):
        return (3 * rows[:, None] + np.arange(3)).ravel()

    load = dofs(driven)
    support = dofs(fixed)
    free = np.setdiff1d(np.arange(K.shape[0]), np.r_[load, support])
    jump = (
        None
        if search
        else sp.csr_matrix(
            (
                np.tile([-1.0, 1.0], 3 * N),
                (
                    np.repeat(np.arange(3 * N), 2),
                    np.column_stack((dofs(a), dofs(b))).ravel(),
                ),
            ),
            shape=(3 * N, K.shape[0]),
        )
    )

    # Refine integration of the interface law without adding bulk DOFs.
    # Midpoint weights preserve linear fields and transpose transfer preserves work.
    divisions = config.get("interfaceRefinements", 0)
    require(
        type(divisions) is int and 0 <= divisions <= 4 and not (search and divisions),
        "interface subdivisions",
    )
    for _ in range(divisions):
        require(len(faces) <= 5000, "interface subdivision budget")
        pairs = np.stack([faces, np.roll(faces, -1, axis=1)], axis=-1).reshape(-1, 2)
        edges, index = np.unique(np.sort(pairs, axis=1), axis=0, return_inverse=True)
        mid = sp.csr_matrix(
            (
                np.full(2 * len(edges), 0.5),
                (np.repeat(np.arange(len(edges)), 2), edges.ravel()),
            ),
            shape=(len(edges), N),
        )
        weights = sp.vstack([sp.eye(N), mid], format="csr")
        jump = sp.kron(weights, sp.eye(3), format="csr") @ jump
        i, j, k = faces.T
        l, m, o = index.reshape(-1, 3).T + N
        faces = np.vstack(
            [np.column_stack(t) for t in [(i, l, o), (l, j, m), (o, m, k), (l, m, o)]]
        )
        points = vertices = weights @ points
        normals = weights @ normals
        normals /= np.linalg.norm(normals, axis=1)[:, None]
        a, b, face = [np.r_[z, z[edges[:, 0]]] for z in (a, b, face)]
        N = len(points)
        t = points[faces]
        area = np.bincount(
            faces.ravel(),
            weights=np.repeat(
                np.linalg.norm(np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0]), axis=1)
                / 6,
                3,
            ),
            minlength=N,
        )

    def field(name):
        v = np.array([config["interfaces"][i][name] for i in face], float)
        require(v.shape == (N,) and np.isfinite(v).all(), name)
        return v

    require(len(config["interfaces"]) == face.max() + 1, "one law per interface")
    kn, kt, mu, gap = map(field, ("kn", "kt", "mu", "gap"))
    require(
        min(kn.min(), kt.min()) > 0 and min(gap.min(), mu.min()) >= 0,
        "contact parameters",
    )
    cohesive = np.array([config["interfaces"][i]["law"] == "cohesive" for i in face])
    require(
        all(d["law"] in ("cohesive", "friction") for d in config["interfaces"]), "law"
    )
    margin = np.full(N, -1.0)
    damage = np.zeros(N)
    initial = np.zeros(N, bool)
    T = np.ones(N)
    S = np.ones(N)
    GI = np.ones(N)
    GII = np.ones(N)
    eta = np.ones(N)
    for i, d in enumerate(config["interfaces"]):
        mask = face == i
        if d["law"] == "friction":
            continue
        require(not gap[mask].any() and d["source"].strip(), "cohesive data")
        for key, target in zip(
            ("normal", "shear", "GIc", "GIIc", "eta"), (T, S, GI, GII, eta)
        ):
            require(0 < d[key] < 1e12, key)
            target[mask] = d[key]
        if "crack" in d:
            center = np.asarray(d["crack"]["center"])
            radius = d["crack"]["radius"]
            require(center.shape == (3,) and radius > 0, "crack geometry")
            margin[mask] = 1 - np.linalg.norm(points[mask] - center, axis=1) / radius
            damaged = mask & (margin >= 0)
            require(damaged.any() and not damaged[mask].all(), "unresolved crack")
            initial |= damaged
    damage[initial] = 1
    seed_margin = margin.copy()
    margin.fill(-1.0)
    from cohesive_contour import contour

    require(
        np.all(
            np.minimum(GI, GII)[cohesive]
            > np.maximum(T * T / (2 * kn), S * S / (2 * kt))[cohesive]
        ),
        "insufficient cohesive stiffness",
    )

    if search:
        require(
            not cohesive.any() and np.max(mu) <= 2,
            "finite sliding requires friction interfaces, coefficient 0 to 2",
        )
    offset = np.zeros(N)
    old_offset = offset
    matches = None
    shape = np.arange(N + 1)
    nn = normals[:, :, None] * normals[:, None, :]
    tangent = np.eye(3) - nn
    u = np.zeros(K.shape[0])
    slip = np.zeros_like(points)
    history = []
    # Batch-only front studies omit dense per-site fields at each increment.
    import os

    compact = os.environ.get("FEM_FRONT_ONLY") == "1" and cohesive.all()
    history_limit = 500000 if compact else (250000 if divisions else 50000)
    path = np.asarray(config["path"], float)
    require(
        path.ndim == 2
        and path.shape[1] == 3
        and 0 < len(path) <= 100
        and np.isfinite(path).all()
        and N * len(path) <= history_limit,
        "path",
    )
    steps = config.get("substeps", 1)
    require(
        type(steps) is int
        and steps >= 1
        and (steps == 1 or search)
        and len(path) * steps <= 100
        and N * len(path) * steps <= history_limit,
        "increment budget",
    )
    if steps > 1:
        path = np.concatenate(
            [
                np.linspace(p, q, steps + 1)[1:]
                for p, q in zip(np.vstack([np.zeros(3), path[:-1]]), path)
            ]
        )
    limit = config["maxPenetration"]
    require(0 < limit < 1e6, "penetration")
    previous = np.zeros(3)
    grip0 = np.zeros(len(load))
    grip_force0 = np.zeros(len(load))
    rotations = np.asarray(config.get("rotations", np.zeros_like(path)), float)
    origin = np.asarray(config.get("pivot", [0, 0, 0]), float)
    require(
        rotations.shape == path.shape
        and np.isfinite(rotations).all()
        and origin.shape == (3,)
        and np.isfinite(origin).all()
        and np.max(np.linalg.norm(rotations, axis=1)) <= 0.02
        and (not search or not rotations.any()),
        "small rotations on cohesive grips only",
    )
    # Remove rigid translations before multiplying by K to avoid cancellation
    # at complete separation. Each elastic block annihilates translations.
    roots = np.unique(owners, return_index=True)[1]
    supplied = returned = work = loss = transport = 0.0
    last_equilibrium = u.copy()
    motion = None
    endpoint_loss = 0.0
    old_u = u.copy()
    old_jump = None
    old_pressure = np.zeros(N)
    elastic_shear = np.zeros_like(points)
    old_contact = np.zeros(N, dtype=bool)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        for step, target in enumerate(path):
            if search and not planar:
                moving = np.setdiff1d(owners[driven], owners[fixed])
                u.reshape(-1, 3)[np.isin(owners, moving)] += target - previous
            grip = (
                target + np.cross(rotations[step], reference_nodes[driven] - origin)
            ).ravel()
            u[load] = grip
            for it in range(80):
                if search:
                    if planar:
                        jump, matches = project(vertices, normals[0], faces, a, b, u)
                    else:
                        jump, matches, offset = ray_project(
                            vertices,
                            normals,
                            faces,
                            face_ids,
                            a,
                            b,
                            u,
                            project_cad,
                            points,
                        )
                delta = (jump @ u).reshape(-1, 3)
                opening = np.sum(delta * normals, axis=1)
                shear = delta - opening[:, None] * normals
                gapnow = gap + opening + offset
                contact = gapnow < 0
                sliding = (~cohesive) | (damage >= 1)
                z = np.where(sliding[:, None], shear - slip, shear)
                if search:
                    # Accumulate relative motion of material points, not a
                    # difference of displacements at two different masters.
                    relative = (jump @ (u - old_u)).reshape(-1, 3)
                    z = elastic_shear + np.einsum("nij,nj->ni", tangent, relative)
                    z[~old_contact] = 0
                length = np.linalg.norm(z, axis=1)
                direction = z / np.maximum(length, 1e-25)[:, None]
                effective = np.where(sliding, 0, 1 - damage)
                nk = kn * np.where(contact, 1, effective)
                pressure = nk * gapnow
                tk = kt * np.where(sliding, contact, effective)
                if search:
                    tk[~old_contact] = 0
                cap = mu * np.maximum(-pressure, 0)
                sliding_now = sliding & ((tk * length > cap) | ((mu == 0) & contact))
                if search:
                    sliding_now &= old_contact
                shearstress = np.where(sliding_now, cap, tk * length)
                traction = (
                    pressure[:, None] * normals + shearstress[:, None] * direction
                )
                elastic = u
                if search:
                    vectors = u.reshape(-1, 3)
                    elastic = (vectors - vectors[roots][owners]).ravel()
                internal = K @ elastic + jump.T @ (area[:, None] * traction).ravel()
                norm = np.linalg.norm(internal[free])
                if norm <= 1e-8 * max(1, np.linalg.norm(internal[load])):
                    # Bilinear separation with BK energy in proportional loading.
                    energy1 = kn * np.maximum(opening, 0) ** 2
                    energy2 = kt * np.sum(shear**2, axis=1)
                    total = energy1 + energy2
                    demand = np.sqrt(energy1 * kn / T**2 + energy2 * kt / S**2)
                    gc = GI + (GII - GI) * (energy2 / np.maximum(total, 1e-30)) ** eta
                    active = cohesive & (demand > 1) & (damage < 1)
                    candidate = damage.copy()
                    ratio = total[active] / (2 * gc[active] * demand[active] ** 2)
                    candidate[active] = np.clip(
                        (1 - 1 / demand[active]) / (1 - ratio), 0, 1
                    )
                    candidate[active & (total >= 2 * gc * demand)] = 1
                    completed = (candidate == 1) & (damage < 1)
                    if not completed.any() and np.max(candidate - damage) <= 1e-7:
                        break
                    damage = np.maximum(candidate, damage)
                    continue
                matrix = nk[:, None, None] * nn + tk[:, None, None] * tangent
                s = sliding_now
                d = direction[s, :, None]
                matrix[s] = (
                    nk[s, None, None] * nn[s]
                    + (cap[s] / np.maximum(length[s], 1e-25))[:, None, None]
                    * (tangent[s] - d * d.transpose(0, 2, 1))
                    - (mu[s] * nk[s])[:, None, None] * d * normals[s, None, :]
                )
                D = sp.bsr_matrix(
                    (matrix * area[:, None, None], shape[:-1], shape),
                    shape=(3 * N, 3 * N),
                )
                J = K + jump.T @ D @ jump
                du = spsolve(J[free][:, free], -internal[free])
                require(np.isfinite(du).all(), "singular tangent")
                u[free] += du
            else:
                raise ValueError(f"interface equilibrium step {step}, residual {norm}")
            # Track the zero contour of the final separation criterion, not
            # the midpoint between a failed node and a surviving one.
            if cohesive.any():
                drive = total / (2 * gc * np.maximum(demand, 1e-30)) - 1
                margin[cohesive] = np.maximum(margin[cohesive], drive[cohesive])
                failed = (damage >= 1) & ~initial
                margin[failed] = np.maximum(margin[failed], 0)
                margin[damage < 1] = np.minimum(margin[damage < 1], -1e-14)
            require(np.min(gapnow) >= -limit, "excessive penetration")
            # Refuse unsupported rigid modes, including a detached interior body
            # even when its residual is exactly zero.
            anchored = set(tied)
            for _ in range(int(owners.max()) + 1):
                before = len(anchored)
                for k in np.unique(face):
                    bonded = (face == k) & ~sliding
                    pts = points[bonded]
                    if (
                        len(pts) < 3
                        or np.linalg.matrix_rank(pts - pts[0], tol=1e-8) < 2
                    ):
                        continue
                    edge = {int(owners[z[bonded][0]]) for z in [a, b]}
                    if edge & anchored:
                        anchored.update(edge)
                if len(anchored) == before:
                    break
            require(len(anchored) == owners.max() + 1, "unsupported assembly")
            new = slip.copy()
            new[sliding] = (
                shear[sliding]
                - direction[sliding] * (shearstress[sliding] / kt[sliding])[:, None]
            )
            if search:
                last_shear = elastic_shear
                elastic_shear = direction * (shearstress / kt)[:, None]
                endpoint_loss += float(
                    area @ (shearstress * np.linalg.norm(z - elastic_shear, axis=1))
                )
                if old_jump is not None:
                    # Difference between force work on material DOFs and
                    # normal gap work when the projection stencil changes.
                    de = elastic_shear - last_shear
                    relative_old = (old_jump @ (u - old_u)).reshape(-1, 3)
                    # Symmetric endpoint quadrature of traction against
                    # irreversible tangential motion. The two projection
                    # operators need not select the same master triangle.
                    plastic0 = relative_old - de
                    plastic1 = relative - de
                    dissipated = (
                        kt
                        * (
                            np.sum(last_shear * plastic0, axis=1)
                            + np.sum(elastic_shear * plastic1, axis=1)
                        )
                        / 2
                    )
                    loss += float(area @ np.maximum(0, dissipated))
                    change = old_jump - jump
                    p0 = (area[:, None] * old_pressure[:, None] * normals).ravel()
                    p1 = (area[:, None] * pressure[:, None] * normals).ravel()
                    transport += float((p0 @ (change @ u) + p1 @ (change @ old_u)) / 2)
                    transport += float(
                        (area * (old_pressure + pressure)) @ (old_offset - offset) / 2
                    )
                old_offset = offset
                old_u = u.copy()
                old_jump = jump
                old_pressure = pressure
                old_contact = contact
            else:
                loss += float(area @ (shearstress * np.linalg.norm(new - slip, axis=1)))
            slip = new
            f = internal[load].reshape(-1, 3).sum(axis=0)
            reaction = internal[support].reshape(-1, 3).sum(axis=0)
            require(
                np.linalg.norm(f + reaction) < 1e-5 * max(1, np.linalg.norm(f)),
                "equilibrium",
            )
            increment = float((grip - grip0) @ (internal[load] + grip_force0) / 2)
            supplied += max(0, increment)
            returned += max(0, -increment)
            work += increment
            grip0 = grip
            grip_force0 = internal[load].copy()
            witness = None
            if cohesive.all():
                from incremental_work import probe

                witness = probe(
                    K,
                    u - last_equilibrium,
                    np.linalg.norm(target - previous),
                    jump,
                    normals,
                    area,
                    opening,
                    shear,
                    damage,
                    kn,
                    kt,
                    T,
                    S,
                    GI,
                    GII,
                    eta,
                    spectrum=(
                        (free, load, config.get("machineNPerMm", 0))
                        if config.get("stabilityModes")
                        else None
                    ),
                )
                last_equilibrium = u.copy()
            previous = target
            # Recoverable interface spring energy per current reference area.
            stored = float(
                area
                @ (
                    nk * gapnow**2
                    + np.divide(shearstress**2, tk, out=np.zeros_like(tk), where=tk > 0)
                )
                / 2
            )
            bulk = float(elastic @ (K @ elastic) / 2)
            if masses and config["release"]["index"] == step:
                from release_motion import release

                require(
                    search and np.any(contact) and len(masses) == 2,
                    "release requires active sliding pair",
                )
                motion = release(
                    K, free, np.concatenate(masses), elastic, stored, config["release"]
                )
            history.append(
                dict(
                    requestedStep=step // steps,
                    substep=step % steps + 1,
                    displacement=target.tolist(),
                    rotation=rotations[step].tolist(),
                    moment=np.cross(
                        reference_nodes[driven] - origin, internal[load].reshape(-1, 3)
                    )
                    .sum(axis=0)
                    .tolist(),
                    force=f.tolist(),
                    reaction=reaction.tolist(),
                    residual=float(norm),
                    iterations=it + 1,
                    directionalWork=witness,
                    externalWork=work,
                    suppliedWorkNmm=supplied,
                    returnedWorkNmm=returned,
                    bulkEnergy=bulk,
                    backwardFrictionWork=endpoint_loss if search else None,
                    normalTransportNmm=transport if search else None,
                    balanceResidualNmm=(
                        work - bulk - stored - loss - transport if search else None
                    ),
                    energyGapNmm=work - bulk - stored - loss if search else None,
                    interfaceEnergy=stored,
                    frictionWork=loss,
                    # Same displaced facets and quadrature locations as project/ray_project.
                    master=(vertices + u.reshape(-1, 3)[a]).tolist() if search else None,
                    slave=(vertices + u.reshape(-1, 3)[b]).tolist() if search else None,
                    positions=((QUAD @ (vertices + u.reshape(-1, 3)[b])[faces])
                               .reshape(-1, 3).tolist()) if search else None,
                    masterTriangles=matches.tolist() if search else None,
                    pressureHold=(
                        "no-master-triangle" if search and np.any(matches < 0) else None
                    ),
                    crackFront=(
                        [] if search else contour(faces, points, seed_margin, margin)
                    ),
                    crackArea=float(area[damage >= 1].sum()),
                    growthArea=float(area[(damage >= 1) & ~initial].sum()),
                    damage=([float(max(damage))] if compact else damage.tolist()),
                    opening=None if compact else gapnow.tolist(),
                    normalMPa=None if compact else pressure.tolist(),
                    shearMPa=None if compact else shearstress.tolist(),
                    slip=None if compact else sliding_now.tolist(),
                )
            )
    require(not masses or motion is not None, "release index")
    from load_limit import assess

    return dict(
        frontOnly=bool(compact),
        initialDamage=initial.tolist(),
        releaseMotion=motion,
        forceControl=(
            assess(history, config.get("machineNPerMm")) if cohesive.all() else None
        ),
        vertices=vertices.tolist(),
        triangles=faces.tolist(),
        points=points.tolist(),
        normals=normals.tolist(),
        areas=area.tolist(),
        interface=face.tolist(),
        history=history,
        settings=config,
        safety=None,
        scope=(
            "P1, Coulomb finite sliding, fixed facet normals"
            if search
            else "matching P1, displacement grips, small sliding, static increments"
        ),
    )
