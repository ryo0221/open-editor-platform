"""Check a stationary circular seed and its transition to full separation."""

import json, sys
import numpy as np
from test_assembly import run


def track(h, increments, refinements=0, tilt=False):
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
        crack=dict(center=[8, 2, 2], radius=1.5),
    )
    opening = np.linspace(0, 0.022 if tilt else 0.011, increments + 1)
    opts = (
        dict(pivot=[16, 2, 2], rotations=[[0, 0, -0.125 * d] for d in opening])
        if tilt
        else {}
    )
    result = run(h, law, [[d, 0, 0] for d in opening], refinements, **opts)
    rows = result["history"]
    assert rows[0]["crackFront"] and not rows[-1]["crackFront"]
    assert abs(rows[-1]["crackArea"] - 16) < 1e-6
    assert all(a["crackArea"] <= b["crackArea"] for a, b in zip(rows, rows[1:]))
    peak = max(row["force"][0] for row in rows)
    error = max(
        abs(np.linalg.norm(np.array(p) - [8, 2, 2]) - 1.5)
        for segment in rows[0]["crackFront"]
        for p in segment
    )
    print(
        json.dumps(
            dict(
                h=h,
                refinements=refinements,
                tilt=tilt,
                increments=increments,
                peak=peak,
                seedError=error,
                work=rows[-1]["externalWork"],
                history=[
                    {
                        k: r[k]
                        for k in [
                            "displacement",
                            "rotation",
                            "moment",
                            "force",
                            "crackFront",
                            "crackArea",
                        ]
                    }
                    for r in rows
                ],
            )
        ),
        flush=True,
    )


if __name__ == "__main__":
    if "--tilt" in sys.argv:
        for h in [1, 0.75, 0.6, 0.5]:
            track(h, 44, 3, True)
    elif "--refined" in sys.argv:
        for h in [1.5, 1, 0.75, 0.6]:
            for n in [22, 44]:
                track(h, n, 3)
    else:
        for h in [2, 1.5, 1, 0.75]:
            for n in [11, 22]:
                track(h, n)
