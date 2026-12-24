"""Paired free-wall and manufactured-load controls. Read round-solids JSONL."""

import hashlib, json, math, sys
from pathlib import Path

root = Path(sys.argv[1])
audits = {}
for line in (root / "jacobian.jsonl").read_text().splitlines():
    audit = json.loads(line)
    key = (audit["step"], audit["maxh"])
    if key in audits:
        raise ValueError("duplicate Jacobian record")
    audits[key] = audit
quality = {}
for line in (root / "quality.jsonl").read_text().splitlines():
    shape = json.loads(line)
    key = (shape["step"], shape["maxh"], shape["curvature"])
    if key in quality:
        raise ValueError("duplicate quality record")
    quality[key] = shape
refined = {}
for line in (root / "refine.jsonl").read_text().splitlines():
    fine = json.loads(line)
    if fine["step"] in refined or fine["patch"] or not fine["affine"]:
        raise ValueError("refinement identity")
    refined[fine["step"]] = fine
runs = {}
metrics = ["vm", "principal", "displacement"]
for line in sys.stdin:
    rec = json.loads(line)
    name = rec["step"]
    method = (
        "manufactured" if rec["patch"] else "affine" if rec.get("affine") else "curved"
    )
    key = (name, method)
    if (
        key in runs
        or Path(name).name != name
        or hashlib.sha256((root / name).read_bytes()).hexdigest() != rec["hash"]
    ):
        raise ValueError("duplicate or mismatched STEP")
    schedule = [5, 3.5, 2.5]
    if method == "affine":
        fine = refined.pop(name)
        if fine["hash"] != rec["hash"]:
            raise ValueError("refinement hash")
        rec["levels"].extend(fine["levels"])
        schedule.append(1.75)
    b, c = rec["levels"][-2:]
    if not all(
        abs(row["reaction"] + 500) < 1e-4
        and row["residual"] < 1e-8
        and all(math.isfinite(row[k]) and row[k] > 0 for k in metrics)
        for row in rec["levels"]
    ):
        raise ValueError("equilibrium")
    if [row["maxh"] for row in rec["levels"]] != schedule:
        raise ValueError("unexpected mesh schedule")
    rec["geometryValid"] = True
    rec["shapeValid"] = True
    curvature = 1.5 if method == "curved" or name.startswith("multi1") else 1
    for row in rec["levels"]:
        shape = quality[name, row["maxh"], curvature]
        if shape["hash"] != rec["hash"] or shape["elements"] != row["elements"]:
            raise ValueError("quality replay mismatch")
        row["quality"] = shape
        if shape["below"] or not (
            shape["minRadius"] >= 0.05 and shape["minAngle"] >= 2
        ):
            rec["shapeValid"] = False
    if method == "curved":
        for row in rec["levels"]:
            audit = audits[name, row["maxh"]]
            if audit["hash"] != rec["hash"] or audit["elements"] != row["elements"]:
                raise ValueError("Jacobian replay mismatch")
            row["jacobianAudit"] = audit
            if audit["invalid"] or not audit["minimumRatio"] > 0:
                rec["geometryValid"] = False
    rec["changes"] = {k: abs(c[k] - b[k]) / max(b[k], c[k]) for k in metrics}
    rec["refined"] = all(
        prev["elements"] < curr["elements"]
        for prev, curr in zip(rec["levels"], rec["levels"][1:])
    )
    runs[key] = rec
out = []
for part in ["multi0", "multi1", "cross0", "double0"]:
    for method in (
        ["curved", "manufactured"]
        if part == "multi1"
        else ["curved", "affine", "manufactured"]
    ):
        patch = method == "manufactured"
        pair = [runs[part + suffix + ".step", method] for suffix in ["", "-offset"]]
        a, b = [r["levels"][-1] for r in pair]
        if abs(a["volume"] - b["volume"]) > 1e-5:
            raise ValueError("volume")
        change = {k: (b[k] - a[k]) / a[k] for k in metrics}
        qualified = all(
            r["geometryValid"]
            and r["shapeValid"]
            and r["refined"]
            and max(r["changes"].values()) <= 0.02
            for r in pair
        )
        passed = qualified and all(abs(v) <= 0.02 for v in change.values())
        for r in pair:
            row = r["levels"][-1]
            if passed:
                factors = {k: 250 / row[k] for k in metrics[:2]}
                if patch or part == "multi1":
                    exact = 250 / (row["expected"] if patch else 500 / 192)
                    if max(abs(x / exact - 1) for x in factors.values()) > 0.02:
                        raise ValueError("factor mismatch")
                    r["analyticalFactor"] = exact
                if not all(
                    math.isclose(factors[m] * row[m], 250, rel_tol=1e-10)
                    for m in metrics[:2]
                ):
                    raise ValueError("strength mismatch")
                r["factors"] = factors
                r["margins"] = {k: f / 2 - 1 for k, f in factors.items()}
        out.append(
            dict(
                part=part,
                method=method,
                patch=patch,
                pairedRuns=pair,
                relativeError=change if qualified else None,
                absoluteError=(
                    {k: abs(b[k] - a[k]) for k in metrics} if qualified else None
                ),
                reasons=[
                    reason
                    for reason, failed in [
                        ("quality", any(not r["shapeValid"] for r in pair)),
                        ("inverted-element", any(not r["geometryValid"] for r in pair)),
                        ("refinement-stalled", any(not r["refined"] for r in pair)),
                        (
                            "unconverged",
                            any(max(r["changes"].values()) > 0.02 for r in pair),
                        ),
                        ("boundary-error", qualified and not passed),
                    ]
                    if failed
                ],
                accepted=passed,
            )
        )
if refined or len(runs) != 22:
    raise ValueError("unexpected inputs")
print(
    json.dumps(
        dict(
            cases=out,
            loadN=500,
            youngMPa=210000,
            nu=0,
            temperatureC=20,
            syntheticStrengthMPa=250,
            requiredFactor=2,
        ),
        indent=2,
        allow_nan=False,
    )
)
