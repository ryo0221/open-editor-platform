"""Generate a conforming quadratic mesh of one reference STEP with Gmsh 4.15.1."""

from pathlib import Path
import gmsh as g, sys

g.initialize()
m = g.model
M = m.mesh
opt = g.option.setNumber
opt("General.Terminal", 0)
opt("General.NumThreads", 1)
source = Path(sys.argv[1])
name = source.stem
h = float(sys.argv[2])
m.occ.importShapes(str(source))
m.occ.synchronize()
lo = {"cross0": 10, "multi0": 15, "double0": 25}[name.split("-")[0]]
groups = {"fixed": [], "tip": [], "free": []}
curves = []
for dim, tag in m.getEntities(2):
    x, y, z = m.occ.getCenterOfMass(dim, tag)
    groups[
        "fixed" if abs(x + lo) < 1e-6 else "tip" if abs(x - lo) < 1e-6 else "free"
    ].append(tag)
    if m.getType(dim, tag) != "Plane":
        curves.append(tag)
if len(groups["fixed"]) != 1 or len(groups["tip"]) != 1 or not curves:
    raise ValueError("end faces")
for label, faces in groups.items():
    m.addPhysicalGroup(2, faces, name=label)
m.addPhysicalGroup(3, [s[1] for s in m.getEntities(3)], name="body")
opt("Mesh.MeshSizeExtendFromBoundary", 0)
opt("Mesh.MeshSizeFromPoints", 0)
f = M.field
i = f.add("Distance")
f.setNumbers(i, "FacesList", curves)
f.setNumber(i, "Sampling", 12)
j = f.add("MathEval")
f.setString(j, "F", f"{h}+0.48*F{i}")
if "--loaded-fillet" in sys.argv:
    if name not in ("double0", "double0-offset"):
        raise ValueError("expected two-cavity fixture")
    # Independently refine the fillet at the loaded end of the right-hand cavity.
    hot = [
        tag
        for tag in curves
        if m.occ.getCenterOfMass(2, tag)[0] > 14
        and 4 < m.occ.getCenterOfMass(2, tag)[2] < 5
        and abs(m.occ.getCenterOfMass(2, tag)[1]) < 1
    ]
    if len(hot) != 1:
        raise ValueError(hot)
    k = f.add("Distance")
    f.setNumbers(k, "FacesList", hot)
    f.setNumber(k, "Sampling", 80)
    f.setString(j, "F", f"Min({0.33+0.5*h}+0.48*F{i},{h}+0.24*F{k})")
f.setAsBackgroundMesh(j)
opt("Mesh.MeshSizeMax", 5)
opt("Mesh.Algorithm3D", 10)
opt("Mesh.OptimizeThreshold", 0.45)
M.generate(3)
M.setOrder(2)
opt("Mesh.HighOrderThresholdMin", 0.45)
M.optimize("HighOrder")

t = M.getElementsByType(11)[0]
q = M.getElementQualities(t, "minSICN")
print(name, h, len(t), min(q), sum(q < 0), flush=True)
opt("Mesh.MshFileVersion", 2.2)
g.write(sys.argv[3])
g.finalize()
