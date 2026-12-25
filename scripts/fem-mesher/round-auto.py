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


def radial(v, t, locked, r, target, *, reverse=False, distributed=False):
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

    # Preserve both end rows and tangents. Taper compensation into the
    # central band to avoid a step in displacement across its boundary.
    weights = np.zeros(len(smooth.x))
    weights[2:-2] = 1
    if distributed:
        weights[[2, 3, -4, -3]] = [1 / 3, 2 / 3, 2 / 3, 1 / 3]

    def at(k):
        return smooth.poles(D * (1 + (k - 1) * weights[None, :, None]))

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
    if reverse:
        faces.reverse()
    return cq.Solid.makeSolid(cq.Shell.makeShell(faces)), dict(
        method="曲面再フィット", sampleRadius=sampled,
        compensationWeights=weights.tolist(),
        reversedFaceAssembly=reverse,
    )


def polygon(points):
    return cq.Face.makeFromWires(
        cq.Wire.makePolygon([cq.Vector(*p) for p in points], close=True)
    )


class SearchExhausted(ValueError):
    """The bounded construction attempts did not resolve feasibility."""


class SetbackError(ValueError):
    def __init__(self, message, details):
        super().__init__(message)
        self.details = details


def arc_candidates(edge, mid, axis, cross, half):
    """Extrema of absolute transverse offset on an axially clipped circular arc."""
    import math
    from OCP.BRepAdaptor import BRepAdaptor_Curve

    curve = BRepAdaptor_Curve(edge.wrapped)
    circle = curve.Circle()
    origin = cq.Vector(circle.Location()) - mid
    u = cq.Vector(circle.XAxis().Direction()).multiply(circle.Radius())
    v = cq.Vector(circle.YAxis().Direction()).multiply(circle.Radius())
    start, end = curve.FirstParameter(), curve.LastParameter()
    angles = [start, end]

    def roots(a, b, c):
        length = math.hypot(a, b)
        if not length or abs(c) > length + 1e-10:
            return
        phase = math.atan2(b, a)
        delta = math.acos(max(-1, min(1, c / length)))
        for base in [phase - delta, phase + delta]:
            t = base + math.tau * math.ceil((start - base) / math.tau)
            if t <= end:
                angles.append(t)

    for bound in [-half, half]:
        roots(u.dot(axis), v.dot(axis), bound - origin.dot(axis))
    roots(u.dot(cross), v.dot(cross), -origin.dot(cross))
    roots(v.dot(cross), -u.dot(cross), 0)
    for t in angles:
        point = cq.Vector(curve.Value(t)) - mid
        x = point.dot(axis)
        if abs(x) <= half + 1e-9:
            yield x, abs(point.dot(cross))


