"""Constants for the documented six-face SIMP comparison only."""

from hashlib import sha256
import json
import numpy as np
from step_placement import placement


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
    rotation, origin = placement(doc)
    for x, action in [(0, fixed), (60, force)]:
        (target,) = action["targets"]
        expected = rotation @ [x, 10, 10] + origin
        (part,) = target["ref"]["name"]
        face = list(map(float, part[2].split(",")))
        if (part[0] != "brep" or len(face) != 4 or face[3] != 400
                or not np.allclose(face[:3], expected, rtol=0, atol=1e-6)):
            raise ValueError("unexpected control face")
    inputs = [
        doc["builds"]["kernel"],
        material,
        force["force"],
        [level["settings"] for level in doc["levels"]],
    ]
    if not (np.array_equal(rotation, np.eye(3)) and not origin.any()):
        inputs.append(doc["placement"])
    return sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
