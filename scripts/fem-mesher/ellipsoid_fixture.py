"""Export the rotating finite-strain verification fixture before the editor placement."""

from pathlib import Path
import gmsh, json, sys


def export(folder):
    folder.mkdir(exist_ok=True)
    m = gmsh.model
    ends = []
    for i, (x, y, z) in enumerate([(0, 1.2, 0.8), (4, 0.9, 1.1)]):
        gmsh.clear()
        s = (3, m.occ.addSphere(x, 0, 0, 2))
        m.occ.dilate([s], x, 0, 0, 1, y, z)
        m.occ.synchronize()
        (f,) = m.getBoundary([s], oriented=False)
        ends.append([*m.occ.getCenterOfMass(*f), m.occ.getMass(*f)])
        gmsh.write(str(folder / f"joint{i}0.step"))
    (folder / "ends.json").write_text(json.dumps(ends))


if __name__ == "__main__":
    gmsh.initialize()
    try:
        export(Path(sys.argv[1]))
    finally:
        gmsh.finalize()
