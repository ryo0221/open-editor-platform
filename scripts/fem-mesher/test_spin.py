"""Two spherical cores, one spinning about its center under constant indentation."""

import gmsh
import numpy as np
from contact_search import scan
import json
from pathlib import Path
import sys


def fixtures(root):
    root.mkdir(parents=True, exist_ok=True)
    ends = []
    for i, x in enumerate([0, 4]):
        gmsh.clear()
        m = gmsh.model
        m.occ.addSphere(x, 0, 0, 2)
        m.occ.synchronize()
        gmsh.write(str(root / f"joint{i}0.step"))
        ends.append([x, 0, 0, 16 * np.pi])
    (root / "ends.json").write_text(json.dumps(ends))
    gmsh.clear()


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        if len(sys.argv) > 1:
            fixtures(Path(sys.argv[1]))
        m = gmsh.model
        solids = [(3, m.occ.addSphere(x, 0, 0, 2)) for x in (0, 4.1)]
        m.occ.synchronize()
        for step in (15, 5, 2):
            cfg = dict(
                movingBody=1,
                axis=[0, 0, 1],
                pivot=[4.1, 0, 0],
                poses=[[0, 0, 0, i] for i in range(0, 181, step)],
                pointContact=dict(layerMm=0.2, stiffnessNPerMm=100, mu=0.3),
            )
            result = scan(
                m,
                solids,
                np.eye(3),
                np.zeros(3),
                dict(hash="a", joint=dict(hash="b"), assembly=cfg),
            )
            row = result["history"][-1]["pairs"][0]["pointContact"]
            print(json.dumps(dict(step=step, **row)), flush=True)
            assert abs(row["frictionNmm"] - 6 * np.pi) < 1e-5
            assert np.linalg.norm(np.array(row["forceN"]) - [10, 3, 0]) < 1e-5
            assert abs(row["momentNmm"][2] + 6) < 1e-5
    finally:
        gmsh.finalize()
