"""Section and axial coordinates for fitted, bonded AT2 tension specimens."""

import hashlib

import numpy as np
from assembly import require


def geometry(m, solids, groups, seam):
    """Verify both bodies by common volume with actual extrusions of the grip."""
    occ = m.occ
    require(
        len(solids) == 2
        and len(groups) == 2
        and all(len(ids) == 1 for _, ids in groups),
        "two full grips",
    )
    ends = {a["kind"]: tags[0] for a, tags in groups}
    require(set(ends) == {"fixed", "force"}, "expected fixed and driven grip")
    caps = [ends["fixed"], seam, ends["force"]]
    x = np.array([occ.getCenterOfMass(2, t)[0] for t in caps])
    face = (2, caps[0])
    area = occ.getMass(*face)
    require(np.all(np.diff(x) > 0) and area > 0, "sweep order")
    for i, tag in enumerate(caps):
        box = m.getBoundingBox(2, tag)
        require(
            m.getType(2, tag) == "Plane"
            and max(abs(box[j] - x[i]) for j in (0, 3)) < 1.0e-6
            and abs(occ.getMass(2, tag) - area) < 1.0e-8 * area,
            "expected matching axial planes",
        )
    for i, (part, length) in enumerate(zip(solids, np.diff(x))):
        endtags = {tag for _, tag in m.getBoundary([part], oriented=False)}
        require(set(caps[i : i + 2]) <= endtags, "grip ownership")
        base = occ.copy([face])
        if i:
            occ.translate(base, x[i] - x[0], 0, 0)
        body = occ.extrude(base, float(length), 0, 0)[1]
        common, _ = occ.intersect(occ.copy([part]), [body])
        v = length * area
        require(
            len(common) == 1
            and common[0][0] == 3
            and all(abs(occ.getMass(*s) - v) < 1.0e-8 * v for s in (part, common[0])),
            "non-prismatic body",
        )
        occ.remove(common, recursive=True)
    occ.synchronize()
    return face, area, x


def grid(x, center, width, spec):
    """Include both crack caps, symmetry plane and material interface as layers."""
    lo, joint, hi = x
    require(
        lo < center - width < center + width < joint,
        "seed must lie inside the first part",
    )
    m = spec["band"]
    require(type(m) is int and 2 <= m <= 64, "axial layers")
    if spec["kind"] == "sector":
        require(m >= 6, "insufficient crack layers")
        # Resolve both the very narrow residual-stiffness layer near x=0
        # relative to the seed and the transitions at the two caps.
        nc = round(0.65 * m)
        inner = (
            width
            * np.r_[
                0.2 * np.sinh(5 * np.linspace(0, 1, nc + 1)) / np.sinh(5),
                np.linspace(0.2, 1, m - nc + 1)[1:],
            ]
        )
        left, right, cap = (m + 1) // 2, (m + 4) // 5, (m + 1) // 2
        a = lo + (center - width - lo) * (1 - np.linspace(1, 0, left + 1) ** 1.6)
        b = (
            center
            + width
            + (joint - center - width) * np.linspace(0, 1, right + 1) ** 1.5
        )
    else:
        count = lambda length: max(2, int(np.ceil(length * m / (2 * width))))
        left, right, cap = map(
            count, (center - width - lo, joint - center - width, hi - joint)
        )
        require(left + right + cap + 2 * m <= 200, "too many axial layers")
        a = np.linspace(lo, center - width, left + 1)
        b = np.linspace(center + width, joint, right + 1)
        inner = np.linspace(0, width, m + 1)
    stations = np.r_[
        a[:-1],
        center - inner[:0:-1],
        center + inner,
        b[1:],
        np.linspace(joint, hi, cap + 1)[1:],
    ]
    require(
        np.diff(stations).min() > 1.0e-10 * max(abs(lo), abs(hi), 1),
        "degenerate layers",
    )
    return stations


