"""Reproduce the two-seat comparison and test the harmonic elastic discretization."""
import json
from pathlib import Path
import unittest

import numpy as np

from harmonic_riser import (NOMINAL, X, Y, Z, AREA, E, basis, coordinates,
                            element, stations, solve, replay)
from pressure_split import contrast, transitions, values

ROOT = Path(__file__).parent


class HarmonicRiser(unittest.TestCase):
    def test_element_rigid_motion_and_constant_strain(self):
        # Check geometry interpolation, Cartesian strain gradient and elastic
        # energy independently of the contact solver and reference histories.
        rule = basis(3)
        frames = list(stations(4, NOMINAL))
        for start in [0, 12, 36]:
            x = coordinates(frames[start:start+3], 3)
            k, _ = element(x, rule)
            for axis in (X, Y, Z):
                rigid = np.zeros_like(x)
                rigid[::7] = axis
                for u in (rigid, np.cross(x, axis)):
                    self.assertLess(np.linalg.norm(np.einsum('ij,j->i', k, u.ravel()), np.inf), 1e-4)
            if not start:
                # unit axial strain with both free lateral Poisson contractions
                u = (x*[1., -.3, -.3]).ravel()
                self.assertAlmostEqual(np.einsum('i,ij,j->', u, k, u) / (E*AREA*.125), 1., places=8)

    def test_against_frozen_calculix(self):
        ccx, = [c for c in json.loads((ROOT/'ccx_cycle.json').read_text()) if c['elements']==4608]
        ref = [s['contacts'] for s in ccx['steps']]
        for n, m in [(12, 1), (12, 6), (24, 6), (32, 6), (24, 7)]:
            fields = solve(n, m)
            steps = list(replay(fields, NOMINAL, 16))
            self.assertEqual([s['pressure_kpa'] for s in steps], [s['pressure_kpa'] for s in ccx['steps']])
            rows = [s['contacts'] for s in steps]
            d = contrast(rows, ref)
            if m == 1:  # an under-resolved wall gives the wrong contact states
                self.assertGreater(d['state_differences'], 0)
                self.assertGreater(abs(d['normal_kn']), .1)
                continue
            self.assertEqual(d['state_differences'], 0)
            self.assertEqual(transitions(rows), [7, 26, 39, 58])
            self.assertLess(abs(d['normal_kn']), {12:.007, 24:.002, 32:.001}[n])
            self.assertLess(d['motion_um'], .8)
            if (n, m)==(24, 6):
                self.assertLess(d['shear_kn'], .0005)
                def opening(path):
                    return np.maximum(values(path, 'motion')[:, 1, 2], 0.)

                self.assertLess(np.max(abs(opening(rows)-opening(ref))), 3.5e-8)
                stored = json.loads((ROOT.parents[3]/'web/src/pressure-riser.json').read_text())
                for i, row in enumerate(stored['steps']):
                    self.assertEqual(row[0], steps[i]['pressure_kpa']*1000)
                    expected = [value for contact in ref[i]+rows[i] for value in
                                (contact['normal'], max(0., contact['motion'][2])*1000)]
                    np.testing.assert_allclose(row[1:], expected, rtol=0, atol=1e-6)
                self.assertEqual((d['node'], d['step']), (2, 6))
                # At peak pressure N5 carries no force. Check the vertical
                # equilibrium at N2 with the independently assembled flexibility.
                h, g, p = fields
                self.assertEqual(rows[16][1]['state'], 'open')
                self.assertAlmostEqual(h[2, 2]*1e6, 21.198628, places=4)
                self.assertAlmostEqual(g[2]*1e6, -49.417910, places=4)
                self.assertLess(abs(p[2])*8, 1e-10)
                self.assertLess(np.linalg.norm(h[2,:2]), 1e-11)
                kn = 3e4*E*np.pi*(.08415**4-.07704**4)/4/.5**3
                from_gravity = -g[2]/(h[2, 2]+1/kn)
                self.assertAlmostEqual(rows[16][0]['normal'], from_gravity, places=6)
                self.assertAlmostEqual(rows[16][0]['normal'], 2.330989, places=5)

    def test_radius_and_step_sweep(self):
        q2 = json.loads((ROOT/'solid_cycle.json').read_text())
        for radius in [.16, NOMINAL, .35]:
            case, = [c for c in q2 if c['radius_m']==radius and c['elements']==1440 and not c['breathing']]
            fields = solve(24, 6, radius)
            for count, key in [(16,'base'), (32,'refined')]:
                rows = [s['contacts'] for s in replay(fields, radius, count)]
                self.assertEqual(transitions(rows), case[key]['transitions'])
                self.assertLess(abs(rows[count][1]['motion'][2]*1e3-case[key]['opening_mm']), .0015)


if __name__ == '__main__':
    unittest.main()
