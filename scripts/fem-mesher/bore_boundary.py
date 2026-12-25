"""Reproduce and assess the fixed 100 N, sinusoidal support benchmark only."""

import sys, json, math, hashlib
from importlib import import_module
from pathlib import Path
import numpy as np


def compare(ref, changed, source, target):
    def values(rows, path):
        sha = "sha256:" + hashlib.sha256(Path(path).read_bytes()).hexdigest()
        if [r["size"] for r in rows] != [1, 0.8, 0.73]:
            raise ValueError("three prescribed sizes required")
        for r in rows:
            q = r["quality"]
            if (
                r["hash"] != sha
                or r["collar"] != 50000
                or r["limit"] != 0
                or q["bad"]
                or q["jac"] < 0.1
                or q["radius"] < 0.05
                or q["angle"] < 2
                or abs(r["baseVolume"] / r["cadVolume"] - 1) > 0.001
                or r["residual"] > 1e-8
                or math.dist(r["applied"], [0, 0, -100]) > 1e-5
                or math.dist(r["reaction"], [0, 0, 100]) > 1e-5
                or math.dist(r["reactionMoment"], [-x for x in r["appliedMoment"]])
                > 1e-5
                or any(
                    abs(x["area"] / a - 1) > 0.001
                    for x, a in zip(r["mapping"], [36 * math.pi, 120], strict=True)
                )
            ):
                raise ValueError("fixture or equilibrium")
        if any(
            x["quality"]["elements"] >= y["quality"]["elements"]
            for x, y in zip(rows, rows[1:])
        ):
            raise ValueError("no refinement")
        v = np.asarray([[r["vm"], r["trace"][4], r["disp"]] for r in rows])
        if not (np.isfinite(v).all() and (v > 0).all()):
            raise ValueError("invalid demand")
        return v

    a = values(ref, source)
    b = values(changed, target)
    if any(
        abs(r["cadVolume"] - t["cadVolume"] - 12) > 1e-6 or r["mesh"] == t["mesh"]
        for r, t in zip(ref, changed)
    ):
        raise ValueError("requires independently remeshed 0.1 mm setback")
    changes = [abs(v[1:] / v[:-1] - 1) for v in [a, b]]
    errors = abs(b / a - 1)
    ok = all(np.max(v) <= 0.02 for v in [*changes, errors[-1]])
    return dict(
        scope="synthetic 250/400 MPa, 50000 N/mm³ sin², separate free-face setback",
        metrics=["vm", "principal", "displacement"],
        relativeChanges=[x.tolist() for x in changes],
        relativeErrors=errors.tolist(),
        setbackFactors=[250 / b[-1, 0], 400 / b[-1, 1]] if ok else None,
        rigidClampFactors=None,
    )


if __name__ == "__main__":
    source, target, folder = sys.argv[1:]
    out = Path(folder)

    def series(path, name):
        rows = []
        with (out / name).open("w") as stream:
            for h in [1, 0.8, 0.73]:
                row = import_module("bore-study").study(
                    Path(path), h * 0.65, False, 50000, h, False, True
                )
                rows.append(dict(row, size=h))
                print(json.dumps(rows[-1]), file=stream, flush=True)
        return rows

    print(
        json.dumps(
            compare(
                series(source, "reference.jsonl"),
                series(target, "changed.jsonl"),
                source,
                target,
            )
        )
    )