def domain(m, face, area, center, radius, x, spec, order):
    require(
        set(spec) == {"kind", "band", "angles", "core", "ligament"}
        and all(
            type(spec[k]) is int and 2 <= spec[k] <= 32
            for k in ("angles", "core", "ligament")
        ),
        "sector counts",
    )
    half = np.sqrt(area) / 2
    boundary = m.getBoundary([face], oriented=False)
    corners = {v for edge in boundary for _, v in m.getBoundary([edge], oriented=False)}
    yz = np.array([m.getValue(0, v, [])[1:] for v in corners])
    require(
        radius < half
        and len(boundary) == len(corners) == 4
        and all(m.getType(*edge) == "Line" for edge in boundary)
        and np.allclose(abs(yz - center[1:]), half, atol=1e-9, rtol=1e-9),
        "centered disk in square section required",
    )
    na, nr, no = spec["angles"], spec["core"], spec["ligament"]
    ns = nr + no
    nx = len(x) - 1
    require(nx * na * ns <= 16000, "sector budget")
    # One octant of a square. Identify all copies of the polar axis and
    # tie u_y=u_z on the diagonal. The other mirror is the z=0 plane.
    ix, ir, it = np.indices((nx + 1, ns + 1, na + 1))

    def index(a, b, c):
        return a * (1 + ns * (na + 1)) + np.where(b == 0, 0, 1 + (b - 1) * (na + 1) + c)

    mask = (ir != 0) | (it == 0)
    i, j, k = ix[mask], ir[mask], it[mask]
    nd = len(i)
    ud = np.arange(3 * nd).reshape(nd, 3)
    ud[k == na, 2] = ud[k == na, 1]
    _, remap = np.unique(ud.ravel(), return_inverse=True)
    ud = remap.reshape(nd, 3)
    nu = int(ud.max()) + 1
    grip = np.zeros(nu)
    grip[ud[i == nx, 0]] = 1
    free = np.ones(nu, bool)
    free[ud[(i == 0) | (i == nx)]] = False
    free[ud[k == 0, 2]] = False
    free[ud[j == 0, 1]] = False
    conn = np.array(np.unravel_index(np.arange(8), (2, 2, 2))).T
    loc = (ix < nx) & (ir < ns) & (it < na)
    a, b, c = ix[loc], ir[loc], it[loc]
    nodes = np.stack([a, b, c], axis=1)[:, None, :] + conn
    dc = index(*nodes.transpose(2, 0, 1))
    uc = ud[dc].reshape(-1, 24)
    ny = na * ns
    t, w = np.polynomial.legendre.leggauss(order)
    q = np.stack(np.meshgrid(*([(t + 1) / 2] * 3), indexing="ij"), axis=-1).reshape(
        -1, 3
    )
    weights = np.prod(
        np.stack(np.meshgrid(*([w / 2] * 3), indexing="ij"), axis=-1), axis=-1
    ).ravel()
    fac = np.where(conn[None, :, :], q[:, None, :], 1 - q[:, None, :])
    N = np.prod(fac, axis=2)
    D = np.roll(fac, 1, axis=2) * np.roll(fac, -1, axis=2) * (2 * conn[None, :, :] - 1)
    angles = np.linspace(0, np.pi / 4, na + 1)
    layers = np.r_[np.linspace(0, 1, nr + 1), np.linspace(1, 2, no + 1)[1:]]
    meta = dict(
        kind="sector",
        angles=angles.tolist(),
        layers=layers.tolist(),
        halfMm=float(half),
        multiplicity=8,
    )
    dtheta = np.diff(angles)[c[:ny, None]]
    theta = angles[c[:ny, None]] + q[:, 2] * dtheta
    ct, st = np.cos(theta), np.sin(theta)

    def layer(s):
        o = np.maximum(layers[s] - 1, 0)
        r = np.minimum(layers[s], 1) * radius + o * (half / ct - radius)
        return r, o * half * st / (ct * ct)

    ra, ra_t = layer(b[:ny, None])
    rb, rb_t = layer(b[:ny, None] + 1)
    rho = ra + (rb - ra) * q[:, 1]
    dr = rb - ra
    r_theta = ra_t + (rb_t - ra_t) * q[:, 1]
    wr = (8 * dtheta * dr * rho) * weights
    dR = D[None, :, :, 1] / dr[:, :, None]
    dT = (D[None, :, :, 2] / dtheta[:, :, None] - dR * r_theta[:, :, None]) / rho[
        :, :, None
    ]
    G = np.zeros((ny, len(q), 8, 3))
    G[:, :, :, 0] = D[None, :, :, 0]
    G[:, :, :, 1] = ct[:, :, None] * dR - st[:, :, None] * dT
    G[:, :, :, 2] = st[:, :, None] * dR + ct[:, :, None] * dT
    radial = np.minimum(layers[j], 1) * radius + np.maximum(layers[j] - 1, 0) * (
        half / np.cos(angles[k]) - radius
    )
    points = np.column_stack(
        (
            x[i],
            center[1] + radial * np.cos(angles[k]),
            center[2] + radial * np.sin(angles[k]),
        )
    )
    return (
        points,
        dc,
        uc,
        free,
        grip,
        N,
        G,
        wr,
        q[:, 0],
        rho * ct + center[1],
        rho * st + center[2],
        meta,
    )


