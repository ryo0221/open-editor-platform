"""Axial travel of a sleeve around a pin with prescribed radial offset."""

import base64, hashlib, json, math, subprocess, sys, tempfile
from pathlib import Path
import gmsh


def body(sleeve):
    with tempfile.TemporaryDirectory() as root:
        path = Path(root) / "body.step"
        gmsh.initialize()
        try:
            gmsh.option.setNumber("General.Terminal", 0)
            occ = gmsh.model.occ
            core = occ.addCylinder(0, 0, 0, 0, 0, 6, 3)
            if sleeve:
                outside = occ.addCylinder(0, 0, 0, 0, 0, 6, 5)
                occ.cut([(3, outside)], [(3, core)])
            occ.synchronize()
            gmsh.write(str(path))
            data = path.read_bytes()
        finally:
            gmsh.finalize()
    return dict(
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        bytes=base64.b64encode(data).decode(),
    )


if __name__ == "__main__":
    if len(sys.argv) == 2:
        folder = Path(sys.argv[1])
        folder.mkdir(exist_ok=True)
        for i in (0, 1):
            (folder / f"joint{i}0.step").write_bytes(base64.b64decode(body(i)["bytes"]))
        (folder / "ends.json").write_text(
            json.dumps([[0, 0, 0, 9 * math.pi], [0, 0, 6, 16 * math.pi]])
        )
    req = dict(
        **body(False),
        size=1.4,
        minSize=0.7,
        material=dict(youngsModulus=200000, poissonsRatio=0, density=7.85e-9),
        joint=dict(**body(True), faces=[[0, 0, 3, 36 * math.pi]] * 2),
        actions=[
            dict(kind="fixed", id="a", owners=[0], faces=[[0, 0, 0, 9 * math.pi]]),
            dict(
                kind="force",
                id="b",
                owners=[1],
                faces=[[0, 0, 6, 16 * math.pi]],
                value=[1, 0, 0],
            ),
        ],
        assembly=dict(
            path=[[0.001, 0, d] for d in [0, 1, 3, 6.2, 0]],
            maxPenetration=0.001,
            interfaces=[
                dict(
                    law="friction", mu=0.2, gap=0, kn=10000, kt=5000, largeSliding=True
                )
            ],
        ),
    )
    result = json.loads(
        subprocess.check_output(
            [sys.executable, str(Path(__file__).with_name("study-step.py"))],
            input=json.dumps(req),
            text=True,
        )
    )
    start, slide, partial, opened, again = result["history"]
    assert 0 < slide["masterTriangles"].count(-1) < partial["masterTriangles"].count(-1)
    assert max(opened["masterTriangles"]) == -1 and math.hypot(*opened["force"]) < 1e-6
    assert abs(start["force"][0] - again["force"][0]) < 1e-5
    assert abs(opened["balanceResidualNmm"]) < 1e-5 and opened["frictionWork"] > 0
    print(json.dumps(result), flush=True)
