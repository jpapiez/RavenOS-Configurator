# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_skew.py (SKEW_CORRECTION's Save, Q651–Q655): the checks and printer.cfg's own
# variable_skew_profile line. Run on the PC: python3 -B -m unittest discover -s .
from ravenos_folder import RAVENOS
import importlib.util
import math
import os
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_skew", os.path.join(RAVENOS, "klippy", "extras", "raven_skew.py"))
sk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sk)

# the 500's printer.cfg, shortened
PRINTER = """[include RavenOS.cfg]
[include ravenos-calibration.cfg]

[gcode_macro RavenOS]
variable_beacon_scan_compensation_enable: False # True = use the scan compensation mesh

#############################################################################################################
#                                   RAVENOS SKEW CALIBRATION
#############################################################################################################

#variable_skew_profile: "my_skew"       # un-comment with the name of your saved skew profile (SKEW_PROFILE SAVE=...)

variable_nozzle_wipe_enable: False      # True = nozzle brush

[printer]
kinematics: corexy

#*# <---------------------- SAVE_CONFIG ---------------------->
#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.
#*#
#*# [skew_correction old]
#*# xy_skew = 0.001
"""


def klipper_factor(ac, bd, ad):
    """Klipper's own calc_skew_factor (extras/skew_correction.py), copied as the reference"""
    side = math.sqrt(2 * ac * ac + 2 * bd * bd - 4 * ad * ad) / 2.
    return math.tan(math.pi / 2 - math.acos((ac * ac - side * side - ad * ad) / (2 * side * ad)))


class Check(unittest.TestCase):
    def test_angle_matches_klipper(self):
        for v in ((138.9, 138.2, 104.0), (138.6, 138.6, 104.0), (138.0, 139.1, 103.8)):
            self.assertAlmostEqual(sk.check(*v), math.degrees(math.atan(klipper_factor(*v))), places=9)
        self.assertAlmostEqual(sk.check(138.9, 138.2, 104.0), 0.292, places=3)

    def test_bad_numbers_refused_plainly(self):
        for v, text in (((13.89, 138.2, 104), 'AC = 13.89 mm'), ((138.9, 1382, 104), 'BD = 1382 mm'),
                        ((138.9, 138.2, 0), 'AD = 0 mm'), ((150, 120, 104), 'more than 2'),
                        ((60, 60, 290), "don't make a square")):
            with self.assertRaises(ValueError) as e:
                sk.check(*v)
            self.assertIn(text, str(e.exception))


class PrinterCfg(unittest.TestCase):
    def test_commented_line_switched_on_comment_kept(self):
        out = sk.with_skew_profile(PRINTER)
        self.assertIn('variable_skew_profile: "ravenos"       # un-comment with the name of your saved skew profile', out)
        self.assertNotIn('#variable_skew_profile', out)
        # only that line changed; SAVE_CONFIG block untouched
        a, b = PRINTER.split('\n'), out.split('\n')
        self.assertEqual(len(a), len(b))
        self.assertEqual([i for i in range(len(a)) if a[i] != b[i]], [a.index('#variable_skew_profile: "my_skew"       # un-comment with the name of your saved skew profile (SKEW_PROFILE SAVE=...)')])
        self.assertTrue(out.endswith(PRINTER[PRINTER.index('#*# <----'):]))

    def test_again_is_the_same(self):
        once = sk.with_skew_profile(PRINTER)
        self.assertEqual(sk.with_skew_profile(once), once)

    def test_user_profile_replaced(self):
        cfg = PRINTER.replace('#variable_skew_profile: "my_skew"', 'variable_skew_profile: "pla"')
        self.assertIn('variable_skew_profile: "ravenos"', sk.with_skew_profile(cfg))

    def test_live_line_wins_over_a_commented_one(self):
        cfg = PRINTER.replace('variable_nozzle_wipe_enable', 'variable_skew_profile: ""  # mine\nvariable_nozzle_wipe_enable')
        out = sk.with_skew_profile(cfg)
        self.assertIn('variable_skew_profile: "ravenos"  # mine', out)
        self.assertIn('#variable_skew_profile: "my_skew"', out)

    def test_missing_line_and_missing_section(self):
        cfg = PRINTER.replace('#variable_skew_profile: "my_skew"       # un-comment with the name of your saved skew profile (SKEW_PROFILE SAVE=...)\n', '')
        out = sk.with_skew_profile(cfg)
        self.assertIn('[gcode_macro RavenOS]\nvariable_skew_profile: "ravenos"\n', out)
        out = sk.with_skew_profile('[printer]\nkinematics: corexy\n')
        self.assertEqual(out, '[printer]\nkinematics: corexy\n\n[gcode_macro RavenOS]\nvariable_skew_profile: "ravenos"\n')

    def test_line_in_another_section_not_touched(self):
        cfg = PRINTER.replace('[printer]\n', '[printer]\n#variable_skew_profile: "x"\n')
        out = sk.with_skew_profile(cfg)
        self.assertIn('[printer]\n#variable_skew_profile: "x"\n', out)


if __name__ == '__main__':
    unittest.main()
