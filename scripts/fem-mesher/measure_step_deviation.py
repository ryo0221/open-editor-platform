"""One local Linux observation per process. Run only on explicit request."""

import argparse
import json
from pathlib import Path
import resource
import sys
import time

from step_deviation import assess
from test_step_deviation import fixtures


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("case", choices=("split", "hole", "boss", "skew"))
    parser.add_argument("accuracy")
    parser.add_argument("budget", type=int)
    args = parser.parse_args()
    if sys.platform != "linux":
        parser.error("Linux ru_maxrss in KiB required")
    d = args.directory
    if not d.exists():
        d.mkdir()
        fixtures(d)
    start = time.perf_counter()
    result = assess(
        d / "flat",
        d / args.case,
        accuracy_mm=args.accuracy,
        tolerance_mm="0.5",
        budget=args.budget,
    )
    elapsed = time.perf_counter() - start
    print(
        json.dumps(
            dict(
                case=args.case,
                elapsedSeconds=elapsed,
                processPeakKiB=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                result=result,
            ),
            allow_nan=False,
        )
    )


if __name__ == "__main__":
    main()
