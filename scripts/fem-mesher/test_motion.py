"""1D axial wave in initially compressed bars, sudden traction removal."""

import json
import numpy as np
from test_assembly import run

if __name__ == "__main__":
    for h in [2, 1, 0.65, 0.5]:
        for n in (80, 160):
            law = dict(
                law="friction", kn=10000, kt=5000, mu=0, gap=0, largeSliding=True
            )
            transit = 8 * np.sqrt(7.85e-9 / 200000)
            r = run(
                h,
                law,
                [[-0.001, 0, 0]],
                release=dict(
                    index=0,
                    dtSeconds=transit / n,
                    steps=2 * n,
                    coatingMode=dict(frequencyHz=1 / transit, dampingRatio=0.15),
                ),
            )
            motion = r["releaseMotion"]
            rows = motion["history"]
            from scipy.integrate import solve_ivp

            # Integrate velocity, displacement and viscous power independently.
            reference = solve_ivp(
                lambda t, y: [y[1], -y[0] - 0.3 * y[1], 0.6 * y[1] ** 2],
                (0, 4 * np.pi),
                [1, 0, 0],
                rtol=1e-10,
                atol=1e-12,
            ).y[:, -1]
            expected = [reference[0] ** 2, reference[1] ** 2, reference[2]]
            np.testing.assert_allclose(
                list(rows[-1]["coating"].values()),
                np.array(expected) * motion["removedInterfaceNmm"],
                atol=1e-10,
            )
            initial = rows[0]["strainNmm"]
            assert abs(initial - 16 * 0.00008 * (0.001 / 0.00018) ** 2 / 2) < 1e-8
            assert (
                abs(
                    initial
                    + motion["removedInterfaceNmm"]
                    - r["history"][0]["externalWork"]
                )
                < 1e-8
            )
            assert max(abs(row["residualNmm"]) for row in rows) < 1e-10
            # Unloaded stress wave sweeps the whole bar in L/c and returns in 2L/c.
            ratios = np.array([row["kineticNmm"] / initial for row in rows])
            exact = 1 - abs(np.linspace(-1, 1, 2 * n + 1))
            print(
                json.dumps(
                    dict(
                        h=h,
                        n=n,
                        atTransit=ratios[n],
                        maxError=max(abs(ratios - exact)),
                        **motion
                    )
                ),
                flush=True,
            )
