import numpy as np


def placement(request):
    """STEP-local to world, quaternion xyzw and millimetres."""
    pose = request.get("placement", dict(rotation=[0, 0, 0, 1], translation=[0, 0, 0]))
    q = np.array(pose["rotation"], float)
    if q.shape != (4,) or not abs(np.linalg.norm(q) - 1) < 1e-7:
        raise ValueError("invalid rotation")
    origin = np.asarray(pose["translation"], dtype=float)
    if origin.shape != (3,) or not np.isfinite(origin).all():
        raise ValueError("invalid translation")
    x, y, z, w = q / np.linalg.norm(q)
    cross = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + 2 * (w * cross + cross @ cross), origin
