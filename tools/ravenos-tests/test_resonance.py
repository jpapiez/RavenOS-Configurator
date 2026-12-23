# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_resonance.py (GENERATE_RESONANCES / OSCILLATE pulse lists, Q342). Run on the PC:
#   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import os
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_resonance", os.path.join(RAVENOS, "klippy", "extras", "raven_resonance.py"))
rr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rr)


def drift(seq):
    """Where the head ends up (mm) and its last speed after the pulse list, from rest at 0."""
    x = v = t0 = 0.
    for t, a, _ in seq:
        dt = t - t0
        x += v * dt + .5 * a * dt * dt
        v += a * dt
        t0 = t
    return x, v


class Pulses(unittest.TestCase):
    def test_oscillate_length_and_frequency(self):
        seq = rr.pulses(50., 50., 60., duration=2.)
        self.assertAlmostEqual(seq[-1][0], 2., places=6)
        self.assertTrue(all(f == 50. for _, _, f in seq))
        self.assertTrue(all(abs(abs(a) - 3000.) < 1e-9 for _, a, _ in seq))

    def test_head_stays_put(self):
        # every pulse pair brings the head back to rest: it swings, it doesn't wander off
        for seq in (rr.pulses(20., 20., 60., duration=5.), rr.pulses(5., 135., 60., hz_per_sec=1.)):
            x, v = drift(seq)
            self.assertLess(abs(v), 1e-6)
            self.assertLess(abs(x), 1.)

    def test_sweep_covers_the_range_in_time(self):
        seq = rr.pulses(10., 100., 60., hz_per_sec=2.)
        self.assertAlmostEqual(seq[0][2], 10.)
        self.assertGreaterEqual(seq[-1][2], 99.)
        self.assertLessEqual(seq[-1][2], 100. + 1e-6)
        self.assertAlmostEqual(seq[-1][0], rr.sweep_seconds(10., 100., 2.), delta=.5)

    def test_amplitude_small(self):
        # quarter period at 5 Hz, 300 mm/s²: about 0.4 mm swing
        x = 0.
        seq = rr.pulses(5., 5., 60., duration=1.)
        t0 = v = 0.
        peak = 0.
        for t, a, _ in seq:
            dt = t - t0
            x += v * dt + .5 * a * dt * dt
            v += a * dt
            t0 = t
            peak = max(peak, abs(x))
        self.assertLess(peak, 1.)


if __name__ == '__main__':
    unittest.main()
