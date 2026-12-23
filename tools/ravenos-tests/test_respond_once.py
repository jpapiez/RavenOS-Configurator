# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""raven_respond: one error passing up through nested macros is printed once (Q342 follow-up)."""
from ravenos_folder import RAVENOS
import importlib.util
import os
import unittest

spec = importlib.util.spec_from_file_location('raven_respond', os.path.join(RAVENOS, 'klippy', 'extras', 'raven_respond.py'))
rr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rr)


class FakeGcode:
    def __init__(self):
        self.out = []

    def _respond_error(self, msg):
        self.out.append(msg)


class OncePerError(unittest.TestCase):
    def setUp(self):
        self.t = [100.0]
        self.g = FakeGcode()
        rr.once_per_error(self.g, lambda: self.t[0])

    def test_same_error_up_through_levels_prints_once(self):
        for _ in range(4):
            self.g._respond_error('Z_PROBE_TEST: no switch click heights yet')
            self.t[0] += 0.001
        self.assertEqual(self.g.out, ['Z_PROBE_TEST: no switch click heights yet'])

    def test_different_errors_both_print(self):
        self.g._respond_error('a')
        self.g._respond_error('b')
        self.assertEqual(self.g.out, ['a', 'b'])

    def test_same_error_later_prints_again(self):
        self.g._respond_error('a')
        self.t[0] += 2
        self.g._respond_error('a')
        self.assertEqual(self.g.out, ['a', 'a'])

    def test_wrapping_twice_does_nothing_more(self):
        rr.once_per_error(self.g, lambda: self.t[0])
        self.g._respond_error('a')
        self.assertEqual(self.g.out, ['a'])


if __name__ == '__main__':
    unittest.main()
