"""STEP proximity in the reference frame of the first body. Distances in mm."""

import itertools
import numpy as np


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def closest(m, a, b):
    result = np.asarray(m.occ.getDistance(*a, *b))
    require(
        result.shape == (7,) and np.isfinite(result).all() and result[0] >= 0,
        "distance failed",
    )
    return result[0], result[1:4], result[4:]


def surfaces(m, solid):
    return [t for _, t in m.getBoundary([solid], oriented=False)]


def close_pair(m, solids, R, config):
    require(len(solids) == 2 and len(config["interfaces"]) == 1, "two bodies required")
    law = config["interfaces"][0]
    require(
        law.get("largeSliding") and law["law"] == "friction" and law.get("gap", 0) == 0,
        "initial gap must come from CAD",
    )
    d, p, q = closest(m, *solids)
    require(
        1e-6 < d <= config["autoGapMm"] <= 1e5
        and abs(np.linalg.norm(p - q) - d) < 1e-6,
        "no positive gap in range",
    )
    shift = p - q
    before = [
        [(t, m.occ.getMass(2, t)) for t in surfaces(m, s) if m.getType(2, t) == "Plane"]
        for s in solids
    ]
    # Check both complete original faces after translation, not just a
    # coincident sliver created by fragment().
    matches = []
    for left, right in itertools.product(*before):
        if len(before[0]) * len(before[1]) > 4096:
            raise ValueError("face budget")
        a, b = left[0], right[0]
        normal = m.getNormal(a, [0, 0])
        if abs(normal @ shift) < d * (1 - 1e-10) or abs(left[1] - right[1]) > 1e-7:
            continue
        x = np.asarray(m.occ.getCenterOfMass(2, a))
        y = np.asarray(m.occ.getCenterOfMass(2, b))
        if np.linalg.norm(x - y - shift) > 1e-6:
            continue
        if abs(closest(m, (2, a), (2, b))[0] - d) > 1e-6:
            continue
        matches.append((a, b, left[1]))
    require(len(matches) == 1, "no unique complete planar interface")
    m.occ.translate([solids[1]], *shift)
    m.occ.synchronize()
    law["gap"] = float(d)
    return dict(
        distanceMm=float(d),
        closingVector=(R @ shift).tolist(),
        initialFaces=matches[0][:2],
        area=matches[0][2],
    )


def scan(m, solids, R, O, request):
    """Prescribed rigid poses. No elastic response or safety implied."""
    cfg = request["assembly"]
    body = cfg["movingBody"]
    require(type(body) is int and 0 <= body < len(solids) <= 16, "moving body")
    pivot = R.T @ (np.asarray(cfg["pivot"], float) - O)
    axis = R.T @ np.asarray(cfg["axis"], float)
    require(np.isfinite([pivot, axis]).all() and np.linalg.norm(axis) > 1e-9, "axis")
    axis /= np.linalg.norm(axis)
    poses = np.asarray(cfg["poses"], float)
    require(
        poses.ndim == 2
        and poses.shape[1] == 4
        and 0 < len(poses) <= 128
        and np.isfinite(poses).all()
        and np.max(abs(poses)) <= 1e6,
        "poses",
    )
    layer = None
    if "surfaceLayer" in cfg:
        from surface_layer import Layer

        require(
            len(solids) == 2 and "pointContact" not in cfg, "choose one contact model"
        )
        layer = Layer(
            m, solids, body, R, O, pivot, axis, cfg["surfaceLayer"], len(poses)
        )
        if "elasticCores" in cfg["surfaceLayer"]:
            from elastic_layer import Elastic

            layer.elastic = Elastic(
                m, solids, body, R, O, cfg["surfaceLayer"]["elasticCores"], request
            )
    history = []
    pairs = list(itertools.combinations(range(len(solids)), 2))
    require(len(pairs) * len(poses) <= 4096, "pair budget")
    budget = 40000
    tracking_budget = [250000]
    for pose in poses:
        copy = m.occ.copy([solids[body]])
        m.occ.rotate(copy, *pivot, *axis, np.deg2rad(pose[3]))
        m.occ.translate(copy, *(R.T @ pose[:3]))
        m.occ.synchronize()
        current = list(solids)
        current[body] = copy[0]
        rows = []
        for i, j in pairs:
            a, b = current[i], current[j]
            distance, p, q = closest(m, a, b)
            # A solid contained entirely inside another may have a positive
            # boundary distance. Check volume separately.
            common, _ = m.occ.intersect(m.occ.copy([a]), m.occ.copy([b]))
            volume = sum(m.occ.getMass(*s) for s in common if s[0] == 3)
            if common:
                m.occ.remove(common, recursive=True)
            m.occ.synchronize()
            tags = []
            for s, v in [(a, p), (b, q)]:
                ids = []
                for t in surfaces(m, s):
                    budget -= 1
                    require(budget >= 0, "surface budget")
                    # Use a trimmed OCC face distance to a witness vertex.
                    tag = m.occ.addPoint(*v)
                    try:
                        if closest(m, (2, t), (0, tag))[0] <= 1e-6:
                            ids.append(t)
                    finally:
                        m.occ.remove([(0, tag)])
                tags.append(ids)
            rows.append(
                dict(
                    bodies=[i, j],
                    distanceMm=0 if volume > 0 else distance,
                    intersectionMm3=volume,
                    faces=tags,
                    witness=[(R @ v + O).tolist() for v in [p, q]],
                )
            )
            if layer:
                rows[-1]["surfaceLayer"] = layer.advance(pose, rows[-1]["distanceMm"])
            if "pointContact" in cfg:
                from point_contact import response

                require(len(solids) == 2, "single point pair only")
                rows[-1]["pointContact"] = response(
                    cfg["pointContact"],
                    pose,
                    poses[len(history) - 1] if history else pose,
                    R @ axis,
                    R @ pivot + O,
                    body,
                    rows[-1],
                    history[-1]["pairs"][0] if history else None,
                )
        from contact_tracks import track

        track(
            m, solids, body, pivot, axis, pose[3], R.T @ pose[:3], rows, tracking_budget
        )
        for k, row in enumerate(rows):
            previous = history[-1]["pairs"][k] if history else None
            row["changedSourcePairs"] = bool(
                previous and previous["nearestSourcePairs"] != row["nearestSourcePairs"]
            )
        history.append(dict(pose=pose.tolist(), pairs=rows))
        m.occ.remove(copy, recursive=True)
        m.occ.synchronize()
    return dict(
        rigidScan=True,
        history=history,
        settings=cfg,
        safety=None,
        scope="prescribed poses only, optional compliant layer, no inter-pose clearance",
        sources=[
            dict(
                hash=p["hash"],
                placement=p.get("placement"),
                material=p.get("material", request.get("material")),
            )
            for p in [request, request["joint"], *request["joint"].get("extra", [])]
        ],
    )
