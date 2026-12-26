"""Where stress has no finite limit under refinement: re-entrant edges and the rim of a clamp."""

import numpy as np

# The same fold as nearestReentrant is asked for by the Browser's analyses: not a faceted fillet.
FOLD_DEG = 20


def singular_edges(msh, xyz, cells, fixed):
    """Both ends of every such edge of the meshed skin, its inner angle, and what it is."""
    corners = cells[:, :4]
    faces = np.concatenate(
        [np.delete(corners, i, axis=1) for i in range(4)]
    )
    inner = np.concatenate([corners[:, i] for i in range(4)])
    _, first, count = np.unique(
        np.sort(faces, axis=1), axis=0, return_index=True, return_counts=True
    )
    tri, inner = faces[first[count == 1]], inner[first[count == 1]]
    a, b, c = (xyz[tri[:, i]] for i in range(3))
    normal = np.cross(b - a, c - a)
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    normal[np.einsum("ij,ij->i", normal, xyz[inner] - a) > 0] *= -1

    rows = [line.split() for line in msh.read_text().split("$Elements")[1].splitlines()[2:-1]]
    clamped = {
        tuple(sorted(int(x) - 1 for x in row[-6:-3]))
        for row in rows
        if row[1] == "9" and int(row[4]) in fixed
    }
    held = np.array([tuple(sorted(t)) in clamped for t in tri.tolist()])

    edge = np.concatenate([np.sort(tri[:, [i, (i + 1) % 3]], axis=1) for i in range(3)])
    owner = np.tile(np.arange(len(tri)), 3)
    apex = np.concatenate([tri[:, (i + 2) % 3] for i in range(3)])
    order = np.lexsort(edge.T)
    edge, owner, apex = edge[order], owner[order], apex[order]
    if len(edge) % 2 or not np.array_equal(edge[::2], edge[1::2]):
        raise ValueError("open or non-manifold skin")
    ends, one, two, tip = edge[::2], owner[::2], owner[1::2], apex[1::2]
    fold = np.degrees(np.arccos(np.clip(np.sum(normal[one] * normal[two], axis=1), -1, 1)))
    inward = np.einsum("ij,ij->i", normal[one], xyz[tip] - xyz[ends[:, 0]]) > 0
    rim = held[one] != held[two]
    keep = rim | (inward & (fold > FOLD_DEG))
    angle = np.where(inward, 180 + fold, 180 - fold)
    return xyz[ends[keep]], angle[keep], rim[keep]


def nearest(edges, point):
    """The nearest of them, or None on a shape without any."""
    ends, angle, rim = edges
    if not len(ends):
        return None
    a, d = ends[:, 0], ends[:, 1] - ends[:, 0]
    s = np.clip(np.sum((point - a) * d, axis=1) / np.sum(d * d, axis=1), 0, 1)
    gap = np.linalg.norm(point - a - s[:, None] * d, axis=1)
    i = gap.argmin()
    return dict(
        angleDeg=float(angle[i]),
        distanceMm=float(gap[i]),
        kind="clamp" if rim[i] else "re-entrant",
    )
