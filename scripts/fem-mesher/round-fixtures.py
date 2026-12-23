"""Generate the independent L and U section controls and refusal cases."""

from importlib import import_module
from pathlib import Path
import cadquery as cq
import json, sys

m = import_module("round-auto")
out = Path(sys.argv[1])
out.mkdir(exist_ok=True, parents=True)


def job_for(s):
    v, t = s.tessellate(0.01)
    w = list(dict.fromkeys(q.toTuple() for q in v))
    return dict(
        shell=dict(
            vertices=w, triangles=[[w.index(v[i].toTuple()) for i in row] for row in t]
        ),
        protected=[],
        radius=1,
    )


for i, p in enumerate(
    [
        [(0, 0), (20, 0), (20, 6), (8, 6), (8, 15), (0, 15)],
        [(0, 0), (30, 0), (30, 20), (20, 20), (20, 10), (10, 10), (10, 20), (0, 20)],
    ]
):
    solid = cq.Workplane("XY").polyline(p).close().extrude(5).val()
    job = job_for(solid)
    for prefix, radius in [("aj", 1), ("bj", 1.01)]:
        job["radius"] = radius
        name = prefix + str(i)
        result = m.run(job)
        assert (
            result["edges"] == i + 1 and abs(result["volume"] - [960, 2500][i]) < 1e-6
        )
        (out / (name + ".step")).write_text(result.pop("step"))
        del result["preview"]
        (out / (name + ".json")).write_text(
            json.dumps(dict(job=job, result=result), ensure_ascii=False)
        )
    rotated = m.run(
        job_for(solid.rotate((0, 0, 0), (1, 2, 3), 37).translate((33, -12, 67)))
    )
    assert rotated["edges"] == i + 1
    for bad in [
        dict(job, radius=-1),
        dict(job, protected=list(range(len(job["shell"]["triangles"])))),
        dict(job, refit=True),
    ]:
        try:
            m.run(bad)
        except ValueError:
            continue
        raise AssertionError("invalid candidate accepted")

    # Hold the two triangular facets at the back of the L section.
    if i == 0:
        mesh = job["shell"]
        fixed = [
            j
            for j, row in enumerate(mesh["triangles"])
            if all(mesh["vertices"][k][0] == 0 for k in row)
        ]
        assert len(fixed) == 2
        assert m.run(dict(job, protected=fixed))["edges"] == 1

# A through hole requires four distinct inside fillets.
ring = cq.Workplane("XY").rect(30, 25).rect(10, 10).extrude(5).val()
assert m.run(job_for(ring))["edges"] == 4
