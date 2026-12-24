"""Independent spatial refinements and time-step halving on the same torsion path."""

import json
import numpy as np
import gmsh
from test_elastic_layer import run


def compare(coarse, fine):
    def values(rows, key):
        return np.array([s[key] for s in rows])

    stride, remainder = divmod(len(fine) - 1, len(coarse) - 1)
    assert not remainder and stride >= 1
    assert np.allclose(
        values(coarse, "seconds"), values(fine[::stride], "seconds"), rtol=1e-12, atol=0
    )
    a, b = values(coarse, "bulkNmm"), values(fine, "bulkNmm")
    assert b.max() > 0
    return float(np.max(np.abs(a - b[::stride])) / b.max())


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        prev = None
        for h, steps in ((0.25, 200), (0.24, 200), (0.233, 200), (0.233, 400)):
            rows = run(h, steps=steps, fit=True, consistent=True)["releaseMotion"][
                "history"
            ]
            if prev is not None:
                diff = compare(prev, rows)
                print(
                    json.dumps(dict(h=h, steps=steps, historyDifference=diff)),
                    flush=True,
                )
                assert diff < 0.02
            prev = rows
    finally:
        gmsh.finalize()
