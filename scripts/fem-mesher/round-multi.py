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

# Unequal edge lengths and unequal distances to the four outer faces.
asymmetric = job_for(box(20, 20, 10).cut(box(9, 6, 8).translate((2, -1, 4))))
asymmetric["protected"] = [
    i for i, tri in enumerate(asymmetric["shell"]["triangles"])
    if all(asymmetric["shell"]["vertices"][j][2] == -5 for j in tri)
]
assert len(asymmetric["protected"]) == 2
check("asymmetric", asymmetric)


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
    except ValueError as exc:
        if bad["radius"] == 50:
            assert "不足" in str(exc), str(exc)
            print(str(exc))
        continue
    raise AssertionError("interference not refused")

for part in [parts[0], load("double")]:
    for stage in ["originalShellClearance", "shellClearance"]:
        gap = part[stage]
        assert abs(gap["mm"] - 5) < 1e-6
        assert (
            abs(
                (cq.Vector(*gap["points"][0]) - cq.Vector(*gap["points"][1])).Length
                - gap["mm"]
            )
            < 1e-6
        )

# A thin web between cavities and the exterior must remain measurable.
thin = box(30, 20, 20).cut(box(10, 10, 10).translate((9.76, 0, 0)))
check("thin", job_for(thin, r=0.4))
assert abs(load("thin")["shellClearance"]["mm"] - 0.24) < 1e-6

# Independently adopted solids may intentionally meet on a complete end face.
# Generate them in separate jobs, then let the editor measure their contact.
bar = (
    cq.Workplane("YZ")
    .polyline([(0, 0), (10, 0), (10, 4), (4, 4), (4, 10), (0, 10)])
    .close()
    .extrude(20)
    .val()
)
ends = []
for index in range(2):
    name = "joint" + str(index)
    check(name, job_for(bar.translate((20 * index, 0, 0)), r=1))
    body = cq.importers.importStep(str(out / (name + "0.step"))).val()
    (end,) = [f for f in body.Faces() if abs(f.Center().x - 40 * index) < 1e-6]
    ends.append([*end.Center().toTuple(), end.Area()])
(out / "ends.json").write_text(json.dumps(ends))


dense = out / "dense.input.json"
if dense.exists():
    # round-clearance.kernel.test.ts passes the reduced closed shell here.
    job = load("dense.input")
    assert len(job["protected"]) == 722 and len(job["shell"]["triangles"]) == 8192
    check("dense", job)
    rounded = load("dense")
    assert abs(rounded["volume"] - 11000) < 1e-6
    assert rounded["cavities"] == 1
    for key in ["shellClearance", "originalShellClearance"]:
        assert abs(rounded[key]["mm"] - 0.24) < 1e-6
