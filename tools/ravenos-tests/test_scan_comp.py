# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for the maths of klippy/extras/raven_scan_comp.py (Beacon scan compensation) with made-up beds. Run on the PC:
#   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import math
import os
import random
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_scan_comp", os.path.join(RAVENOS, "klippy", "extras", "raven_scan_comp.py"))
sc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sc)

AREA = ((30., 30.), (270., 270.))


def bed(x, y):
    """The real bed: tilted 0.1 mm per 100 mm in X, a 0.15 mm bow in the middle."""
    return 0.001 * x - 0.0005 * y + 0.15 * math.sin(math.pi * x / 300) * math.sin(math.pi * y / 300)


def scan_error(x, y):
    """What the Beacon sees wrong: magnets under the sheet every 60 mm."""
    return 0.04 * math.cos(2 * math.pi * x / 60) * math.cos(2 * math.pi * y / 60)


def run(offset, texture=0., stripes=0., faulty=(), seed=1):
    """Measure a made-up bed like the module does; returns (plan, comp)."""
    rnd = random.Random(seed)
    g = sc.plan(AREA[0], AREA[1], offset, 10., 8.)
    touch = [[None] * g['nx'] for _ in range(g['ny'])]
    scan = [[None] * g['nx'] for _ in range(g['ny'])]
    for is_touch, ix, iy, hx, hy in g['actions']:
        if is_touch:
            # a textured sheet: the nozzle lands on a peak at some points
            touch[iy][ix] = bed(hx, hy) + (texture if rnd.random() < .3 else 0.)
        else:
            cx, cy = hx + offset[0], hy + offset[1]
            if any(a < cx < b and c < cy < d for a, b, c, d in faulty):
                continue
            line = iy if g['primary'] == 'x' else ix
            scan[iy][ix] = bed(cx, cy) - scan_error(cx, cy) + (stripes if line % 2 else -stripes)
    scan = sc.fill_gaps(scan)
    return g, sc.compensation(touch, scan, g)[3]


def worst_after(g, comp, offset, skip=()):
    """A later scan (no stripes) plus the compensation, against the real bed, at every grid point (not in skip)."""
    worst = 0.
    for iy, y in enumerate(g['ys']):
        for ix, x in enumerate(g['xs']):
            if any(a <= x <= b and c <= y <= d for a, b, c, d in skip):
                continue
            later = bed(x, y) - scan_error(x, y)
            worst = max(worst, abs(later + comp[iy][ix] - bed(x, y)))
    return worst


class Plan(unittest.TestCase):
    def check(self, offset, aligned, primary=None):
        g = sc.plan(AREA[0], AREA[1], offset, 10., 8.)
        self.assertEqual(g['aligned'], aligned)
        if primary:
            self.assertEqual(g['primary'], primary)
        seen = {}
        for is_touch, ix, iy, hx, hy in g['actions']:
            key = (is_touch, ix, iy)
            self.assertNotIn(key, seen)
            seen[key] = (hx, hy)
            x, y = g['xs'][ix], g['ys'][iy]
            # the nozzle touches the point; for a scan the Beacon (head + offset) is over the point
            want = (x, y) if is_touch else (x - offset[0], y - offset[1])
            self.assertAlmostEqual(hx, want[0], places=3)
            self.assertAlmostEqual(hy, want[1], places=3)
            self.assertTrue(AREA[0][0] - 1e-6 <= x <= AREA[1][0] + 1e-6 and AREA[0][1] - 1e-6 <= y <= AREA[1][1] + 1e-6)
        self.assertEqual(len(seen), 2 * g['nx'] * g['ny'])
        return g

    def test_beacon_on_every_side_rows_lined_up(self):
        for off, axis in (((0., 20.), 'y'), ((0., -20.), 'y'), ((25., 0.), 'x'), ((-25., 1.5), 'x')):
            g = self.check(off, True, axis)
            sp = g['spacing'][0]
            self.assertTrue(8. <= sp <= 12.5, sp)
            # in every row the head moves one way only, the next row the other way
            at = 3 if axis == 'x' else 4
            n = 2 * (g['nx'] if axis == 'x' else g['ny'])
            rows = [g['actions'][i:i + n] for i in range(0, len(g['actions']), n)]
            for r, row in enumerate(rows):
                pos = [a[at] for a in row]
                self.assertEqual(pos, sorted(pos, reverse=r % 2 == 1), (off, r))

    def test_diagonal_beacon_point_by_point(self):
        g = self.check((15., 15.), False)
        self.assertEqual(g['spacing'], (10., 10.))
        self.assertFalse(g['multi'])

    def test_wide_spacing_three_touches(self):
        self.assertTrue(sc.plan(AREA[0], AREA[1], (15., 15.), 40., 32.)['multi'])

    def test_refused(self):
        with self.assertRaises(sc.ScanCompError):
            sc.plan(AREA[0], AREA[1], (1., 1.), 10., 8.)
        with self.assertRaises(sc.ScanCompError):
            sc.plan((100., 100.), (115., 200.), (0., 20.), 10., 8.)
        with self.assertRaises(sc.ScanCompError):
            sc.plan(AREA[0], AREA[1], (0., 20.), 5., 8.)


