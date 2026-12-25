"""Export the sphere before the editor applies its +0.2 mm placement."""

import cadquery as cq
import json, sys
from pathlib import Path


def export(folder):
    folder.mkdir(exist_ok=True)
    wall = cq.Workplane().box(2.4, 2.4, 2.4).edges("|Z and >X and >Y").fillet(0.7).val()
    sphere = cq.Workplane().sphere(1).translate((2.2, 0.5, 0)).val()
    ends = []
    for i, body in enumerate([wall, sphere]):
        body.exportStep(str(folder / f"joint{i}0.step"))
        face = min(body.Faces(), key=lambda x: x.Center().x)
        ends.append([*face.Center().toTuple(), face.Area()])
    (folder / "ends.json").write_text(json.dumps(ends))


if __name__ == "__main__":
    export(Path(sys.argv[1]))
