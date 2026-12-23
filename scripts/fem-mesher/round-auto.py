"""Local numeric-only OCCT rounding job. Read one SIMP shell from stdin."""

import hashlib, json, sys, tempfile
from pathlib import Path
from importlib import import_module
import cadquery as cq
import numpy as np
from scipy.optimize import brentq

smooth = import_module("round-simp")


def read(job):
    s = job["shell"]
    v = np.asarray(s["vertices"], float)
    t = np.asarray(s["triangles"])
    r = float(job["radius"])
    if not (
        0 < r <= 1e4
        and 4 <= len(t) <= 8192
        and 4 <= len(v) <= 8192
        and v.shape == (len(v), 3)
        and t.shape == (len(t), 3)
        and np.max(abs(v)) <= 1e7
        and t.dtype.kind in "iu"
        and t.min() >= 0
        and t.max() < len(v)
        and len(np.unique(t)) == len(v)
    ):
        raise ValueError("外皮または半径が不正です")
    if not isinstance(job["protected"], list) or any(
        type(i) is not int for i in job["protected"]
    ):
        raise ValueError("保護面が不正です")
    locked = np.asarray(job["protected"], dtype=int)
    if locked.ndim != 1 or (
        len(locked) and (locked.min() < 0 or locked.max() >= len(t))
    ):
        raise ValueError("保護面が不正です")
    a, b, c = v[t].transpose(1, 0, 2)
    n = np.cross(b - a, c - a)
    if np.min(np.linalg.norm(n, axis=1)) < 1e-10:
        raise ValueError("縮退面")
    origin = v.min(0)
    volume = np.sum((a - origin) * np.cross(b - origin, c - origin)) / 6
    edge = {(p, q): i for i, row in enumerate(t) for p, q in zip(row, np.roll(row, -1))}
    if (
        volume <= 0
        or len(edge) != 3 * len(t)
        or any((q, p) not in edge for p, q in edge)
    ):
        raise ValueError("閉じた外皮が必要です")
    reached = {0}
    queue = [0]
    while queue:
        row = t[queue.pop()]
        for a, b in zip(row, np.roll(row, -1)):
            i = edge[b, a]
            if i not in reached:
                reached.add(i)
                queue.append(i)
    if len(reached) != len(t):
        raise ValueError("内殻・複数ボディには未対応です")
    return v, t, locked, r, volume


def frames(v):
    # Fast path for aligned stock. For rotated stock use the supporting
    # rectangles of its convex hull. The longitudinal axis points to the
    # positive dominant coordinate. All frames preserve handedness.
    from scipy.spatial import ConvexHull

    yield np.roll(np.eye(3), -np.argmax(np.ptp(v, axis=0)), axis=1)
    hull = ConvexHull(v)
    if len(hull.vertices) != 8:
        return
    frames = []
    for tri, eq in zip(hull.simplices, hull.equations):
        x = eq[:3]
        if x[np.argmax(abs(x))] < 0:
            continue
        for a, b in zip(tri, np.roll(tri, 1)):
            y = v[a] - v[b]
            y = y / np.linalg.norm(y)
            z = np.cross(x, y)
            frame = np.stack([x, y, z], axis=1)
            frames.append(frame)
    yield from sorted(frames, key=lambda frame: -np.ptp(v @ frame[:, 0]))


def radial(v, t, locked, r, target):
    if 2 * len(v) - len(t) != 4:
        raise ValueError("穴や内殻を含む形状は曲面置換できません")
    for frame in frames(v):
        local = v @ frame
        start = local.min(0)
        scale = np.ptp(local, axis=0) / [60, 20, 20]
        w = (local - start) / scale
        ends = np.zeros(len(t), bool)
        for z in (0, 60):
            ids = np.all(abs(w[t, 0] - z) < 1e-8, axis=1)
            ends |= ids
            a, b, c = w[t[ids]].transpose(1, 0, 2)
            if (
                abs(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2 - 400)
                > 1e-6
            ):
                break
        else:
            if ends[locked].all():
                break
    else:
        raise ValueError("保護面を保持できる矩形両端がありません")
    w = np.clip(w, 0, [60, 20, 20])
    for k, limit in enumerate([60, 20, 20]):
        w[abs(w[:, k] - limit) < 1e-9, k] = limit
        w[abs(w[:, k]) < 1e-9, k] = 0
    D = smooth.profile(dict(vertices=w, triangles=t))

    def at(k):
        d = D.copy()
        d[:, 2:-2] *= k
        return smooth.poles(d)

    P = at(brentq(lambda k: smooth.volume(at(k)) * scale.prod() - target, 0.25, 2))
    smooth.check_edges(P)
    if P.min() < -1e-9 or P[:, :, :, 1:].max() > 20 + 1e-9:
        raise ValueError("設計領域外")
    Q = P * scale
    sampled = smooth.curvature(Q)
    if sampled < r:
        raise ValueError("指定Rが曲面の最小半径を超えています")
    smooth.certify(Q, r)
    world = (Q + start) @ frame.T
    faces = [smooth.face(p) for p in world]
    for i in [0, -1]:
        faces.append(
            cq.Face.makeFromWires(
                cq.Wire.makePolygon([cq.Vector(*p[i, 0]) for p in world], close=True)
            )
        )
    return cq.Solid.makeSolid(cq.Shell.makeShell(faces)), dict(
        method="曲面再フィット", sampleRadius=sampled
    )


