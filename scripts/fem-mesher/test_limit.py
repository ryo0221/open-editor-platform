"""Resolve the first force maximum independently of the unloading endpoint."""

from test_assembly import run
import numpy as np
import json


def limit(h, tilt, n, local=False, focused=False):
    law = dict(
        law="cohesive",
        kn=10000,
        kt=5000,
        mu=0.2,
        gap=0,
        normal=10,
        shear=8,
        GIc=0.05,
        GIIc=0.1,
        eta=1.5,
        source="synthetic",
    )
    if tilt:
        law.update(crack=dict(center=[8, 2, 2], radius=1.5))
    d = np.linspace(0, 0.0036, n + 1)
    if local:
        d = np.r_[np.arange(0, 0.00159, 0.0001), np.linspace(0.0016, 0.002, n + 1)]
    if focused:
        d = np.r_[
            np.arange(0, 0.00179, 0.0001),
            np.linspace(0.0018, 0.00185, n + 1),
            0.0019,
            0.002,
        ]
    data = run(
        h,
        law,
        [[x, 0, 0] for x in d],
        3 if tilt else 0,
        stabilityModes=True,
        pivot=[16, 2, 2],
        rotations=[[0, 0, -0.125 * x if tilt else 0] for x in d],
    )
    r = data["forceControl"]
    assert r["unstableFractureN"] is None and r["firstTurningPointN"] > 0
    if focused:
        mode = r["firstNegativeMode"]
        assert mode["previousPositiveTravelMm"] is not None
        assert 0 < mode["travelMm"] - mode["previousPositiveTravelMm"] <= 0.0000021
    work = [row["directionalWork"] for row in data["history"]]
    r.update(directionalWork=work)
    if not tilt:
        assert any(value and value["negative"] for value in work)
        assert abs(r["firstTurningPointN"] - 160) < 1e-4
    print(json.dumps(dict(h=h, tilt=tilt, n=n, local=local, **r)), flush=True)


if __name__ == "__main__":
    limit(1.5, False, 24)
    for h in [1, 0.75, 0.6]:
        for n in [18, 36]:
            limit(h, True, n)
