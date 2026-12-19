"""Free opening of one 90-degree elbow, independently of the supported riser.

Units: m, kN, kPa. Apply 1 MPa on the bore plus the closed end thrust.
No support, second elbow, gravity, Piping or coupled history enters the fit.
"""
import json
import sys
import numpy as np

from solid_cycle import fields


def opening(n, sectors, radius):
    xyz, grid, disp, *_ = fields(n, sectors, radius, breathing=True, single=True)
    # Symmetric metrology windows 0.50–0.75 m from the virtual corner.
    # Fit across rings rather than using the rotation of a single end face.
    points = xyz[grid].mean(axis=(1, 2))
    motion = disp[grid].mean(axis=(1, 2))

    def slope(axial, transverse, mask):
        s = points[mask, axial]
        v = motion[mask, transverse]
        return np.polyfit(s, v, 1)[0]

    # A rotation about +Y moves +X toward -Z and +Z toward +X.
    # Subtract the inlet rotation in case the inlet changes orientation.
    lo = (points[:, 0] >= .25-1e-10) & (points[:, 0] <= .50+1e-10)
    hi = (points[:, 2] >= .50-1e-10) & (points[:, 2] <= .75+1e-10)
    rotation = slope(2, 0, hi) + slope(0, 2, lo)
    assert np.max(abs(motion[:, 1])) < 1e-9
    return dict(radius_m=radius, elements=4*n*sectors,
                micro_rad_per_mpa=round(float(rotation*1e6), 6))


if __name__ == '__main__':
    cases = []
    for n, sectors in [(8, 16), (12, 32)]:
        for r in [.16, .2286, .35]:
            result = opening(n, sectors, r)
            print(result, file=sys.stderr, flush=True)
            cases.append(result)
    print(json.dumps(cases, indent=2, allow_nan=False))
