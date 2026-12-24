"""Torsion of coated spheres. Compare axial force with a surface integral."""

import gmsh
import numpy as np
import json
from scipy.integrate import quad
from contact_search import scan


def run(h):
    gmsh.clear()
    m = gmsh.model
    solids = [(3, m.occ.addSphere(x, 0, 0, 2)) for x in (0, 4.2)]
    m.occ.synchronize()
    poses = [[0, 0, 0, a] for a in [0, 0.01, *range(5, 181, 5)]] + [
        [1, 0, 0, 180],
        [0, 0, 0, 180],
    ]
    cfg = dict(
        movingBody=1,
        axis=[1, 0, 0],
        pivot=[4.2, 0, 0],
        poses=poses,
        surfaceLayer=dict(layerMm=0.5, kn=100, kt=50, mu=0.3, sizeMm=h),
    )
    result = scan(
        m,
        solids,
        np.eye(3),
        np.zeros(3),
        dict(hash="a", joint=dict(hash="b"), assembly=cfg),
    )
    rows = [s["pairs"][0]["surfaceLayer"] for s in result["history"]]

    def integrand(t):
        d = np.sqrt(4.2**2 + 4 - 16.8 * t)
        return 8 * np.pi * 100 * max(0, 2.5 - d) * (4.2 - 2 * t) / d

    exact = quad(integrand, (4.2**2 + 4 - 2.5**2) / 16.8, 1)[0]
    sliding = rows[-3]
    error = abs(rows[0]["forceN"][0] / exact - 1)
    print(
        json.dumps(
            dict(
                h=h,
                reference=exact,
                error=error,
                sites=len(sliding["sites"]),
                torque=sliding["momentNmm"][0],
                work=sliding["frictionNmm"],
            )
        ),
        flush=True,
    )
    assert len(rows[1]["sites"]) > 2 and any(not p["slip"] for p in rows[1]["sites"])
    assert any(p["slip"] for p in sliding["sites"]) and sliding["momentNmm"][0] < 0
    assert not rows[-2]["sites"] and rows[-2]["storedNmm"] == 0
    assert all(p["shearMPa"] == 0 for p in rows[-1]["sites"])
    return error


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        errors = [run(h) for h in (0.4, 0.25, 0.16)]
        assert errors[-1] < 0.02
    finally:
        gmsh.finalize()
