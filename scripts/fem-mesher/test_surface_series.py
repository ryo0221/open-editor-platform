"""Refine both the volume mesh and interface grid on the rotating ellipsoids."""

import sys, json
from pathlib import Path
import gmsh
from test_elastic_layer import run
from check_surface_series import assess


def trial(folder, fine=False, extra=False):
    folder.mkdir(exist_ok=True)
    reports = []
    levels = (
        ((0.36, 0.14), (0.31, 0.12), (0.275, 0.11), (0.24, 0.1))
        if fine
        else ((0.50, 0.20), (0.46, 0.16), (0.42, 0.12), (0.395, 0.114))
    )
    if extra:
        levels = ((0.26, 0.11), (0.24, 0.1), (0.22, 0.096), (0.21, 0.092))
    for core, layer in levels:
        result = run(
            core,
            E=180,
            fit=True,
            finite=True,
            angle=15,
            ellipsoids=True,
            adaptive=True,
            band=0.002,
            layer=layer,
            full_report=True,
            search_limit=0.102 if extra else 0.115 if fine else 0.19,
        )
        (folder / f"core-{core}.json").write_text(json.dumps(result, allow_nan=False))
        reports.append(result)
        print(core, len(result["history"]), flush=True)
    report = assess(reports, 0.05)
    (folder / "changes.json").write_text(json.dumps(report, allow_nan=False))
    print(report["lastTwoWithinTwoPercent"])


if __name__ == "__main__":
    gmsh.initialize()
    try:
        gmsh.option.setNumber("General.Terminal", 0)
        trial(Path(sys.argv[1]), "--fine" in sys.argv, "--extra" in sys.argv)
    finally:
        gmsh.finalize()
