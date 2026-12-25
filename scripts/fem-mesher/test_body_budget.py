"""Exercise actual STEP imports on either side of the joint body limit."""

from test_step_joint import block
from pathlib import Path
import json, sys, subprocess


def chain(source, n):
    E = 210000
    mat = dict(youngsModulus=E, poissonsRatio=0, density=7.85e-9)
    parts = [
        dict(
            **source,
            material=mat,
            placement=dict(rotation=[0, 0, 0, 1], translation=[8 * i, 0, 0])
        )
        for i in range(1, n)
    ]
    request = dict(
        **source,
        size=4,
        minSize=2,
        material=mat,
        tolerance=1e-9,
        iterations=10000,
        joint=dict(
            **parts[0],
            extra=parts[1:],
            bonds=[
                dict(owners=[i, i + 1], faces=[[8 * (i + 1), 2, 2, 16]] * 2)
                for i in range(n - 1)
            ]
        ),
        actions=[
            dict(kind="fixed", id="a", owners=[0], faces=[[0, 2, 2, 16]]),
            dict(
                kind="force",
                id="b",
                owners=[n - 1],
                faces=[[8 * n, 2, 2, 16]],
                value=[80, 0, 0],
            ),
        ]
    )
    p = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("study-step.py"))],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        timeout=180,
    )
    if n > 64:
        assert p.returncode and "body budget" in p.stderr and not p.stdout.strip(), (
            p.stderr,
            p.stdout[:100],
        )
        print(json.dumps(dict(n=n, rejected=True)), flush=True)
        return
    assert p.returncode == 0, p.stderr
    r = json.loads(p.stdout)
    assert len(r["joint"]["peaks"]) == n - 1
    assert abs(r["reaction"][0] + 80) < 1e-5 and abs(r["disp"] - 40 * n / E) < 1e-7
    print(
        json.dumps(
            dict(
                n=n,
                disp=r["disp"],
                reaction=r["reaction"],
                nodes=r["nodes"],
                residual=r["residual"],
            )
        ),
        flush=True,
    )


if __name__ == "__main__":
    source = block(0)
    for n in (63, 64, 65):
        chain(source, n)
