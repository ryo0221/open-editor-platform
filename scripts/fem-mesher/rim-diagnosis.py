"""Mixed clamped/free right angle, local plane strain leading eigenmode.
Tests consistency with, but cannot prove, a nonzero singular coefficient.
"""

import json, sys, math
from pathlib import Path
from importlib import import_module
import numpy as np
from scipy.optimize import brentq


def diagnose(rows):
    audit = import_module("bore-study").verify(rows)
    samples = audit[::2]
    kappa = 3 - 4 * 0.3
    exponent = (
        brentq(
            lambda s: 4 * s * s - 1 - kappa**2 - 2 * kappa * math.cos(math.pi * s), 0, 1
        )
        - 1
    )
    assert all(row.get("collar") is None for row in samples)
    assert all(x["h"] > y["h"] for x, y in zip(samples, samples[1:]))
    result = {}
    for key in ["vm", "principal", "disp"]:
        h = np.log([v["h"] for v in samples])
        y = np.log([v["trace"][4] if key == "principal" else v[key] for v in samples])
        beta, intercept = np.polyfit(h, y, 1)
        residual = y - beta * h - intercept
        fit = 1 - np.sum(residual**2) / np.sum((y - y.mean()) ** 2)
        record = dict(
            slope=beta,
            tailSlope=np.polyfit(h[-5:], y[-5:], 1)[0],
            rSquared=fit,
            lastChange=abs(math.exp(y[-1] - y[-2]) - 1),
        )
        if key != "disp":
            loc = []
            for v in samples:
                x, b, z = v["trace"][:3] if key == "vm" else v["principalPoint"]
                loc.append(
                    math.hypot(math.hypot(x - 6, b - 7) - 3, min(abs(z), abs(6 - z)))
                )
            record.update(
                rimDistance=loc,
                compatible=bool(
                    max(loc) < 1e-5
                    and abs(beta - exponent) < 0.05
                    and abs(record["tailSlope"] - exponent) < 0.05
                    and fit > 0.95
                ),
            )
        result[key] = record
    return dict(
        planeStrainSlope=exponent,
        series=result,
        yieldFactor=None,
        fractureFactor=None,
        kind="ideal fixed bore",
        levels=audit,
    )


if __name__ == "__main__":
    print(
        json.dumps(
            diagnose(
                [
                    json.loads(line)
                    for file in sys.argv[1:]
                    for line in Path(file).read_text().splitlines()
                ]
            ),
            allow_nan=False,
        )
    )
