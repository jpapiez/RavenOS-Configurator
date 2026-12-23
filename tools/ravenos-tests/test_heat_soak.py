# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for the adaptive heat soak maths in klippy/extras/raven_heat_soak.py, on made-up heating curves. The check that
# counts: once the soak says done, the bed really moves no more than allowed during the first layer. Run on the PC:
#   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import math
import os
import random
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_heat_soak", os.path.join(RAVENOS, "klippy", "extras", "raven_heat_soak.py"))
hs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hs)


def settling(*parts):
    """Bed distance in mm at t s: (µm, settling time s) parts, each moving towards its end like a heating curve."""
    return lambda t: sum(um / 1000. * (1. - math.exp(-t / tau)) for um, tau in parts)


def run(curve, quality=3, layer=1800, rate=None, max_wait=5400, seed=1, noise=.0003, wander=.0005, start=0.):
    """Feed 1 s means (with noise and a slow wander like a fan cycling) until done. (done at s, state)."""
    rnd = random.Random(seed)
    period = layer + hs.LEAD_IN
    s = hs.Settle(rate_limit=rate) if rate else hs.Settle(hs.ALLOWED_UM[quality - 1], period)
    phase = rnd.uniform(0, 6.28)
    walk = 0.
    next_check = s.STEP
    for i in range(int(max_wait)):
        t = float(i)
        walk += rnd.gauss(0, .00002)
        s.add(t, curve(t + start) + rnd.gauss(0, noise) + wander * math.sin(t / 30. + phase) + walk)
        if t >= next_check:
            next_check += s.STEP
            st = s.check(t)
            if st and st['done']:
                return t, st
    return None, s.state


def moved_after(curve, t, quality=3, layer=1800, start=0.):
    return abs(curve(start + t + layer + hs.LEAD_IN) - curve(start + t)) * 1000.


class Maths(unittest.TestCase):
    def test_line(self):
        k, mv, mt, r2 = hs.line([(0, 1), (1, 3), (2, 5)])
        self.assertAlmostEqual(k, 2.)
        self.assertAlmostEqual(r2, 1.)

    def test_still_to_come(self):
        self.assertAlmostEqual(hs.still_to_come(26., None, 1920), 26 * 1920)
        # settles fast: far less than the straight line
        self.assertLess(hs.still_to_come(26., 600., 1920), 26 * 600)


class Soak(unittest.TestCase):
    def check_safe(self, curve, quality=3, layer=1800, seeds=range(5), latest=None, **quiet):
        for seed in seeds:
            t, st = run(curve, quality, layer, seed=seed, max_wait=7200, **quiet)
            self.assertIsNotNone(t, "never done (seed %d): %s" % (seed, st))
            moved = moved_after(curve, t, quality, layer)
            self.assertLessEqual(moved, hs.ALLOWED_UM[quality - 1], "seed %d: done at %d s, bed then moved %.1f µm" % (seed, t, moved))
            if latest:
                self.assertLessEqual(t, latest, "seed %d: waited too long (%d s)" % (seed, t))
        return t

    def test_one_settling_time(self):
        # 0.3 mm in total, settling time 15 min: quality 3 within an hour
        self.check_safe(settling((300, 900)), latest=3600)

    def test_two_settling_times(self):
        # the bed settles fast, the frame slowly underneath: the slow part must not be missed
        self.check_safe(settling((200, 300), (120, 3000)))

    def test_all_qualities(self):
        curve = settling((250, 700))
        # quality 5 (10 µm) needs a quiet printer: with more noise it can't tell 10 µm from noise and ends at the maximum wait
        times = [self.check_safe(curve, q, seeds=[3], noise=.0002, wander=.0001) for q in (1, 3, 5)]
        self.assertLess(times[0], times[1])
        self.assertLess(times[1], times[2])

    def test_long_first_layer_waits_longer(self):
        curve = settling((250, 900))
        short = self.check_safe(curve, layer=600, seeds=[2])
        long = self.check_safe(curve, layer=3600, seeds=[2])
        self.assertLess(short, long)

    def test_already_settled(self):
        # warm printer: done after the first full window plus the 2 min hold
        t = self.check_safe(lambda t: 0., seeds=[1])
        self.assertLessEqual(t, hs.Settle.WINDOW + hs.Settle.HOLD + 2 * hs.Settle.STEP)

    def test_quality_5_noisy(self):
        t, st = run(lambda t: 0., 5, max_wait=3600)
        self.assertIsNone(t)

    def test_never_settles(self):
        # keeps moving at 40 nm/s: 77 µm during a 32 min first layer, more than quality 3 allows
        t, st = run(lambda t: 40e-6 * t, max_wait=3600)
        self.assertIsNone(t)
        self.assertGreater(st['value'], 50)

    def test_drift_slow_enough(self):
        # 15 nm/s for ever: 29 µm over the first layer, fits quality 3
        t, st = run(lambda t: 15e-6 * t, max_wait=3600)
        self.assertIsNotNone(t)

    def test_bump(self):
        # nearly settled, then something moves again (a door opened): not done while it moves
        base = settling((200, 300))
        base_done, _ = run(base, seed=4)
        curve = lambda t: base(t) + (0 if t < 600 else .08 * (1 - math.exp(-(t - 600) / 300.)))
        t, st = run(curve, seed=4)
        self.assertIsNotNone(t)
        self.assertGreater(t, base_done)
        self.assertLessEqual(moved_after(curve, t), 50)

    def test_noisy_printer_waits_longer(self):
        curve = settling((250, 600))
        quiet, _ = run(curve, seed=5)
        noisy, _ = run(curve, seed=5, noise=.002, wander=.003)
        self.assertIsNotNone(quiet)
        self.assertTrue(noisy is None or noisy >= quiet)

    def test_rate_mode(self):
        # calibrations: steady under 100 nm/s for 2 min
        curve = settling((300, 600))
        t, st = run(curve, rate=100)
        self.assertIsNotNone(t)
        self.assertLessEqual(abs(st['rate']), 100)
        self.assertLess(t, run(curve, quality=3)[0])

    def test_progress_only_goes_up(self):
        curve = settling((300, 700))
        rnd_seen = []
        s = hs.Settle(50., 1920.)
        rnd = random.Random(7)
        for i in range(3000):
            s.add(float(i), curve(i) + rnd.gauss(0, .0003))
            if i % 10 == 0:
                st = s.check(float(i))
                if st:
                    rnd_seen.append(st['progress'])
        self.assertEqual(rnd_seen, sorted(rnd_seen))
        self.assertGreater(rnd_seen[-1], .9)


if __name__ == '__main__':
    unittest.main()
