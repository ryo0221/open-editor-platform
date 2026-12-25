"""Spatial pressure sensitivity across arbitrary orientations of a STEP pair."""

from pathlib import Path
import json
import sys
import numpy as np
from contact_convergence import study_pair
from surface_compare import compare


def assess(reports, distance):
    if len(reports) < 3 or not np.isfinite(distance) or distance <= 0:
        raise ValueError(
            "at least three reports and a positive physical search distance required"
        )
    rows = []
    for a, b in zip(reports, reports[1:]):
        row = study_pair(a, b)
        if not row["materialRecorded"]:
            raise ValueError("missing bulk properties")
        states = []
        for x, y in zip(a["history"], b["history"], strict=True):
            u, v = [p["pairs"][0] for p in [x, y]]
            if (
                "nearestSourcePairs" not in u
                or u["nearestSourcePairs"] != v.get("nearestSourcePairs")
                or not u["nearestSourcePairs"]
            ):
                raise ValueError("unresolved source face correspondence")
            left, right = u["surfaceLayer"], v["surfaceLayer"]
            if bool(left["sites"]) != bool(right["sites"]):
                raise ValueError("active pose mismatch")
            if not left["sites"]:
                continue
            for p in (left, right):
                if (
                    not p["finiteStrain"]
                    or not p["minimumJacobian"] > 0
                    or not 0 <= p["forceResidual"] < 1e-7
                ):
                    raise ValueError("unverified finite strain solve")
            states.append(
                dict(
                    pose=x["pose"],
                    relativeL2=compare(
                        left["deformedPatch"], right["deformedPatch"], distance
                    ),
                )
            )
        if not states:
            raise ValueError("no active contact")
        row["poses"] = states
        row["maxRelative"]["surfacePressure"] = max(v["relativeL2"] for v in states)
        rows.append(row)
    return dict(
        comparisons=rows,
        searchDistanceMm=distance,
        lastTwoWithinTwoPercent=all(
            max(r["maxRelative"].values()) <= 0.02 for r in rows[-2:]
        ),
        scope="Deformed contact triangles, bidirectional degree-two quadrature, prescribed poses only",
        safety=None,
    )


if __name__ == "__main__":
    data = assess(
        [json.loads(Path(f).read_text()) for f in sys.argv[2:]], float(sys.argv[1])
    )
    print(json.dumps(data, allow_nan=False))
    sys.exit(0 if data["lastTwoWithinTwoPercent"] else 1)
