"""Distance of every boundary node (including tet10 midsides) to its OCC support surface."""

from graded import read, digest
import gmsh as g
import json, sys, numpy as np
from pathlib import Path


def trial(step, path):
    g.clear()
    g.model.occ.importShapes(str(step))
    g.model.occ.synchronize()
    nodes, _ = read(path)
    lines = path.read_text().splitlines()
    faces = {}
    for line in lines[lines.index("$Elements") + 2 : -1]:
        ids = line.split()
        if ids[1] == "9":
            faces.setdefault(int(ids[4]), set()).update(int(n) - 1 for n in ids[5:])
    if set(faces) != {t for _, t in g.model.getEntities(2)}:
        raise ValueError("unmapped CAD surface")
    worst = 0
    for tag, ids in faces.items():
        xyz = nodes[list(ids)]
        proj, _ = g.model.getClosestPoint(2, tag, xyz.ravel())
        worst = max(
            worst, float(np.linalg.norm(proj.reshape(-1, 3) - xyz, axis=1).max())
        )
    print(
        json.dumps(
            dict(
                step=step.name,
                mesh=path.name,
                sha256=digest(path),
                stepHash=digest(step),
                faces=len(faces),
                nodes=len(set.union(*faces.values())),
                maxMm=worst,
            )
        ),
        flush=True,
    )


g.initialize()
g.option.setNumber("General.Terminal", 0)
for name in sys.argv[2:]:
    trial(Path(sys.argv[1]), Path(name))
g.finalize()
