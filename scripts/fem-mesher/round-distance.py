"""Bidirectional boundary samples on each rounded pair, including cavity walls."""

from pathlib import Path
import sys, json, cadquery as cq

root = Path(sys.argv[1])


def sample(source, target):
    shell = cq.Compound.makeCompound(target.Faces())
    points = [v.Center() for v in source.Vertices()] + [
        e.positionAt(0.5) for e in source.Edges()
    ]
    for f in source.Faces():
        p = f.positionAt(0.5, 0.5)
        if cq.Vertex.makeVertex(*p.toTuple()).distance(f) < 1e-7:
            points.append(p)
    distances = [cq.Vertex.makeVertex(*p.toTuple()).distance(shell) for p in points]
    return dict(
        count=len(points),
        maximumMm=max(distances),
        point=points[distances.index(max(distances))].toTuple(),
    )


out = {}
for name in ["multi0", "multi1", "double0", "cross0"]:
    a, b = [
        cq.importers.importStep(str(root / (name + suffix + ".step"))).val()
        for suffix in ["", "-offset"]
    ]
    out[name] = dict(
        volumeDifference=b.Volume() - a.Volume(),
        forward=sample(a, b),
        reverse=sample(b, a),
    )
    print(name, out[name], flush=True, file=sys.stderr)
print(json.dumps(out, indent=2))