def check_section_map(tri):
    """Bound the quadratic determinant on the entire closed triangle.

    det J of a quadratic plane map is quadratic. Check vertices, edge
    stationary points and the (possible) interior stationary point.
    """

    def det(u, v):
        l = np.array([1 - u - v, u, v])
        dl = np.array([[-1, -1], [1, 0], [0, 1]])
        a, b = [0, 1, 2], [1, 2, 0]
        C = np.vstack(
            ((4 * l - 1)[:, None] * dl, 4 * (l[a, None] * dl[b] + l[b, None] * dl[a]))
        )
        return np.linalg.det(tri.transpose(0, 2, 1) @ C)

    sign = np.sign(np.linalg.det(tri[:, 1:3] - tri[:, 0:1]))
    f, g, h, fg, fh, gh = [
        sign * det(u, v)
        for u, v in ((0, 0), (1, 0), (0, 1), (0.5, 0), (0, 0.5), (0.5, 0.5))
    ]
    threshold = 1.0e-10 * np.max(np.ptp(tri, axis=1), axis=1) ** 2

    def edge(p, q, m):
        a = 2 * (p + q - 2 * m)
        b = q - p - a
        t = np.clip(np.divide(-b, 2 * a, out=np.zeros_like(a), where=a > 0), 0, 1)
        require(
            np.all(np.minimum(np.minimum(p, q), p + t * (b + a * t)) > threshold),
            "folded section edge",
        )
        return a, b

    a, b = edge(f, g, fg)
    c, d = edge(f, h, fh)
    edge(g, h, gh)
    e = 4 * (gh - f) - a - c - 2 * (b + d)
    D = 4 * a * c - e * e
    # If the Hessian is not positive definite the minimum is on the boundary.
    keep = (a > 0) & (D > 0)
    u = np.divide(e * d - 2 * c * b, D, out=np.zeros_like(D), where=keep)
    v = np.divide(e * b - 2 * a * d, D, out=np.zeros_like(D), where=keep)
    inside = keep & (u > 0) & (v > 0) & (u + v < 1)
    require(
        np.all((f + (b * u + d * v) * 0.5)[inside] > threshold[inside]),
        "folded section interior",
    )


