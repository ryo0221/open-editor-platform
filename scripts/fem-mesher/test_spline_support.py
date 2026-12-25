import unittest
import cadquery as cq
from OCP.BRep import BRep_Tool
from OCP.BRepBuilderAPI import BRepBuilderAPI_NurbsConvert, BRepBuilderAPI_MakeFace
from OCP.Geom import Geom_BSplineSurface
from OCP.TColgp import TColgp_Array2OfPnt
from OCP.TColStd import TColStd_Array1OfInteger, TColStd_Array1OfReal
from OCP.gp import gp_Pnt
from curved_corner import solve


class Support(unittest.TestCase):
    def setUp(self):
        c = (
            cq.Workplane()
            .circle(6)
            .extrude(6)
            .intersect(cq.Workplane().box(8, 8, 8, centered=(False, False, False)))
        )
        solid = cq.Workplane().box(20, 20, 20).cut(c).val()
        self.v = min(
            solid.Vertices(), key=lambda v: (v.Center() - cq.Vector(6, 0, 0)).Length
        )
        faces = [f for f in solid.Faces() if f.distance(self.v) < 1e-6]
        self.wall = next(f for f in faces if f.geomType() == "CYLINDER")
        self.planes = [f for f in faces if f.geomType() == "PLANE"]

    def test_rational(self):
        original = solve([self.wall, *self.planes], self.v, 0.6)
        wall = BRepBuilderAPI_NurbsConvert(self.wall.wrapped, True).Shape()
        surface = BRep_Tool.Surface_s(cq.Shape.cast(wall).wrapped)
        spline = cq.Shape.cast(
            BRepBuilderAPI_MakeFace(surface, 1e-7)
            .Face()
            .Oriented(self.wall.wrapped.Orientation())
        )
        result = solve([spline, *self.planes], self.v, 0.6)
        for actual, expected in zip(result[0], original[0]):
            self.assertTrue(float(expected.mid) in actual)
            self.assertLess(float(actual.delta), 1e-9)

    def test_saddle(self):
        knots = TColStd_Array1OfReal(1, 2)
        mult = TColStd_Array1OfInteger(1, 2)
        points = TColgp_Array2OfPnt(1, 2, 1, 2)
        for i in range(2):
            knots.SetValue(i + 1, i)
            mult.SetValue(i + 1, 2)
            for j in range(2):
                points.SetValue(i + 1, j + 1, gp_Pnt(6 + 0.4 * i * j, 2 * i, 2 * j))
        geom = Geom_BSplineSurface(points, knots, knots, mult, mult, 1, 1)

        def face(t):
            return cq.Shape.cast(
                BRepBuilderAPI_MakeFace(geom, 0.0, t, 0.0, t, 1e-7).Face().Reversed()
            )

        center, normals = solve([face(1.0), *self.planes], self.v, 0.6)
        x, y, z = [float(a.mid) for a in center]
        self.assertAlmostEqual(y, 0.6)
        self.assertAlmostEqual(z, 0.6)
        a, b, c = [float(a.mid) for a in normals[-1]]
        self.assertAlmostEqual(x - 0.6 * a, 6 + 0.1 * (y - 0.6 * b) * (z - 0.6 * c))
        self.assertIsNone(solve([face(0.125), *self.planes], self.v, 0.6))

    def test_three_distinct_curved_supports(self):
        knots = TColStd_Array1OfReal(1, 2)
        mult = TColStd_Array1OfInteger(1, 2)
        for i in range(2):
            knots.SetValue(i + 1, i)
            mult.SetValue(i + 1, 2)
        faces = []
        for axis in range(3):
            poles = TColgp_Array2OfPnt(1, 2, 1, 2)
            for i in range(2):
                for j in range(2):
                    p = [0.4 * i * j, 2 * i, 2 * j]
                    poles.SetValue(i + 1, j + 1, gp_Pnt(*(p[axis:] + p[:axis])))
            surface = Geom_BSplineSurface(poles, knots, knots, mult, mult, 1, 1)
            faces.append(cq.Shape.cast(BRepBuilderAPI_MakeFace(surface, 1e-7).Face()))
        vertex = cq.Vertex.makeVertex(0, 0, 0)
        center, normals = solve(faces, vertex, 0.6)
        for x in center:
            self.assertLess(float(x.delta), 1.0e-8)
            self.assertAlmostEqual(float(x.mid), float(center[0].mid))
        for i, normal in enumerate(normals):
            p = [float(v.mid) - 0.6 * float(w.mid) for v, w in zip(center, normal)]
            self.assertAlmostEqual(p[-i], 0.1 * p[1 - i] * p[2 - i])
        self.assertIsNone(solve([faces[0], faces[0], faces[1]], vertex, 0.6))
