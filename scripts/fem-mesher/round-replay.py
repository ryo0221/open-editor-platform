"""Prepare the editor's 60x20x20 STEP for the existing rounded-bar solver.
Reuse the three perturbed solves only after matching the reference surface.
"""

from importlib import import_module
from pathlib import Path
import hashlib, json, shutil, sys
import cadquery as cq
import numpy as np
from OCP.BRep import BRep_Tool

smooth = import_module("round-simp")
step, reference, out = map(Path, sys.argv[1:])
out.mkdir(exist_ok=True, parents=True)
cad = json.loads((reference / "cad.json").read_text())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


for row in cad:
    name = row["name"]
    if name not in ("bar", "tight", "fine", "coarse"):
        raise ValueError("case")
    for ext, key in [(".step", "stepHash"), (".npy", "polesHash")]:
        if digest(reference / (name + ext)) != row[key]:
            raise ValueError("reference mismatch")
    if name == "bar":
        continue
    for ext in [".step", ".npy", "1.json", "2.json", "3.json"]:
        shutil.copyfile(reference / (name + ext), out / (name + ext))

body = cq.importers.importStep(str(step)).val()
if not body.isValid() or len(body.Faces()) != 6 or len(body.Solids()) != 1:
    raise ValueError("shape")
q = []
for face in body.Faces():
    s = BRep_Tool.Surface_s(face.wrapped)
    if not hasattr(s, "NbUPoles"):
        if face.geomType() != "PLANE" or abs(face.Area() - 400) > 1e-6:
            raise ValueError("end")
        continue
    if s.UDegree() != 3 or s.VDegree() != 3 or s.IsURational() or s.IsVRational():
        raise ValueError("basis")
    for k, n in [("U", 25), ("V", 9)]:
        if [getattr(s, k + "Knot")(i + 1) for i in range(n)] != list(
            np.arange(n) * 2.5
        ) or [getattr(s, k + "Multiplicity")(i + 1) for i in range(n)] != [4] + [1] * (
            n - 2
        ) + [
            4
        ]:
            raise ValueError("knots")
    q.append(
        [
            [s.Pole(i + 1, j + 1).Coord() for j in range(s.NbVPoles())]
            for i in range(s.NbUPoles())
        ]
    )
q = np.array(q)
base = np.load(reference / "bar.npy")
if q.shape != base.shape or np.max(abs(base - q)) > 1e-8:
    raise ValueError("different reconstruction")
smooth.check_edges(q)
depth = smooth.certify(q, 1)
shutil.copyfile(step, out / "bar.step")
np.save(out / "bar.npy", q)
volume = smooth.volume(q)
cad[0].update(
    stepHash=digest(step),
    polesHash=digest(out / "bar.npy"),
    minSampledR=smooth.curvature(q),
    radiusCheckDepth=depth,
    volume=volume,
    fraction=volume / 24000,
)
for row in cad[1:]:
    diff = np.load(out / (row["name"] + ".npy")) - q
    row.update(
        controlBound=np.linalg.norm(diff, axis=-1).max(),
        sampledDeviation=max(
            np.linalg.norm(
                smooth.grid(p, smooth.U(smooth.u), smooth.V(smooth.v)), axis=2
            ).max()
            for p in diff
        ),
    )
(out / "cad.json").write_text(json.dumps(cad, indent=2))
