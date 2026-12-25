import json
from test_assembly import run

if __name__ == "__main__":
    for h in [2, 1.5, 1]:
        law = dict(law="friction", kn=10000, kt=5000, mu=0, gap=0, largeSliding=True)
        result = run(
            h, law, [[-0.001, 0, 0], [-0.001, 2.1, 0], [-0.001, 4.2, 0], [-0.001, 0, 0]]
        )
        p, q, r, s = result["history"]
        assert abs(p["force"][0] + 16 * 0.001 / 0.00018) < 1e-5
        assert p["force"][0] < q["force"][0] < 0
        assert max(map(abs, r["force"])) < 1e-5 and max(r["masterTriangles"]) == -1
        assert abs(s["force"][0] - p["force"][0]) < 1e-5
        assert abs(p["energyGapNmm"]) < 1e-7 and abs(s["energyGapNmm"]) < 1e-7
        assert abs(r["energyGapNmm"]) > 0.04 and result["safety"] is None
        print(json.dumps(result), flush=True)
