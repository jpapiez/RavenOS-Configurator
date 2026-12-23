# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_true_zero.py (Beacon true zero correction) with made-up sheets. Run on the PC:
#   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import math
import os
import random
import statistics
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_true_zero", os.path.join(RAVENOS, "klippy", "extras", "raven_true_zero.py"))
tz = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tz)

CENTRE = (150., 150.)


class TipAndSquare(unittest.TestCase):
    def test_tip(self):
        self.assertAlmostEqual(tz.tip_diameter(.2), .3)
        self.assertAlmostEqual(tz.tip_diameter(.4), 1.)
        self.assertAlmostEqual(tz.tip_diameter(.8), 2.)
        self.assertAlmostEqual(tz.tip_diameter(1.2), 2.55)

    def test_square(self):
        # 0.4 mm nozzle, 6 + 10 spots: the 9 mm minimum
        self.assertEqual(tz.span(1., 16), 9.)
        # RatOS's examples: 1.2 mm nozzle, 13 values + 15 retries = 27 spots -> about 23.9 mm
        self.assertAlmostEqual(tz.span(tz.tip_diameter(1.2), 27), 23.5, delta=.5)

    def test_spots_apart(self):
        for seed in range(50):
            pts = tz.spots(16, CENTRE, 4.5, 1., random.Random(seed))
            self.assertEqual(len(pts), 16)
            for i, p in enumerate(pts):
                self.assertLessEqual(abs(p[0] - CENTRE[0]), 4.5)
                self.assertLessEqual(abs(p[1] - CENTRE[1]), 4.5)
                for q in [CENTRE] + pts[:i]:
                    self.assertGreaterEqual(math.hypot(p[0] - q[0], p[1] - q[1]), 1.)

    def test_spots_too_tight(self):
        with self.assertRaises(tz.TrueZeroError):
            tz.spots(200, CENTRE, 2., 1., random.Random(1))

    def test_fits(self):
        rect = ('rect', (20., 20.), (280., 280.))
        self.assertTrue(tz.fits(rect, CENTRE, 4.5))
        self.assertTrue(tz.fits(rect, (24.5, 275.5), 4.5))
        self.assertFalse(tz.fits(rect, (24., 150.), 4.5))
        self.assertFalse(tz.fits(rect, (150., 276.), 4.5))
        rnd = ('round', (0., 0.), 100.)
        self.assertTrue(tz.fits(rnd, (0., 0.), 4.5))
        self.assertFalse(tz.fits(rnd, (97., 0.), 4.5))
        self.assertTrue(tz.fits(None, (-999., 0.), 4.5))


class Correction(unittest.TestCase):
    def session(self, sheet, take=7, retries=10):
        s = tz.Session(take, retries, .075, -.15, None)
        s.probe = sheet
        pts = tz.spots(s.count(), CENTRE, 4.5, 1., random.Random(3))
        return s.run(pts)

    def test_flat(self):
        value, touches, thrown = self.session(lambda x, y: 0.)
        self.assertEqual((value, touches, thrown), (0., 7, []))

    def test_lowest_three(self):
        heights = iter([.02, -.03, .01, -.01, .04, -.02])
        value, touches, thrown = self.session(lambda x, y: next(heights))
        # all 7: 0, .02, -.03, .01, -.01, .04, -.02 -> lowest -.03, -.02, -.01
        self.assertAlmostEqual(value, -.02)
        self.assertEqual(touches, 7)

    def test_first_touch_on_a_peak(self):
        # the first touch landed on a peak: everything around it is lower, the correction lowers Z 0
        rnd = random.Random(5)
        value, _, _ = self.session(lambda x, y: -.05 + rnd.uniform(-.01, .01))
        self.assertLess(value, -.04)
        self.assertGreater(value, -.07)

    def test_thrown_away_and_replaced(self):
        heights = iter([.2, .01, -.3, .02, .03, .01, .02, .01])
        value, touches, thrown = self.session(lambda x, y: next(heights))
        self.assertEqual(thrown, [.2, -.3])
        self.assertEqual(touches, 9)
        self.assertAlmostEqual(value, (0. + .01 + .01) / 3)

    def test_limits_are_open(self):
        # exactly at a limit counts as wrong, as RatOS
        heights = iter([.075, -.15, 0., 0., 0., 0., 0., 0.])
        _, _, thrown = self.session(lambda x, y: next(heights))
        self.assertEqual(thrown, [.075, -.15])

    def test_too_many_wrong(self):
        with self.assertRaises(tz.TrueZeroError) as e:
            self.session(lambda x, y: .2)
        self.assertIn('more than the 10 new spots', str(e.exception))

    def test_no_retries(self):
        heights = iter([.2] + [0.] * 20)
        with self.assertRaises(tz.TrueZeroError):
            self.session(lambda x, y: next(heights), retries=0)

    def test_strategy_3(self):
        value, touches, _ = self.session(lambda x, y: .01, take=13)
        self.assertEqual(touches, 13)
        self.assertAlmostEqual(value, (0. + .01 + .01) / 3)

    def test_textured_sheet_less_spread(self):
        """The point of it all: on a rough sheet the corrected zero spreads less than the single touch."""
        def peak(x, y):
            # a fixed made-up texture: up to 0.08 mm peaks, 1 mm wide
            return .04 * (1 + math.sin(x * 7.3 + math.cos(y * 5.1) * 3)) * (1 if math.sin(x * 2.1 + y * 3.7) > 0 else .2)
        single, corrected = [], []
        for seed in range(200):
            rnd = random.Random(seed)
            c = (150 + rnd.uniform(-10, 10), 150 + rnd.uniform(-10, 10))
            zero = peak(*c)
            s = tz.Session(7, 10, .075, -.15, lambda x, y: peak(x, y) - zero)
            v, _, _ = s.run(tz.spots(s.count(), c, 4.5, 1., rnd))
            single.append(zero)
            corrected.append(zero + v)

        # measured: 0.025 mm -> 0.005 mm standard deviation
        self.assertLess(statistics.pstdev(corrected), statistics.pstdev(single) * .4)


if __name__ == '__main__':
    unittest.main()
