"""Generate only variants of a trusted, server-installed bar. No client paths."""

import json, os, base64, sys, hashlib, tempfile, contextlib
from pathlib import Path
from importlib import import_module
import numpy as np
from control_inputs import case_key
from step_correspondence import compare


def generate(request, folder):
    cad = import_module("round-simp")
    changed = import_module("compare-cad").changed
    manifest = json.loads((folder / "cad.json").read_text())[0]
    doc = request["editor"]
    key = case_key(doc)
    for name, field in [("bar.npy", "polesHash"), ("bar.step", "stepHash")]:
        if hashlib.sha256((folder / name).read_bytes()).hexdigest() != manifest[field]:
            raise ValueError("manifest mismatch")
    if doc["builds"]["kernel"] != "STEP sha256:" + manifest["stepHash"]:
        raise ValueError("STEP mismatch")
    net = np.load(folder / "bar.npy", allow_pickle=False)
    variant = request["variant"]
    bound = {
        "reference": 0,
        "shrink05": 0.05,
        "shrink10": 0.1,
        "shrink30": 0.3,
        "shear": 0.3,
        "balanced": 0.3,
    }[variant]
    q = changed(net, bound, variant == "shear", variant == "balanced")
    max_control = float(np.linalg.norm(q - net, axis=-1).max())
    if not max_control <= bound + 1e-9:
        raise ValueError("control displacement")
    with tempfile.TemporaryDirectory() as root:
        base = folder / "bar.step"
        path = base
        if bound:
            path = Path(root) / "variant.step"
            cad.make(q).exportStep(str(path))
        correspondence = compare(base, path, bound)
        if not correspondence["within"]:
            raise ValueError("STEP displacement bound")
        s = cad.cq.importers.importStep(str(path)).val()
        if not s.isValid() or len(s.Solids()) != 1 or len(s.Faces()) != 6:
            raise ValueError("invalid solid")
        for x in [0, 60]:
            if (
                len(
                    [
                        f
                        for f in s.Faces()
                        if (f.Center() - cad.cq.Vector(x, 10, 10)).Length < 1e-6
                        and abs(f.Area() - 400) < 1e-5
                    ]
                )
                != 1
            ):
                raise ValueError("protected end")
        data = path.read_bytes()
        return dict(
            case=key,
            correspondence=correspondence,
            variant=variant,
            volume=s.Volume(),
            boundMm=bound,
            maxControlMm=max_control,
            hash="sha256:" + hashlib.sha256(data).hexdigest(),
            bytes=base64.b64encode(data).decode(),
        )


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        result = generate(json.load(sys.stdin), Path(os.environ["CAD_CONTROL_DIR"]))
    print(json.dumps(result, allow_nan=False))
