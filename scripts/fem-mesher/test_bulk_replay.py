"""Refine load increments of the two-body rounded editor tension control."""

import base64, json, sys, subprocess
from pathlib import Path
import numpy as np


def refine(
    report, paths, steps, size=None, interval=(0.006, 0.010), spectrum_range=None
):
    if (
        len(report["sources"]) != 2
        or len(report["grips"]) != 2
        or len(report["bonds"]) != 1
    ):
        raise ValueError("expected single bonded pair and two grips")
    parts = [
        dict(s, bytes=base64.b64encode(p.read_bytes()).decode())
        for s, p in zip(report["sources"], paths, strict=True)
    ]
    fixed, driven = report["grips"]
    assert fixed["kind"] == "fixed" and driven["kind"] == "prescribed displacement"
    path = np.array(report["settings"]["path"])
    np.testing.assert_allclose(path, np.outer(np.arange(9), [0.002, 0, 0]))
    stations = np.unique(
        np.concatenate((path[:, 0], np.linspace(*interval, steps + 1)))
    )
    cfg = dict(report["settings"], path=[[x, 0, 0] for x in stations])
    if spectrum_range is not None:
        cfg["bulkPhase"] = dict(cfg["bulkPhase"], spectrumRangeMm=list(spectrum_range))
    actions = [dict(fixed, id="a"), dict(driven, id="b", kind="force", value=[1, 0, 0])]
    req = dict(
        parts[0],
        joint=dict(parts[1], bonds=report["bonds"]),
        size=report["size"] if size is None else size,
        minSize=report["minSize"],
        actions=actions,
        assembly=cfg,
    )
    result = json.loads(
        subprocess.check_output(
            [sys.executable, Path(__file__).with_name("study-step.py")],
            input=json.dumps(req),
            text=True,
        )
    )
    for key in ("sources", "grips", "bonds", "mesher"):
        if result[key] != report[key]:
            raise ValueError("changed " + key)
    if size is None:
        np.testing.assert_array_equal(result["cells"], report["cells"])
        np.testing.assert_allclose(
            result["points"], report["points"], rtol=0, atol=1e-10
        )
    elif result["mesh"] == report["mesh"]:
        raise ValueError("unchanged mesh")
    return result


if __name__ == "__main__":
    report = json.loads(Path(sys.argv[1]).read_text())
    for steps in [8, 32, 64]:
        print(
            json.dumps(refine(report, list(map(Path, sys.argv[2:])), steps)), flush=True
        )
