"""Conditional opposing-wall lower bound and independent OCCT material chords."""

import base64
import hashlib
import json
import math
import sys
import tempfile
from fractions import Fraction as Q
from pathlib import Path

from wall_certificate import load_step, certify, UnsupportedFace


def sample(solid, threshold, focus=()):
    """Only use interior hits on adjacent crossings. A miss cannot prove thickness."""
    import cadquery as cq
    from OCP.IntCurvesFace import IntCurvesFace_ShapeIntersector
    from OCP.BRepClass3d import BRepClass3d_SolidClassifier
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.BRepLProp import BRepLProp_SLProps
    from OCP.gp import gp_Pnt, gp_Dir, gp_Lin
    from OCP.TopAbs import TopAbs_IN, TopAbs_REVERSED

    case = cq.Shape.cast(solid)
    bounds = case.BoundingBox()
    faces = case.Faces()
    if len(faces) > 2048:
        raise ValueError("face budget")
    lo = (bounds.xmin, bounds.ymin, bounds.zmin)
    span = (bounds.xlen, bounds.ylen, bounds.zlen)
    step = max(span)
    ray = IntCurvesFace_ShapeIntersector()
    tol = 1.0e-8
    ray.Load(solid, tol)
    classifier = BRepClass3d_SolidClassifier(solid)
    best = None
    samples = 0

    def probes():
        if focus:
            centers = [[(a + b) / 2 for a, b in r["boxMm"]] for r in focus]
            chord = [b - a for a, b in zip(*centers)]
            for center in centers:
                for vec in ([1, 0, 0], [0, 1, 0], [0, 0, 1], chord):
                    if math.hypot(*vec) <= tol:
                        continue
                    direction = gp_Dir(*vec)
                    yield gp_Pnt(
                        *(x - 2 * step * d for x, d in zip(center, direction.Coord()))
                    ), direction
            return
        for axis in range(3):
            direction = gp_Dir(*[int(i == axis) for i in range(3)])
            for i in range(9):
                for j in range(9):
                    factors = [(i + 0.5) / 9, (j + 0.5) / 9]
                    factors.insert(axis, -1.0)
                    yield gp_Pnt(
                        *(x + f * d for x, d, f in zip(lo, span, factors))
                    ), direction

    for start, direction in probes():
        ray.Perform(gp_Lin(start, direction), 0, 4 * step)
        if not ray.IsDone():
            continue
        hits = []
        for k in range(1, ray.NbPnt() + 1):
            f = ray.Face(k)
            prop = BRepLProp_SLProps(
                BRepAdaptor_Surface(f),
                ray.UParameter(k),
                ray.VParameter(k),
                1,
                tol,
            )
            if ray.State(k) != TopAbs_IN or not prop.IsNormalDefined():
                hits.append(None)
                continue
            n = prop.Normal()
            if f.Orientation() == TopAbs_REVERSED:
                n = n.Reversed()
            hits.append((ray.Pnt(k), n, f))
        for a, b in zip(hits, hits[1:]):
            if not a or not b:
                continue
            left, n, f = a
            right, m, g = b
            if (
                n.Dot(m) > threshold
                or n.Dot(direction) >= -tol
                or m.Dot(direction) <= tol
            ):
                continue
            mid = gp_Pnt(*[(x + y) * 0.5 for x, y in zip(left.Coord(), right.Coord())])
            classifier.Perform(mid, tol)
            if classifier.State() != TopAbs_IN:
                continue
            samples += 1
            length = left.Distance(right)
            if not best or length < best["lengthMm"]:
                best = dict(
                    lengthMm=length,
                    pointsMm=[left.Coord(), right.Coord()],
                    faces=[
                        next(i for i, r in enumerate(faces, 1) if r.wrapped.IsSame(t))
                        for t in (f, g)
                    ],
                    normalDot=n.Dot(m),
                )
    return dict(count=samples, shortest=best)


