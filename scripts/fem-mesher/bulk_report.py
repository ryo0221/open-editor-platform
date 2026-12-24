"""Mesh checks on common loading stations, with no fracture-safety inference."""

import json
import numpy as np


def components(points, cells, d):
    # A linear nodal superlevel set on one tetrahedron is convex.
    # This graph describes the displayed P1 field, not subelement branches.
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    high = np.flatnonzero(np.asarray(d) >= 0.95)
    if not len(high):
        return 0
    cells = np.asarray(cells)
    i, j = np.triu_indices(cells.shape[1], 1)
    a, b = cells[:, i].ravel(), cells[:, j].ravel()
    mat = coo_matrix((np.ones(len(a)), (a, b)), shape=(len(points),) * 2).tocsr()
    return connected_components(mat[high][:, high], directed=False, return_labels=False)


def sample_damage(a, b):
    """Compare displayed P1 fields at degree-two stations of mesh a inside mesh b."""
    if a.get("sweep"):
        if a["sweep"]["kind"] != "sector":
            raise ValueError("unsupported damage sampling mesh")
        from swept_report import sample_sector

        return sample_sector(a, b)
    from scipy.spatial import cKDTree

    def mesh(report):
        cells = np.asarray(report["cells"], int)
        xyz = np.asarray(report["points"], float)[cells]
        d = np.array([row["damage"] for row in report["history"]], float).T
        if not np.isfinite(d).all() or np.any((d < 0) | (d > 1)):
            raise ValueError("invalid damage")
        return cells, xyz, d

    ca, xa, da = mesh(a)
    cb, xb, db = mesh(b)
    rule = (1 - np.sqrt(0.2)) / 4 + np.eye(4) * np.sqrt(0.2)
    q = (rule @ xa).reshape(-1, 3)
    weights = np.repeat(abs(np.linalg.det(xa[:, 1:] - xa[:, :1])) / 24, 4)
    local = (rule @ da[ca]).reshape(len(q), -1)
    center = xb.mean(axis=1)
    radius = np.linalg.norm(xb - center[:, None], axis=2).max()
    tree = cKDTree(center)
    inv = np.linalg.inv(xb[:, 1:] - xb[:, :1])
    remote = np.empty_like(local)
    # Respect voids and reentrant corners by locating in the original connectivity.
    for start in range(0, len(q), 512):
        chunk = q[start : start + 512]
        candidates = tree.query_ball_point(chunk, radius * (1 + 1e-10))
        ids = np.concatenate(candidates).astype(int)
        idx = np.repeat(np.arange(len(chunk)), list(map(len, candidates)))
        bary = np.einsum("ij,ijk->ik", chunk[idx] - xb[ids, 0], inv[ids])
        bary = np.column_stack((1 - bary.sum(axis=1), bary))
        valid = bary.min(axis=1) >= -1e-9
        if len(np.unique(idx[valid])) != len(chunk):
            raise ValueError("unmatched bulk domain")
        remote[start + idx[valid]] = np.einsum(
            "ij,ijk->ik", bary[valid], db[cb[ids[valid]]]
        )
    diff = local - remote
    return dict(
        maxRms=float(np.sqrt(weights @ (diff**2) / weights.sum()).max()),
        maxMismatchMm3=float((weights @ ((local >= 0.95) ^ (remote >= 0.95))).max()),
    )


def bonded_interfaces(report):
    """A perfect bond is undirected. Keep each face paired with its owner."""
    bonds = report.get("bonds")
    if not report["settings"].get("bulkPhase", {}).get("bonded") or not bonds:
        return bonds
    result = []
    for bond in bonds:
        if (
            set(bond) != {"owners", "faces"}
            or len(bond["owners"]) != 2
            or len(bond["faces"]) != 2
        ):
            raise ValueError("invalid perfect bond")
        result.append(sorted(zip(bond["owners"], bond["faces"])))
    return sorted(result)


