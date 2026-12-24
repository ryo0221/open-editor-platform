"""Check paired extrusions. Only the fixed L/U control fixtures use this material."""

from pathlib import Path
import json, sys, hashlib, math

root = Path(sys.argv[1])
records = {}
metrics = ["vm", "principal", "displacement"]
for line in sys.stdin:
    rec = json.loads(line)
    name = rec["step"]
    if name not in ("aj0.step", "aj1.step", "bj0.step", "bj1.step") or name in records:
        raise ValueError("unexpected control")
    if hashlib.sha256((root / name).read_bytes()).hexdigest() != rec["hash"]:
        raise ValueError("STEP mismatch")
    a, b, c = rec["levels"]
    expected = 500 / (192 if name[2] == "0" else 500)
    if not (
        a["elements"] < b["elements"] < c["elements"]
        and all(
            abs(x["exact"] - expected) < 1e-7
            and abs(x["reaction"] + 500) < 1e-4
            and x["residual"] < 1e-8
            and all(math.isfinite(x[k]) and x[k] > 0 for k in metrics)
            for x in rec["levels"]
        )
    ):
        raise ValueError("control quality")
    rec["changes"] = {k: abs(b[k] - c[k]) / max(b[k], c[k]) for k in metrics}
    records[name] = rec

for i in range(2):
    a, b = [records[p + str(i) + ".step"] for p in ["aj", "bj"]]
    base = a["levels"][-1]
    for rec in [a, b]:
        fine = rec["levels"][-1]
        rec["boundaryError"] = {k: (fine[k] - base[k]) / base[k] for k in metrics}
        rec["accepted"] = all(
            abs(x) <= 0.02
            for x in [
                *rec["boundaryError"].values(),
                *a["changes"].values(),
                *rec["changes"].values(),
            ]
        )
        if rec["accepted"]:
            rec["factors"] = {k: 250 / fine[k] for k in ["vm", "principal"]}
            rec["margins"] = {k: v / 2 - 1 for k, v in rec["factors"].items()}
print(
    json.dumps(
        dict(
            cases=records,
            loadN=500,
            youngMPa=210000,
            nu=0,
            syntheticStrengthMPa=250,
            requiredFactor=2,
            temperatureC=20,
        ),
        indent=2,
    )
)
