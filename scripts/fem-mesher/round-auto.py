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
    components = []
    remaining = set(range(len(t)))
    while remaining:
        group = [min(remaining)]
        remaining.remove(group[0])
        for index in group:
            row = t[index]
            for a, b in zip(row, np.roll(row, -1)):
                i = edge[b, a]
                if i in remaining:
                    remaining.remove(i)
                    group.append(i)
        components.append(sorted(group))
    if len(components) > 32:
        raise ValueError("殻数上限")
    return v, t, locked, r, volume, components


def regions(v, t, components):
    # Determine nesting by containment of disjoint shell boundaries.
    shells = []
    for group in components:
        a, b, c = v[t[group]].transpose(1, 0, 2)
        ref = a[0]
        signed = np.sum((a - ref) * np.cross(b - ref, c - ref)) / 6
        single = cq.Solid.makeSolid(
            cq.Shell.makeShell(
                [polygon(row if signed > 0 else row[::-1]) for row in v[t[group]]]
            )
        ).clean()
        if not single.isValid() or abs(single.Volume() - abs(signed)) > 1e-7 * abs(
            signed
        ):
            raise ValueError("閉殻を統合できません")
        shells.append((single, signed, group))
    parents = []
    for i, (a, vol, ids) in enumerate(shells):
        owners = []
        for j, (b, _, _) in enumerate(shells):
            if i == j:
                continue
            if j < i and a.Shells()[0].distance(b.Shells()[0]) < 1e-7:
                raise ValueError("殻が交差または接触しています")
            if b.isInside(a.Vertices()[0].Center()):
                owners.append(j)
        if (vol < 0) != (len(owners) % 2 == 1):
            raise ValueError("殻の向きが不正です")
        parents.append(owners)
    for i, (body, target, indices) in enumerate(shells):
        if target < 0:
            continue
        ids = indices.copy()
        cavities = 0
        for j, (tool, vol, group) in enumerate(shells):
            if i in parents[j] and len(parents[j]) == len(parents[i]) + 1:
                body = body.cut(tool)
                target += vol
                ids.extend(group)
                cavities += 1
        if (
            len(body.Solids()) != 1
            or not body.isValid()
            or abs(body.Volume() - target) > 1e-7 * target
        ):
            raise ValueError("内殻の差し引きに失敗しました")
        yield body.Solids()[0], ids, target, cavities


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


def setback(inside, incident, radius):
    """Measure the tangent setback available at each straight contour midpoint."""
    worst = None
    for e in inside:
        a, b = incident[e]
        if e.geomType() != "LINE" or any(f.geomType() != "PLANE" for f in (a, b)):
            continue
        need = radius * np.tan(a.normalAt().getAngle(b.normalAt()) / 2)
        mid = e.Center()
        for face in (a, b):
            normal = face.normalAt()
            axis = e.tangentAt()
            cross = normal.cross(axis)
            distances = []
            for other in face.Edges():
                if other.isSame(e) or other.geomType() != "LINE":
                    continue
                p, q = other.startPoint() - mid, other.endPoint() - mid
                x, y = p.dot(axis), q.dot(axis)
                if x * y > 0 or abs(x - y) < 1e-9:
                    continue
                distance = abs((p + (q - p).multiply(x / (x - y))).dot(cross))
                if distance > 1e-8:
                    distances.append(distance)
            if distances:
                available = min(distances)
                if need > available and (worst is None or need - available > worst[0]):
                    worst = (need - available, available, mid.toTuple())
    if worst:
        short, width, point = worst
        return f"断面幅 {width:.5g} mm、接線まで {short:.5g} mm 不足、位置 {tuple(round(v,5) for v in point)}"
    return None