def polygon(points):
    return cq.Face.makeFromWires(
        cq.Wire.makePolygon([cq.Vector(*p) for p in points], close=True)
    )


def analytic(v, t, locked, r, target):
    faces = [polygon(row) for row in v[t]]
    solid = cq.Solid.makeSolid(cq.Shell.makeShell(faces)).clean()
    if not solid.isValid() or abs(solid.Volume() - target) > target * 1e-7:
        raise ValueError("閉殻を統合できません")
    # Classify using the oriented edge in the first incident face.
    incident = {}
    for f in solid.Faces():
        for e in f.Edges():
            incident.setdefault(e, []).append(f)
    inside = []
    spare = []
    for edge, pair in incident.items():
        a, b = pair
        d = edge.tangentAt()
        if edge.wrapped.Orientation().name == "TopAbs_REVERSED":
            d = -d
        sign = a.normalAt().cross(b.normalAt()).dot(d)
        if sign < -1e-8:
            inside.append(edge)
        elif sign > 1e-8 and all(edge.distance(faces[i]) > r for i in locked):
            spare.append(edge)
    if not inside:
        raise ValueError("入り隅がありません")
    shape = solid.fillet(r, inside)
    if not shape.isValid() or shape.Volume() <= target:
        raise ValueError("入り隅の一括フィレットが成立しません")
    # Trim one free convex edge to compensate the material added at all recesses.
    for e in sorted(
        spare,
        key=lambda x: (-abs(x.tangentAt().dot(inside[0].tangentAt())), -x.Length()),
    )[:12]:
        keep = [q for q in shape.Edges() if q.isSame(e)]
        if not keep:
            continue
        try:

            def trimmed(x):
                return shape.fillet(x, keep)

            def error(x):
                return (trimmed(x) if x else shape).Volume() - target

            hi = r
            for _ in range(5):
                if error(hi) <= 0:
                    break
                hi *= 1.5
            z = brentq(error, 0, hi, xtol=1e-10)
            out = trimmed(z)
            if out.isValid() and all(
                abs(out.intersect(faces[i]).Area() - faces[i].Area()) < 1e-6
                for i in locked
            ):
                return out, dict(
                    method="入り隅フィレット", edges=len(inside), compensationRadius=z
                )
        except Exception:
            continue
    raise ValueError("保護面を維持できる体積補正がありません")


def run(job):
    if not isinstance(job.get("refit", False), bool):
        raise ValueError("曲面モードが不正です")
    v, t, locked, r, target = read(job)
    if job.get("refit") is True:
        shape, info = radial(v, t, locked, r, target)
    else:
        shape, info = analytic(v, t, locked, r, target)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "rounded.step"
        shape.exportStep(str(path))
        saved = cq.importers.importStep(str(path)).val()
        step = path.read_bytes()
    from OCP.BRepGProp import BRepGProp
    from OCP.GProp import GProp_GProps

    props = GProp_GProps()
    BRepGProp.VolumeProperties_s(saved.wrapped, props, 1e-10)
    measured = props.Mass()
    if (
        not saved.isValid()
        or len(saved.Solids()) != 1
        or abs(measured - target) > max(1e-6, target * 1e-7)
    ):
        raise ValueError("STEP再読込後の体積または立体が不正です")
    if not job.get("refit"):
        # Each straight re-entrant edge must leave an inward cylindrical blend.
        from OCP.BRepAdaptor import BRepAdaptor_Surface
        from OCP.TopAbs import TopAbs_REVERSED

        radii = [
            BRepAdaptor_Surface(f.wrapped).Cylinder().Radius()
            for f in saved.Faces()
            if f.geomType() == "CYLINDER" and f.wrapped.Orientation() == TopAbs_REVERSED
        ]
        if len(radii) < info["edges"] or min(radii) < r - 1e-7:
            raise ValueError("再読込した入り隅の半径を確認できません")
        info["minimumCylinderRadius"] = min(radii)
        # The face count can change. Compare the Euler characteristic including inner wires.
        chi = (
            len(saved.Vertices())
            - len(saved.Edges())
            + sum(2 - len(f.Wires()) for f in saved.Faces())
        )
        if chi != len(v) - len(t) // 2:
            raise ValueError("穴の数が変化しました")
        for i in locked:
            patch = polygon(v[t[i]])
            if abs(saved.intersect(patch).Area() - patch.Area()) > 1e-6:
                raise ValueError("保護面が変化しました")
    vertices, triangles = saved.tessellate(0.03, 0.2)
    if len(triangles) > 50000:
        raise ValueError("表示面数上限")
    return dict(
        **info,
        radius=r,
        original=target,
        volume=measured,
        sha256=hashlib.sha256(step).hexdigest(),
        step=step.decode("ascii"),
        preview=dict(vertices=[p.toTuple() for p in vertices], triangles=triangles)
    )


if __name__ == "__main__":
    try:
        print(
            json.dumps(run(json.load(sys.stdin)), ensure_ascii=False, allow_nan=False)
        )
    except Exception as exc:
        print(
            json.dumps(
                dict(
                    error=(
                        str(exc)[:180]
                        if isinstance(exc, ValueError)
                        else "指定半径で閉立体を生成できません"
                    )
                ),
                ensure_ascii=False,
            )
        )
