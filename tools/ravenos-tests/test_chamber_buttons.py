# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""moonraker/ravenos.py _chamber_buttons: chamber heater buttons in Mainsail's Chamber group (Q414), group shown once (Q416)."""
from ravenos_folder import RAVENOS
import ast
import copy
import os
import unittest
from typing import Any

SRC = os.path.join(RAVENOS, 'moonraker', 'ravenos.py')


def load():
    src = open(SRC).read()
    cls = next(n for n in ast.parse(src).body if isinstance(n, ast.ClassDef) and n.name == 'RavenOS')
    fn = next(f for f in cls.body if isinstance(f, ast.FunctionDef) and f.name == '_chamber_buttons')
    fn.decorator_list = []
    ns = {'Any': Any}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), SRC, 'exec'), ns)
    return ns['_chamber_buttons']


cb = load()
HEATER = ['CHAMBER_HEATER_ON', 'CHAMBER_HEATER_OFF', 'PID_CALIBRATE_CHAMBER_HEATER']


def theme(hidden=True):
    b = lambda i, n: {'pos': i, 'name': n, 'color': 'group', 'showInStandby': True, 'showInPrinting': True, 'showInPause': True}
    return {'mode': 'expert', 'macrogroups': {
        'c': {'name': 'Chamber', 'showInStandby': not hidden, 'showInPause': not hidden, 'showInPrinting': not hidden,
              'macros': [b(1, 'CHAMBER_FILTER_ON'), b(2, 'CHAMBER_FILTER_OFF')]},
        'f': {'name': 'Filament', 'showInStandby': True, 'macros': [b(1, 'LOAD_FILAMENT')]}}}


def names(m, gid='c'):
    return [x['name'] for x in m['macrogroups'][gid]['macros']]


class GroupShown(unittest.TestCase):
    def test_old_hidden_group_comes_on_once_buttons_stay_off(self):
        new, ours, shown = cb(theme(), False, False, False)
        self.assertEqual((ours, shown), (False, True))
        g = new['macrogroups']['c']
        self.assertEqual((g['showInStandby'], g['showInPause'], g['showInPrinting']), (True, True, True))
        self.assertEqual(names(new), ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF'])

    def test_group_the_user_hid_later_stays_hidden(self):
        self.assertEqual(cb(theme(), False, False, True), (None, False, True))

    def test_new_theme_needs_nothing(self):
        self.assertEqual(cb(theme(hidden=False), False, False, False), (None, False, True))

    def test_no_mainsail_settings_yet_changes_nothing(self):
        self.assertEqual(cb(None, True, False, False), (None, False, False))

    def test_no_chamber_group_switch_off(self):
        m = theme()
        del m['macrogroups']['c']
        self.assertEqual(cb(m, False, False, False), (None, False, True))

    def test_no_chamber_group_switch_on_makes_one(self):
        # Q526 rule 1: switched on = group and buttons can be seen
        m = theme()
        del m['macrogroups']['c']
        new, ours, shown = cb(m, True, False, False)
        g = new['macrogroups']['ravenos-chamber']
        self.assertEqual((g['name'], g['showInStandby'], g['showInPause'], g['showInPrinting']), ('Chamber', True, True, True))
        self.assertEqual(names(new, 'ravenos-chamber'), HEATER)
        self.assertEqual((ours, shown), (True, True))

    def test_switch_on_shows_a_group_the_user_hid(self):
        new, ours, _ = cb(theme(), True, False, True)
        g = new['macrogroups']['c']
        self.assertEqual((g['showInStandby'], g['showInPause'], g['showInPrinting']), (True, True, True))
        self.assertEqual(names(new), ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF'] + HEATER)


class Buttons(unittest.TestCase):
    def test_on_adds_three_buttons_after_the_filter(self):
        new, ours, _ = cb(theme(hidden=False), True, False, True)
        self.assertTrue(ours)
        self.assertEqual(names(new), ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF'] + HEATER)
        ms = {m['name']: m for m in new['macrogroups']['c']['macros']}
        self.assertEqual([ms[n]['pos'] for n in HEATER], [3, 4, 5])
        self.assertEqual((ms['CHAMBER_HEATER_ON']['showInPrinting'], ms['CHAMBER_HEATER_OFF']['showInPrinting'],
                          ms['PID_CALIBRATE_CHAMBER_HEATER']['showInPrinting']), (False, True, False))

    def test_on_again_changes_nothing(self):
        new, _, _ = cb(theme(hidden=False), True, False, True)
        self.assertEqual(cb(new, True, True, True), (None, True, True))

    def test_off_takes_ours_out(self):
        new, _, _ = cb(theme(hidden=False), True, False, True)
        back, ours, _ = cb(new, False, True, True)
        self.assertFalse(ours)
        self.assertEqual(back, theme(hidden=False))

    def test_off_after_the_user_deleted_them(self):
        self.assertEqual(cb(theme(hidden=False), False, True, True), (None, False, True))

    def test_users_own_button_is_never_touched_missing_ones_added(self):
        m = theme(hidden=False)
        m['macrogroups']['f']['macros'].append({'pos': 2, 'name': 'chamber_heater_on'})
        before = copy.deepcopy(m)
        new, ours, _ = cb(m, True, False, True)
        self.assertTrue(ours)
        self.assertEqual(names(new), ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF', 'CHAMBER_HEATER_OFF', 'PID_CALIBRATE_CHAMBER_HEATER'])
        self.assertEqual(new['macrogroups']['f'], before['macrogroups']['f'])
        back, ours, _ = cb(new, False, True, True)
        self.assertFalse(ours)
        self.assertEqual(back, before)
        self.assertEqual(m, before)

    def test_old_setup_on_twice_no_off(self):
        # the 300 (2026-12-17): RatOS's group had ON twice, no OFF, the PID button in Calibration
        m = theme(hidden=False)
        b = lambda n: {'name': n, 'color': 'group'}
        m['macrogroups']['c']['macros'] += [b('CHAMBER_HEATER_ON'), b('CHAMBER_HEATER_ON')]
        m['macrogroups']['k'] = {'name': 'Calibration', 'macros': [b('PID_CALIBRATE_CHAMBER_HEATER')]}
        new, ours, _ = cb(m, True, False, True)
        self.assertTrue(ours)
        self.assertEqual(names(new).count('CHAMBER_HEATER_OFF'), 1)
        self.assertNotIn('PID_CALIBRATE_CHAMBER_HEATER', names(new))

    def test_first_start_with_switch_on_does_both_in_one_write(self):
        new, ours, shown = cb(theme(), True, False, False)
        self.assertEqual((ours, shown), (True, True))
        self.assertTrue(new['macrogroups']['c']['showInStandby'])
        self.assertEqual(names(new)[-3:], HEATER)


if __name__ == '__main__':
    unittest.main()
