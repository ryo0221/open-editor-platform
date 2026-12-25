"""First resolved loss of stiffness along a single proportional grip path."""

import numpy as np


def assess(rows, machine=None):
    result = dict(
        scope="scalar proportional force control, sampled path",
        unstableFractureN=None,
        safety=None,
    )
    if machine is not None and not (
        type(machine) in (int, float) and 0 <= machine <= 1e15
    ):
        raise ValueError("machine stiffness")
    u = np.array([r["displacement"] for r in rows], float)
    w = np.array([r["rotation"] for r in rows], float)
    s = np.linalg.norm(u, axis=1)
    if len(s) < 4 or s[-1] <= 0 or np.any(np.diff(s) <= 0):
        return result
    axis = u[-1] / s[-1]
    spin = w[-1] / s[-1]
    if not (
        np.allclose(u, s[:, None] * axis, rtol=1e-9, atol=1e-12)
        and np.allclose(w, s[:, None] * spin, rtol=1e-9, atol=1e-12)
    ):
        return result
    # Work conjugate to the scalar control includes moment times grip rotation.
    reaction = np.array([axis @ r["force"] + spin @ r["moment"] for r in rows])
    if not np.isfinite(reaction).all() or reaction.max() <= 0:
        return result
    # Locate a change of sampled signs, without treating the interval as
    # a proof of a unique continuum bifurcation.
    modes = [
        ((row.get("directionalWork") or {}).get("spectrum") or {}).get("status")
        for row in rows
    ]
    if "negative witness" in modes:
        j = modes.index("negative witness")
        result["firstNegativeMode"] = dict(
            index=j,
            travelMm=float(s[j]),
            generalizedN=float(reaction[j]),
            previousPositiveTravelMm=(
                float(s[j - 1])
                if j and modes[j - 1] == "positive lower estimate"
                else None
            ),
        )
    dq = np.diff(reaction)
    eps = 1e-7 * reaction.max()
    result.update(
        travelMm=s.tolist(),
        generalizedN=reaction.tolist(),
        secantNPerMm=(dq / np.diff(s)).tolist(),
    )
    if machine is not None:
        # Piecewise-linear reduced path: potential curvature is dQ/ds + K_machine.
        # A zero curvature is neutral; never infer a 3D eigenmode from this test.
        curvature = dq / np.diff(s) + machine
        threshold = eps / np.diff(s)
        loss = np.flatnonzero(curvature < -threshold)
        result["machine"] = dict(
            stiffnessNPerMm=machine,
            curvatureNPerMm=curvature.tolist(),
            neutralIntervals=np.flatnonzero(abs(curvature) <= threshold).tolist(),
            negativeInterval=None,
        )
        if len(loss):
            j = int(loss[0])
            result["machine"].update(
                negativeInterval=s[j : j + 2].tolist(),
                sampledLimitN=(
                    float(reaction[j])
                    if j and curvature[j - 1] > threshold[j - 1]
                    else None
                ),
            )
    for i in range(1, len(dq)):
        if dq[i - 1] > eps and dq[i] < -eps:
            result.update(
                firstTurningPointN=float(reaction[i]),
                index=i,
                neighborTravelMm=[float(s[i - 1]), float(s[i + 1])],
                damageAtPeak=max(rows[i]["damage"]),
                growthAreaAtPeak=rows[i]["growthArea"],
            )
            break
    return result


def uniform_mode_i(area, compliance, kn, strength, toughness, machine=None):
    """Scalar bilinear interface in series with elastic bars, no crack or shear.

    compliance is grip travel per unit traction of the bars alone. machine
    is actuator stiffness in N/mm, None for imposed grip displacement.
    """
    values = [area, compliance, kn, strength, toughness]
    if machine is not None:
        values.append(machine)
    if not all(np.isfinite(x) and x > 0 for x in values):
        raise ValueError("positive finite parameters")
    onset = strength / kn
    final = 2 * toughness / strength
    if final <= onset:
        raise ValueError("invalid softening law")
    softening = -strength / (final - onset)
    series = 1 / (compliance + (0 if machine is None else area / machine))
    # Second variation with respect to opening at fixed actuator travel.
    tangent = area * (series + softening)
    return dict(
        scope="uniform scalar mode I only",
        forceControlledLimitN=area * strength,
        peakGripTravelMm=onset + compliance * strength,
        postPeakOpeningStiffnessNPerMm=tangent,
        stableAtImposedTravel=tangent > 0,
        safety=None,
    )
