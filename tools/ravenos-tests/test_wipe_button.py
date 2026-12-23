# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""moonraker/ravenos.py _wipe_buttons: NOZZLE_WIPE in Mainsail's Filament group while nozzle_wipe_enable is True."""
from ravenos_folder import RAVENOS
import ast
import os
import unittest
from typing import Any

SRC = os.path.join(RAVENOS, 'moonraker', 'ravenos.py')


def load():
    src = open(SRC).read()
    cls = next(n for n in ast.parse(src).body if isinstance(n, ast.ClassDef) and n.name == 'RavenOS')
    fn = next(f for f in cls.body if isinstance(f, ast.FunctionDef) and f.name == '_wipe_buttons')
    fn.decorator_list = []
    ns = {'Any': Any}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), SRC, 'exec'), ns)
    return ns['_wipe_buttons']


wb = load()


def theme():
    b = lambda i, n: {'pos': i, 'name': n, 'color': 'group', 'showInStandby': True, 'showInPrinting': True, 'showInPause': True}
    return {'mode': 'expert', 'macrogroups': {
        'c': {'name': 'Chamber', 'macros': [b(1, 'CHAMBER_FILTER_ON')]},
        'f': {'name': 'Filament', 'showInStandby': True, 'showInPause': True, 'showInPrinting': True, 'macros': [b(1, 'LOAD_FILAMENT'), b(2, 'UNLOAD_FILAMENT'), b(3, 'M600')]}}}


def names(m, gid='f'):
    return [x['name'] for x in m['macrogroups'][gid]['macros']]


class WipeButton(unittest.TestCase):
    def test_on_adds_at_the_end_of_filament_standby_only(self):
        new, ours = wb(theme(), True, False)
        self.assertTrue(ours)
        self.assertEqual(names(new), ['LOAD_FILAMENT', 'UNLOAD_FILAMENT', 'M600', 'NOZZLE_WIPE'])
        btn = new['macrogroups']['f']['macros'][-1]
        self.assertEqual((btn['pos'], btn['showInStandby'], btn['showInPrinting'], btn['showInPause']), (4, True, False, False))
        self.assertEqual(new['mode'], 'expert')

    def test_on_again_changes_nothing(self):
        new, _ = wb(theme(), True, False)
        self.assertEqual(wb(new, True, True), (None, True))

    def test_off_takes_our_button_out(self):
        new, _ = wb(theme(), True, False)
        back, ours = wb(new, False, True)
        self.assertFalse(ours)
        self.assertEqual(back, theme())

    def test_users_own_button_is_never_touched(self):
        m = theme()
        m['macrogroups']['c']['macros'].append({'pos': 2, 'name': 'NOZZLE_WIPE'})
        self.assertEqual(wb(m, True, False), (None, False))
        m = theme()
        m['macrogroups']['f']['macros'].append({'pos': 4, 'name': 'nozzle_wipe'})
        self.assertEqual(wb(m, False, False), (None, False))

    def test_deleted_by_the_user_stays_deleted_while_on(self):
        self.assertEqual(wb(theme(), True, True), (None, True))
        self.assertEqual(wb(theme(), False, True), (None, False))

    def test_no_mainsail_settings_waits(self):
        self.assertEqual(wb(None, True, False), (None, False))
        self.assertEqual(wb({'mode': 'expert'}, True, False), (None, False))

    def test_no_filament_group_switch_on_makes_one(self):
        # Q526 rule 1
        m = theme()
        del m['macrogroups']['f']
        new, ours = wb(m, True, False)
        g = new['macrogroups']['ravenos-filament']
        self.assertEqual((g['name'], g['showInStandby'], g['showInPause'], g['showInPrinting']), ('Filament', True, True, True))
        self.assertEqual(names(new, 'ravenos-filament'), ['NOZZLE_WIPE'])
        self.assertTrue(ours)
        self.assertEqual(wb(m, False, False), (None, False))

    def test_switch_on_shows_a_hidden_filament_group(self):
        m = theme()
        m['macrogroups']['f'].update(showInStandby=False, showInPause=False, showInPrinting=False)
        new, _ = wb(m, True, False)
        g = new['macrogroups']['f']
        self.assertEqual((g['showInStandby'], g['showInPause'], g['showInPrinting']), (True, True, True))
        self.assertEqual(names(new)[-1], 'NOZZLE_WIPE')


if __name__ == '__main__':
    unittest.main()