def analytic(v, t, locked, r, target, solid):
    faces = {i: polygon(v[t[i]]) for i in locked}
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
        return solid, dict(method="入り隅なし・変更不要", edges=0)

    # Try a simultaneous corner blend first. Split at independent directions
    # if OCCT cannot trim the crossing contours in one operation.
    def attempts():
        # OCCT can reject contours on separate inner shells in one builder.
        if len(solid.Shells()) > 1:
            boundaries = [
                [
                    q
                    for q in shell.Edges()
                    if q in incident and any(q.isSame(e) for e in inside)
                ]
                for shell in solid.Shells()
            ]
            separate = [group for group in boundaries if group]
            if len(separate) > 1:
                yield separate
        yield [inside]
        by_axis = {}
        for edge in inside:
            d = np.array(edge.tangentAt().toTuple())
            if d[np.argmax(abs(d))] < 0:
                d = -d
            by_axis.setdefault(tuple(np.round(d, 8)), []).append(edge)
        groups = list(by_axis.values())
        if 1 < len(groups) <= 16:
            yield groups
            yield groups[::-1]
        # Group nonintersecting contours and try the most constrained group first.
        if 2 <= len(inside) <= 32:
            layers = []
            for e in sorted(inside, key=lambda e: e.Length()):
                for layer in layers:
                    if all(e.distance(other) > 2 * r for other in layer):
                        layer.append(e)
                        break
                else:
                    layers.append([e])
            if 1 < len(layers) < len(inside):
                yield layers
                yield layers[::-1]
        if len(inside) <= 20:
            for reverse in [False, True]:
                yield [
                    [e]
                    for e in sorted(inside, key=lambda e: e.Length(), reverse=reverse)
                ]

    def remaining(shape, edges):
        # Keep only collinear descendants of the original finite segment.
        result = []
        for q in shape.Edges():
            if q.geomType() != "LINE":
                continue
            if any(
                q.isSame(e) or all(e.distance(v) < 1e-7 for v in q.Vertices())
                for e in edges
            ):
                result.append(q)
        return result

    valid = False
    excess = float("inf")
    for batches in attempts():
        try:
            shape = solid
            for group in batches:
                contour = group if shape is solid else remaining(shape, group)
                if len(contour) < len(group):
                    raise ValueError("lost contour")
                shape = shape.fillet(r, contour)
                if not shape.isValid():
                    raise ValueError("invalid blend")
            if shape.Volume() <= target:
                continue
            valid = True
            excess = min(excess, shape.Volume() - target)
            result = compensate(shape, spare, inside, faces, locked, r, target)
            if result:
                out, info = result
                info["passes"] = len(batches)
                return out, info
        except Exception:
            continue
    locations = [tuple(round(x, 5) for x in e.Center().toTuple()) for e in inside[:6]]
    if not valid:
        shortage = setback(inside, incident, r)
        if shortage:
            raise ValueError(f"指定R {r:g} mm。{shortage}")
        raise ValueError(
            f"指定R {r:g} mm で入り隅を処理できません。検査対象の稜線中心 mm {locations}"
        )
    raise ValueError(
        f"保護面を保った体積補正に失敗。補正前の余剰 {excess:.6g} mm³、稜線中心 mm {locations}"
    )


def compensate(shape, spare, inside, faces, locked, r, target):
    candidates = sorted(
        spare,
        key=lambda x: (-abs(x.tangentAt().dot(inside[0].tangentAt())), -x.Length()),
    )
    edges = shape.Edges()
    free = [q for e in candidates[:32] for q in edges if q.isSame(e)]
    # Share removal across several convex edges when a single large radius
    # would intersect another blend. Never reduce the requested internal R.
    groups = [[q] for q in free[:12]]
    if len(free) > 1:
        groups.extend([free[:n] for n in [2, 4, 8, 16, 32] if n <= len(free)])
        groups.append(free)
        # Adjacent edges can collide while separated contours still fit.
        for first in free[:8]:
            separated = [first]
            for edge in free:
                if all(edge.distance(other) > 2 * r for other in separated):
                    separated.append(edge)
            if len(separated) > 1:
                groups.append(separated)
    for keep in groups:
        try:

            def trimmed(x):
                return shape.fillet(x, keep)

            def error(x):
                return (trimmed(x) if x else shape).Volume() - target

            # A large initial trial can already collide even when a smaller
            # compensation fillet (on convex edges only) fits.
            hi = r
            for _ in range(8):
                try:
                    error(hi)
                    break
                except Exception:
                    hi *= 0.5
            for _ in range(8):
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
                    method="入り隅フィレット",
                    edges=len(inside),
                    compensationRadius=z,
                    compensationEdges=len(keep),
                )
        except Exception:
            continue


