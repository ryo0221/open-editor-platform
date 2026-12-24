"""Continue the three-level SIMP reference at the last observed hot spot."""

import json
import sys
from reference import split

bundle = json.load(sys.stdin)
mesh = bundle["levels"][-1]
point = [7.9220604773338845, 5.503537766043821, 5.4977384885385945]
levels = []
for radius, h in [(0.44, 0.14), (0.28, 0.07), (0.16, 0.035)]:
    mesh = split(mesh, point, h, radius, 40000)
    print(len(mesh["tets"]) // 4, file=sys.stderr)
    levels.append(mesh)
bundle["levels"] = levels
json.dump(bundle, sys.stdout, allow_nan=False)
