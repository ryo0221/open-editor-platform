"""Summarize complete fixed-vertex sequences. Never extrapolate an allowable stress."""

import json
from pathlib import Path
import sys
import numpy as np


def summarize(paths, layers=False):
    series = []
    anchors = set()
    starts = set()
    for path in paths:
        rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
        if (len(rows) < 6 if layers else len(rows) != 11) or np.any(
            np.diff([r["elements"] for r in rows]) <= 0
        ):
            raise ValueError("incomplete sequence")
        starts.add(rows[0]["elements"])
        for r in rows:
            anchors.add(tuple(r["anchor"]))
            if not (
                abs(r["reaction"] + 500) < 1e-4
                and 0 <= r["residual"] < 1e-8
                and r["minAngle"] >= 2
                and r["minRadius"] >= 0.05
            ):
                raise ValueError("quality or equilibrium")
        item = dict(
            initialElements=rows[0]["elements"], lastElements=rows[-1]["elements"]
        )
        if layers:
            h = np.array([r["h"] for r in rows])
            if not (
                np.all(h > 0)
                and np.all(np.diff(h) < 0)
                and np.allclose(h[1:] / h[:-1], h[1] / h[0])
                and h[-1] < h[0] / 1000
            ):
                raise ValueError("stalled or inconsistent refinement")
            item.update(firstH=h[0], lastH=h[-1])
        for metric in ["vm", "principal"]:
            distance = np.array(
                [
                    np.linalg.norm(np.subtract(r[metric + "Point"], r["anchor"]))
                    for r in rows
                ]
            )
            stress = np.array([r[metric] for r in rows])
            if not (np.all(distance > 0) and np.all(stress > 0)):
                raise ValueError("cannot fit log slope")
            slope, offset = np.polyfit(np.log(distance), np.log(stress), 1)
            residual = np.log(stress) - slope * np.log(distance) - offset
            item[metric] = dict(
                slope=float(slope),
                rSquared=float(1 - np.var(residual) / np.var(np.log(stress))),
                firstMPa=stress[0],
                lastMPa=stress[-1],
                firstDistanceMm=distance[0],
                lastDistanceMm=distance[-1],
                growing=bool(np.all(np.diff(stress) > 0)),
            )
            if layers:
                item[metric]["exponents"] = (
                    np.diff(np.log(stress[-5:])) / np.diff(np.log(h[-5:]))
                ).tolist()
        series.append(item)
    if len(anchors) != 1 or len(starts) != len(paths) or len(starts) < 2:
        raise ValueError("need distinct meshes and the same vertex")
    diagnosis = {}
    if layers:
        powers = [
            v for s in series for k in ("vm", "principal") for v in s[k]["exponents"]
        ]
        singular = (
            len(series) >= 3
            and max(powers) < -0.05
            and max(powers) - min(powers) < 0.05
            and all(s[k]["growing"] for s in series for k in ("vm", "principal"))
        )
        diagnosis["diagnosis"] = "numerical singularity" if singular else "unresolved"
    return dict(
        **diagnosis,
        anchor=next(iter(anchors)),
        series=series,
        peakSafety=None,
        reason="A log-log fit over finite meshes cannot certify a bounded maximum or prove divergence.",
    )


if __name__ == "__main__":
    print(
        json.dumps(
            (
                summarize(sys.argv[2:], True)
                if sys.argv[1] == "--layers"
                else summarize(sys.argv[1:])
            ),
            allow_nan=False,
            indent=2,
        )
    )
