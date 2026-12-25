"""Torsion of coated spheres. Compare axial force with a surface integral."""

import gmsh
import numpy as np
import json
from scipy.integrate import quad
from contact_search import scan


def run(
    h,
    E=210000,
    steps=100,
    fit=False,
    consistent=False,
    finite=False,
    layer=0.16,
    angle=5,
    step_paths=None,
    nu=0.3,
    ellipsoids=False,
    adaptive=False,
    band=0,
    full_report=False,
    search_limit=0.19,
):
    gmsh.clear()
    m = gmsh.model
    if step_paths is None:
        solids = [(3, m.occ.addSphere(x, 0, 0, 2)) for x in (0, 4.2)]
    else:
        solids = [s for path in step_paths for s in m.occ.importShapes(str(path))]
        assert len(solids) == 2 and all(dim == 3 for dim, _ in solids)
        # Same 0.2 mm assembly offset as the editor torsion fixture.
        m.occ.translate([solids[1]], 0.2, 0, 0)
    if ellipsoids:
        m.occ.dilate([solids[0]], 0, 0, 0, 1, 1.2, 0.8)
        m.occ.dilate([solids[1]], 4.2, 0, 0, 1, 0.9, 1.1)
    m.occ.synchronize()
    poses = [[0, 0, 0, a] for a in [0, 0.01, *range(angle, 181, angle)]] + [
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
    cfg["surfaceLayer"]["elasticCores"] = dict(
        fitGrips=fit,
        release=dict(
            consistentMass=consistent,
            dtSeconds=2e-6 / steps,
            steps=steps,
            massTPerMm2=1e-9,
            dampingRatio=0.15,
        ),
        sizeMm=h,
        maxElasticMm=0.02,
        gripsMm=[[[-3, -3, -3], [-1, 3, 3]], [[5.2, -3, -3], [7, 3, 3]]],
    )
    cfg["surfaceLayer"]["sizeMm"] = layer
    if finite:
        c = cfg["surfaceLayer"]["elasticCores"]
        c.pop("release")
        c.update(
            reportGap=True,
            finiteStrain=True,
            maxElasticMm=search_limit if adaptive else 0.075,
            adaptiveCoupling=adaptive,
            projectionBandMm=band,
        )
    result = scan(
        m,
        solids,
        np.eye(3),
        np.zeros(3),
        dict(
            material=dict(density=7.85e-9, youngsModulus=E, poissonsRatio=nu),
            hash="a",
            joint=dict(hash="b"),
            assembly=cfg,
        ),
    )
    rows = [s["pairs"][0]["surfaceLayer"] for s in result["history"]]

    for row in rows:
        for reaction in row.get("reactionsN", []):
            assert abs(np.linalg.norm(reaction) - np.linalg.norm(row["forceN"])) < 1e-6
    if finite:
        assert any(r.get("facetSwitches") for r in rows)
        if full_report:
            return result
        print(
            json.dumps(
                [
                    dict(
                        **{k: v for k, v in r.items() if k != "sites"},
                        contacts=len(r["sites"]),
                        area=sum(s["areaMm2"] for s in r["sites"]),
                        pressureL2=sum(
                            s["areaMm2"] * s["pressureMPa"] ** 2 for s in r["sites"]
                        )
                        ** 0.5,
                        peak=max((s["pressureMPa"] for s in r["sites"]), default=0)
                    )
                    for r in rows
                ]
            ),
            flush=True,
        )
        return rows
    motion = rows[-2]["releaseMotion"]
    assert (
        abs(motion["initialNmm"] - rows[-3]["storedNmm"] - rows[-3]["bulkNmm"]) < 1e-8
    )
    assert motion["history"][-1]["dissipatedNmm"] > 0
    assert rows[-2]["bulkNmm"] == 0 and rows[-3]["bulkNmm"] > 0
    assert all(p["shearMPa"] == 0 for p in rows[-1]["sites"])
    assert any(p["slip"] for p in rows[-3]["sites"])
    print(
        json.dumps(
            dict(
                fit=fit,
                consistent=consistent,
                h=h,
                E=E,
                motion=motion,
                **{k: v for k, v in rows[-3].items() if k != "sites"}
            )
        ),
        flush=True,
    )
    return dict(rows[-3], releaseMotion=motion)


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        for h in [0.6, 0.5, 0.4]:
            run(h)
        soft = run(0.5, 70000)
        stiff = run(0.5, 420000)
        assert (
            soft["forceN"][0] < stiff["forceN"][0]
            and soft["bulkNmm"] > stiff["bulkNmm"]
        )
    finally:
        gmsh.finalize()
