# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# Tests for klippy/extras/raven_y_max.py (INCREASE_Y_MAX / RESET_Y_MAX_ADJUSTMENT, Q342/Q351, Q641). Run on the PC:
#   python3 -B -m unittest discover -s tests
from ravenos_folder import RAVENOS
import importlib.util
import os
import sys
import unittest

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("raven_y_max", os.path.join(RAVENOS, "klippy", "extras", "raven_y_max.py"))
ym = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ym)

# the 500's printer.cfg, shortened
PRINTER = """[include RavenOS.cfg]
[include ravenos-calibration.cfg]

[stepper_y]
position_min: -14.35
position_max: 543.65                  # user 2026-12-21: +10 mm
position_endstop: -14.35

[stepper_y1]
dir_pin: PB1

""" + ym.AUTOSAVE + """
#*# [stepper_y]
#*# [beacon model default]
"""

NO_LINE = "[include RavenOS.cfg]\n\n[stepper_y]\nposition_min: -14.35\n\n[extruder]\nx: 1\n"

OLD_CAL = """# RavenOS calibration, written by the VAOC page. printer.cfg includes it last, so these values win.

# INCREASE_Y_MAX: +2 mm over the Configurator's 533.650 (RESET_Y_MAX_ADJUSTMENT takes it out)
[stepper_y]
position_max: 535.650

# Each tool's sharp height over the VAOC camera (machine Z, "Focus T0/T1" on the VAOC page).
[gcode_macro _RAVEN_VAOC_FOCUS]
variable_t0_z: -3.8000
"""


class YMax(unittest.TestCase):
    def test_changes_printer_cfg_own_line(self):
        text, cal, base, adj = ym.plan_increase(543.65, -14.35, PRINTER, None)
        self.assertEqual((cal, base, adj), (None, 543.65, 1))
        self.assertIn("# INCREASE_Y_MAX: +1 mm over 543.65 (RESET_Y_MAX_ADJUSTMENT puts it back)\n"
                      "position_max: 544.65                  # user 2026-12-21: +10 mm\n", text)
        self.assertTrue(text.endswith("#*# [stepper_y]\n#*# [beacon model default]\n"))
        self.assertEqual(text.count('position_max'), 1)

    def test_counts_up_and_resets_to_the_same_file(self):
        text = PRINTER
        for n in range(1, 4):
            text, _, base, adj = ym.plan_increase(543.65 + n - 1, -14.35, text, None)
            self.assertEqual((base, adj), (543.65, n))
        self.assertIn('position_max: 546.65', text)
        self.assertEqual(text.count(ym.MARK), 1)
        self.assertEqual(ym.without_adjustment(text), PRINTER)

    def test_no_line_added_then_taken_out(self):
        text, _, base, adj = ym.plan_increase(533.65, -14.35, NO_LINE, None)
        self.assertEqual((base, adj), (533.65, 1))
        self.assertIn("[stepper_y]\nposition_min: -14.35\n# INCREASE_Y_MAX: +1 mm over 533.65, line added", text)
        self.assertIn("position_max: 534.65\n\n[extruder]", text)
        self.assertEqual(ym.without_adjustment(text), NO_LINE)

    def test_no_section_added_above_save_config(self):
        cfg = "[printer]\n\n" + ym.AUTOSAVE + "\n#*# x\n"
        text, _, _, _ = ym.plan_increase(300., 0., cfg, None)
        self.assertLess(text.index('[stepper_y]'), text.index(ym.AUTOSAVE))
        self.assertIn('position_max: 301', text)

    def test_limit(self):
        text = PRINTER
        for n in range(ym.LIMIT):
            text, _, _, _ = ym.plan_increase(543.65 + n, -14.35, text, None)
        with self.assertRaises(ValueError):
            ym.plan_increase(543.65 + ym.LIMIT, -14.35, text, None)

    def test_homes_at_max_refused(self):
        with self.assertRaises(ValueError):
            ym.plan_increase(300., 300., "[stepper_y]\nposition_max: 300\n", None)

    def test_older_calibration_file_carried_over(self):
        text, cal, base, adj = ym.plan_increase(535.65, -14.35, NO_LINE, OLD_CAL)
        self.assertEqual((base, adj), (533.65, 3))
        self.assertIn('position_max: 536.65', text)
        self.assertNotIn('[stepper_y]', cal)
        self.assertIn('[gcode_macro _RAVEN_VAOC_FOCUS]\nvariable_t0_z: -3.8000', cal)

    def test_older_calibration_file_but_printer_cfg_has_its_own_line(self):
        text, cal, base, adj = ym.plan_increase(535.65, -14.35, PRINTER, OLD_CAL)
        self.assertEqual((base, adj), (543.65, 1))
        self.assertNotIn('[stepper_y]', cal)

    def test_old_mark_still_read(self):
        self.assertEqual(ym.read_adjustment(OLD_CAL), (2, 533.65, False))


if __name__ == '__main__':
    unittest.main()