def compare(a, b):
    def settings(r):
        cfg = force_settings(r)
        for k in ("seedQuadrature", "refineSeed", "axialSizeMm"):
            cfg["bulkPhase"].pop(k, None)
        return cfg, r["sources"], r["grips"], bonded_interfaces(r)

    if settings(a) != settings(b) or len(a["history"]) != len(b["history"]):
        raise ValueError("different model or loading")

    for report in (a, b):
        if not report["history"] or len(report["history"]) != len(
            report["settings"]["path"]
        ):
            raise ValueError("incomplete loading history")

    def topology(r):
        return [
            components(r["points"], r["cells"], row["damage"]) for row in r["history"]
        ]

    changes = [i for i, (x, y) in enumerate(zip(topology(a), topology(b))) if x != y]

    def curve(r, key):
        return np.array([p[key] for p in r["history"]])

    diff = {}
    for key in ["reactionN", "damageVolumeMm3", "fractureNmm"]:
        x, y = curve(a, key), curve(b, key)
        denom = max(abs(y))
        diff[key] = float(max(abs(x - y)) / denom) if denom > 0 else None
    return dict(
        historyDifferences=diff,
        sampledDamage=[sample_damage(a, b), sample_damage(b, a)],
        componentDisagreement=changes,
        relativePeakChange=abs(a["peakN"] / b["peakN"] - 1) if b["peakN"] > 0 else None,
        unstableFractureN=None,
        safety=None,
    )


def coupon_grid(row):
    """Measure the Cartesian product after fitting the damaged band."""
    phase = row["settings"].get("bulkPhase", {})
    if "sweepMesh" in phase:
        from swept_report import sector_grid

        return sector_grid(row)
    if not phase.get("fitCaps"):
        return None
    points = np.asarray(row["points"], float)
    axis = int(np.argmax(np.abs(phase["seeds"][0]["normal"])))
    if points.ndim != 2 or points.shape[1] != 3 or not np.isfinite(points).all():
        raise ValueError("invalid coupon points")
    rounded = np.round(points, 9)
    planes = [np.unique(column) for column in rounded.T]
    if np.prod([len(v) for v in planes]) != len(points) or len(
        np.unique(rounded, axis=0)
    ) != len(points):
        raise ValueError("incomplete Cartesian product")
    return dict(
        axis=axis,
        divisions=[len(v) - 1 for v in planes],
        spanMm=[[float(v[0]), float(v[-1])] for v in planes],
        maxSpacingMm=[float(np.diff(v).max()) for v in planes],
    )


def force_settings(row):
    from copy import deepcopy

    settings = deepcopy(row["settings"])
    phase = settings.get("bulkPhase", {})
    if phase.get("fitCaps") and phase.get("alignedBoxes"):
        phase.pop("axialSizeMm", None)
    if "sweepMesh" in phase:
        spec = phase["sweepMesh"]
        for k in ("band", "angles", "core", "ligament"):
            spec.pop(k, None)
    return settings


