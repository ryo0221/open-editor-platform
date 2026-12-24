"""Reproduce the 100 N bore study with graded circular rims."""

import base64, hashlib, sys, json, subprocess, math
from pathlib import Path


def study(path, h, rotation, collar=None, size=2, compare=False, sweepZ=False):
    data = path.read_bytes()
    req = dict(
        bytes=base64.b64encode(data).decode(),
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        size=size,
        compare=compare,
        sweepZ=sweepZ,
        minSize=h,
        refineFixedRim=True,
        material=dict(youngsModulus=196000, poissonsRatio=0.3, density=7.85e-9),
        iterations=10000,
        tolerance=1e-9,
        actions=[
            dict(
                id="hole",
                kind="fixed",
                faces=[
                    [13, 16, 8, 36 * math.pi] if rotation else [6, 7, 3, 36 * math.pi]
                ],
            ),
            dict(
                id="load",
                kind="force",
                value=[0, 0, -100],
                faces=[[6, 20, 8, 120] if rotation else [10, 14, 3, 120]],
            ),
        ],
    )
    if collar is not None:
        req["collar"] = collar
    if rotation:
        req["placement"] = dict(
            rotation=[0, 0, 2**-0.5, 2**-0.5], translation=[20, 10, 5]
        )
    r = json.loads(
        subprocess.check_output(
            [sys.executable, str(Path(__file__).with_name("study-step.py"))],
            input=json.dumps(req),
            text=True,
        )
    )
    if abs(r["reaction"][2] - 100) > 1e-5:
        raise ValueError("reaction")
    return r


def verify(rows):
    from math import dist

    previous = None
    for a, b in zip(rows[::2], rows[1::2], strict=True):
        for r in (a, b):
            if (
                r["quality"]["bad"]
                or r["residual"] > 1e-8
                or any(
                    dist(r[k], [-v for v in r["applied" + k[8:]]]) > 1e-5
                    for k in ("reaction", "reactionMoment")
                )
            ):
                raise ValueError("equilibrium or mesh")
        for p, q in [
            (a["trace"][:3], b["trace"][:3]),
            (a["principalPoint"], b["principalPoint"]),
        ]:
            x, y, z = p
            if dist([20 - y, 10 + x, 5 + z], q) > 1e-5:
                raise ValueError("placement")

        def metrics(r):
            return [r["vm"], r["trace"][4], r["disp"]]

        if dist(metrics(a), metrics(b)) > 1e-6:
            raise ValueError("rigid transform")
        if previous:
            changes = [abs(v / u - 1) for u, v in zip(previous, metrics(a))]
            for r in (a, b):
                r["relativeChanges"] = changes
        previous = metrics(a)
    for r in rows:
        r["classification"] = (
            "unresolved"
            if any(x > 0.02 for x in changes)
            else "requires additional level"
        )
        r["safety"] = None
    return rows


if __name__ == "__main__":
    rows = [
        study(Path(sys.argv[1]), h, rotate) | dict(h=h, rotated=rotate)
        for h in [0.95, 0.68, 0.48, 0.34, 0.24, 0.17, 0.12, 0.085, 0.06]
        for rotate in [False, True]
    ]
    for r in verify(rows):
        print(json.dumps(r, allow_nan=False), flush=True)
