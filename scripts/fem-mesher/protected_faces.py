"""Exact protected-set correspondence. Never infer identity by proximity."""

from math import prod
from itertools import combinations
from surface_deviation import Rectangle
from step_match import identical_faces


def overlap(a, b):
    if not isinstance(a, Rectangle) or not isinstance(b, Rectangle) or a.axes != b.axes:
        return 0
    k = next(i for i in range(3) if i not in a.axes)
    if a.box[k] != b.box[k]:
        return 0
    return prod(
        max(0, min(a.box[i][1], b.box[i][1]) - max(a.box[i][0], b.box[i][0]))
        for i in a.axes
    )


def classify(old, new, faces, exact):
    if not new:
        if any(not isinstance(p, Rectangle) for p in old):
            return "ambiguous", "unverified trimmed correspondence"
        return "missing", "no matching face"
    if any(overlap(a, b) for group in (old, new) for a, b in combinations(group, 2)):
        return "ambiguous", "overlapping candidates"
    if len(old) == len(new) == 1 and (old[0].face, new[0].face) in exact:
        return "same", None
    if any(not isinstance(p, Rectangle) for p in old + new):
        return "ambiguous", "unverified trimmed correspondence"
    if any(p.hole for p in old + new):
        if (
            len(old) == len(new) == 1
            and not old[0].hole
            and new[0].hole
            and old[0].box == new[0].box
        ):
            return "missing", "changed trim"
        return "ambiguous", "unverified trimmed correspondence"
    if any(
        faces[0][a.face - 1].normalAt().dot(faces[1][b.face - 1].normalAt()) <= 0
        for a in old
        for b in new
        if overlap(a, b)
    ):
        return "ambiguous", "opposite orientation"
    # Interior-disjoint rectangles: exact intersection areas in both
    # directions prove equality of the two closed unions.
    for source, target, reason in (
        (old, new, "incomplete coverage"),
        (new, old, "extends outside protection"),
    ):
        if any(sum(overlap(a, b) for b in target) != overlap(a, a) for a in source):
            return ("missing" if source is old else "ambiguous"), reason
    if len(old) > 1 and len(new) > 1:
        return "ambiguous", "many-to-many"
    return "split" if len(new) > 1 else "merge" if len(old) > 1 else "same", None


def protection(models, protected, exact):
    (a, x), (b, y) = models
    faces = (a.Faces(), b.Faces())
    ids = set(protected)
    before = set(range(1, len(x) + 1))
    after = set(range(1, len(y) + 1))
    matches = []

    def record(i, j, kind, reason):
        matches.append(
            dict(before=sorted(i), after=sorted(j), kind=kind, reason=reason)
        )

    for i in sorted(ids - before):
        record([i], [], "missing", "unknown source face")
    todo = ids & before
    # A change elsewhere invalidates the whole-body shortcut. Retain
    # exact face-local evidence without inferring nearest or unique by ID.
    if not exact:
        exact = set()
        for i in todo:
            for j in after:
                if (
                    isinstance(x[i - 1], Rectangle)
                    and isinstance(y[j - 1], Rectangle)
                    and not (x[i - 1].hole or y[j - 1].hole)
                ):
                    continue
                try:
                    identical_faces(faces[0][i - 1], faces[1][j - 1])
                except (ValueError, RuntimeError, KeyError):
                    continue
                exact.add((i, j))
    edges = {
        i: {j for j in after if (i, j) in exact or overlap(x[i - 1], y[j - 1])}
        for i in todo
    }
    while todo:
        src = {min(todo)}
        while True:
            dst = set().union(*(edges[i] for i in src))
            more = {i for i in todo - src if edges[i] & dst}
            if not more:
                break
            src.update(more)
        todo -= src
        old = [x[i - 1] for i in sorted(src)]
        new = [y[j - 1] for j in sorted(dst)]
        if any(overlap(x[k - 1], p) for k in before - ids for p in old + new):
            kind, reason = "ambiguous", "mixed protection"
        else:
            kind, reason = classify(old, new, faces, exact)
        record(src, dst, kind, reason)
    claimed = {j for m in matches for j in m["after"]}
    failed = any(m["reason"] for m in matches)
    return dict(
        protectedBefore=sorted(ids),
        matches=matches,
        allowedBefore=sorted(before - ids),
        allowedAfter=None if failed else sorted(after - claimed),
        faceCounts=[len(x), len(y)],
        verified=not failed,
    )
