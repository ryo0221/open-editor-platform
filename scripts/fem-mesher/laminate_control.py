"""AS4/PEEK static delamination control. Units mm, N, MPa.
NASA/TM-2002-211737 tables 2-5, Appendix B. The reported BK exponent
uses these toughness measurements. Peak loads are comparisons, not fit inputs.
"""

import math

# mode II fraction, initial length, measured Gc, experimental peak, equivalent lever
CASES = (
    (0.0, 32.9, 0.969, 147.11, None),
    (0.2, 33.7, 1.103, 108.09, 109.4),
    (0.5, 34.1, 1.131, 275.35, 44.4),
    (0.8, 31.4, 1.376, 518.66, 28.4),
    (1.0, 39.3, 1.719, 733.96, None),
)
E, B, H, L = 122700.0, 25.4, 1.56, 50.8


def control(flexibility):
    # Two arms for DCB. ENF strain energy combines the split and intact
    # portions, C=(2L^3+3a^3)/(8 E B H^3), for a central point load.
    rigidity = E * B * H**3 / 12
    records = []
    for ratio, initial, measured, peak, lever in CASES:
        if lever is None:
            opening, shear = 1 - ratio, ratio
        else:
            opening, shear = (3 * lever - L) / (4 * L), (lever + L) / L
        levels = []
        for cells, step in ((4, 0.5), (8, 0.25), (16, 0.125)):
            intact = flexibility(cells, L, rigidity, True)

            def compliance(a):
                arm = flexibility(cells, a, rigidity, True)
                return 2 * arm * opening**2, (2 * intact + 3 * arm) * shear**2 / 32

            path = []
            work = 0.0
            for i in range(round(2 / step) + 1):
                a = initial + i * step
                low, high = compliance(a - step), compliance(a + step)
                gi, gii = [(y - x) / (4 * step * B) for x, y in zip(low, high)]
                g = gi + gii
                exact = (
                    (12 * opening**2 + 9 * shear**2 / 16) * a * a / (E * B**2 * H**3)
                )
                if abs(g / exact - 1) > 1e-4:
                    raise ArithmeticError("beam energy release")
                gc = 0.969 + (1.719 - 0.969) * (gii / g) ** 2.284
                p = math.sqrt(gc / g)
                u = p * sum(compliance(a))
                if path:
                    prev = path[-1]
                    work += (p + prev["loadN"]) * (u - prev["travelMm"]) / 2
                else:
                    work = p * u / 2
                path.append(
                    dict(
                        extensionMm=a - initial,
                        loadN=p,
                        travelMm=u,
                        GI=gi * p * p,
                        GII=gii * p * p,
                        criticalNPerMm=gc,
                        measuredGcLoadN=math.sqrt(measured / g),
                        energyResidualNmm=work - p * u / 2 - B * (a - initial) * gc,
                    )
                )
            levels.append(dict(cells=cells, stepMm=step, path=path))
        changes = [
            abs(x["path"][0]["loadN"] / y["path"][0]["loadN"] - 1)
            for x, y in zip(levels, levels[1:])
        ]
        onset = levels[-1]["path"][0]["loadN"]
        records.append(
            dict(
                modeII=ratio,
                initialMm=initial,
                leverMm=lever,
                measuredGc=measured,
                experimentalPeakN=peak,
                onsetN=onset,
                relativeDifference=onset / peak - 1,
                changes=changes,
                levels=levels,
                converged=max(changes) <= 0.02,
                structuralLimitN=None,
                safety=None,
            )
        )
    return dict(
        source="https://ntrs.nasa.gov/citations/20020053651",
        material="AS4/PEEK",
        longitudinalMPa=E,
        widthMm=B,
        armMm=H,
        halfSpanMm=L,
        eta=2.284,
        scope="NGSolve Euler-Bernoulli arms, straight front, constant resistance. Equilibrium path, no dynamics or fatigue. Compare computed initiation with published maxima.",
        cases=records,
    )
