"""Soft synthetic interface between much stiffer elastic arms.
Compare full 3D solution with the rigid-arm proportional BK limit.
"""

import json
import numpy as np
from test_assembly import run
from load_limit import assess


def check(h, n, direction, seeded=False):
    x, y = direction
    # Traction onset ellipse with proportional separation (s*x,s*y).
    law = dict(
        law="cohesive",
        kn=1,
        kt=0.5,
        normal=0.001,
        shear=0.0008,
        GIc=5e-6,
        GIIc=1e-5,
        eta=1.5,
        mu=0,
        gap=0,
        source="synthetic",
    )
    k = x * x + 0.5 * y * y
    s0 = 1 / np.hypot(x / 0.001, 0.5 * y / 0.0008)
    gc = 5e-6 * (1 + (0.5 * y * y / k) ** 1.5)
    sf = 2 * gc / (k * s0)
    path = np.r_[np.linspace(0, s0, 6), np.linspace(s0, sf, n + 1)[1:], sf * 1.02]
    area = 16
    if seeded:
        # Uniform separation limit of a bar with a circular starter crack.
        # Virtual extension at fixed pre-damage displacement gives
        # G = -dU/dA = k*s^2/2. Compare two radii on the same mesh.
        area -= np.pi
        law["crack"] = dict(center=[8, 2, 2], radius=1)
    r = run(
        h,
        law,
        [[v * x, v * y, 0] for v in path],
        machineNPerMm=0,
        refinements=3 if seeded else 0,
    )
    curve = np.array(
        [x * row["force"][0] + y * row["force"][1] for row in r["history"]]
    )
    peak = area * k * s0
    exact = np.maximum(0, np.minimum(path / s0, (sf - path) / (sf - s0))) * peak
    work = r["history"][-1]["externalWork"]
    critical = float(peak / (sf - s0))
    force = r["forceControl"]["machine"]
    soft = assess(r["history"], 0.5 * critical)["machine"]
    stiff = assess(r["history"], 2 * critical)["machine"]
    assert stiff["negativeInterval"] is None
    for case in [force, soft]:
        assert abs(case["sampledLimitN"] / peak - 1) < 0.01
    report = dict(
        criticalMachineNPerMm=critical,
        force=force,
        soft=soft,
        stiff=stiff,
        h=h,
        n=n,
        direction=direction,
        onsetMm=s0,
        criticalEnergyNPerMm=gc,
        workNmm=work,
        referencePeakN=peak,
        peakN=max(curve),
        maxRelativeError=max(abs(curve - exact)) / peak,
        relativeWorkError=abs(work / (area * gc) - 1),
        fullySeparated=min(r["history"][-1]["damage"]) == 1,
        safety=None,
    )
    if seeded:
        level = 4
        d = path[level]
        extended = dict(law, crack=dict(center=[8, 2, 2], radius=1.25))
        other = run(h, extended, [[d * x, d * y, 0]], refinements=3)["history"][0]
        base = r["history"][level]
        da = other["crackArea"] - base["crackArea"]

        def energy(row):
            return row["interfaceEnergy"] + row["bulkEnergy"]

        release = (energy(base) - energy(other)) / da
        # For rigid arms and uniform separation the remaining ligament
        # breaks simultaneously. Bracket the jump instead of interpolating.
        growth = np.array([row["growthArea"] for row in r["history"]])
        report.update(
            initialArea=base["crackArea"],
            growthArea=growth[-1],
            growthError=abs(growth[-1] / area - 1),
            referenceG=k * d * d / 2,
            measuredG=release,
            releaseError=abs(release / (k * d * d / 2) - 1),
            separationBracket=[path[-3], path[-1]],
            forceCurve=curve.tolist(),
            travel=path.tolist(),
            referenceCurve=exact.tolist(),
            growthHistory=growth.tolist(),
        )
        assert max(growth[:-2]) == 0 and min(np.diff(growth)) >= 0
        assert path[-3] < sf < path[-1]
        assert max(report["growthError"], report["releaseError"]) < 0.01
    print(json.dumps(report), flush=True)
    assert (
        report["fullySeparated"]
        and max(report["maxRelativeError"], report["relativeWorkError"]) < 0.01
    )


if __name__ == "__main__":
    for direction in [(0, 1), (0.6, 0.8), (1, 0)]:
        for h in [2, 1.5, 1]:
            for n in [10, 20]:
                check(h, n, direction)
                check(h, n, direction, seeded=True)
