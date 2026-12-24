"""Constants for the documented six-face SIMP comparison only."""

from hashlib import sha256
import json


def case_key(doc):
    (fixed,) = doc["constraints"]
    (force,) = doc["loads"]
    material = doc["material"]
    if (
        fixed["kind"] != "fixed"
        or force["kind"] != "force"
        or force["force"] != [620, 0, 0]
        or material["youngsModulus"] != 196000
        or material["poissonsRatio"] != 0.3
    ):
        raise ValueError("not the 620 N single-material control")
    for x, action in [(0, fixed), (60, force)]:
        (target,) = action["targets"]
        expected = [x, 10, 10, 400]
        (part,) = target["ref"]["name"]
        if part[0] != "brep" or list(map(float, part[2].split(","))) != expected:
            raise ValueError("unexpected control face")
    inputs = [
        doc["builds"]["kernel"],
        material,
        force["force"],
        [level["settings"] for level in doc["levels"]],
    ]
    return sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
