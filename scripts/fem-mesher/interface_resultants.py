"""Two-sided traction integrals on a shared quadratic STEP face.

Use the actual adjacent volume elements on each side. A coordinate lookup
at a shared surface alone can silently choose the other material.
"""

import numpy as np
from assembly import require


def topology(m, tag, points, sides, solids):
    ids = m.mesh.getNodes(2, tag, True)[0]
    oriented = []
    for side in sides:
        faces = m.getBoundary([solids[side]], oriented=True)
        sign = [int(np.sign(t)) for dim, t in faces if dim == 2 and abs(t) == tag]
        require(len(sign) == 1, "interface orientation")
        oriented += sign
    require(sum(oriented) == 0, "opposite interface normals")
    tri = m.mesh.getElementsByType(9, tag)[1].reshape(-1, 6)
    unique = np.unique(ids)
    require(
        len(unique) == len(points) and np.isin(tri, unique).all(), "interface nodes"
    )
    return np.searchsorted(unique, tri), oriented


def integrate(
    field, stress, mp, owner, points, normals, sides, topology, matched, rotation
):
    import ngsolve as n

    triangles, signs = topology
    # A degree-five rule on the reference triangle. Weights sum to one.
    rule = [[1 / 3] * 3]
    weights = [0.225]
    for x, w in [
        (0.470142064105115, 0.132394152788506),
        (0.101286507323456, 0.125939180544827),
    ]:
        rule.extend(np.roll([1 - 2 * x, x, x], k) for k in range(3))
        weights.extend([w] * 3)
    bary = np.asarray(rule)
    a, b, c = bary.T
    N = np.column_stack((bary * (2 * bary - 1), 4 * a * b, 4 * b * c, 4 * c * a))
    U = np.column_stack((1 - 4 * a, 4 * b - 1, 0 * a, 4 * (a - b), 4 * c, -4 * c))
    V = np.column_stack((1 - 4 * a, 0 * a, 4 * c - 1, -4 * b, 4 * b, 4 * (a - c)))
    controls = points[triangles]
    area = np.cross(U @ controls, V @ controls)
    normal = normals[triangles[:, 3:]].mean(axis=1)
    sign = np.sign(np.einsum("ijk,ik->ij", area, normal))
    require(np.all(sign * sign[:, :1] > 0), "interface quadrature orientation")
    area *= sign[:, :, None] * np.array(weights)[None, :, None] / 2
    xyz = n.CF((n.x, n.y, n.z))
    # Each corner can meet several tetrahedra; exactly one per owner
    # contains all three vertices of the surface triangle.
    elements = mp["nr"]
    by_vertex = [{int(elements[j]): j for j in ids} for ids in matched]
    rows = []
    for side, orientation in zip(sides, signs):
        indices = []
        for tri in triangles:
            x, y, z = [by_vertex[j] for j in tri[:3]]
            adjacent = [
                i for i in x.keys() & y.keys() & z.keys() if owner[x[i]] == side
            ]
            require(len(adjacent) == 1, "ambiguous adjacent volume")
            i = adjacent[0]
            indices.append((x[i], y[i], z[i]))
        vertices = mp[np.array(indices)]
        q = np.repeat(vertices[:, :1], len(bary), axis=1)
        for key in "xyz":
            q[key] = vertices[key] @ bary.T
        nodes = q.ravel()
        coords = xyz(nodes).reshape(len(triangles), -1, 3)
        require(np.allclose(coords, N @ controls, rtol=0, atol=1.0e-7), "interface map")
        sigma = stress(field)(nodes).reshape(len(triangles), -1, 3, 3)
        force = orientation * np.einsum("ijkl,ijl->k", sigma, area)
        values = field(nodes).reshape(-1, 3)
        rows.append((int(side), rotation @ force, values))
    (i, F, u), (j, G, v) = rows
    jump = np.linalg.norm(u - v, axis=1).max()
    require(np.isfinite([*F, *G, jump]).all() and jump <= 1.0e-8, "bond continuity")
    return dict(
        owners=[i, j],
        forceN=[F.tolist(), G.tolist()],
        tractionImbalanceN=float(np.linalg.norm(F + G)),
        displacementJumpMm=float(jump),
        quadraturePoints=7 * len(triangles),
        areaMm2=float(np.linalg.norm(area, axis=2).sum()),
    )
