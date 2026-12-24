"""Separate straight-sided geometry control for the uniform tension benchmark."""

from pathlib import Path
import json, sys, hashlib, base64, subprocess


def request(folder, h):
    y = 3.8884126

    def face(x):
        return [x, y, y, 64]

    def part(i):
        data = (folder / f"joint{i}0.step").read_bytes()
        return dict(
            hash="sha256:" + hashlib.sha256(data).hexdigest(),
            bytes=base64.b64encode(data).decode(),
            material=dict(
                youngsModulus=105000 if i else 210000, poissonsRatio=0, density=7.85e-9
            ),
        )

    return dict(
        **part(0),
        size=h,
        minSize=0.15 * h,
        iterations=10000,
        tolerance=1e-9,
        sweepX=True,
        joint=dict(
            **part(1),
            extra=[
                dict(
                    **part(0),
                    placement=dict(rotation=[0, 0, 0, 1], translation=[40, 0, 0]),
                )
            ],
            bonds=[
                dict(owners=[i, i + 1], faces=[face(20 * (i + 1))] * 2)
                for i in range(2)
            ],
        ),
        actions=[
            dict(id="a", kind="fixed", faces=[face(0)], owners=[0]),
            dict(id="b", kind="force", faces=[face(60)], owners=[2], value=[500, 0, 0]),
        ],
    )


if __name__ == "__main__":
    for h in [4, 2.8284271247, 2]:
        r = json.loads(
            subprocess.check_output(
                [sys.executable, str(Path(__file__).with_name("study-step.py"))],
                input=json.dumps(request(Path(sys.argv[1]), h)),
                text=True,
            )
        )
        print(json.dumps(r), flush=True)