def prism(m, sections, x, spec, order):
    """P1 triangle times linear interval, with a quadratic STEP geometry map."""
    require(set(spec) == {"kind", "band"}, "unexpected sweep parameters")
    tags, coords, _ = m.mesh.getNodes()
    sort = np.argsort(tags)
    triangles = np.vstack(
        [m.mesh.getElementsByType(9, f[1])[1].reshape(-1, 6) for f in sections]
    )
    ny = len(triangles)
    nx = len(x) - 1
    require(
        0 < ny * nx <= 24000
        and sum(len(a) for f in sections for a in m.mesh.getElements(*f)[1]) == ny,
        "section budget or non-triangular face",
    )
    tri = coords.reshape(-1, 3)[sort[np.searchsorted(tags[sort], triangles)], 1:]
    check_section_map(tri)
    corners, ids = np.unique(triangles[:, :3].ravel(), return_inverse=True)
    ids = ids.reshape(-1, 3)
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import reverse_cuthill_mckee

    np2 = len(corners)
    graph = coo_matrix(
        (np.ones(3 * ny), (ids.ravel(), np.roll(ids, 1, axis=1).ravel())),
        shape=(np2, np2),
    )
    reorder = reverse_cuthill_mckee(graph.tocsr())
    corners = corners[reorder]
    ids = np.argsort(reorder)[ids]
    yz = coords.reshape(-1, 3)[sort[np.searchsorted(tags[sort], corners)], 1:]
    points = np.column_stack((x.repeat(np2), np.tile(yz, (nx + 1, 1))))
    dc = (np.arange(nx)[:, None, None] * np2 + np.c_[ids, ids + np2][None]).reshape(
        -1, 6
    )
    uc = (3 * dc[:, :, None] + np.arange(3)).reshape(-1, 18)
    grip = np.zeros(3 * len(points))
    grip[-3 * np2 :: 3] = 1
    free = np.repeat((points[:, 0] > x[0]) & (points[:, 0] < x[-1]), 3)
    # Duffy points on a reference triangle; y,z coordinates use Gmsh order
    # (0,1,2,01,12,20). Test the Jacobian before multiplying by axial lengths.
    t, w = np.polynomial.legendre.leggauss(order)
    q = np.stack(np.meshgrid(*([(t + 1) / 2] * 3), indexing="ij"), axis=-1).reshape(
        -1, 3
    )
    weights = np.prod(
        np.stack(np.meshgrid(*([w / 2] * 3), indexing="ij"), axis=-1), axis=-1
    ).ravel() * (1 - q[:, 1])
    t, u, v = q.T
    l = np.column_stack(((1 - u) * (1 - v), u, (1 - u) * v))
    dl = np.array([[-1, -1], [1, 0], [0, 1]])
    a, b = [0, 1, 2], [1, 2, 0]
    B = np.c_[l * (2 * l - 1), 4 * l[:, a] * l[:, b]]
    C = np.concatenate(
        (
            (4 * l - 1)[:, :, None] * dl,
            4 * (l[:, a, None] * dl[b] + l[:, b, None] * dl[a]),
        ),
        axis=1,
    )
    jac = tri[:, None].transpose(0, 1, 3, 2) @ C
    det = np.linalg.det(jac)
    require(np.all(det * det[:, :1] > 0), "folded section")
    wr = abs(det) * weights
    yzq = B @ tri
    dyz = dl @ np.linalg.inv(jac)
    N = np.c_[(1 - t[:, None]) * l, t[:, None] * l]
    G = np.empty((ny, len(q), 6, 3))
    G[:, :, :, 0] = np.c_[-l, l]
    G[:, :, :3, 1:] = dyz * (1 - t[None, :, None, None])
    G[:, :, 3:, 1:] = dyz * t[None, :, None, None]
    meta = dict(
        kind="prism",
        multiplicity=1,
        sectionTriangles=ids.tolist(),
        sectionMm=tri.tolist(),
    )
    return points, dc, uc, free, grip, N, G, wr, t, yzq[:, :, 0], yzq[:, :, 1], meta


