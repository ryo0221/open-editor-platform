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
from step_placement import placement
from step_inputs import elastic_constants
from load_cases import read_cases, traction as case_traction, usable_cpus
from graded import check, digest
from peak_edges import nearest, singular_edges
from shell_clearance import shell_gap


# Resource limits for cubic displacement, in tetrahedra. They bound memory and
# time only and take no part in any quality or convergence decision. The audit
# series solves one shape at a time and measured about 4.2 GB at 37,000.
CUBIC_TETS = 24000
AUDIT_CUBIC_TETS = 48000


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def has_cases(request):
    return any(a.get("kind") == "cases" for a in request.get("actions", []))


def threads(request):
    """Two for load cases on a machine with room for them: the Host runs up to two solves."""
    return 2 if has_cases(request) and usable_cpus() >= 4 else 1


def parallel(request):
    count = threads(request)
    n.SetNumThreads(count)
    return n.TaskManager() if count > 1 else contextlib.nullcontext()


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


def trial_error(exc):
    text = str(exc)
    known = text.startswith(("境界接触", "殻の分離"))
    return text if known else "境界面・要素品質・求解の検査に失敗"


def fade_protected(xyz, boxes, width):
    """Fixed physical transition, independent of the nearest layer of nodes."""
    fade = np.ones(len(xyz))
    require(width > 0 and len(boxes) > 0, "protection width")
    for box in boxes:
        lower, upper = np.asarray(box).reshape(2, 3)
        require(np.all(lower <= upper), "protected box")
        distance = np.linalg.norm(xyz - np.clip(xyz, lower, upper), axis=1)
        t = np.minimum(1, distance / width)
        fade *= t * t * (3 - 2 * t)
    return fade


def contract(msh, limit, groups, shear=False, audit=None, shared=(), guard=None, balance=False):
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
    # Internal faces stay fixed. Only the exterior forms a closed skin.
    if shared:
        inner = np.isin(tags, list(shared))
        protected[tri[inner]] = True
        tri, tags = tri[~inner], tags[~inner]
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
    stepped_shear = shear and any(a.get("kind") == "fixed" and len(ids) > 1 for a, ids in groups)
    if guard:
        # C1 at both ends. Any point inside a protected STEP face box
        # stays put, including the collar ledge between coaxial supports.
        shift *= fade_protected(xyz, guard["boxesMm"], guard["widthMm"])[:, None]
        require(not np.any(shift[protected]), "protected face enclosure")
        if audit is not None:
            audit["transition"] = guard
    shift[protected] = 0
    if stepped_shear and not guard:
        from graded import read
        # Retain the initial quadratic curvature offsets. Transport each
        # midside by the same affine increment as the straight edge.
        _, cells = read(msh)
        for k,(i,j) in enumerate(((0,1),(1,2),(0,2),(0,3),(1,3),(2,3)),4):
            shift[cells[:,k]]=(shift[cells[:,i]]+shift[cells[:,j]])/2
        require(not np.any(shift[protected]),"support motion")
    # P2 triangle Bernstein coefficients bound the norm everywhere by convexity.
    def peak(delta):
        v = delta[tri[:, :3]]
        edge = 2 * delta[tri[:, 3:]] - (v + np.roll(v, -1, axis=1)) / 2
        value = max(np.linalg.norm(a, axis=2).max() for a in (v, edge))
        require(value > 0, "no movable surface")
        return value

    if balance:
        from balanced_nodes import balanced
        from graded import read

        shift = balanced(xyz, read(msh)[1], shift, limit * (1 - 1e-10), peak)
    else:
        shift *= limit * (1 - 1e-10) / peak(shift)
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


def mesh_volume(m, solids, h, minimum, msh, smooth=False, budget=CUBIC_TETS):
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
    if smooth:
        M.optimize("Netgen")
        M.optimize("Relocate3D", niter=4)
        require(len(M.getElementsByType(4)[0]) <= budget, "optimized cubic mesh budget")
    M.setOrder(2)
    M.optimize("HighOrder")
    g.write(str(msh))


