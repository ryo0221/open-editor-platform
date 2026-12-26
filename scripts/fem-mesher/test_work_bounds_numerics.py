"""What the bounds rest on: the balance of the stress, also after an unfinished solve.

Gmsh/NGSolve environment.
"""

from pathlib import Path
import tempfile
import unittest
import gmsh as g
import numpy as np
import work_bounds as wb

E, NU = 196000.0, 0.3
PULL, TWIST = ([620, 0, 0], [0, 0, 0]), ([0, 0, 0], [6200, 0, 0])
SHEAR = ([0, 620, 0], [0, 0, 0])


def mesh(folder, size, shape="box", at=(0, 0, 0)):
    """A quadratic mesh of a body along x, clamped at its start and loaded at its end."""
    path = Path(folder) / f"{shape}-{size}-{at[0]}.msh"
    g.initialize()
    try:
        g.option.setNumber("General.Terminal", 0)
        if shape == "box":
            g.model.occ.addBox(*at, 30, 12, 8)
        else:
            g.model.occ.addCylinder(*at, 30, 0, 0, 5)
        g.model.occ.synchronize()
        ends = {}
        for _, tag in g.model.getEntities(2):
            g.model.addPhysicalGroup(2, [tag], tag)
            ends[round(g.model.occ.getCenterOfMass(2, tag)[0] - at[0], 6)] = tag
        g.model.addPhysicalGroup(3, [1])
        g.option.setNumber("Mesh.MeshSizeMax", size)
        g.option.setNumber("Mesh.MeshSizeMin", size)
        g.option.setNumber("Mesh.MshFileVersion", 2.2)
        g.model.mesh.generate(3)
        g.model.mesh.setOrder(2)
        g.write(str(path))
        return path, [ends[0.0]], [ends[30.0]]
    finally:
        g.finalize()


class Balance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.folder.cleanup)
        cls.path, *cls.ends = mesh(cls.folder.name, 4)
        cls.body = wb.straight_body(cls.path, *cls.ends)
        cls.centre, cls.loads = wb.tractions(cls.body, dict(pull=PULL, shear=SHEAR, twist=TWIST))
        cls.c = wb.compliance(E, NU)

    def test_stresses_carry_no_body_force(self):
        # The pushed basis meets the conditions of its own tetrahedron, not only the reference's.
        p = self.body.xyz[self.body.tets[:20]]
        F = np.swapaxes(p[:, 1:] - p[:, :1], 1, 2) @ np.linalg.inv(
            (wb.REFERENCE[1:] - wb.REFERENCE[0]).T
        )
        for corners, push in zip(p, wb.pushed(F)):
            own = wb.conditions(corners).reshape(wb.CONDITIONS, -1)
            stress = np.einsum("ab,ivbp->ivap", push, wb.BASIS).reshape(wb.VALUES, -1)
            self.assertLess(np.abs(own @ stress).max(), 1e-12 * np.abs(stress).max())

    def test_any_forces_are_brought_into_balance(self):
        rng = np.random.default_rng(1)
        body = self.body
        load = np.zeros((len(body.faces), 9, 1))
        load[body.loaded] = rng.normal(size=(body.loaded.sum(), 9, 1))
        forces = rng.normal(size=(len(body.tets), 36, 1))
        closed = forces + wb.Tree(body).route(forces, load)
        total = np.zeros_like(load)
        np.add.at(total, body.of_tet, closed.reshape(-1, 4, 9, 1))
        size = np.abs(closed).max()
        self.assertLess(np.abs(total - load)[~body.clamped].max(), 1e-11 * size)
        nodal = closed.reshape(-1, 12, 3)
        points = body.points[body.of_tet].reshape(-1, 12, 3)
        self.assertLess(np.abs(nodal.sum(axis=1)).max(), 1e-11 * size)
        self.assertLess(np.abs(np.cross(points, nodal).sum(axis=1)).max(), 1e-9 * size)

    def test_an_unfinished_solve_still_gives_an_upper_bound(self):
        best, checks, _ = wb.upper_bounds(self.body, self.loads, self.centre, self.c)
        self.assertLess(checks["closure"].max(), 1e-8)
        self.assertLess(checks["rounding"].max(), wb.GUARD / 100)
        for enough in (0.3, 1e-1, 1e-3, 1e-5):
            work, checks, _ = wb.upper_bounds(self.body, self.loads, self.centre, self.c, enough)
            self.assertTrue((work >= best * (1 - 1e-9)).all(), enough)
            # Without the second stress the energy falls below the value it has to bound.
            open_ = work / (1 + checks["closure"] / 2) ** 2
            self.assertTrue((open_ < best).all(), enough)


if __name__ == "__main__":
    unittest.main()
