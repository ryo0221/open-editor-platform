"""Replay the stepped double-seat spring fixture at one additional mesh size."""

import argparse
import base64, hashlib, json, subprocess, sys
from pathlib import Path
import numpy as np


def extra(step, editor, size=None, compare=False, guarded=False):
    data = Path(step).read_bytes()
    report = json.loads(Path(editor).read_text())
    a, b = report["levels"][-2:]
    cubic = "三次変位" in report.get("builds", {}).get("mesher", "")
    if size is None:
        size = 0.75 if cubic else 0.6
    if (
        report["material"]["youngsModulus"] != 196000
        or report["material"]["poissonsRatio"] != 0.3
        or b["settings"]["size"] != (0.8 if cubic else 0.73)
    ):
        raise ValueError("expected stepped 100 N control")
    request = dict(
        bytes=base64.b64encode(data).decode(),
        hash="sha256:" + hashlib.sha256(data).hexdigest(),
        size=size,
        refineFixedRim=cubic,
        displacementOrder=3 if cubic else 2,
        minSize=size * 0.65,
        material=report["material"],
        tolerance=1e-9,
        iterations=10000,
        placement=dict(rotation=[0, 0, 2**-0.5, 2**-0.5], translation=[20, 10, 5]),
        actions=[
            dict(
                id="seat",
                kind="fixed",
                faces=[[13, 16, 6.5, 18 * np.pi], [13, 16, 9.5, 27 * np.pi]],
            ),
            dict(id="load", kind="force", value=[0, 0, -100], faces=[[6, 20, 8, 120]]),
        ],
        collar=50000,
        sweepZ=True,
        compare=compare,
        guardedBoundary=guarded,
    )
    result = json.loads(
        subprocess.check_output(
            [sys.executable, Path(__file__).with_name("study-step.py")],
            input=json.dumps(request),
            text=True,
        )
    )
    np.testing.assert_allclose(result["reaction"], [0, 0, 100], atol=1e-5)
    np.testing.assert_allclose(
        np.add(result["appliedMoment"], result["reactionMoment"]), 0, atol=1e-5
    )
    np.testing.assert_allclose(
        sorted(result["collarSpans"].values()), [[0, 3], [3, 6]], atol=1e-5
    )
    if compare:
        return result
    values = [
        [r["metrics"]["max-von-mises"], r["trace"][4], r["metrics"]["max-displacement"]]
        for r in (a, b)
    ]
    values.append([result["vm"], result["trace"][4], result["disp"]])
    diff = abs(np.diff(values, axis=0) / np.array(values[1:]))
    return dict(
        values=values,
        changes=diff.tolist(),
        withinTwoPercent=bool(np.max(diff) <= 0.02),
        extra=result,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("step")
    parser.add_argument("editor")
    parser.add_argument("--size", type=float)
    parser.add_argument("--guarded", action="store_true")
    parser.add_argument(
        "--compare",
        action="store_true",
        help="Return the full solution including boundary trials at this mesh size",
    )
    print(json.dumps(extra(**vars(parser.parse_args())), allow_nan=False))