def build(m, solids, groups, request, rotation, origin, travel, seam):
    import gmsh

    cfg = request["assembly"]
    phase = cfg["bulkPhase"]
    spec = phase["sweepMesh"]
    require(
        isinstance(spec, dict)
        and spec["kind"] in ("sector", "prism")
        and set(phase)
        <= {
            "bonded",
            "source",
            "seeds",
            "GcNPerMm",
            "lengthMm",
            "seedQuadrature",
            "sweepMesh",
            "forceSpectrum",
            "spectrumRangeMm",
        }
        and len(phase["seeds"]) == 1,
        "unsupported sweep settings",
    )
    seed = phase["seeds"][0]
    center, axis = [np.asarray(seed[k], float) for k in ("centerMm", "normal")]
    width, radius = seed["halfWidthMm"], seed["radiusMm"]
    require(
        center.shape == axis.shape == (3,)
        and np.isfinite([center, axis]).all()
        and 0 < width < radius < 1.0e6
        and np.linalg.norm(axis) > 0,
        "seed disk",
    )
    center = rotation.T @ (center - origin)
    require(
        abs((axis / np.linalg.norm(axis)) @ rotation[:, 0]) > 1 - 1e-13
        and np.allclose(
            request["assembly"]["path"],
            np.outer(travel, rotation[:, 0]),
            atol=1e-12,
            rtol=1e-10,
        ),
        "axial tension only",
    )
    mat = request["material"]
    for material in (mat, request["joint"].get("material", mat)):
        require(
            material["youngsModulus"] == mat["youngsModulus"]
            and material["poissonsRatio"] == 0
            and material.get("model", "linear-elastic-isotropic")
            == "linear-elastic-isotropic",
            "equal modulus and zero Poisson ratio required",
        )
    order = phase.get("seedQuadrature", 3)
    require(type(order) is int and order in (3, 4), "sweep quadrature")
    face, area, ends = geometry(m, solids, groups, seam)
    x = grid(ends, center[0], width, spec)
    gmsh.option.setNumber("Mesh.MeshSizeMax", request["size"])
    gmsh.option.setNumber("Mesh.MeshSizeMin", request["minSize"])
    if spec["kind"] == "prism":
        occ = m.occ
        disk = occ.addDisk(
            ends[0], center[1], center[2], radius, radius, zAxis=[1.0, 0.0, 0.0]
        )
        _, owners = occ.fragment(occ.copy([face]), [(2, disk)])
        sections = owners[0]
        require(len(sections) >= 2, "seed circle must split the section")
        occ.synchronize()
        require(
            abs(sum(occ.getMass(*s) for s in sections) / area - 1) < 1.0e-7,
            "section split",
        )
        gmsh.option.setNumber("Mesh.MinimumCirclePoints", 40)
        gmsh.option.setNumber("Mesh.MeshSizeExtendFromBoundary", 0)
    m.mesh.generate(2)
    m.mesh.setOrder(2)
    if spec["kind"] == "prism":
        m.mesh.optimize("HighOrder")
    data = (
        domain(m, face, area, center, radius, x, spec, order)
        if spec["kind"] == "sector"
        else prism(m, sections, x, spec, order)
    )
    points, dc, uc, free, grip, N, G, wr, t, y, z, meta = data
    require(
        len(points) <= 18000
        and len(points) * len(travel) <= 400000
        and len(dc) * len(N) <= 800000
        and int(np.ptp(uc, axis=1).max()) * len(grip) <= 30000000,
        "sweep size budget",
    )
    require(np.all(wr > 0) and abs(wr.sum() / area - 1) < 1e-3, "sweep section area")
    sha = hashlib.sha256()
    for a in (points, dc, uc, N, wr, G, y, z):
        sha.update(np.ascontiguousarray(a).tobytes())
    meta.update(stationsMm=x.tolist(), areaMm2=float(wr.sum()), cadAreaMm2=float(area))
    return data, x, ends[1], center, radius, width, sha.hexdigest()
