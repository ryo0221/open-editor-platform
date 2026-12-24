"""Independent STEP control with a known exact solution for all offsets."""

import base64, hashlib, json, sys, tempfile, subprocess
from pathlib import Path
import gmsh as g
import numpy as np


def prism(path, delta):
    g.initialize()
    try:
        g.option.setNumber("General.Terminal", 0)
        occ = g.model.occ
        # A linear shear of each section keeps its area and centroid.
        v = [
            occ.addPoint(0, y + delta * z / 2, z)
            for y, z in [(-3, -2), (3, -2), (3, 2), (-3, 2)]
        ]
        outline = occ.addCurveLoop(
            [occ.addLine(i, j) for i, j in zip(v, v[1:] + v[:1])]
        )
        face = occ.addPlaneSurface([outline])
        occ.extrude([(2, face)], 12, 0, 0)
        occ.synchronize()
        g.write(str(path))
        return path.read_bytes()
    finally:
        g.finalize()


def test_prism():
    meshes = set()
    with tempfile.TemporaryDirectory() as tmp:
        for delta in [0, 0.1, 0.3]:
            data = prism(Path(tmp) / "bar.step", delta)
            for size in [2.0, 1.5, 1.0]:
                request = dict(
                    bytes=base64.b64encode(data).decode(),
                    hash="sha256:" + hashlib.sha256(data).hexdigest(),
                    size=size,
                    minSize=0.6 * size,
                    material=dict(
                        youngsModulus=196000, poissonsRatio=0, density=7.85e-9
                    ),
                    tolerance=1e-9,
                    iterations=10000,
                    actions=[
                        dict(id="base", kind="fixed", faces=[[0, 0, 0, 24]]),
                        dict(
                            id="pull",
                            kind="force",
                            faces=[[12, 0, 0, 24]],
                            value=[120, 0, 0],
                        ),
                    ],
                )
                r = json.loads(
                    subprocess.check_output(
                        [
                            sys.executable,
                            Path(__file__).with_name("study-step.py"),
                            "--audit-control",
                        ],
                        input=json.dumps(request),
                        text=True,
                    )
                )
                assert not r["quality"]["bad"] and r["mesh"] not in meshes
                meshes.add(r["mesh"])
                np.testing.assert_allclose(
                    [r["vm"], r["trace"][4], r["disp"], r["reaction"][0], r["volume"]],
                    [5, 5, 60 / 196000, -120, 288],
                    rtol=1e-6,
                )
                print(json.dumps(dict(delta=delta, size=size, **r)), flush=True)


if __name__ == "__main__":
    test_prism()