def run(job):
    if not isinstance(job.get("refit", False), bool):
        raise ValueError("曲面モードが不正です")
    v, t, locked, r, total, components = read(job)
    if len(components) == 1 and job.get("refit"):
        shape, info = radial(v, t, locked, r, total)
        return export(shape, info, v, t, locked, r, total, 0, True)[0]
    if job.get("refit"):
        raise ValueError("複数の殻には稜線フィレットを使用してください")
    results = []
    solids = []
    for solid, ids, target, cavities in regions(v, t, components):
        unique, indices = np.unique(t[ids], return_inverse=True)
        triangles = indices.reshape(-1, 3)
        protected = np.flatnonzero(np.isin(ids, locked))
        before = clearance(solid) if cavities else None
        shape, info = analytic(v[unique], triangles, protected, r, target, solid)
        if before:
            info["originalShellClearance"] = before
        item, saved = export(
            shape, info, v[unique], triangles, protected, r, target, cavities, False
        )
        for other in solids:
            if saved.distance(other) < 1e-7 or saved.intersect(other).Volume() > 1e-8:
                raise ValueError("丸めたボディ同士が干渉しています")
        solids.append(saved)
        item["sourceFaces"] = ids
        results.append(item)
    if not any(x["edges"] for x in results):
        raise ValueError("入り隅がありません")
    if len(results) == 1:
        return results[0]
    return dict(parts=results, original=total, volume=sum(x["volume"] for x in results))


def clearance(shape):
    """Minimum distance between distinct shell boundaries, not same-shell wall thickness."""
    shells = shape.Shells()
    if len(shells) > 64:
        raise ValueError("殻間距離の検査上限を超えました")
    from OCP.BRepExtrema import BRepExtrema_DistShapeShape

    best = None
    for i, a in enumerate(shells):
        for j, b in enumerate(shells[:i]):
            distance = BRepExtrema_DistShapeShape(a.wrapped, b.wrapped)
            if not distance.IsDone() or distance.NbSolution() < 1:
                raise ValueError(f"殻 {i} と {j} の距離未確定")
            gap = distance.Value()
            if not np.isfinite(gap) or gap <= 1e-7:
                raise ValueError(f"殻 {i} と {j} の接触または距離未確定")
            if best is None or gap < best["mm"]:
                best = dict(
                    mm=gap,
                    shells=[i, j],
                    points=[
                        distance.PointOnShape1(1).Coord(),
                        distance.PointOnShape2(1).Coord(),
                    ],
                )
    return best


def export(shape, info, v, t, locked, r, target, cavities, refit):
    info["cavities"] = cavities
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
    if len(saved.Shells()) != cavities + 1:
        raise ValueError("内殻数が変化しました")
    if cavities:
        info["shellClearance"] = clearance(saved)
    if not refit:
        # Each straight re-entrant edge must leave an inward cylindrical blend.
        from OCP.BRepAdaptor import BRepAdaptor_Surface
        from OCP.TopAbs import TopAbs_REVERSED

        radii = [
            BRepAdaptor_Surface(f.wrapped).Cylinder().Radius()
            for f in saved.Faces()
            if f.geomType() == "CYLINDER" and f.wrapped.Orientation() == TopAbs_REVERSED
        ]
        if len(radii) < info["edges"] or (radii and min(radii) < r - 1e-7):
            raise ValueError("再読込した入り隅の半径を確認できません")
        if radii:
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
    return (
        dict(
            **info,
            radius=r,
            original=target,
            volume=measured,
            sha256=hashlib.sha256(step).hexdigest(),
            step=step.decode("ascii"),
            preview=dict(vertices=[p.toTuple() for p in vertices], triangles=triangles),
        ),
        saved,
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
