import json, sys, subprocess
from pathlib import Path
from test_step_joint import block


def run(h, law, path, refinements=0, minimum_ratio=0.6, **extra):
    req = dict(
        **block(0),
        size=h,
        minSize=h * minimum_ratio,
        material=dict(youngsModulus=200000, poissonsRatio=0, density=7.85e-9),
        joint=dict(**block(8), faces=[[8, 2, 2, 16]] * 2),
        actions=[
            dict(kind="fixed", id="a", owners=[0], faces=[[0, 2, 2, 16]]),
            dict(
                kind="force",
                id="b",
                owners=[1],
                faces=[[16, 2, 2, 16]],
                value=[80, 0, 0],
            ),
        ],
        assembly=dict(
            interfaceRefinements=refinements,
            path=path,
            maxPenetration=0.01,
            interfaces=extra.pop("interfaces", [law]),
            **extra
        )
    )
    return json.loads(
        subprocess.check_output(
            [sys.executable, str(Path(__file__).with_name("study-step.py"))],
            input=json.dumps(req),
            text=True,
        )
    )


if __name__ == "__main__":
    contact = dict(law="friction", kn=10000, kt=5000, mu=0.2, gap=0)
    bonded = dict(
        contact,
        law="cohesive",
        normal=10,
        shear=8,
        GIc=0.05,
        GIIc=0.1,
        eta=1.5,
        source="synthetic",
    )
    for h in [2, 1.5, 1]:
        for law, path in [
            (
                contact,
                [
                    [-0.001, 0, 0],
                    [-0.001, 0.002, 0],
                    [0.001, 0.002, 0],
                    [-0.001, 0.002, 0],
                ],
            ),
            (bonded, [[d, 0, 0] for d in [0.0009, 0.0018, 0.003, 0.006, 0.011]]),
            (
                dict(bonded, crack=dict(center=[8, 2, 2], radius=1.5)),
                [[d, 0, 0] for d in [0.001, 0.003, 0.006, 0.011]],
            ),
        ]:
            result = run(h, law, path)
            rows = result["history"]
            print(json.dumps(dict(h=h, **result)), flush=True)
            if law == contact:
                assert (
                    abs(rows[0]["force"][0] + 16 * 0.001 / (16 / 200000 + 1 / 10000))
                    < 1e-6
                )
                assert max(map(abs, rows[2]["force"])) < 1e-5
                assert any(rows[1]["slip"]) and min(rows[3]["normalMPa"]) < 0
            else:
                assert abs(rows[-1]["crackArea"] - 16) < 1e-6
                if "crack" not in law:
                    assert abs(rows[0]["force"][0] - 80) < 1e-6
