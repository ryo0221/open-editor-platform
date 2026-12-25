"""Uniform opening of a 16 mm² cohesive interface, exact input work 16*GIc."""

from test_assembly import run
from load_limit import uniform_mode_i
import json, numpy as np


def check(h, n):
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
    loads = np.linspace(0, 0.011, n + 1)
    r = run(h, law, [[float(d), 0, 0] for d in loads])
    reference = uniform_mode_i(16, 16 / 200000, law["kn"], law["normal"], law["GIc"])
    soft = uniform_mode_i(16, 16 / 200000, law["kn"], law["normal"], law["GIc"], 10000)
    assert reference["stableAtImposedTravel"] and not soft["stableAtImposedTravel"]
    if n == 55:
        peak = r["forceControl"]
        assert (
            abs(peak["firstTurningPointN"] - reference["forceControlledLimitN"]) < 0.001
        )
        assert (
            abs(peak["travelMm"][peak["index"]] - reference["peakGripTravelMm"]) < 1e-10
        )
    curve = [s["force"][0] for s in r["history"]]
    # Bulk compliance per unit area 16/E. Onset at 10*(.0001+.00008).
    exact = [
        16 * max(0, min(d / 0.00018, 10 * (0.01 - d) / (0.01 - 0.0018))) for d in loads
    ]
    error = max(abs(a - b) for a, b in zip(curve, exact)) / 160
    work = r["history"][-1]["externalWork"]
    assert (
        error < 1e-5
        and abs(work / 0.8 - 1) < 0.02
        and abs(max(curve) / 160 - 1) < (0.001 if n == 55 else 0.04)
    )
    print(
        json.dumps(
            dict(
                reference=reference,
                softMachine=soft,
                size=h,
                steps=n,
                maxRelativeToPeak=error,
                work=work,
                peak=max(curve),
                exactPeak=160,
                referenceWork=0.8,
            )
        ),
        flush=True,
    )


if __name__ == "__main__":
    for h in (2, 1.5):
        for n in (11, 22, 55):
            check(h, n)
