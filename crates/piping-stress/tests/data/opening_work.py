"""Transfer one independently computed elbow rotation to the two-bend frame.

Apply virtual work to the eight chords of each turn. The extra free motion
of a downstream point is the sum of rotation x lever about each midpoint.
"""
import json
from pathlib import Path
import numpy as np

from pressure_bend import E, I, R, SEATS, advance, flexibility, geometry, influence


def response(rate, radius=R):
    points, edges, bends = geometry(8, radius)
    lengths = np.linalg.norm(np.diff(points, axis=0), axis=1)
    kn = 3e4*E*I/np.array([lengths[0], lengths[1:].sum()])**3
    c, g = influence(points)
    twice, weight = influence(points, 1.+bends)
    dx = np.zeros(6)
    for edge, axis in ((2, [0., 1., 0.]), (3, [1., 0., 0.])):
        use = (edges == edge) & bends
        centre = np.average(((points[:-1]+points[1:])/2)[use], axis=0, weights=lengths[use])
        dx[3:] += rate*1e-6*np.cross(axis, SEATS[1]-centre)
    return c, g, twice, weight, kn, dx


def transfer(rate, count=16):
    c, g, twice, weight, kn, dx = response(rate)
    offset = np.zeros((2, 3))
    for i in range(4*count+1):
        phase = i % (2*count)
        p = 100 + 7900*min(phase, 2*count-phase)/count
        dk = flexibility(p) - 1
        free = g + dk*(weight-g) + dx*p/1000
        seats = advance(p, offset, c + dk*(twice-c), free, kn)
        yield dict(pressure_kpa=p, contacts=seats)


if __name__ == '__main__':
    rates = json.loads(Path(__file__).with_name('elbow_opening.json').read_text())
    rate, = [r['micro_rad_per_mpa'] for r in rates if r['radius_m']==R and r['elements']==1536]
    print('[')
    print(',\n'.join(json.dumps(row, allow_nan=False) for row in transfer(rate)))
    print(']')
