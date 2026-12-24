"""Repeat an OCCT fillet job with reversed contours and distributed removal."""

import argparse
import math
import json
import sys
import tempfile
from pathlib import Path
from importlib import import_module
from wall_study import study

rounding = import_module("round-auto")


def compare(
    job, minimum, *, volume_tol=None, area_tol=None, radius_tol=None, design_volume=None
):
    for value in (volume_tol, area_tol, radius_tol, design_volume):
        if value is not None and (not math.isfinite(value) or value < 0):
            raise ValueError("invalid tolerance or design volume")
    if design_volume == 0:
        raise ValueError("positive design volume required")
    runs = []
    for reverse in (False, True):
        for distributed in (False, True):
            row = dict(reverse=reverse, distributedFirst=distributed)
            row["orderKind"] = (
                "face assembly" if job.get("refit") else "fillet contours"
            )
            runs.append(row)
            try:
                result = rounding.run(job, reverse=reverse, distributed=distributed)
                parts = result.get("parts", [result])
                row["parts"] = parts
                if design_volume is not None:
                    row["originalFraction"] = result["original"] / design_volume
                    row["reloadedFraction"] = result["volume"] / design_volume
                if sum(p["stepAudit"]["protectedTriangles"] for p in parts) != len(
                    set(job["protected"])
                ):
                    raise ValueError("protected triangle count changed")
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "round.step"
                    for part in parts:
                        path.write_text(part.pop("step"), encoding="ascii")
                        part.pop("preview")
                        part.pop("sourceFaces", None)
                        audit = part["stepAudit"]
                        # Caller tolerances may tighten, never relax, the export checks.
                        for key, requested in (
                            ("volumeToleranceMm3", volume_tol),
                            ("areaToleranceMm2", area_tol),
                            ("radiusToleranceMm", radius_tol),
                        ):
                            if requested is not None:
                                audit[key] = min(audit[key], requested)
                        audit["withinTolerance"] = (
                            audit["volumeErrorMm3"] <= audit["volumeToleranceMm3"]
                            and audit["maxAreaErrorMm2"] <= audit["areaToleranceMm2"]
                            and audit["shells"] == audit["expectedShells"]
                            and (
                                "reloadedRadiusDepth" in part
                                if job.get("refit")
                                else not part["edges"]
                                or part["minimumCylinderRadius"]
                                >= part["radius"] - audit["radiusToleranceMm"]
                            )
                        )
                        part["wall"] = study(
                            path,
                            dict(
                                minimumMm=minimum,
                                conversionMm=0,
                                numericalMm=0,
                                manufacturingMm=0,
                                oblique=False,
                            ),
                        )
            except ValueError as error:
                row["error"] = str(error)
    return runs


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("job", type=Path)
    parser.add_argument("minimum", type=float)
    parser.add_argument("--volume-tol", type=float, help="mm³ per body")
    parser.add_argument("--area-tol", type=float, help="mm² per protected triangle")
    parser.add_argument("--radius-tol", type=float, help="mm for cylindrical fillets")
    parser.add_argument("--design-volume", type=float, help="mm³ before optimization")
    args = vars(parser.parse_args())
    results = compare(json.loads(args.pop("job").read_text()), **args)
    print(json.dumps(results, ensure_ascii=False, allow_nan=False))
    if any(
        row.get("error")
        or any(
            not part["stepAudit"]["withinTolerance"]
            or part["wall"]["status"] != "conditional"
            for part in row["parts"]
        )
        for row in results
    ):
        sys.exit(1)
