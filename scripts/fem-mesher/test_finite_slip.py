"""Coulomb sliding, opening by loss of overlap, return with no preload."""

from test_assembly import run
import json

if __name__ == "__main__":
    for h in [2, 1.5, 1]:
        for count in [10, 20, 40]:
            law = dict(
                law="friction", kn=10000, kt=5000, mu=0.2, gap=0, largeSliding=True
            )
            path = (
                [[-0.001, 0, 0], [-0.001, 0.002, 0]]
                + [[-0.001, 4.2 * i / count, 0] for i in range(1, count + 1)]
                + [[0, 4.2, 0], [0, 0, 0], [-0.001, 0, 0]]
            )
            result = run(h, law, path)
            rows = result["history"]
            a, b, c = rows[0], rows[-4], rows[-1]
            assert max(b["masterTriangles"]) == -1 and max(map(abs, b["force"])) < 1e-5
            assert abs(c["force"][0] - a["force"][0]) < 1e-5
            assert abs(b["balanceResidualNmm"]) < 1e-6 and b["frictionWork"] > 0
            assert abs(a["force"][0] + 16 * 0.001 / 0.00018) < 1e-5
            for r in rows:
                assert all(
                    0 <= t <= 0.2 * abs(p) + 1e-8
                    for t, p in zip(r["shearMPa"], r["normalMPa"])
                )
            print(
                json.dumps(
                    dict(
                        h=h,
                        steps=count,
                        work=b["frictionWork"],
                        backward=b["backwardFrictionWork"],
                        transport=b["normalTransportNmm"],
                        balance=b["balanceResidualNmm"],
                        peak=max(r["force"][1] for r in rows),
                    )
                ),
                flush=True,
            )
