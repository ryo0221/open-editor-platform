"""Shared STEP intake for the CAD and independent solver environments."""

import base64
import math
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory


def number(x):
    return type(x) in (int, float) and math.isfinite(x)


def elastic_constants(material):
    e, nu, rho = (
        material["youngsModulus"],
        material["poissonsRatio"],
        material["density"],
    )
    if not all(map(number, (e, nu, rho))) or not (
        0 < e < 1e12 and -1 < nu < 0.5 and 0 < rho < 1e6
    ):
        raise ValueError("invalid material")
    return e, nu, rho


@contextmanager
def step_files(data):
    with TemporaryDirectory() as folder:
        paths = []
        for side in ("before", "after"):
            payload = base64.b64decode(data[side], validate=True)
            if (
                not payload
                or "sha256:" + sha256(payload).hexdigest() != data["inputs"][side]
            ):
                raise ValueError(f"{side} STEP mismatch")
            path = Path(folder) / (side + ".step")
            path.write_bytes(payload)
            paths.append(path)
        yield paths