def setback(inside, incident, radius):
    """Measure the tangent setback available over straight contours against polygonal trims."""
    from line_setback import line_shortage

    try:
        from junction_setback import inspect
        junctions = inspect(inside, incident, radius)
    except ModuleNotFoundError as error:
        if error.name != "mpmath":
            raise
        junctions = [dict(status="unresolved", contacts=[], reason="mpmath missing")]
    face_ids = {f: i for i, f in enumerate(dict.fromkeys(f for pair in incident.values() for f in pair))}
    candidates=[]
    ids = {edge: i for i,edge in enumerate(inside)}
    spans=[]
    unchecked=0
    for edge_id,e in enumerate(inside):
        a,b=incident[e]
        span=dict(edgeIndex=edge_id,sourceFaces=[face_ids[a],face_ids[b]],
                  edgeEndsMm=[e.startPoint().toTuple(),e.endPoint().toTuple()],
                  lengthMm=e.Length(),status="unresolved")
        spans.append(span)
        before=unchecked
        if e.geomType()!="LINE" or any(f.geomType()!="PLANE" for f in (a,b)):
            unchecked+=1
            continue
        need=radius*np.tan(a.normalAt().getAngle(b.normalAt())/2)
        mid=e.Center()
        axis=e.tangentAt()
        half=e.Length()/2
        for side,(face,neighbor) in enumerate(((a,b),(b,a))):
            normal=face.normalAt()
            cross=normal.cross(axis)
            for trim_id,other in enumerate(face.Edges()):
                if other.isSame(e):continue
                data=dict(edgeIndex=edge_id,side=side,trimIndex=trim_id,faceIndex=face_ids[face],
                          faceCenterMm=face.Center().toTuple(),
                          edgeEndsMm=[e.startPoint().toTuple(),e.endPoint().toTuple()])
                if other.geomType()=="LINE":
                    hit=line_shortage(e,other,normal,neighbor.normalAt(),radius)
                    if hit:
                        candidates.append(dict(data,**hit,kind="line"))
                    if edge_id < ids.get(other,-1):
                        opposite = next(f for f in incident[other] if not f.isSame(face))
                        if opposite.geomType()=="PLANE":
                            both = line_shortage(e,other,normal,neighbor.normalAt(),radius,opposite.normalAt())
                            if both:
                                segment = cq.Edge.makeLine(both["pointMm"],both["trimPointMm"])
                                if abs(sum(q.Length() for q in face.intersect(segment).Edges())-segment.Length()) < 1e-7:
                                    candidates.append(dict(data,**both,kind="paired",otherEdgeIndex=ids[other]))
                    continue
                if other.geomType() in ("BEZIER", "BSPLINE"):
                    from trim_setback import projected
                    candidate=projected(other,mid,axis,cross,half)
                    if not candidate:
                        unchecked+=1
                        continue
                    options=[candidate]
                    kind="spline"
                elif other.geomType()=="CIRCLE":
                    # Independent rational representation bounds the transverse
                    # minimum; keep the analytic extremum as the location.
                    from trim_setback import projected
                    arc = list(arc_candidates(other,mid,axis,cross,half))
                    if not arc:
                        continue
                    t,w = min(arc,key=lambda p:p[1])
                    bound = projected(other,mid,axis,cross,half)
                    if not bound:
                        unchecked += 1
                    options=[(t,w,abs(bound[1]-w)+bound[2]+1e-7 if bound else None)]
                    kind="circle"
                else:
                    unchecked+=1
                    continue
                for t,width,error in options:
                    if width<need:
                        candidates.append(dict(data,kind=kind,pointMm=(mid+axis.multiply(t)).toTuple(),
                            availableMm=width,shortageMm=need-width,uncertaintyMm=error))
        if unchecked == before:
            span["status"]="projected"
    external = [
        dict(contact, kind="junction", faceCenterMm=row["vertexMm"], availableMm=None)
        for row in junctions for contact in row["contacts"] if contact["outside"]
    ]
    if candidates or external:
        candidates.sort(key=lambda c:(c["kind"]=="paired",-c["shortageMm"]))
        worst=candidates[0] if candidates else max(external,key=lambda c:c["shortageMm"])
        kind=worst["kind"]
        width,short,point,center=(worst[k] for k in ("availableMm","shortageMm","pointMm","faceCenterMm"))
        if kind=="junction":
            message=f"交差部の接点が面から {short:.5g} mm 外れています（推定）"
        else:
            trim = {"paired":"対向2稜線の合計", "circle": "円弧", "line": "直線", "spline": "スプライン"}[kind]
            message = f"断面幅 {width:.5g} mm、接線まで {short:.5g} mm 不足、位置 {tuple(round(v,5) for v in point)}、面中心 {tuple(round(v,5) for v in center)}（{trim}境界の推定）"
        relevant = {c["faceIndex"] for c in candidates[:256]}
        relevant.update(c["faceIndex"] for j in junctions for c in j["contacts"] if c["outside"])
        patches = []
        budget = 25000
        for face, index in face_ids.items():
            if index not in relevant:
                continue
            vertices, triangles = face.tessellate(0.03, 0.2)
            if len(triangles) > budget:
                continue
            budget -= len(triangles)
            patches.append(dict(faceIndex=index, vertices=[p.toTuple() for p in vertices], triangles=triangles))
        return SetbackError(
            f"指定R {radius:g} mm。{message}",
            dict(worst,radiusMm=radius,spans=spans,facePatches=patches,junctions=junctions,classification="local-shortage",
                 method={"paired":"two tangent setbacks on a common planar face","junction":"trimmed face distance at rolling ball tangency",
                         "line":"linear projection and tangent distance on supplied coordinates",
                         "circle":"projected circular trim",
                         "spline":"rational Bezier hull, projected curve only"}[kind],
                 candidates=candidates[:256],
                 omitted=max(0,len(candidates)-256),
                 unsupported=unchecked,
                 scope="Local projection only. Does not prove infeasibility of a coupled blend."),
        )
    return None


