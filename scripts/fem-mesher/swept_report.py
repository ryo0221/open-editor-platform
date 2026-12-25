"""Check fitted sector geometry and compare nodal fields in common physical space."""

import numpy as np


def coordinates(row):
    sweep = row["sweep"]
    return tuple(
        np.asarray(sweep[k], float) for k in ("stationsMm", "layers", "angles")
    )


def sector_grid(row):
    from scipy.spatial.transform import Rotation
    from swept_section import grid

    phase = row["settings"]["bulkPhase"]
    spec = phase["sweepMesh"]
    seed = phase["seeds"][0]
    radius = seed["radiusMm"]
    half = row["sweep"]["halfMm"]
    x, l, a = coordinates(row)
    nc, na, nl = [spec[k] for k in ("core", "angles", "ligament")]
    if not (
        len(l) == nc + nl + 1
        and len(a) == na + 1
        and l[0] == a[0] == 0
        and l[-1] == 2
        and l[nc] == 1
        and a[-1] == np.pi / 4
        and all(np.all(np.diff(v) > 0) for v in (x, a, l))
        and row["sweep"]["multiplicity"] == 8
        and radius < half
    ):
        raise ValueError("invalid sector grid")
    pose = row["sources"][0].get("placement") or {}
    R = Rotation.from_quat(pose.get("rotation", [0, 0, 0, 1])).as_matrix()
    O = np.array(pose.get("translation", [0, 0, 0]))
    center = R.T @ (seed["centerMm"] - O)
    seam = (R.T @ (row["bonds"][0]["faces"][0][:3] - O))[0]
    expected = grid([x[0], seam, x[-1]], center[0], seed["halfWidthMm"], spec)
    if len(expected) != len(x) or not np.allclose(expected, x, rtol=0, atol=1.0e-6):
        raise ValueError("invalid axial stations")
    ix, il, ia = np.indices((len(x), len(l), len(a)))
    keep = (il > 0) | (ia == 0)
    nodes = np.where(il == 0, 0, (il - 1) * len(a) + ia + 1) + ix * (
        1 + (len(l) - 1) * len(a)
    )
    cells = np.stack(
        [
            nodes[i : len(x) - 1 + i, j : len(l) - 1 + j, k : len(a) - 1 + k]
            for i, j, k in np.ndindex(2, 2, 2)
        ],
        axis=-1,
    ).reshape(-1, 8)
    if not np.array_equal(cells, row["cells"]):
        raise ValueError("invalid sector connectivity")
    t = a[ia[keep]]
    s = l[il[keep]]
    r = radius * np.minimum(1, s) + np.maximum(s - 1, 0) * (half / np.cos(t) - radius)
    points = np.column_stack(
        (x[ix[keep]], center[1] + r * np.cos(t), center[2] + r * np.sin(t))
    )
    if not np.allclose(points @ R.T + O, row["points"], atol=1.0e-8, rtol=0):
        raise ValueError("invalid sector coordinates")
    return dict(
        axis="local X",
        divisions=[len(x) - 1, nc, nl, na],
        spanMm=[float(x[0]), float(x[-1]), half, radius],
        maxSpacingMm=[
            float(np.diff(x).max()),
            float(radius * np.diff(l[: nc + 1]).max()),
            float((np.sqrt(2) * half - radius) * np.diff(l[nc:]).max()),
            float(half * np.diff(np.tan(a)).max()),
        ],
    )


def sample_sector(a, b):
    """Trilinear field samples in disk-fitted coordinates, weighted by r dr dθ dx."""
    from scipy.interpolate import RegularGridInterpolator

    def field(row):
        x, l, t = coordinates(row)
        damage = np.array([v["damage"] for v in row["history"]]).T
        if not np.isfinite(damage).all() or np.any((damage < 0) | (damage > 1)):
            raise ValueError("invalid sector damage")
        values = damage.reshape(len(x), -1, damage.shape[1])
        # Collapse the polar origin on every plane.
        extended = np.concatenate(
            (values[:, :1].repeat(len(t), axis=1), values[:, 1:]), axis=1
        )
        return RegularGridInterpolator(
            (x, l, t), extended.reshape(len(x), len(l), len(t), -1)
        )

    def sample(v):
        ds = np.diff(v)
        q = v[:-1, None] + ds[:, None] * (1 + np.array([-1.0, 1.0]) / np.sqrt(3)) / 2
        return q.ravel(), np.repeat(ds / 2, 2)

    (x, wx), (s, ws), (t, wt) = map(sample, coordinates(a))
    xx, ss, tt = np.meshgrid(x, s, t, indexing="ij")
    q = np.column_stack((xx.ravel(), ss.ravel(), tt.ravel()))
    radius = a["settings"]["bulkPhase"]["seeds"][0]["radiusMm"]
    gap = a["sweep"]["halfMm"] / np.cos(tt) - radius
    rho = np.minimum(1, ss) * radius + np.maximum(ss - 1, 0) * gap
    weights = (
        8
        * wx[:, None, None]
        * ws[None, :, None]
        * wt[None, None, :]
        * rho
        * np.where(ss > 1, gap, radius)
    ).ravel()
    local, remote = field(a)(q), field(b)(q)
    return dict(
        maxRms=float(np.sqrt(weights @ ((local - remote) ** 2) / weights.sum()).max()),
        maxMismatchMm3=float((weights @ ((local >= 0.95) ^ (remote >= 0.95))).max()),
    )
