import csv
import io
import json
import unittest

from compare import INPUT, samples, compare


def snapshot():
    def step(pa):
        return dict(pressurePa=pa, contacts=[
            dict(nodeId=5, gapId=2, normal=[0, 0, 1], normalKn=3, openingM=0)
        ])
    return dict(stepsPerLeg=2, cycles=1, steps=[step(p) for p in [100, 150, 200, 150, 100]])


def export(data):
    return json.dumps(data).encode()


def readings(*rows):
    stream = io.StringIO()
    csv.writer(stream).writerows([INPUT, *rows])
    stream.seek(0)
    return stream


class Pairing(unittest.TestCase):
    def setUp(self):
        self.data = snapshot()
        self.data['bendOpeningStudy'] = snapshot()
        alt = self.data['bendOpeningStudy']['steps'][3]['contacts'][0]
        alt.update(normalKn=0, openingM=.0001)
        self.grid = samples(export(self.data))
        self.keys = list(self.grid)

    def test_return_is_distinct_from_outbound_and_zero_is_observed(self):
        self.assertEqual(self.keys[1][-1], self.keys[3][-1])
        self.assertEqual(self.keys[3][3], 'return')
        rows = compare(self.grid, readings(
            (*self.keys[1], '', '', ''), (*self.keys[3], 151, 0, .04)), 1)
        self.assertEqual(len(rows), 4)
        self.assertEqual(rows[0][-1], 3)
        self.assertEqual(rows[1][-1], 0)
        self.assertAlmostEqual(rows[3][-1], .06)

    def test_incomplete_or_ambiguous_inputs_are_rejected(self):
        a = self.keys[1]
        valid = (*a, 150, 0, '')
        for row in [(*a, 151, 0, ''), (*a, 150, '', ''), (*a, '', 5, ''),
                    (*a, 150, -1, ''), (*a, 150, 'nan', ''), (*a, 150, '', 'inf'),
                    (*a[:3], 'return', *a[4:], 150, 0, ''),
                    ('other', *valid[1:]), (*valid, 'unlabelled')]:
            with self.subTest(row=row), self.assertRaises(ValueError):
                compare(self.grid, readings(row), 0)
        for data in [readings(valid, valid), readings((*a, '', '', ''))]:
            with self.assertRaises(ValueError):
                compare(self.grid, data, 0)

    def test_mismatched_faces_and_grids_are_rejected(self):
        for change in ['pressure', 'normal', 'duplicate', 'length']:
            d = snapshot()
            d['bendOpeningStudy'] = snapshot()
            steps = d['bendOpeningStudy']['steps']
            if change == 'pressure':
                steps[1]['pressurePa'] += 1
            elif change == 'normal':
                steps[2]['contacts'][0]['normal'][2] = -1
            elif change == 'duplicate':
                steps[1]['contacts'] *= 2
            else:
                steps.pop()
            with self.subTest(change=change), self.assertRaises(ValueError):
                samples(export(d))

    def test_base_only(self):
        grid = samples(export(snapshot()))
        key = next(iter(grid))
        result = compare(grid, readings((*key[:-1], '100', 100, 3, '')), 0)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0][-1], 0)
        with self.assertRaises(ValueError):
            compare(grid, readings((*key[:-1], '101', 100, 3, '')), 0)


if __name__ == '__main__':
    unittest.main()