def analytic(v, t, locked, r, target, solid, *, reverse=False, distributed=False):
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
                yield separate[::-1]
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
        if reverse:
            batches = [group[::-1] for group in batches[::-1]]
        try:
            shape = solid
            sequence = []
            for group in batches:
                contour = group if shape is solid else remaining(shape, group)
                if len(contour) < len(group):
                    raise ValueError("lost contour")
                sequence.append([e.Center().toTuple() for e in contour])
                shape = shape.fillet(r, contour)
                if not shape.isValid():
                    raise ValueError("invalid blend")
            if shape.Volume() <= target:
                continue
            valid = True
            excess = min(excess, shape.Volume() - target)
            result = compensate(shape, spare, inside, faces, locked, r, target, distributed)
            if result:
                out, info = result
                info["passes"] = len(batches)
                info["contourCentresMm"] = sequence
                return out, info
        except Exception:
            continue
    locations = [tuple(round(x, 5) for x in e.Center().toTuple()) for e in inside[:6]]
    if not valid:
        shortage = setback(inside, incident, r)
        if shortage:
            raise shortage
        raise SearchExhausted(
            f"指定R {r:g} mm の探索範囲内で解なし。幾何的な不成立は未確定。検査対象の稜線中心 mm {locations}"
        )
    raise SearchExhausted(
        f"体積補正の探索上限。幾何的な不成立は未確定。補正前の余剰 {excess:.6g} mm³、稜線中心 mm {locations}"
    )


def compensate(shape, spare, inside, faces, locked, r, target, distributed=False):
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
    if distributed:
        # For an independent control, try multiple convex edges first. Report
        # the actual locations, including any fallback to one edge.
        groups.sort(key=lambda group: len(group) == 1)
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
                    compensationCentresMm=[edge.Center().toTuple() for edge in keep],
                )
        except Exception:
            continue


def run(job, *, reverse=False, distributed=False):
    if not isinstance(job.get("refit", False), bool):
        raise ValueError("曲面モードが不正です")
    v, t, locked, r, total, components = read(job)
    if len(components) == 1 and job.get("refit"):
        shape, info = radial(v, t, locked, r, total, reverse=reverse, distributed=distributed)
        return export(shape, info, v, t, locked, r, total, 0, True)[0]
    if job.get("refit"):
        raise ValueError("複数の殻には稜線フィレットを使用してください")
    results = []
    solids = []
    failures = []
    for body, (solid, ids, target, cavities) in enumerate(regions(v, t, components)):
        unique, indices = np.unique(t[ids], return_inverse=True)
        triangles = indices.reshape(-1, 3)
        protected = np.flatnonzero(np.isin(ids, locked))
        before = clearance(solid) if cavities else None
        try:
            shape, info = analytic(v[unique], triangles, protected, r, target, solid, reverse=reverse, distributed=distributed)
        except SetbackError as error:
            error.details["bodyIndex"]=body
            for candidate in error.details["candidates"]:
                candidate["bodyIndex"]=body
            for span in error.details["spans"]:
                span["bodyIndex"] = body
            for patch in error.details["facePatches"]:
                patch["bodyIndex"] = body
            for junction in error.details["junctions"]:
                junction["bodyIndex"] = body
            failures.append(error)
            continue
        if before:
            info["originalShellClearance"] = before
        item, saved = export(
            shape, info, v[unique], triangles, protected, r, target, cavities, False
        )
        try:
            from corner_bound import audit
            item["cornerAudit"] = audit(solid, saved, r)
        except ModuleNotFoundError as exc:
            if exc.name != "mpmath":
                raise
            item["cornerAudit"] = {"corners": [], "scope": "unavailable (mpmath missing)"}
        for other in solids:
            if saved.distance(other) < 1e-7 or saved.intersect(other).Volume() > 1e-8:
                raise ValueError("丸めたボディ同士が干渉しています")
        solids.append(saved)
        item["sourceFaces"] = ids
        results.append(item)
    if failures:
        # Do not return a partial STEP. Include all affected bodies even
        # when the first region also exceeds the requested tangent width.
        top=max(failures,key=lambda x:(x.details["kind"]!="junction", x.details["shortageMm"]))
        rows=sorted((c for error in failures for c in error.details["candidates"]),
                    key=lambda c:(c["kind"]=="paired",-c["shortageMm"]))
        omitted=sum(e.details["omitted"] for e in failures)
        unavailable=sum(e.details["unsupported"] for e in failures)
        top.details.update(spans=[s for e in failures for s in e.details["spans"]],facePatches=[p for e in failures for p in e.details["facePatches"]],junctions=[j for error in failures for j in error.details["junctions"]],candidates=rows[:256],omitted=omitted+max(0,len(rows)-256),
                           unsupported=unavailable,
                           affectedBodies=[e.details["bodyIndex"] for e in failures])
        raise top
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


