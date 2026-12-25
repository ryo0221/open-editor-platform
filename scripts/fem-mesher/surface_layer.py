"""Material quadrature on a moving rigid body against a stationary OCC solid."""

import numpy as np
import gmsh
from scipy.spatial.transform import Rotation
from contact_search import closest, require, surfaces


class Layer:
    def __init__(self, m, solids, body, R, O, pivot, axis, cfg, count):
        self.m, self.R, self.O, self.axis, self.pivot = m, R, O, axis, pivot
        self.fixed = solids[1 - body]
        self.low, self.high = np.array(m.getBoundingBox(*self.fixed)).reshape(2, 3)
        self.depth, self.kn, self.kt, self.mu, h = [
            float(cfg[k]) for k in ("layerMm", "kn", "kt", "mu", "sizeMm")
        ]
        require(
            0 < self.depth < 1e4
            and 0 < self.kn < 1e10
            and 0 < self.kt < 1e10
            and 0 <= self.mu <= 2
            and 0 < h < 1e5,
            "layer dimensions",
        )
        moving = surfaces(m, solids[body])
        require(count > 0, "empty pose history")
        require(
            sum(m.occ.getMass(2, t) for t in moving) / h**2
            < max(4000, min(7200, 100000 / count)),
            "layer size",
        )
        for k in ("Mesh.MeshSizeMin", "Mesh.MeshSizeMax"):
            gmsh.option.setNumber(k, h)
        gmsh.option.setNumber("Mesh.ElementOrder", 1)
        gmsh.option.setNumber("Mesh.MeshOnlyVisible", 1)
        m.setVisibility(m.getEntities(), 0)
        m.setVisibility([solids[body]], 1, recursive=True)
        m.mesh.generate(2)
        tags, xyz, _ = m.mesh.getNodes()
        points = dict(zip(tags, xyz.reshape(-1, 3)))
        weights = {}
        facets = []
        for t in moving:
            tri = m.mesh.getElementsByType(2, t)[1].reshape(-1, 3)
            facets.extend(tri)
            require(len(tri) > 0, "unmeshed layer face")
            a, b, c = np.array([[points[i] for i in row] for row in tri]).transpose(
                1, 0, 2
            )
            ar = np.linalg.norm(np.cross(b - a, c - a), axis=1)
            require(min(ar) > 0, "degenerate layer")
            ar *= m.occ.getMass(2, t) / (3 * ar.sum())
            for i, w in zip(tri.ravel(), np.repeat(ar, 3)):
                weights[i] = weights.get(i, 0) + w
        require(0 < len(weights) * count <= 120000, "layer budget")
        numbering = {tag: i for i, tag in enumerate(weights)}
        self.triangles = np.array([[numbering[tag] for tag in row] for row in facets])
        self.x = np.array([points[i] for i in weights])
        self.w = np.array(list(weights.values()))
        self.old = {}
        self.work = self.released = 0.0
        self.previous = None
        m.mesh.clear()
        m.setVisibility(m.getEntities(), 1)

    def advance(self, pose, distance):
        require(distance > 1e-7, "overlapping or touching rigid cores")
        shift = self.R.T @ pose[:3]
        rot = Rotation.from_rotvec(self.axis * np.deg2rad(pose[3]))
        arms = rot.apply(self.x - self.pivot)
        x = arms + self.pivot + shift
        delta = pose - self.previous if self.previous is not None else pose * 0
        require(abs(delta[3]) <= 15, "rotation increment")
        self.previous = pose
        if hasattr(self, "elastic"):
            pad = self.depth + 2 * self.elastic.limit
            candidates = np.flatnonzero(
                ((x >= self.low - pad) & (x <= self.high + pad)).all(axis=1)
            )
            return self.elastic.advance(self, pose, rot, x, arms, candidates)
        candidates = np.flatnonzero(
            ((x >= self.low - self.depth) & (x <= self.high + self.depth)).all(axis=1)
        )
        states = {}
        force = np.zeros(3)
        torque = np.zeros(3)
        sites = []
        stored = 0.0
        for i in candidates:
            tag = self.m.occ.addPoint(*x[i])
            try:
                d, p, q = closest(self.m, (0, tag), self.fixed)
            finally:
                self.m.occ.remove([(0, tag)])
            if d >= self.depth:
                continue
            require(
                d > 1e-7 and abs(np.linalg.norm(p - q) - d) < 1e-6 * d, "projection"
            )
            normal = (p - q) / np.linalg.norm(p - q)
            pressure = self.kn * (self.depth - d)
            trial = np.zeros(3)
            if i in self.old:
                n, e, _, arm = self.old[i]
                # Shortest rotation transports elastic slip between tangent planes.
                v = np.cross(n, normal)
                require(n @ normal > 0, "normal jump")
                trial = (
                    e + np.cross(v, e) + np.cross(v, np.cross(v, e)) / (1 + n @ normal)
                )
                dx = self.R.T @ delta[:3] + np.cross(
                    self.axis * np.deg2rad(delta[3]), (arm + arms[i]) / 2
                )
                trial += dx - normal * (dx @ normal)
            length = np.linalg.norm(trial)
            cap = self.mu * pressure / self.kt
            slip = length > cap
            elastic = trial * (cap / length) if slip else trial
            self.work += self.w[i] * self.mu * pressure * max(0, length - cap)
            energy = (
                self.w[i] * (pressure**2 / self.kn + self.kt * (elastic @ elastic)) / 2
            )
            stored += energy
            states[i] = (normal, elastic, energy, arms[i])
            f = self.w[i] * (pressure * normal - self.kt * elastic)
            force += f
            torque += np.cross(arms[i], f)
            sites.append(
                dict(
                    id=int(i),
                    pointMm=(self.R @ x[i] + self.O).tolist(),
                    areaMm2=self.w[i],
                    pressureMPa=pressure,
                    shearMPa=self.kt * np.linalg.norm(elastic),
                    slip=bool(slip),
                )
            )
        self.released += sum(self.old[i][2] for i in self.old.keys() - states.keys())
        self.old = states
        return dict(
            sites=sites,
            forceN=(self.R @ force).tolist(),
            momentNmm=(self.R @ torque).tolist(),
            storedNmm=stored,
            frictionNmm=self.work,
            departingSampleEnergyNmm=self.released,
            safety=None,
        )
