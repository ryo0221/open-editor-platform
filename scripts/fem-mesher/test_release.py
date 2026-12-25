"""Compare controlled recovery with sudden loss of overlap."""

from test_assembly import run
import json

if __name__ == "__main__":
    for h in (2, 1.5, 1):
        law = dict(law="friction", kn=10000, kt=5000, mu=0, gap=0, largeSliding=True)
        for controlled in (True, False):
            path = [[-0.001, 0, 0]]
            if controlled:
                path.extend([[-0.0005, 0, 0], [0, 0, 0]])
            path.append([path[-1][0], 4.2, 0])
            end = run(h, law, path)["history"][-1]
            expected = 16 * 0.001**2 / (2 * 0.00018)
            assert max(end["masterTriangles"]) == -1
            assert abs(end["suppliedWorkNmm"] - expected) < 1e-7
            assert abs(end["returnedWorkNmm"] - expected * controlled) < 1e-7
            assert abs(end["energyGapNmm"] - expected * (not controlled)) < 1e-7
            print(json.dumps(dict(h=h, controlled=controlled, **end)), flush=True)
