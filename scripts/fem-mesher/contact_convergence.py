"""Compare full deformed-patch integrals over matching STEP motion histories."""

import json, sys
from pathlib import Path
import numpy as np


def compare(left, right):
    if not left or len(left) != len(right):
        raise ValueError("inconsistent pose history")
    metrics = ("areaMm2", "integratedPressureN", "pressureL2MPaMm")
    peaks = {key: 0.0 for key in metrics}
    for a, b in zip(left, right):
        if (
            a.get("pose") != b.get("pose")
            or len(a["pairs"]) != 1
            or len(b["pairs"]) != 1
        ):
            raise ValueError("different pose or multiple pairs")
        first, second = [x["pairs"][0]["surfaceLayer"] for x in (a, b)]
        for p in (first, second):
            if p["sites"] and not (p.get("deformedPatch") or {}).get("complete"):
                raise ValueError("incomplete contact boundary")
        for key in metrics:
            v, w = [
                p["deformedPatch"][key] if p["sites"] else 0.0 for p in (first, second)
            ]
            if not np.isfinite([v, w]).all() or min(v, w) < 0:
                raise ValueError("invalid patch measure")
            if w == 0 and v > 0:
                raise ValueError("vanished contact measure")
            if w > 0:
                change = abs(v - w) / w
                if not np.isfinite(change):
                    raise ValueError("nonfinite relative change")
                peaks[key] = max(peaks[key], change)
    return peaks


def study_pair(a, b):
    from copy import deepcopy

    def key(r):
        s = deepcopy(r["settings"])
        layer = s["surfaceLayer"]
        sizes = (layer.pop("sizeMm"), layer["elasticCores"].pop("sizeMm"))
        return (s, r["sources"]), sizes

    left, coarse = key(a)
    right, fine = key(b)
    if left != right or not all(x > y > 0 for x, y in zip(coarse, fine)):
        raise ValueError("expected same conditions and simultaneous refinement")
    return dict(
        materialRecorded=all(s.get("material") for s in a["sources"]),
        coarse=coarse,
        fine=fine,
        maxRelative=compare(a["history"], b["history"]),
    )


if __name__ == "__main__":
    reports = [json.loads(Path(name).read_text()) for name in sys.argv[1:]]
    if len(reports) < 2:
        raise ValueError("supply at least two STEP reports, coarse to fine")
    for a, b in zip(reports, reports[1:]):
        print(json.dumps(study_pair(a, b)))
