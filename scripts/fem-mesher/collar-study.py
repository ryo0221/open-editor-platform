"""Alternate compliant cylindrical fixture, independent of rigid-clamp series."""

from importlib import import_module
import json, sys
from pathlib import Path

study = import_module("bore-study").study
if __name__ == "__main__":
    for size in ((1.4, 1, 0.8, 0.73) if "--sweep" in sys.argv else (2, 1.4, 1, 0.7)):
        for rotated in (False, True):
            r = study(
                Path(sys.argv[1]),
                size * (0.65 if "--sweep" in sys.argv else 0.4),
                rotated,
                50000,
                size,
                "--compare" in sys.argv,
                "--sweep" in sys.argv,
            )
            print(json.dumps(dict(r, size=size, rotated=rotated)), flush=True)