def study(path, request, budget=50000):
    fields = {k: request[k] for k in ("conversionMm", "numericalMm", "manufacturingMm")}
    minimum = request["minimumMm"]
    if (
        not all(
            type(v) in (int, float) and math.isfinite(v) and 0 <= v <= 1.0e6
            for v in (*fields.values(), minimum)
        )
        or minimum <= 0
    ):
        raise ValueError("invalid wall allowance")
    if "maxPairs" in request:
        limit = request["maxPairs"]
        if type(limit) is not int or not 1 <= limit <= 50000:
            raise ValueError("invalid pair budget")
        budget = min(limit, budget)
    oblique = request["oblique"]
    if type(oblique) is not bool:
        raise ValueError("invalid normal threshold")
    target = Q(minimum) + 2 * sum(map(Q, fields.values()))
    threshold = float(target)
    if threshold < target:
        threshold = math.nextafter(threshold, math.inf)
    cosine = -0.25 if oblique else -0.5
    result = dict(
        stepHash="sha256:" + hashlib.sha256(path.read_bytes()).hexdigest(),
        minimumMm=minimum,
        maxPairs=budget,
        perFaceMm=fields,
        conversionCheck=dict(mode="assumed", upperMm=None),
        requiredStepMm=threshold,
        normalDotMax=cosine,
        scope="Interior chords of one imported STEP solid. Bounds require the stated per-face displacement limits, unchanged topology and opposing pairs.",
        status="unresolved",
        conditionalLowerMm=None,
        measuredUpperMm=None,
        unresolved=["whole solid"],
    )
    try:
        verified_orders = {}
        body = None
        if request.get("sourceStep") is not None:
            from wall_source import compare
            from wall_transfer import traced_step

            result["conversionCheck"] = dict(mode="unresolved", upperMm=None)
            body, target_reader = traced_step(path)
            with tempfile.TemporaryDirectory() as root:
                reference = compare(
                    Path(root) / "reference.step",
                    body.wrapped,
                    request["sourceStep"],
                    fields["conversionMm"],
                    target_reader=target_reader,
                    verified_orders=verified_orders,
                )
            result["conversionCheck"] = reference
            if not reference["withinAllowance"]:
                result["unresolved"] = [
                    "conversion allowance not verified",
                    "whole solid",
                ]
                return result
        patches = load_step(path, body=body, verified_orders=verified_orders)
        if request.get("chordBoxes") is not None:
            from wall_family import inspect, boxes, section_side

            a, b = boxes(request["chordBoxes"])
            check = inspect(patches, a, b)
            if not check["proven"]:
                check["side"] = section_side(patches, a, b)
            result["chordCheck"] = check
        measures = sample(patches.solid, cosine)
        result["samples"] = measures
        best = measures["shortest"]
        if best:
            result["measuredUpperMm"] = best["lengthMm"]
            # Intersections are floating point, so a near tie is inconclusive.
            # Never lower the exact threshold or let a near tie prove a pass.
            if best["lengthMm"] < threshold - 1.0e-7:
                result.update(
                    status=(
                        "thin-sample"
                        if best["lengthMm"] < minimum
                        else "allowance-not-met"
                    )
                )
                return result
        proof = certify(
            patches, threshold, budget=budget, material=True, oblique=oblique
        )
        result["proof"] = proof
        if (
            proof["status"] == "certified"
            and proof["lowerMm"] == threshold
            and not proof["conditionalOnOcctSide"]
        ):
            result.update(
                conditionalLowerMm=minimum, status="conditional", unresolved=[]
            )
        else:
            # A stopped pair may point to a narrow material chord missed by
            # the initial grid. A directed probe may reject, never certify.
            stopped = proof.get("stoppedAt", [])
            if len(stopped) == 2 and proof.get("reason", "").startswith(
                "unresolved faces"
            ):
                local = sample(patches.solid, cosine, stopped)
                measures["focusedCount"] = local["count"]
                hit = local["shortest"]
                if hit and (not best or hit["lengthMm"] < best["lengthMm"]):
                    measures["shortest"] = hit
                    result["measuredUpperMm"] = hit["lengthMm"]
                    if hit["lengthMm"] < threshold - 1e-7:
                        result["status"] = (
                            "thin-sample"
                            if hit["lengthMm"] < minimum
                            else "allowance-not-met"
                        )
            if result["status"] == "unresolved" and proof.get("reason", "").startswith(
                "unresolved faces"
            ):
                from wall_witness import (
                    cylinder_counterexample,
                    reentrant_rim_counterexample,
                )

                witness = cylinder_counterexample(
                    patches, minimum
                ) or reentrant_rim_counterexample(
                    patches, minimum, proof.get("stoppedAt", [])
                )
                if witness:
                    result.update(status="thin-sample", exactWitness=witness)
                else:
                    from wall_rim import (
                        check_rims,
                        boundary_conflict,
                        enclose_trim_thickness,
                    )

                    rim = check_rims(patches, proof, threshold, budget, oblique)
                    if rim:
                        result["rimCheck"] = rim
                        # Manufacturing allowance does not repair a STEP model.
                        conflict = boundary_conflict(
                            rim, Q(fields["numericalMm"]) + Q(fields["conversionMm"])
                        )
                        if conflict:
                            from wall_witness import trim_trace_counterexample

                            from wall_step_input import input_supports

                            try:
                                raw = input_supports(path, patches, rim, conflict)
                            except (
                                ValueError,
                                ArithmeticError,
                                RuntimeError,
                                AttributeError,
                                IndexError,
                                TypeError,
                                OSError,
                            ):
                                raw = None
                            if raw:
                                conflict["inputSupports"] = raw
                            conflict["inputDecision"] = "infeasible-at-declared-error"
                            result.update(
                                status="geometry-conflict", boundaryConflict=conflict
                            )
                            # Independently test the original p-curves. A
                            # discrepancy alone is not a short wall, and
                            # a trace witness cannot validate the shell.
                            trace = trim_trace_counterexample(patches, minimum, stopped)
                            if trace:
                                conflict["thicknessStatus"] = "trim-shortfall"
                                result.update(
                                    status="trim-shortfall", trimWitness=trace
                                )
                                remaining = (
                                    budget - proof["pairs"] - rim.get("recheckPairs", 0)
                                )
                                enclosure = enclose_trim_thickness(
                                    patches, rim, trace, remaining, oblique
                                )
                                if enclosure:
                                    result["trimThickness"] = enclosure
            result["unresolved"] = [
                proof.get("reason", "unknown"),
                "remaining surface pairs",
            ]
    except (ValueError, ArithmeticError, RuntimeError) as exc:
        result.update(unresolved=[str(exc), "whole solid"])
        if isinstance(exc, UnsupportedFace):
            result["unsupportedFace"] = exc.region
    return result


if __name__ == "__main__":
    import contextlib

    data = json.load(sys.stdin)
    payload = base64.b64decode(data["bytes"], validate=True)
    if "sha256:" + hashlib.sha256(payload).hexdigest() != data["hash"]:
        raise ValueError("STEP digest")
    with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(sys.stderr):
        path = Path(tmp) / "solid.step"
        path.write_bytes(payload)
        report = study(path, data)
        # Tessellate separately after the proof. No triangulation enters the certificate.
        try:
            import cadquery as cq

            shape = cq.Shape.cast(load_step(path).solid)
            v, t = shape.tessellate(0.025, 0.2)
            if 0 < len(t) <= 60000:
                report["preview"] = dict(vertices=[p.toTuple() for p in v], triangles=t)
        except Exception:
            report["preview"] = None
    print(json.dumps(report, allow_nan=False))
