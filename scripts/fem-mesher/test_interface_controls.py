import unittest
from importlib import import_module

controls = import_module("interface-controls")


class InterfaceControls(unittest.TestCase):
    def test_reversal_and_release(self):
        data = dict(
            model="strips",
            gaps=[0, 0.01],
            length=10,
            E=10000,
            mu=0.3,
            area=2,
            kt=100,
            maxCompression=0.02,
            path=[
                [0.005, 0],
                [0.005, 0.05],
                [0.005, -0.05],
                [0, -0.05],
                [0.015, -0.05],
            ],
        )
        result = controls.evaluate(data)
        rows = result["strips"]
        self.assertAlmostEqual(rows[0][2]["shear"], -1.5)
        self.assertEqual(rows[0][3]["state"], "open")
        self.assertAlmostEqual(rows[1][4]["pressure"], 5)
        self.assertAlmostEqual(
            sum(r["work"] - r["dissipation"] for r in rows[0][:4]), 0
        )
        for patch in [
            dict(gaps=[-0.1]),
            dict(maxCompression=0.001),
            dict(mu=-1),
            dict(path=[[0.001, 0.1]]),
        ]:
            with self.assertRaises(ValueError):
                controls.evaluate(data | patch)

    def test_missing_data(self):
        data = dict(
            model="cantilevers",
            E=70000,
            width=20,
            arm=3,
            crack=20,
            loads=[50, 500],
            GIc=0.3,
            GIIc=0.8,
            eta=1.5,
            source="synthetic",
        )
        for patch in [
            dict(source=""),
            dict(GIc=0),
            dict(loads=[-1, 1]),
            dict(loads=[0, 0]),
        ]:
            with self.assertRaises(ValueError):
                controls.evaluate(data | patch)
        result = controls.evaluate(data)
        self.assertIsNone(result["fatigue"])
        for r in result["results"]:
            self.assertAlmostEqual(r["onsetMultiplier"], 4.193, places=3)


if __name__ == "__main__":
    unittest.main()
