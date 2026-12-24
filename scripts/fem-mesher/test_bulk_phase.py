from test_assembly import run
import json, numpy as np


def trial(
    h, steps=12, order=4, refine=False, focus=False, aligned=False, minimum_ratio=0.6
):
    opts = dict(
        bonded=True,
        source="synthetic",
        seedQuadrature=order,
        refineSeed=refine,
        GcNPerMm=[0.02, 0.03],
        lengthMm=1.5,
        seeds=[
            dict(centerMm=[6, 2, 2], normal=[1, 0, 0], radiusMm=1.9, halfWidthMm=0.7)
        ],
    )
    if aligned:
        opts["alignedBoxes"] = True
        opts["fitCaps"] = True
    result = run(
        h,
        {},
        [
            [x, 0, 0]
            for x in (
                (np.linspace(0, 0.003, steps + 1).tolist() + [0.006, 0.009, 0.012])
                if focus
                else np.linspace(0, 0.012, steps + 1)
            )
        ],
        minimum_ratio=minimum_ratio,
        bulkPhase=opts,
        interfaces=[],
    )
    print(json.dumps(result), flush=True)
    d = np.array([r["damage"] for r in result["history"]])
    assert (
        (np.diff(d, axis=0) >= -1e-10).all()
        and d[-1].sum() > d[0].sum()
        and result["safety"] is None
    )


def uniform(order=0):
    # Homogeneous tension, nu=0. d = E*strain^2/(Gc/ell+E*strain^2).
    E = 200000
    G = 0.02
    length = 1.5
    strain = np.linspace(0, 1.25 * np.sqrt(G / (3 * length * E)), 21)
    opts = dict(
        bonded=True,
        source="analytical control",
        forceSpectrum=True,
        seedQuadrature=order,
        GcNPerMm=[G, G],
        lengthMm=length,
        seeds=[],
    )
    res = run(1.5, {}, [[16 * s, 0, 0] for s in strain], bulkPhase=opts, interfaces=[])
    for row, s in zip(res["history"], strain):
        k = 1e-7
        d = (1 - k) * E * s * s / (G / length + (1 - k) * E * s * s)
        assert np.max(np.abs(np.array(row["damage"]) - d)) < 1.1e-6
        assert abs(row["reactionN"] - 16 * E * s * (k + (1 - k) * (1 - d) ** 2)) < 0.001
    assert np.argmax([r["reactionN"] for r in res["history"]]) == 16
    assert res["history"][15]["trialWork"]["spectrum"]["positiveCurvature"]
    assert res["history"][17]["trialWork"]["spectrum"]["negativeAdmissible"]
    assert not res["history"][15]["trialWork"]["negativeTrial"]
    assert res["history"][17]["trialWork"]["negativeTrial"]
    print(json.dumps(res), flush=True)


if __name__ == "__main__":
    uniform()
    uniform(4)
    for h in (1, 0.8):
        trial(h, 24)


def focused_series(sizes=(1, 0.9, 0.8, 0.7), minimum_ratio=0.6):
    """Reuse identical STEP bytes including export timestamps for every level."""
    from functools import lru_cache
    from unittest.mock import patch
    import test_assembly

    with patch.object(test_assembly, "block", lru_cache(None)(test_assembly.block)):
        for h in sizes:
            trial(h, 16, 4, True, True, minimum_ratio=minimum_ratio)
