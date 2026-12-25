"""Right-angle clamped/free rim, local isotropic plane strain asymptote.
Only for the fixed 100 N benchmark in bore-study.py, not compliant supports.
"""

from importlib import import_module
import numpy as np
from scipy.optimize import brentq
import json, sys


def rim(rows):
    import_module("bore-study").verify(rows)
    if (
        len(rows) < 12
        or len({r["hash"] for r in rows}) != 1
        or any(r["limit"] != 0 for r in rows)
    ):
        raise ValueError("fixed bore series")
    for a, b in zip(rows[::2], rows[1::2]):
        if (
            a["rotated"]
            or not b["rotated"]
            or a["h"] != b["h"]
            or not np.allclose(a["applied"], [0, 0, -100])
        ):
            raise ValueError("placement or load")
        for x, y, z in (a["trace"][:3], a["principalPoint"]):
            if abs(np.hypot(x - 6, y - 7) - 3) > 1e-5 or min(abs(z), abs(z - 6)) > 1e-5:
                raise ValueError("peak off the clamped edge")
    # Airy wedge solution r^(lambda+1) f(theta), zero tractions at pi/2
    # and zero in-plane displacements at zero. Stress scales as r^(lambda-1).
    k = 3 - 4 * 0.3
    exponent = (
        brentq(lambda l: 4 * l * l - 1 - k * k - 2 * k * np.cos(np.pi * l), 0, 1) - 1
    )
    h = np.array([r["h"] for r in rows[::2]])
    if not np.all(np.diff(h) < 0):
        raise ValueError("refinement order")
    fits = []
    for y in ([r["vm"] for r in rows[::2]], [r["trace"][4] for r in rows[::2]]):
        for start in (0, len(h) // 3):
            x, z = np.log(h[start:]), np.log(y[start:])
            m, c = np.polyfit(x, z, 1)
            fits.append(
                dict(
                    levels=len(z),
                    slope=m,
                    r2=1 - sum((m * x + c - z) ** 2) / sum((z - z.mean()) ** 2),
                    difference=abs(m - exponent),
                )
            )
    return dict(
        scope="ideal fixed bore benchmark only", theory=exponent, fits=fits, safety=None
    )


if __name__ == "__main__":
    rows = [json.loads(s) for f in sys.argv[1:] for s in open(f)]
    print(json.dumps(rim(rows)))
