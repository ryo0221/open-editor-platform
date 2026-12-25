"""Sliding across flat, cylindrical and flat faces with a fitted grip on each core."""

import gmsh, json, sys, math
import numpy as np
from pathlib import Path
from contact_search import scan
from check_surface_series import assess


def motion(h, s, young=2000):
    gmsh.clear()
    m = gmsh.model
    occ = m.occ
    block = occ.addBox(-1.2, -1.2, -1.2, 2.4, 2.4, 2.4)
    occ.synchronize()
    edge = [
        tag
        for _, tag in m.getEntities(1)
        if min(occ.getCenterOfMass(1, tag)[:2]) > 1.19
    ]
    assert len(edge) == 1
    (wall,) = occ.fillet([block], edge, [0.7])
    ball = (3, occ.addSphere(2.4, 0.5, 0, 1))
    occ.synchronize()
    poses = (
        [[0, -0.3, 0, 0], [0, -0.15, 0, 0]]
        + [[0, 0, 0, t] for t in range(0, 91, 15)]
        + [[-0.15, 0, 0, 90], [-0.3, 0, 0, 90], [-0.3, 0.4, 0, 90], [-0.3, 0, 0, 90]]
    )
    cfg = dict(
        movingBody=1,
        axis=[0, 0, 1],
        pivot=[0.5, 0.5, 0],
        poses=poses,
        surfaceLayer=dict(
            layerMm=0.35,
            kn=100,
            kt=50,
            mu=0.3,
            sizeMm=s,
            elasticCores=dict(
                fitGrips=True,
                sizeMm=h,
                maxElasticMm=0.055,
                finiteStrain=True,
                adaptiveCoupling=True,
                reportGap=True,
                projectionBandMm=0.001,
                gripsMm=[[[-2, -2, -2], [-0.6, 2, 2]], [[3, -1, -2], [4, 2, 2]]],
            ),
        ),
    )
    result = scan(
        m,
        [wall, ball],
        np.eye(3),
        np.zeros(3),
        dict(
            material=dict(density=7.85e-9, youngsModulus=young, poissonsRatio=0.3),
            hash="filleted-block-r0.7",
            joint=dict(hash="sphere-r1"),
            assembly=cfg,
        ),
    )
    rows = [x["pairs"][0] for x in result["history"]]
    assert (
        len(
            {
                tuple(x["nearestSourcePairs"][0])
                for x in rows
                if len(x["nearestSourcePairs"]) == 1
            }
        )
        >= 3
    )
    assert not rows[-2]["surfaceLayer"]["sites"] and rows[-1]["surfaceLayer"]["sites"]
    return result


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        dest = Path(sys.argv[1])
        dest.mkdir(exist_ok=True)
        results = []
        for h, s in [(0.25, 0.1), (0.21, 0.084), (0.18, 0.072), (0.15, 0.06)]:
            r = motion(h, s)
            results.append(r)
            (dest / f"core-{h}.json").write_text(json.dumps(r, allow_nan=False))
            print(h, flush=True)
        a = assess(results, 0.025)
        (dest / "changes.json").write_text(json.dumps(a, allow_nan=False))
        print(a["lastTwoWithinTwoPercent"])
    finally:
        gmsh.finalize()
