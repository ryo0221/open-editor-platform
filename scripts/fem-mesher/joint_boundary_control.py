"""Independent STEP regeneration control with unmodified grips, supports and bonds.

Run with CadQuery, an output directory and the path to the NGSolve interpreter.
"""

import base64
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

import cadquery as cq
import numpy as np
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCP.Geom import Geom_BezierSurface
from OCP.gp import gp_Pnt
from OCP.TColgp import TColgp_Array2OfPnt


def make(path, h):
    block = cq.Workplane().box(8, 4, 4, centered=(False, False, False)).val()
    if h:
        # z=4 + h [16s²(1-s)²][16t²(1-t)²], s=x/8, t=y/4.
        # Exactly zero displacement and slope on all four edges.
        net = TColgp_Array2OfPnt(1, 5, 1, 5)
        for i in range(5):
            for j in range(5):
                z = 4 + (64 * h / 9 if i == j == 2 else 0)
                net.SetValue(i + 1, j + 1, gp_Pnt(2 * i, j, z))
        face = cq.Face(BRepBuilderAPI_MakeFace(Geom_BezierSurface(net), 1.0e-8).Face())
        sides = [f for f in block.Faces() if f.Center().z < 4]
        block = cq.Solid.makeSolid(cq.Shell.makeShell([*sides, face]))
    cq.exporters.export(block, str(path))
    reopened = cq.importers.importStep(str(path)).val()
    if (
        not reopened.isValid()
        or len(reopened.Solids()) != 1
        or len(reopened.Faces()) != 6
    ):
        raise ValueError("solid after STEP export")
    if abs(reopened.Volume() - 128 - 32 * h * (8 / 15) ** 2) > 1.0e-6:
        raise ValueError("STEP volume")
    for x in (0, 8):
        for centroid, size in [((x, 2, 2), 16), ((4, x / 2, 2), 32)]:
            fixed = [
                f
                for f in reopened.Faces()
                if (f.Center() - cq.Vector(*centroid)).Length < 1.0e-7
                and abs(f.Area() - size) < 1.0e-7
                and f.geomType() == "PLANE"
            ]
            if len(fixed) != 1:
                raise ValueError("changed protected face")
    raw = path.read_bytes()
    return dict(
        bytes=base64.b64encode(raw).decode(), hash="sha256:" + sha256(raw).hexdigest()
    )


def build(data, n, load, size):
    def part(i):
        return dict(
            data,
            material=dict(
                youngsModulus=[105000, 210000, 70000][i],
                poissonsRatio=0,
                density=7.85e-9,
            ),
            placement=dict(rotation=[0, 0, 0, 1], translation=[8 * i, 0, 0]),
        )

    if load:
        actions = [
            dict(kind="fixed", id="clamp", owners=[0], faces=[[0, 2, 2, 16]]),
            dict(
                kind="force",
                id="axial",
                owners=[n - 1],
                faces=[[8 * n, 2, 2, 16]],
                value=[load, 0, 0],
            ),
        ]
    else:
        actions = []
        for i in range(2):
            actions.extend(
                [
                    dict(
                        id=f"a{i}",
                        kind="fixed",
                        owners=[i],
                        faces=[[4 + 8 * i, 0, 2, 32]],
                    ),
                    dict(
                        id=f"b{i}",
                        kind="force",
                        owners=[i],
                        faces=[[4 + 8 * i, 4, 2, 32]],
                        value=[0, 250 * (1 + i), 0],
                    ),
                ]
            )
    return dict(
        part(0),
        size=size,
        minSize=0.5 * size,
        tolerance=1.0e-9,
        iterations=10000,
        displacementOrder=3,
        joint=dict(
            part(1),
            extra=[part(i) for i in range(2, n)],
            bonds=[
                dict(owners=[i, i + 1], faces=[[8 * (i + 1), 2, 2, 16]] * 2)
                for i in range(n - 1)
            ],
        ),
        actions=actions,
    )


def run(out, python):
    out.mkdir(exist_ok=True)
    for h in (0, 0.1):
        data = make(out / f"altered-{h}.step", h)
        for n, load in [(2, -500), (2, 500), (2, None), (3, 500)]:
            for size in (1.5, 1.15, 0.9):
                request = build(data, n, load, size)
                raw = subprocess.check_output(
                    [python, str(Path(__file__).with_name("study-step.py"))],
                    input=json.dumps(request),
                    text=True,
                )
                r = json.loads(raw)
                (out / f"{h}-{n}-{load}-{size}.json").write_text(raw)
                total = np.array([load, 0, 0] if load else [0, 750, 0])
                if (
                    r["quality"]["bad"]
                    or np.linalg.norm(np.array(r["reaction"]) + total) > 1.0e-5
                ):
                    raise ValueError("equilibrium")
                joints = r["joint"]["peaks"]
                if len(joints) != n - 1 or len(r["joint"]["domains"]) != n:
                    raise ValueError("joint count")
                values = []
                for j in joints:
                    result = j["resultant"]
                    first, second = np.array(result["forceN"])
                    if (
                        result["displacementJumpMm"] > 1.0e-10
                        or abs(result["areaMm2"] - 16) > 1.0e-6
                    ):
                        raise ValueError("nonmatching interface")
                    if (
                        not h
                        and max(
                            np.linalg.norm(first + [load or 0, 0, 0]),
                            np.linalg.norm(second - [load or 0, 0, 0]),
                        )
                        > 1.0e-5
                    ):
                        raise ValueError("reference joint traction")
                    values.append(
                        [first.tolist(), second.tolist(), result["displacementJumpMm"]]
                    )
                print(
                    json.dumps(
                        dict(
                            offset=h,
                            bodies=n,
                            load=load,
                            size=size,
                            disp=r["disp"],
                            vm=r["vm"],
                            principal=r["trace"][4],
                            joints=values,
                        )
                    ),
                    flush=True,
                )


if __name__ == "__main__":
    run(Path(sys.argv[1]), sys.argv[2])
