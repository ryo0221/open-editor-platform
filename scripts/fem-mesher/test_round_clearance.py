"""Exercise the saved round-multi.py STEP files with quadratic Gmsh surfaces."""

from importlib import import_module
from pathlib import Path
import sys, tempfile, json
import gmsh as g
import numpy as np
from shell_clearance import shell_gap

study = import_module("study-step")


def check(path):
    g.initialize()
    g.option.setNumber("General.Terminal", 0)
    g.option.setNumber("General.NumThreads", 1)
    try:
        g.model.occ.importShapes(str(path))
        g.model.occ.synchronize()
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "test.msh"
            study.mesh_volume(g.model, g.model.getEntities(3), 2.0, 1.2, p)
            if path.stem in ("thin0", "dense0"):
                tags, xyz, _ = g.model.mesh.getNodes()
                nodes = np.empty((int(max(tags)) + 1, 3))
                nodes[tags] = xyz.reshape(-1, 3)
                nodes[0] = nodes[tags[0]]
                triangles = (
                    g.model.mesh.getElementsByType(9)[1].reshape(-1, 6).astype(int)
                )
                face_tags = {
                    int(tag): i
                    for _, i in g.model.getEntities(2)
                    for tag in g.model.mesh.getElementsByType(9, i)[0]
                }
                owners = [
                    face_tags[int(t)] for t in g.model.mesh.getElementsByType(9)[0]
                ]
                # The rounded void occupies [4.76,14.76] × [-5,5]².
                inner = (abs(nodes[:, 0] - 9.76) <= 5.00001) & (
                    abs(nodes[:, 1:]) <= 5.00001
                ).all(1)
                for move in (0.1, 0.24, 0.3):
                    movement = np.zeros_like(nodes)
                    movement[inner, 0] = move
                    try:
                        shell_gap(nodes, triangles, movement)
                    except ValueError as exc:
                        if move < 0.24 or "triangles" not in str(exc):
                            raise
                        a, b = map(int, str(exc).split("triangles ")[1].split(","))
                        contact = study.ContactError(
                            a, b, owners, triangles, nodes, movement
                        )
                        print(
                            json.dumps(
                                dict(
                                    case=path.name,
                                    translation=move,
                                    refused=str(exc),
                                    patch=contact.patch,
                                )
                            )
                        )
                    else:
                        assert move < 0.24
                        print(
                            json.dumps(
                                dict(case=path.name, translation=move, separated=True)
                            )
                        )
            for shear in [True, False]:
                q = Path(d) / "move.msh"
                q.write_bytes(p.read_bytes())
                audit = {}
                shift = study.contract(q, 0.3, [], shear, audit)
                expected = {"double0": 3, "thin0": 2, "dense0": 2}.get(path.stem, 1)
                assert audit["shells"] == expected and 0 < shift <= 0.3
                before, after = audit["wall"]
                for sample in (before, after):
                    assert sample["samples"] > 0 and sample["unresolved"] == 0
                    assert len(sample["faces"]) == 2
                    assert (
                        abs(
                            np.linalg.norm(np.subtract(*sample["points"]))
                            - sample["sampleMm"]
                        )
                        < 1e-7
                    )
                expected_mm = {
                    "thin0": 0.24,
                    "dense0": 0.24,
                    "double0": 5,
                    "cross0": 5,
                    "joint00": 4,
                }
                assert abs(before["sampleMm"] - expected_mm[path.stem]) < 1e-7
                if expected > 1:
                    lower = audit["before"]["lowerMm"]
                    upper = audit["before"]["upperMm"]
                    assert lower <= (0.24 if expected == 2 else 5) <= upper
                    assert 0 < audit["after"]["lowerMm"] <= audit["after"]["upperMm"]
                print(
                    json.dumps(dict(case=path.name, shear=shear, shift=shift, **audit)),
                    flush=True,
                )
    finally:
        g.finalize()


if __name__ == "__main__":
    for stem in ["thin0", "double0", "cross0", "joint00"]:
        check(Path(sys.argv[1]) / (stem + ".step"))

    dense = Path(sys.argv[1]) / "dense0.step"
    if dense.exists():
        check(dense)
