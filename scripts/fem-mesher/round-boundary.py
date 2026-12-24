"""Regenerate matched R1.01 candidates from the archived R1 inputs."""

import importlib, json, sys
from pathlib import Path

root = Path(sys.argv[1])
run = importlib.import_module("round-auto").run
for name in ["multi", "cross", "double"]:
    job = json.loads((root / (name + ".input.json")).read_text())
    job["radius"] = 1.01
    result = run(job)
    for i, part in enumerate(result.get("parts", [result])):
        (root / (name + str(i) + "-offset.step")).write_text(part.pop("step"))
        del part["preview"]
    (root / (name + "-offset.json")).write_text(json.dumps(result))
