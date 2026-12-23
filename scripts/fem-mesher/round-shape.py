"""Display tessellation and source-vertex distances. No CAD geometry is changed here."""

if not __debug__:
    raise RuntimeError("Verification requires enabled assertions")

import json
from pathlib import Path
import sys
import cadquery as cq
import numpy as np

root = Path(sys.argv[2])
shell = json.load(open(sys.argv[1]))["shell"]
solid = cq.importers.importStep(str(root / "bar.step")).val()
surface = cq.Compound.makeCompound(solid.Faces())
distances = [surface.distance(cq.Vertex.makeVertex(*p)) for p in shell["vertices"]]
preview = {}
for name in ["bar", "tight", "fine", "coarse"]:
    body = cq.importers.importStep(str(root / (name + ".step"))).val()
    points, facets = body.tessellate(0.02, 0.15)
    preview[name] = dict(
        vertices=np.round([p.toTuple() for p in points], 5).tolist(), triangles=facets
    )
report = dict(
    original=shell,
    preview=preview,
    maxSampleMm=max(distances),
    rmsSampleMm=float(np.mean(np.square(distances)) ** 0.5),
    formerPeakVertexMm=distances[24],
)
(root / "shape.json").write_text(json.dumps(report, separators=(",", ":")))
print(report["maxSampleMm"], report["rmsSampleMm"], report["formerPeakVertexMm"])
