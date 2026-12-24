"""Repeat an OCCT fillet job with reversed contours and distributed removal."""

import json
import sys
import tempfile
from pathlib import Path
from importlib import import_module
from wall_study import study

rounding = import_module("round-auto")


def compare(job, minimum):
    if job.get("refit"):
        raise ValueError("edge fillets only")
    runs = []
    for reverse in (False, True):
        for distributed in (False, True):
            row = dict(reverse=reverse, distributedFirst=distributed)
            runs.append(row)
            try:
                result = rounding.run(job, reverse=reverse, distributed=distributed)
                parts = result.get("parts", [result])
                row["parts"] = parts
                with tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "round.step"
                    for part in parts:
                        path.write_text(part.pop("step"), encoding="ascii")
                        part.pop("preview")
                        part.pop("sourceFaces")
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
    results = compare(json.loads(Path(sys.argv[1]).read_text()), float(sys.argv[2]))
    print(json.dumps(results, ensure_ascii=False, allow_nan=False))
    if any(
        row.get("error")
        or any(part["wall"]["status"] != "conditional" for part in row["parts"])
        for row in results
    ):
        sys.exit(1)