def settle(msh):
    """Round the nodes to 1e-9 mm. Gmsh repeats a mesh only to about 1e-14 mm, and shapes
    solved in separate requests are paired by the digest of the mesh they start from."""
    lines = msh.read_text().splitlines()
    start = lines.index("$Nodes") + 2
    for i in range(start, start + int(lines[start - 1])):
        tag, *xyz = lines[i].split()
        lines[i] = " ".join([tag, *(repr(round(float(x), 9) + 0.0) for x in xyz)])
    msh.write_text("\n".join(lines) + "\n")


def run(request, root, audit=False):
    path = root / "body.step"
    path.write_bytes(base64.b64decode(request["bytes"], validate=True))
    require("sha256:" + digest(path) == request["hash"], "STEP digest")
    h, minimum = request["size"], request["minSize"]
    require(0 < minimum <= h < 1e6, "size")
    material = request["material"]
    E, nu, rho = elastic_constants(material)
    g.initialize()
    g.option.setNumber("General.Terminal", 0)
    g.option.setNumber("General.NumThreads", 1)
    m = g.model
    m.occ.importShapes(str(path))
    m.occ.synchronize()
    solids = m.getEntities(3)
    require(len(solids) == 1 and len(m.getEntities(2)) <= 8192, "expected one solid")
    joint = request.get("joint")
    auto_gap = None
    seam = None
    if joint is not None:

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
        cfg=request.get("assembly",{})
        if cfg.get("rigidScan"):
            from contact_search import scan
            try:
                return scan(m,solids,R,O,request)
            finally:
                g.finalize()
        if "autoGapMm" in cfg:
            from contact_search import close_pair
            require(not joint.get("bonds") and not request.get("compare"),"automatic discovery requires unbonded bodies")
            auto_gap=close_pair(m,solids,R,cfg)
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
        if request.get("sweepX"):
            from sweep_mesh import stack

            solids = stack(m, solids, h)
            g.option.setNumber("Mesh.MinimumCirclePoints", 24)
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
    # A stepped support has no single constant section to extrude.
    multi_collar = "collar" in request and sum(
        len(a["faces"]) for a in request["actions"] if a["kind"] == "fixed"
    ) > 1
    if request.get("sweepZ") and not multi_collar:
        from sweep_mesh import stack

        require(joint is None, "single prism required")
        solids = stack(m, solids, h, 2)
        g.option.setNumber("Mesh.MinimumCirclePoints", 32)
    volume = sum(m.occ.getMass(*part) for part in solids)
    require(0 < volume / h**3 < 20000, "size budget")
    def face_properties():
        return {
            t: np.array([*m.occ.getCenterOfMass(2, t), m.occ.getMass(2, t)])
            for _, t in m.getEntities(2)
        }

    faces = face_properties()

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
        if auto_gap:
            require(len(shared)==1 and m.getType(2,seam)=="Plane" and abs(faces[seam][3]-auto_gap["area"])<1e-6,"partial gap match")
            signature=[*(rotation@faces[seam][:3]+origin),float(faces[seam][3])]
            joint["bonds"]=[dict(owners=[0,1],faces=[signature,signature])]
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

    if any("boundaries" in a for a in request["actions"]):
        require(
            joint is None
            and all("boundaries" in a for a in request["actions"])
            and [a["kind"] for a in request["actions"]] == ["fixed", "cases"]
            and "collar" not in request,
            "unsupported boundary transfer",
        )

    def check_boundary(tag, proof):
        require(m.getType(2, tag) == "Plane", "planar boundary required")
        edges = []
        circles = []
        for dim, edge in m.getBoundary([(2, tag)], oriented=False):
            if m.getType(dim, edge) == "Circle":
                lo, hi = m.getParametrizationBounds(dim, edge)
                require(lo[0] == 0 and hi[0] == 2*np.pi and not m.getBoundary([(dim,edge)]),
                        "full circular edge required")
                # Restricted to an axial STEP seam. Recover the centre from
                # the radial direction and tangent, not an approximate COM.
                start = m.getValue(dim, edge, [0])
                tangent = m.getDerivative(dim, edge, [0])
                radial = np.cross(tangent, proof["normal"])
                require(np.count_nonzero(radial) == 1, "non-axial circle seam")
                axis = np.argmax(abs(radial))
                opposite = m.getValue(dim, edge, [np.pi])
                if opposite[axis] > start[axis]:
                    radial[axis] = -abs(radial[axis])
                else:
                    radial[axis] = abs(radial[axis])
                circles.append([*(start-radial), abs(radial[axis])])
                continue
            require(m.getType(dim, edge) == "Line", "straight edge required")
            edges.append(
                sorted(
                    m.getValue(d, v, []).tolist()
                    for d, v in m.getBoundary([(dim, edge)], oriented=False)
                )
            )
        require(sorted(circles) == proof.get("circles", []), "STEP circle mismatch")
        require(sorted(edges) == proof["edges"], "STEP boundary mismatch")
        require(
            m.getNormal(tag, [0, 0]).tolist() == proof["normal"],
            "STEP outward normal mismatch",
        )

    if any("pressureCarrier" in a for a in request["actions"]):
        from pressure_patch import partition_pressure
        require(joint is None and not request.get("sweepZ") and len(request["actions"])==2,
                "unsupported patch")
        solids = partition_pressure(m, solids, faces, request["actions"], check_boundary)
        faces = face_properties()

    groups = []
    for action in request["actions"]:
        if auto_gap:
            ids=[resolve([*(vector(k[:3])+owner*np.asarray(auto_gap["closingVector"])),k[3]]) for k,owner in zip(action["faces"],action["owners"],strict=True)]
        else:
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
        if "boundaries" in action:
            for tag,proof in zip(ids,action["boundaries"],strict=True):
                check_boundary(tag,proof)
        groups.append((action, ids))
    fixed = set(t for a, ids in groups if a["kind"] == "fixed" for t in ids)
    require(fixed, "fixed face required")
    msh = root / "volume.msh"
    if "collar" in request:
        require(joint is None, "cylindrical supports require one body")
        request["collarSpans"] = {}
        for tag in sorted(fixed):
            require(m.getType(2, tag) == "Cylinder", "cylindrical fixture required")
            uv = m.getParametrizationBounds(2, tag)
            normals = m.getNormal(
                tag, np.array([uv[0], uv[0] * 0.75 + uv[1] * 0.25, uv[1]]).ravel()
            ).reshape(-1, 3)
            require(
                abs(normals[:, 2]).max() < 1e-7
                and np.linalg.matrix_rank(normals[:, :2], tol=1e-5) == 2,
                "local Z cylinder required",
            )
            bounds = m.getBoundingBox(2, tag)
            request["collarSpans"][tag] = [bounds[2], bounds[5]]
    guard = None
    if request.get("guardedBoundary") is True:
        require(multi_collar and joint is None, "multi-seat control required")
        box = np.array(m.getBoundingBox(*solids[0])).reshape(2, 3)
        guard = dict(
            profile="cubic-distance",
            widthMm=float(np.min(box[1] - box[0]) / 3),
            boxesMm=[list(m.getBoundingBox(2, f)) for f in
                     sorted({f for _, ids in groups for f in ids})],
        )

    if request.get("refineFixedRim"):
        curves = [
            t
            for _, t in m.getBoundary(
                [(2, f) for f in fixed], combined=False, oriented=False
            )
            if m.getType(1, t) == "Circle"
        ]
        require(curves, "circular fixture required")
        fields = m.mesh.field
        dist = fields.add("Distance")
        fields.setNumbers(dist, "CurvesList", curves)
        if multi_collar:
            # A tapered support also has its largest gradient inside each seat.
            fields.setNumbers(dist, "FacesList", sorted(fixed))
        fields.setNumber(dist, "Sampling", 64 if multi_collar else 256)
        threshold = fields.add("Threshold")
        fields.setNumber(threshold, "InField", dist)
        for name, value in [
            ("SizeMin", minimum),
            ("SizeMax", h),
            ("DistMin", minimum),
            ("DistMax", 2 * h),
        ]:
            fields.setNumber(threshold, name, value)
        fields.setAsBackgroundMesh(threshold)
        g.option.setNumber("Mesh.MeshSizeExtendFromBoundary", 0)
    phase = request.get("assembly", {}).get("bulkPhase", {})
    def assembly_report(result):
        result.update(
            discovered=auto_gap,
            sources=[dict(hash=b["hash"],placement=b.get("placement"),material=b.get("material",request["material"])) for b in [request,joint,*joint.get("extra",[])]],
            grips=[dict(kind="fixed" if a["kind"]=="fixed" else "prescribed displacement",faces=a["faces"],owners=a["owners"]) for a in request["actions"]],
            bonds=joint.get("bonds",bonds),mesher=g.__version__,size=h,minSize=minimum)
        return result

    if "sweepMesh" in phase:
        from bulk_phase import solve as solve_bulk

        require(joint is not None and len(shared) == 1 and not request.get("compare")
                and not auto_gap and not request.get("sweepX"), "one bonded joint required")
        try:
            return assembly_report(solve_bulk(m, solids, groups, request, rotation, origin, seam))
        finally:
            g.finalize()
    if phase.get("alignedBoxes"):
        from bulk_phase import align_boxes

        require(not phase.get("refineSeed"), "incompatible sizing fields")
        align_boxes(m, solids, h, phase, rotation)
    if phase.get("refineSeed"):
        from bulk_phase import seed_sizing
        size_at = seed_sizing(phase, rotation, origin, h, minimum)
        m.mesh.setSizeCallback(size_at)
        g.option.setNumber("Mesh.MeshSizeExtendFromBoundary", 0)
    try:
        mesh_volume(m, solids, h, minimum, msh, (multi_collar or audit) and request.get("displacementOrder") == 3, AUDIT_CUBIC_TETS if audit else CUBIC_TETS)
    finally:
        if phase.get("refineSeed"):
            m.mesh.removeSizeCallback()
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
        seam_points = []
        for t in order:
            ids, coords, _ = m.mesh.getNodes(2, t, True)
            # Periodic seams can be listed twice by includeBoundary.
            unique, first = np.unique(ids, return_index=True)
            require(set(unique) == interfaces[t], "interface node identities")
            seam_points.append(coords.reshape(-1, 3)[first])
        samples_by_face = []
        for tag, points in zip(order, seam_points):
            if "assembly" in request:
                continue
            uv = m.getParametrization(2, tag, points.ravel())
            normals = m.getNormal(tag, uv).reshape(-1, 3)
            require(
                len(normals) == len(points)
                and np.allclose(np.linalg.norm(normals, axis=1), 1),
                "interface normal",
            )
            from interface_resultants import topology

            info = topology(m, tag, points, shared[tag], solids)
            samples_by_face.append((points, normals, shared[tag], info))
        require(
            all(len(x) == len(interfaces[t]) >= 6 for x, t in zip(seam_points, order)),
            "missing interface nodes",
        )
    if "assembly" in request:
        import assembly

        require(joint is not None and not request.get("compare"), "joint required")
        model = assembly.extract(
            m, solids, shared, order, groups, request, rotation, origin
        )
        try:
            if "bulkPhase" in request["assembly"]:
                from bulk_phase import solve as solve_bulk
                result = solve_bulk(m, solids, groups, request, rotation, origin)
            else:
                result=assembly.solve(model,request["assembly"])
        finally:
            g.finalize()
        result["mesh"] = digest(msh)
        return assembly_report(result)
    if audit:
        from cad_samples import sample

        samples = sample()
    g.finalize()
    if has_cases(request):
        settle(msh)
    original = digest(msh)
    if request.get("workBounds") is True:
        require(joint is None and "collar" not in request and len(groups) == 2, "bounds request")
        if "moved" in request:
            moved = request["moved"]
            contract(msh, moved["limit"], groups, balance=moved.get("balanced") is True)
        from work_bounds import answer

        with parallel(request):
            bounds = answer(msh, groups, rotation, E, nu)
        return dict(
            workBounds=bounds,
            hash=request["hash"],
            mesh=digest(msh),
            original=original,
            cadVolume=volume,
            size=h,
            minSize=minimum,
            solver=n.__version__,
            mesher=g.__version__,
        )

    def trial(limit, base_volume=None, shear=False, balance=False):
        path = root / f"trial-{limit}.msh"
        path.write_bytes(msh.read_bytes())
        clearance = {}
        deviation = (
            contract(
                path,
                limit,
                groups,
                shear,
                clearance,
                shared if joint is not None else (),
                guard,
                balance,
            )
            if limit
            else 0
        )
        result = solve(
            dict(
                request,
                displaySurface=(
                    request.get("displaySurface") is True
                    and not shear
                    and limit in (0, request.get("displayLimit"))
                ),
            ),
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
            samples_by_face if seam is not None else None,
            AUDIT_CUBIC_TETS if audit else CUBIC_TETS,
        )

        if limit:
            result["clearance"] = clearance
        if joint is not None:
            result["joint"] = dict(
                **result.pop("interfaceValues"),
                hash=joint["hash"],
                nodes=len(set().union(*interfaces.values())),
                area=sum(faces[t][3] for t in order),
                face=seam,
                hashes=[p["hash"] for p in parts],
                faces=order,
            )
        return result

    if "moved" in request:
        # One node-moved shape on its own, so that each solve of a long stage stays short.
        moved = request["moved"]
        balance = moved.get("balanced") is True
        require(audit and joint is None and not request.get("compare"), "moved shape request")
        base = n.Integrate(1, n.Mesh(ReadGmsh(str(msh))), order=6)
        require(abs(base / volume - 1) < 0.001, "CAD volume mismatch")
        marks = dict(limit=moved["limit"], balanced=balance, shear=False)
        try:
            return {**trial(moved["limit"], base, balance=balance), **marks}
        except (ValueError, RuntimeError, ArithmeticError) as exc:
            return dict(marks, contact=getattr(exc, "patch", None), error=trial_error(exc))
    ref = trial(0)
    if audit:
        ref["cadSamples"] = samples
    if request.get("compare") is True:
        trials = []
        cases = ((0.1, False), (0.3, False), (0.05, False), (0.3, True))
        if audit and request.get("compareCases") == "0.3-pair":
            # Only the two shapes the convergence series pairs with a STEP.
            cases = ((0.3, False),)
        for limit, shear in cases:
            try:
                trials.append(dict(trial(limit, ref["volume"], shear), shear=shear))
            except (ValueError, RuntimeError, ArithmeticError) as exc:
                trials.append(
                    dict(
                        limit=limit,
                        shear=shear,
                        contact=getattr(exc, "patch", None),
                        error=trial_error(exc),
                    )
                )
        if audit:
            trials.append(dict(trial(0.3, ref["volume"], balance=True), balanced=True, shear=False))
        if request.get("balancedView") is True and joint is None and not audit:
            try:
                ref["balancedTrial"] = dict(trial(0.3, ref["volume"], balance=True), balanced=True, shear=False)
            except (ValueError, RuntimeError, ArithmeticError):
                ref["balancedTrial"] = dict(limit=0.3, balanced=True, shear=False, error="体積補償の品質検査または求解に失敗")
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
    budget=CUBIC_TETS,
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

    collar = request.get("collar")
    degree = request.get("displacementOrder", 2)
    require(type(degree) is int and (degree in (2, 3)), "displacement order")
    require(degree == 2 or mesh.ne <= budget, "cubic mesh budget")
    space = n.VectorH1(mesh, order=degree, dirichlet=region(fixed) if collar is None else "")
    if "boundaries" in request["actions"][0]:
        prescribed = space.GetDofs(mesh.Boundaries(region(fixed)))
        active = n.VectorH1(mesh, order=degree).FreeDofs()
        require(
            (prescribed & active).NumSet() > 0
            and (space.FreeDofs() & ~active).NumSet() == 0
            and (space.FreeDofs() & prescribed).NumSet() == 0
            and space.FreeDofs().NumSet() + (prescribed & active).NumSet() == active.NumSet(),
            "fixed displacement DOFs mismatch",
        )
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
    if collar is not None:
        require(0 < collar < 1e10, "collar stiffness")
        spring = n.BilinearForm(space, symmetric=True)
        # Each seat is independent. Vanish at both rims, including
        # internal shoulders, even when several faces share one action.
        for tag in sorted(fixed):
            lo, hi = request["collarSpans"][tag]
            require(hi > lo, "collar span")
            weight = collar * n.sin(np.pi * (n.z - lo) / (hi - lo)) ** 2
            for form in [spring, K]:
                form += (
                    weight * n.InnerProduct(u, v) * n.ds(region([tag]), bonus_intorder=6)
                )
        spring.Assemble()
    F = n.LinearForm(space)
    # Load cases are right-hand sides of one system. Without them there is one, unnamed.
    cases = {}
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
        if kind == "cases":
            centre = [
                n.Integrate(x, mesh, definedon=mesh.Boundaries(reg), order=8) / area
                for x in (n.x, n.y, n.z)
            ]
            mapping[-1]["centroid"] = (rotation @ centre + origin).tolist()
        if kind == "fixed":
            continue
        require(not fixed.intersection(ids), "load on fixed face")
        if kind == "force":
            traction = n.CF(tuple((rotation.T @ vector(a["value"])) / area))
        elif kind == "pressure":
            traction = -float(a["value"]) * n.specialcf.normal(3)
        elif kind == "cases":
            require(
                not cases and len(groups) == 2 and collar is None and seam_points is None,
                "one loaded action required",
            )
            for key, (force, moment) in read_cases(a).items():
                cases[key] = n.LinearForm(space)
                cases[key] += (
                    n.InnerProduct(
                        case_traction(
                            (n.x, n.y, n.z),
                            lambda f: n.Integrate(
                                f, mesh, definedon=mesh.Boundaries(reg), order=8
                            ),
                            rotation.T @ force,
                            rotation.T @ moment,
                        ),
                        v,
                    )
                    * n.ds(reg, bonus_intorder=2)
                )
            continue
        else:
            raise ValueError("unsupported action")
        F += n.InnerProduct(traction, v) * n.ds(reg)
    pre = n.Preconditioner(K, "bddc")
    with parallel(request):
        K.Assemble()
    inv = n.CGSolver(
        K.mat,
        pre.mat,
        tol=min(1e-11, request["tolerance"]),
        maxiter=min(10000, request["iterations"]),
    )
    free = np.array(list(space.FreeDofs()), dtype=bool)
    pts = [
        (i / degree, j / degree, k / degree)
        for i in range(degree+1)
        for j in range(degree+1 - i)
        for k in range(degree+1 - i - j)
    ]
    if degree==3 and seam_points is not None:
        # Quadratic Gmsh faces have six interpolation nodes. P3 sampling
        # alone omits their edge midpoints.
        pts.extend((i/2,j/2,k/2) for i in range(3) for j in range(3-i)
                   for k in range(3-i-j) if (i+j+k in (1,2) and max(i,j,k)==1))
    mp = mesh.MapToAllElements(n.IntegrationRule(pts, [1] * len(pts)), n.VOL)
    coords = n.CF((n.x, n.y, n.z))(mp).reshape(-1, 3)
    world = coords @ rotation.T + origin

    # Rigid motions read the resultants of every right-hand side.
    rigid = []
    for motion in (
        *(tuple(int(i == axis) for i in range(3)) for axis in range(3)),
        (0, -n.z, n.y),
        (n.z, 0, -n.x),
        (-n.y, n.x, 0),
    ):
        rigid.append(n.GridFunction(space))
        rigid[-1].Set(n.CF(motion))

    corners = [pts.index(tuple(v)) for v in np.eye(4)[:, :3]]
    singular = singular_edges(msh, xyz, cells, fixed) if cases else None

    def respond(F, display):
        """Solve one right-hand side, check it and read its peaks."""
        field = n.GridFunction(space)
        with parallel(request):
            field.vec.data = inv * F.vec
        iterations = inv.GetSteps()
        R = F.vec.CreateVector()
        R.data = K.mat * field.vec - F.vec
        res = np.linalg.norm(R.FV().NumPy()[free]) / n.Norm(F.vec)
        require(res <= min(1e-8, request["tolerance"]), "residual")
        if collar is not None:
            R.data = -1 * (spring.mat * field.vec)
        applied = []
        reaction = []
        for shift in rigid[:3]:
            applied.append(n.InnerProduct(shift.vec, F.vec))
            reaction.append(n.InnerProduct(shift.vec, R))
        require(
            np.linalg.norm(np.add(applied, reaction))
            < 1e-6 * max(1, np.linalg.norm(applied)),
            "equilibrium",
        )
        moments = [[n.InnerProduct(turn.vec, vec) for vec in (F.vec, R)] for turn in rigid[3:]]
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
        stress = sigma(field)(mp).reshape(-1, 3, 3)
        eig = np.linalg.eigvalsh(stress)
        vm = np.sqrt(0.5 * np.sum((eig - np.roll(eig, 1, axis=1)) ** 2, axis=1))
        disp = np.linalg.norm(field(mp).reshape(-1, 3), axis=1).max()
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
            from interface_resultants import integrate
            for points, normals, sides, topology_data in seam_points:
                matched = tree.query_ball_point(points, 1e-7)
                require(all(len(ids) >= 2 for ids in matched), "interface sampling")
                on = np.concatenate(matched)
                normal = np.repeat(normals, [len(ids) for ids in matched], axis=0)
                require(
                    all(set(owner[ids]) == set(sides) for ids in matched),
                    "interface ownership",
                )
                traction = np.einsum("ijk,ik->ij", stress[on], normal)
                normal_stress = np.sum(traction * normal, axis=1)
                shear_stress = np.linalg.norm(
                    traction - normal_stress[:, None] * normal, axis=1
                )
                interface[on] = True
                peaks.append(
                    dict(
                        resultant=integrate(
                            field, sigma, mp, owner, points, normals, sides,
                            topology_data, matched, rotation,
                        ),
                        vm=float(vm[on].max()),
                        principal=float(eig[on, 2].max()),
                        normalMPa=float(normal_stress.max()),
                        shearMPa=float(shear_stress.max()),
                        normalPoint=(
                            rotation @ coords[on[normal_stress.argmax()]] + origin
                        ).tolist(),
                        shearPoint=(
                            rotation @ coords[on[shear_stress.argmax()]] + origin
                        ).tolist(),
                    )
                )
            interface_values = dict(
                domains=[
                    dict(bulk=extrema(owner == i), seam=extrema((owner == i) & interface))
                    for i in range(len(mats))
                ],
                peaks=peaks,
                **{k: max(p[k] for p in peaks) for k in ("vm", "principal")},
            )
        presentation = {}
        if display and seam_points is None:
            from display_surface import surface

            if degree == 2:
                shown = (pts, coords, field(mp).reshape(-1, 3), vm, eig[:, 2])
            else:
                # The skin has linear corners and edge midpoints. Sample the cubic
                # field there; the reported peaks keep their own, denser points.
                skin_pts = [
                    (i / 2, j / 2, k / 2)
                    for i in range(3) for j in range(3 - i) for k in range(3 - i - j)
                ]
                at = mesh.MapToAllElements(
                    n.IntegrationRule(skin_pts, [1] * len(skin_pts)), n.VOL
                )
                tensor = sigma(field)(at).reshape(-1, 3, 3)
                main = np.linalg.eigvalsh(tensor)
                shown = (
                    skin_pts,
                    n.CF((n.x, n.y, n.z))(at).reshape(-1, 3),
                    field(at).reshape(-1, 3),
                    np.sqrt(0.5 * np.sum((main - np.roll(main, 1, axis=1)) ** 2, axis=1)),
                    main[:, 2],
                )
            skin = surface(mesh, *shown)
            if skin is not None:
                for key in ("nodes", "displacement"):
                    points = np.asarray(skin[key]).reshape(-1, 3) @ rotation.T
                    if key == "nodes":
                        points += origin
                    skin[key] = points.ravel().tolist()
                presentation["surface"] = skin
        amount = np.linalg.norm(field(mp).reshape(-1, 3), axis=1)
        peak = world[vm.argmax()]
        local = world.reshape(-1, len(pts), 3)[vm.argmax() // len(pts)]
        radius = np.linalg.norm(local - peak, axis=1).max()
        located = {}
        if cases:
            # Which of the elements that share a peak answers first is chance. The mesh is finer
            # there only when the coarsest of them is.
            sharing = np.unique(
                np.flatnonzero(np.linalg.norm(world - peak, axis=1) < 1e-7) // len(pts)
            )
            ends = coords.reshape(-1, len(pts), 3)[sharing][:, corners]
            radius = np.linalg.norm(ends[:, :, None] - ends[:, None], axis=3).max()
            located = dict(
                edges=dict(
                    mises=nearest(singular, coords[vm.argmax()]),
                    principal=nearest(singular, coords[eig[:, 2].argmax()]),
                )
            )
        return dict(
            **located,
            **presentation,
            **(dict(interfaceValues=interface_values) if seam_points is not None else {}),
            applied=applied.tolist(),
            reaction=reaction.tolist(),
            appliedMoment=(moments[:, 0] + np.cross(origin, applied)).tolist(),
            reactionMoment=(moments[:, 1] + np.cross(origin, reaction)).tolist(),
            displacementPoint=world[amount.argmax()].tolist(),
            residual=res,
            iterations=iterations,
            trace=[
                *peak,
                radius,
                eig.max(),
                eig.min(),
                amount[vm.argmax()],
            ],
            principalPoint=world[eig[:, 2].argmax()].tolist(),
            vm=vm.max(),
            disp=disp,
        )

    shown = request.get("displaySurface") is True
    if cases:
        for form in cases.values():
            form.Assemble()
        rows = [dict(id=key, **respond(form, shown)) for key, form in cases.items()]
        answers = dict(cases=rows)
        skins = {row["id"]: row.pop("surface") for row in rows if "surface" in row}
        if skins:
            from display_surface import skin_of_cases

            answers["skin"] = skin_of_cases(skins)
    else:
        F.Assemble()
        answers = respond(F, shown)
    return dict(
        **answers,
        displacementOrder=degree,
        collar=collar,
        collarSpans=request.get("collarSpans") if collar is not None else None,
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
        solver=n.__version__,
        mesher=g.__version__,
    )


if __name__ == "__main__":
    n.SetNumThreads(1)
    with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(sys.stderr):
        request = json.load(sys.stdin)
        if "sweepSeries" in request.get("assembly", {}).get("bulkPhase", {}):
            from sweep_series import run_series
            require(not sys.argv[1:], "incompatible sweep series")
            result = run_series(request, Path(tmp), run)
        else:
            result = run(request, Path(tmp), sys.argv[1:] == ["--audit-control"])
    print(json.dumps(result, allow_nan=False))
