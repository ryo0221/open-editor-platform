import cadquery as cq, importlib, json

from pathlib import Path

m = importlib.import_module("round-auto")
import sys

out = Path(sys.argv[1])
out.mkdir(exist_ok=True)


def job_for(*shapes, r=1):
    w = []
    faces = []
    for s in shapes:
        v, t = s.tessellate(0.01)
        k = list(dict.fromkeys(q.toTuple() for q in v))
        faces.extend([[len(w) + k.index(v[i].toTuple()) for i in row] for row in t])
        w.extend(k)
    return dict(shell=dict(vertices=w, triangles=faces), protected=[], radius=r)


def box(a, b, c):
    return cq.Workplane("XY").box(a, b, c).val()


def check(name, job):
    (out / (name + ".input.json")).write_text(json.dumps(job))
    result = m.run(job)
    for i, part in enumerate(result.get("parts", [result])):
        (out / (name + str(i) + ".step")).write_text(part.pop("step"))
        del part["preview"]
        print(
            name,
            i,
            {k: v for k, v in part.items() if k not in ("sourceFaces", "sha256")},
            flush=True,
        )
    (out / (name + ".json")).write_text(json.dumps(result, ensure_ascii=False))


hollow = box(30, 20, 20).cut(box(15, 10, 10))
l = (
    cq.Workplane("XY")
    .polyline([(0, 0), (20, 0), (20, 6), (8, 6), (8, 15), (0, 15)])
    .close()
    .extrude(5)
    .val()
    .translate((26, 0, 0))
)
check("multi", job_for(hollow, l))
check(
    "double",
    job_for(
        box(50, 20, 20).cut(
            box(10, 10, 10).translate((-10, 0, 0)),
            box(10, 10, 10).translate((10, 0, 0)),
        )
    ),
)
check("cross", job_for(box(20, 20, 10).cut(box(8, 8, 8).translate((0, 0, 4)))))


def load(name):
    return json.loads((out / (name + ".json")).read_text())


parts = load("multi")["parts"]
assert [p["cavities"] for p in parts] == [1, 0]
assert [p["edges"] for p in parts] == [12, 1]
assert all(
    abs(p["original"] - p["volume"]) < 1e-6
    and abs(p["minimumCylinderRadius"] - 1) < 1e-6
    for p in parts
)
assert load("double")["passes"] == 2 and load("double")["edges"] == 24
assert load("cross")["edges"] == 8
for bad in [job_for(hollow, box(5, 5, 5).translate((14, 0, 0))), job_for(l, r=50)]:
    try:
        m.run(bad)
    except ValueError:
        continue
    raise AssertionError("interference not refused")