def reloaded_radius(saved, radius):
    """Recheck the four reloaded cubic side surfaces on the expected knot grid."""
    from OCP.BRep import BRep_Tool

    nets = []
    for face in saved.Faces():
        if face.geomType() == "PLANE":
            continue
        surface = BRep_Tool.Surface_s(face.wrapped)
        if (not hasattr(surface, "NbUPoles") or surface.IsURational()
                or surface.IsVRational() or surface.IsUPeriodic() or surface.IsVPeriodic()):
            raise ValueError("再読込した曲面形式が一致しません")
        for axis, knots in (("U", smooth.X), ("V", smooth.Y)):
            count = len(knots)
            if (getattr(surface, axis + "Degree")() != 3
                    or getattr(surface, "Nb" + axis + "Knots")() != count
                    or getattr(surface, "Nb" + axis + "Poles")() != count + 2
                    or any(getattr(surface, axis + "Knot")(i) != value
                           or getattr(surface, axis + "Multiplicity")(i) != (4 if i in (1, count) else 1)
                           for i, value in enumerate(knots, 1))):
                raise ValueError("再読込した曲面の節点列が一致しません")
        nets.append([[surface.Pole(i+1, j+1).Coord() for j in range(len(smooth.y))]
                     for i in range(len(smooth.x))])
    if len(nets) != 4:
        raise ValueError("再読込した側面数が一致しません")
    return smooth.certify(np.asarray(nets), radius)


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
    else:
        info["reloadedRadiusDepth"] = reloaded_radius(saved, r)
    worst = 0.0
    planes = [face for face in saved.Faces() if face.geomType() == "PLANE"]
    for i in locked:
        patch = polygon(v[t[i]])
        # An internal triangle can intersect the solid over its full area.
        # Require coverage on the actual reloaded boundary.
        covered = sum(
            face.intersect(patch).Area() for face in planes
            if face.distance(patch) < 1e-7
            and abs(face.normalAt().dot(patch.normalAt())) > 1 - 1e-10
        )
        if not np.isfinite(covered) or covered <= 0:
            raise ValueError("保護面が再読込した境界上にありません")
        worst = max(worst, abs(covered - patch.Area()))
        if worst > 1e-6:
            raise ValueError("保護面が変化しました")
    info["stepAudit"] = dict(
        shells=len(saved.Shells()), expectedShells=cavities + 1,
        protectedTriangles=len(locked), maxAreaErrorMm2=worst,
        areaToleranceMm2=1e-6, radiusToleranceMm=1e-7,
        volumeToleranceMm3=max(1e-6, target * 1e-7),
        volumeErrorMm3=abs(measured - target),
        retainedVolumeRatio=measured / target,
    )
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
                    **(
                        {"setback": exc.details}
                        if isinstance(exc, SetbackError)
                        else {}
                    ),
                    classification=(
                        "search-exhausted" if isinstance(exc, SearchExhausted)
                        else "local-shortage" if isinstance(exc, SetbackError)
                        else "unresolved"
                    ),
                    error=(
                        str(exc)[:180]
                        if isinstance(exc, ValueError)
                        else "指定半径で閉立体を生成できません"
                    ),
                ),
                ensure_ascii=False,
            )
        )
