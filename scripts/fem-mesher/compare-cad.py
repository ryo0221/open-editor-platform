"""Independent OCCT control for the 60 mm SIMP study. Run with the round-simp.py
output directory, editor JSON, new output directory and solver Python executable.
OCCT and NGSolve use separate processes to isolate their native libraries.
"""

import base64
import hashlib
import json
import subprocess
import sys
from importlib import import_module
from pathlib import Path

import numpy as np
from control_inputs import case_key

cad = import_module("round-simp")


def changed(net, limit, shear, balanced=False):
    delta = 10 - net.copy()
    delta[..., 0] = 0
    if balanced:
        # Contract Y and expand Z, fitting the volume on the actual spline.
        from scipy.optimize import brentq

        target = cad.volume(net)

        def candidate(k):
            d = delta.copy()
            d[..., 2] *= -k
            d *= np.sin(np.pi * net[..., :1] / 60) ** 2
            d[:, [0, -1]] = 0
            return net + d * (limit / np.linalg.norm(d, axis=-1).max())

        k = brentq(lambda k: cad.volume(candidate(k)) - target, 0.05, 10)
        return candidate(k)
    if shear:
        delta[..., 1] = -delta[..., 2]
        delta[..., 2] = 0
    delta *= np.sin(np.pi * net[..., :1] / 60) ** 2
    delta[:, [0, -1]] = 0
    # Shared nonnegative B-spline basis gives a bidirectional correspondence
    # bound on the entire patch. This is not a bound for the FE mesh.
    delta *= limit / np.linalg.norm(delta, axis=-1).max()
    return net + delta


def main(folder, report, out, python):
    if not __debug__:
        raise RuntimeError("CAD control requires assertions enabled")
    out.mkdir()
    net = np.load(folder / "bar.npy", allow_pickle=False)
    manifest = json.loads((folder / "cad.json").read_text())[0]
    for filename, key in [("bar.npy", "polesHash"), ("bar.step", "stepHash")]:
        assert (
            hashlib.sha256((folder / filename).read_bytes()).hexdigest()
            == manifest[key]
        )
    doc = json.loads(report.read_text())
    (out / "case.sha256").write_text(case_key(doc))
    assert (
        hashlib.sha256((folder / "bar.step").read_bytes()).hexdigest()
        in doc["builds"]["kernel"]
    )
    solver = Path(__file__).with_name("study-step.py")
    reference = None
    balanced = "--balanced" in sys.argv
    cases = (
        [(0, False), (0.3, False)]
        if balanced
        else [(0, False), (0.05, False), (0.1, False), (0.3, False), (0.3, True)]
    )
    for limit, shear in cases:
        name = f"{limit}-{'shear' if shear else 'shrink'}"
        if balanced and limit:
            name = "0.3-balanced"
        q = changed(net, limit, shear, balanced and limit > 0)
        shape = cad.make(q)
        assert shape.isValid() and len(shape.Faces()) == 6
        path = out / (name + ".step")
        shape.exportStep(str(path))
        saved = cad.cq.importers.importStep(str(path)).val()
        assert saved.isValid() and len(saved.Solids()) == 1
        data = path.read_bytes()
        samples = max(
            np.linalg.norm(cad.grid(p, cad.U(cad.u), cad.V(cad.v)), axis=2).max()
            for p in q - net
        )
        assert samples <= limit + 1e-9
        levels = []
        sizes = [(1.45, 0.87)]
        if (
            balanced
            or "--confirm-all" in sys.argv
            or "--confirm-shear" in sys.argv
            and (limit == 0 or shear)
        ):
            sizes.extend([(1.25, 0.75), (1.1, 0.66)])
        extra = [{"settings": dict(size=h, minSize=m)} for h, m in sizes]
        for level in [*doc["levels"], *extra]:
            settings = level["settings"]
            request = dict(
                bytes=base64.b64encode(data).decode(),
                hash="sha256:" + hashlib.sha256(data).hexdigest(),
                size=settings["size"],
                minSize=settings["minSize"],
                material=doc["material"],
                tolerance=1e-9,
                iterations=10000,
                actions=[
                    dict(id="support", kind="fixed", faces=[[0, 10, 10, 400]]),
                    dict(
                        id="pull",
                        kind="force",
                        faces=[[60, 10, 10, 400]],
                        value=[620, 0, 0],
                    ),
                ],
            )
            result = json.loads(
                subprocess.check_output(
                    [python, solver, "--audit-control"],
                    input=json.dumps(request),
                    text=True,
                )
            )
            assert abs(result["reaction"][0] + 620) < 1e-4
            assert result["quality"]["bad"] == 0
            levels.append(result)
            (out / (name + ".json")).write_text(json.dumps(levels))
        values = np.array([[l["vm"], l["trace"][4], l["disp"]] for l in levels])
        if reference is None:
            reference = values
        print(
            name,
            "volume",
            cad.volume(q),
            "sample",
            samples,
            "last",
            values[-1],
            "change",
            abs(values[-2] / values[-1] - 1),
            "difference",
            abs(values[-1] / reference[len(values) - 1] - 1),
            flush=True,
        )


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:4]), sys.argv[4])
