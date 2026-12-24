"""One independently meshed, freshly solved level for a pinned reference pair."""

import contextlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from graded import digest, level, profile, solve, tool

SIZES = {
    "multi0": (0.27, 0.22, 0.185),
    "double0": (0.23, 0.18, 0.14),
    "cross0": (0.45, 0.34, 0.255),
}


def mesh_command(part, step, h, mesh):
    command = tool("mesh", step, h, mesh)
    if part == "double0":
        command.append("--loaded-fillet")
    return command


def generate_cache(root, directory):
    """Populate trusted geometry inputs without reading any other mesh or solution."""
    directory.mkdir(parents=True, exist_ok=True)
    for part, sizes in SIZES.items():
        for suffix in ("", "-offset"):
            profile(root, part, suffix)
            step = root / (part + suffix + ".step")
            for h in sizes:
                mesh = directory / (step.stem + str(h) + ".msh")
                subprocess.run(mesh_command(part, step, h, mesh), check=True)
                info = audit_mesh(step, mesh)
                mesh.with_suffix(".audit.json").write_text(json.dumps(info))


def audit_mesh(step, mesh):
    audit = json.loads(subprocess.check_output(tool("boundary", step, mesh)))
    if not 0 <= audit["maxMm"] < 1e-6:
        raise ValueError("boundary mismatch")
    return audit


def run(root, request, out):
    part = next(
        (
            name
            for name in SIZES
            if (root / (name + ".step")).is_file()
            and "sha256:" + digest(root / (name + ".step")) == request["step"]
        ),
        None,
    )
    index = request["index"]
    if part is None or type(index) is not int or not 0 <= index < 6:
        raise ValueError("unknown STEP or level")
    suffix = "" if index < 3 else "-offset"
    profile(root, part, suffix)
    step = root / (part + suffix + ".step")
    h = SIZES[part][index % 3]
    mesh = out / "trial.msh"
    # Only the geometry discretization can be reused. No solution is cached.
    cache = os.environ.get("CAD_GRADED_MESHES")
    if cache:
        source = Path(cache) / (step.stem + str(h) + ".msh")
        record = json.loads(source.with_suffix(".audit.json").read_text())
        if record["stepHash"] != digest(step) or record["sha256"] != digest(source):
            raise ValueError("mesh cache mismatch")
        shutil.copyfile(source, mesh)
    else:
        subprocess.run(mesh_command(part, step, h, mesh), check=True, stdout=sys.stderr)
    audit = audit_mesh(step, mesh)
    solve(step, h, mesh)
    return dict(part=part, record=level(step, mesh), boundary=audit["maxMm"])


if __name__ == "__main__":
    if sys.argv[1:] == ["--prepare"]:
        generate_cache(
            Path(os.environ["CAD_GRADED_CASES"]), Path(os.environ["CAD_GRADED_MESHES"])
        )
        sys.exit(0)
    with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(sys.stderr):
        result = run(
            Path(os.environ["CAD_GRADED_CASES"]), json.load(sys.stdin), Path(tmp)
        )
    print(json.dumps(result, allow_nan=False, separators=(",", ":")))
