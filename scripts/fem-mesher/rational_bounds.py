"""Directed conversion of exact bounds shared by wall and STEP certificates."""

from fractions import Fraction as Q
from math import nextafter, inf


def outward(x, up):
    v = float(x)
    if (up and Q(v) < x) or (not up and Q(v) > x):
        return nextafter(v, inf if up else -inf)
    return v