def force_convergence(rows):
    """Gate sampled reactions only. No implication for crack topology or stability."""
    if len(rows) < 3:
        raise ValueError("three meshes required")
    pairs = []
    for a, b in zip(rows, rows[1:]):
        if (
            not all(a[k] > b[k] > 0 for k in ("size", "minSize"))
            or len(a["points"]) >= len(b["points"])
            or a["mesh"] == b["mesh"]
            or force_settings(a) != force_settings(b)
            or a.get("subdivisions") != b.get("subdivisions")
            or a["mesher"] != b["mesher"]
            or not all(s.get("material") and s.get("hash") for s in a["sources"])
        ):
            raise ValueError("expected independent refinement of the same bulk study")
        for report in (a, b):
            forces = np.array([p["reactionN"] for p in report["history"]])
            if (
                not np.isfinite(forces).all()
                or forces.max() != report["peakN"]
                or forces.max() <= 0
            ):
                raise ValueError("invalid peak")
            path = np.asarray(report["settings"]["path"], dtype=float)
            peak = int(np.argmax(forces))
            if not (0 < peak < len(forces) - 1 and forces[-1] < forces[peak]):
                raise ValueError("missing post-peak descent")
            if (
                path.shape != (len(forces), 3)
                or not np.isfinite(path).all()
                or not np.all(np.diff(np.linalg.norm(path, axis=1)) > 0)
            ):
                raise ValueError("expected increasing grip displacement")
        grids = [coupon_grid(m) for m in (a, b)]
        if grids[0] is not None:
            if grids[0]["spanMm"] != grids[1]["spanMm"]:
                raise ValueError("coupon extent changed")
            refined = all(
                x < y for x, y in zip(grids[0]["divisions"], grids[1]["divisions"])
            ) and all(
                x > y
                for x, y in zip(grids[0]["maxSpacingMm"], grids[1]["maxSpacingMm"])
            )
            if (
                any(
                    {"axialSizeMm", "sweepMesh"} & m["settings"]["bulkPhase"].keys()
                    for m in (a, b)
                )
                and not refined
            ):
                raise ValueError("expected refinement in all three directions")
        pair = compare(a, b)
        if grids[0] is not None:
            pair.update(grids=grids, allDirectionsRefined=refined)
        x, y = [np.asarray([r["reactionN"] for r in m["history"]]) for m in (a, b)]
        start = max(int(np.argmax(x)), int(np.argmax(y))) + 1
        tail = np.abs(x[start:] - y[start:])
        # A zero reference passes only when both reactions vanish exactly.
        with np.errstate(over="ignore", divide="ignore", invalid="ignore"):
            ratios = np.divide(
                abs(x - y), abs(y), out=np.where(x == y, 0.0, np.inf), where=y != 0
            )
        worst = int(ratios.argmax())
        pair["pointwise"] = dict(
            relative=[float(v) if np.isfinite(v) else None for v in ratios],
            worstIndex=worst,
            coarseN=float(x[worst]),
            fineN=float(y[worst]),
        )
        pair["postPeak"] = dict(
            samples=len(tail),
            failedStations=[
                dict(
                    index=i,
                    travelMm=float(np.linalg.norm(path[i])),
                    coarseN=float(x[i]),
                    fineN=float(y[i]),
                    relative=float(ratios[i]) if np.isfinite(ratios[i]) else None,
                )
                for i in range(start, len(x))
                if ratios[i] > 0.02
            ],
            relativeToFinePeak=float(tail.max() / y.max()),
            maxPointwiseRelative=(
                float(max(ratios[start:]))
                if np.isfinite(ratios[start:]).all()
                else None
            ),
        )
        pair["sizes"] = [a["size"], b["size"]]
        pair["withinTwoPercent"] = bool(
            max(pair["relativePeakChange"], ratios[worst]) <= 0.02
        )
        pairs.append(pair)
    return dict(
        comparisons=pairs,
        lastTwoWithinTwoPercent=all(p["withinTwoPercent"] for p in pairs[-2:]),
        unstableFractureN=None,
        safety=None,
    )


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--section-normal", type=float, nargs=3)
    parser.add_argument("--stations", type=float, nargs="+")
    parser.add_argument("files", nargs="+")
    args = parser.parse_args()
    if (args.section_normal is None) != (args.stations is None):
        parser.error("provide both normal and stations")
    rows = [
        json.loads(next(line for line in open(name) if line.startswith("{")))
        for name in args.files
    ]
    for a, b in zip(rows, rows[1:]):
        result = compare(a, b)
        if args.stations:
            from branch_sections import history

            x, y = [history(r, args.section_normal, args.stations) for r in (a, b)]
            result["sectionComparison"] = dict(
                normal=args.section_normal,
                coarse=x,
                fine=y,
                differences=[
                    i for i, pair in enumerate(zip(x, y)) if pair[0] != pair[1]
                ],
            )
        print(json.dumps(result, allow_nan=False))
