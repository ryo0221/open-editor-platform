"""Display tessellation only. Never feed these triangles into certification."""


def preview(shape):
    vertices, triangles = shape.tessellate(0.025, 0.2)
    if 0 < len(triangles) <= 60000:
        return dict(vertices=[p.toTuple() for p in vertices], triangles=triangles)
    return None