class Filters(unittest.TestCase):
    def test_local_low_flat_and_peaks(self):
        flat = [[0.1] * 10 for _ in range(10)]
        for row in sc.local_low(flat):
            for v in row:
                self.assertAlmostEqual(v, 0.1)
        # peaks of 0.05 mm at 30 % of the points, on a flat and on a tilted bed (0.1 mm / 100 mm at 10 mm spacing)
        for tilt in (0., 0.01):
            for seed in range(4):
                rnd = random.Random(seed)
                peaks = [[0.1 + tilt * i + (0.05 if rnd.random() < .3 else 0.) for i in range(20)] for _ in range(20)]
                err = [v - (0.1 + tilt * i) for row in sc.local_low(peaks) for i, v in enumerate(row)]
                self.assertLess(max(map(abs, err)), 0.025, (tilt, seed))
                self.assertLess((sum(e * e for e in err) / len(err)) ** .5, 0.003, (tilt, seed))

    def test_local_low_keeps_a_plain_tilt(self):
        tilt = [[0.001 * 10 * i - 0.0005 * 10 * j for i in range(20)] for j in range(15)]
        out = sc.local_low(tilt)
        self.assertLess(max(abs(out[j][i] - tilt[j][i]) for j in range(15) for i in range(20)), 1e-9)

    def test_deridge_removes_stripes(self):
        stripes = [[0.02 if j % 2 else -0.02 for _ in range(8)] for j in range(9)]
        self.assertLess(max(abs(v) for row in sc.deridge(stripes, 'x') for v in row), 1e-9)
        cols = [[0.02 if i % 2 else -0.02 for i in range(9)] for _ in range(8)]
        self.assertLess(max(abs(v) for row in sc.deridge(cols, 'y') for v in row), 1e-9)

    def test_fill_gaps(self):
        plane = [[0.002 * i - 0.001 * j for i in range(12)] for j in range(10)]
        holed = [[None if 3 <= i <= 6 and 2 <= j <= 5 else v for i, v in enumerate(row)] for j, row in enumerate(plane)]
        out = sc.fill_gaps(holed)
        self.assertLess(max(abs(out[j][i] - plane[j][i]) for j in range(10) for i in range(12)), 1e-5)
        with self.assertRaises(sc.ScanCompError):
            sc.fill_gaps([[None, None], [None, None]])


class MadeUpBeds(unittest.TestCase):
    OFFSETS = ((0., 20.), (0., -20.), (25., 0.), (-25., 0.), (15., 15.), (-18., 12.))

    # The Beacon's error here is a 0.04 mm pattern every 60 mm. With rows lined up the de-ridging (as RatOS) also
    # softens that pattern a little: about 0.01 mm at 10 mm spacing, 0.02 at 12.5; the filter adds up to 0.005 on the bow.
    def limit(self, off, extra=0.):
        g = sc.plan(AREA[0], AREA[1], off, 10., 8.)
        return (0.006 if not g["aligned"] else 0.022 if g["spacing"][0] > 11 else 0.016) + extra

    def test_smooth_bed_every_beacon_side(self):
        for off in self.OFFSETS:
            g, comp = run(off)
            self.assertLess(worst_after(g, comp, off), self.limit(off), off)

    def test_textured_sheet(self):
        for off in self.OFFSETS:
            for seed in range(3):
                g, comp = run(off, texture=0.04, seed=seed)
                self.assertLess(worst_after(g, comp, off), self.limit(off, 0.02), (off, seed))

    def test_striped_rows(self):
        for off in ((0., 20.), (-25., 0.)):
            g, comp = run(off, stripes=0.01)
            self.assertLess(worst_after(g, comp, off), self.limit(off), off)

    def test_faulty_region(self):
        hole = (120., 170., 120., 170.)
        for off in ((0., 20.), (15., 15.)):
            g, comp = run(off, faulty=(hole,))
            # outside: as without; inside: filled smoothly, no more than the Beacon's own error there
            self.assertLess(worst_after(g, comp, off, skip=((hole[0] - 10, hole[1] + 10, hole[2] - 10, hole[3] + 10),)),
                            self.limit(off), off)
            self.assertLess(worst_after(g, comp, off), 0.06, off)

    def test_jump_found(self):
        g, comp = run((0., 20.))
        comp[4][6] += 0.5
        jump, a, b = sc.worst_jump(comp, g['xs'], g['ys'])
        self.assertGreater(jump, 0.3)
        self.assertIn((g['xs'][6], g['ys'][4]), (a, b))


class Pick(unittest.TestCase):
    def prof(self, kind, temp, ratos=False):
        if ratos:
            return {'ratos_mesh_kind': kind, 'ratos_bed_temp': temp, 'ratos_mesh_version': 1}
        return {sc.KIND: kind, sc.BED_TEMP: temp}

    def test_closest(self):
        p = {'a': self.prof('compensation', 60.), 'b': self.prof('compensation', 85.), 'c': self.prof('compensation', 100.),
             'default': self.prof('measured', 70.)}
        self.assertEqual(sc.pick(p, 70.)[:2], ('a', 60.))
        # as far from 85 as from 100: the hotter one
        self.assertEqual(sc.pick(p, 92.5)[0], 'c')
        self.assertEqual(sc.pick(p, 110.), ('c', 100., 10.))

    def test_ratos_made(self):
        self.assertEqual(sc.pick({'compensation_bed_85C': self.prof('compensation', 85., True)}, 80.)[0], 'compensation_bed_85C')

    def test_none_or_two_alike(self):
        with self.assertRaises(sc.ScanCompError):
            sc.pick({'default': self.prof('measured', 60.)}, 60.)
        with self.assertRaises(sc.ScanCompError):
            sc.pick({'a': self.prof('compensation', 85.), 'b': self.prof('compensation', 85.)}, 85.)


if __name__ == "__main__":
    unittest.main()
