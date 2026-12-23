# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""moonraker/ravenos.py _tidy_buttons: Mainsail buttons left from an older setup, once per printer (audit-ratos-removal A1)."""
from ravenos_folder import RAVENOS
import ast
import copy
import json
import os
import unittest
from typing import Any, Dict, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(RAVENOS, 'moonraker', 'ravenos.py')


def load():
    src = open(SRC).read()
    cls = next(n for n in ast.parse(src).body if isinstance(n, ast.ClassDef) and n.name == 'RavenOS')
    fns = [f for f in cls.body if isinstance(f, ast.FunctionDef) and f.name in ('_tidy_buttons', '_tidy_v1', '_join_calibration', '_drop_button')]
    for f in fns:
        f.decorator_list = []
    ns = {'Any': Any, 'Dict': Dict, 'Optional': Optional}
    exec(compile(ast.Module(body=fns, type_ignores=[]), SRC, 'exec'), ns)
    ns['RavenOS'] = type('RavenOS', (), {'_tidy_v1': staticmethod(ns['_tidy_v1']),
                                        '_join_calibration': staticmethod(ns['_join_calibration']),
                                        '_drop_button': staticmethod(ns['_drop_button'])})
    return ns['_tidy_buttons']


tidy = load()
M300 = json.load(open(os.path.join(HERE, 'fixtures', 'mainsail-macros-300.json')))
# the 300's Klipper macros after this change: signposts gone, CALIBRATE_BED_MESH new
OLD = {'GENERATE_SHAPER_GRAPHS', 'CACHE_IS_GRAPH_FILES', 'MEASURE_COREXY_BELT_TENSION', 'SAVE_Z_OFFSET', 'IDEX_SET_CENTER_KINEMATIC_POSITION'}
K300 = set(json.load(open(os.path.join(HERE, 'fixtures', 'klipper-macros-300.json')))) - OLD | {'CALIBRATE_BED_MESH'}


def group(m, name):
    return next(g for g in m['macrogroups'].values() if g.get('name') == name)


def names(m, name):
    return [x['name'] for x in group(m, name)['macros']]


class The300(unittest.TestCase):
    def setUp(self):
        self.before = copy.deepcopy(M300)
        self.new, self.v = tidy(M300, K300, 0)

    def test_input_untouched_and_version_set(self):
        self.assertEqual(M300, self.before)
        self.assertEqual(self.v, 2)                 # no SKEW_CORRECTION macro on that printer: v3 waits

    def test_calibration_group(self):
        self.assertEqual(names(self.new, 'Calibration'), ['PID_CALIBRATE_HOTEND', 'PID_CALIBRATE_BED', 'PID_CALIBRATE_CHAMBER_HEATER',
                                                          'BEACON_RAVENOS_CALIBRATE', 'CALIBRATE_BED_MESH', 'INITIALIZE_PA_TUNING'])
        self.assertEqual([m['pos'] for m in group(self.new, 'Calibration')['macros']], [1, 2, 3, 4, 5, 6])

    def test_dead_and_double_buttons_go(self):
        self.assertEqual(names(self.new, 'Chamber'), ['CHAMBER_FILTER_ON', 'CHAMBER_FILTER_OFF', 'CHAMBER_HEATER_ON'])
        self.assertNotIn('JOIN_SPOOLS', names(self.new, 'Filament'))       # IDEX only, the 300 is a Hybrid
        self.assertNotIn('NOZZLE_SCRUB', names(self.new, 'Printer'))
        self.assertIn('USE_ADAPTIVE_HEATSOAK', names(self.new, 'Printer'))
        self.assertEqual(names(self.new, 'IDEX'), [])                       # no IDEX macros on a Hybrid

    def test_chamber_group_shown(self):
        g = group(self.new, 'Chamber')
        self.assertEqual((g['showInStandby'], g['showInPause'], g['showInPrinting']), (True, True, True))

    def test_slicer_macro_hidden(self):
        self.assertEqual(self.new['hiddenMacros'], ['RATOS'])

    def test_no_ratos_button_left(self):
        self.assertNotIn('RATOS', json.dumps(self.new['macrogroups']).upper())

    def test_once_only(self):
        self.assertEqual(tidy(M300, K300, 2), (None, 2))
        # a second run over its own result changes nothing either
        self.assertEqual(tidy(self.new, K300, 0)[0], None)


class Edges(unittest.TestCase):
    def test_no_mainsail_settings_yet_waits(self):
        self.assertEqual(tidy(None, K300, 0), (None, 0))
        self.assertEqual(tidy({'mode': 'simple'}, K300, 0), (None, 0))

    def test_new_name_already_there_old_one_dropped(self):
        b = lambda n: {'name': n, 'color': 'group'}
        m = {'macrogroups': {'k': {'name': 'Calibration', 'macros': [b('BEACON_RAVENOS_CALIBRATE'), b('BEACON_RATOS_CALIBRATE')]}}}
        new, _ = tidy(m, {'BEACON_RAVENOS_CALIBRATE'}, 0)
        self.assertEqual(names(new, 'Calibration'), ['BEACON_RAVENOS_CALIBRATE'])

    def test_user_hidden_macros_kept(self):
        m = {'hiddenMacros': ['M600'], 'macrogroups': {}}
        new, _ = tidy(m, {'RATOS', 'M600'}, 0)
        self.assertEqual(new['hiddenMacros'], ['M600', 'RATOS'])


class Version2(unittest.TestCase):
    """Q526: empty groups with no name go; at version 1 nothing else is redone."""
    def m(self):
        b = lambda n: {'name': n, 'color': 'group'}
        return {'hiddenMacros': [], 'macrogroups': {
            'a': {'name': '', 'macros': []}, 'b': {'name': '  ', 'macros': []},
            'c': {'name': '', 'macros': [b('M600')]},                   # unnamed but has a button: stays
            'i': {'name': 'IDEX', 'macros': []},                         # named: stays (hidden elsewhere, Q526 rule 3)
            'k': {'name': 'Chamber', 'showInStandby': False, 'macros': [b('GONE_MACRO')]}}}

    def test_from_version_1_only_empty_unnamed_go(self):
        new, v = tidy(self.m(), {'M600', 'RATOS'}, 1)
        self.assertEqual(v, 2)
        self.assertEqual(sorted(new['macrogroups']), ['c', 'i', 'k'])
        self.assertEqual(new['macrogroups']['k'], self.m()['macrogroups']['k'])   # v1 steps not redone
        self.assertEqual(new['hiddenMacros'], [])

    def test_from_version_0_everything(self):
        new, _ = tidy(self.m(), {'M600'}, 0)
        self.assertEqual(sorted(new['macrogroups']), ['c', 'i', 'k'])
        self.assertEqual(new['macrogroups']['k']['macros'], [])


class Version3(unittest.TestCase):
    """Q651: SKEW_CORRECTION joins the Calibration group, last; nothing older is redone."""
    def m(self):
        b = lambda n: {'name': n, 'color': 'group', 'pos': 1}
        return {'hiddenMacros': [], 'macrogroups': {
            'a': {'name': '', 'macros': []},                              # v2 step: would go, but isn't redone
            'k': {'name': 'Calibration', 'macros': [b('PID_CALIBRATE_HOTEND'), dict(b('INITIALIZE_PA_TUNING'), pos=2)]}}}

    def test_from_version_2_button_added_last(self):
        new, v = tidy(self.m(), {'PID_CALIBRATE_HOTEND', 'INITIALIZE_PA_TUNING', 'SKEW_CORRECTION'}, 2)
        self.assertEqual(v, 5)                      # no SKEW_SAVE macro: v4 adds nothing, v5 removes nothing
        self.assertEqual(names(new, 'Calibration'), ['PID_CALIBRATE_HOTEND', 'INITIALIZE_PA_TUNING', 'SKEW_CORRECTION'])
        self.assertEqual([x['pos'] for x in group(new, 'Calibration')['macros']], [1, 2, 3])
        self.assertEqual(group(new, 'Calibration')['macros'][2]['showInPrinting'], False)
        self.assertIn('a', new['macrogroups'])

    def test_already_placed_or_macro_missing_unchanged(self):
        m = self.m()
        m['macrogroups']['x'] = {'name': 'Mine', 'macros': [{'name': 'SKEW_CORRECTION'}]}
        self.assertEqual(tidy(m, {'SKEW_CORRECTION'}, 2), (None, 5))  # v4/v5: nothing for SKEW_SAVE
        self.assertEqual(tidy(self.m(), {'PID_CALIBRATE_HOTEND'}, 2), (None, 2))

    def test_klipper_without_the_new_macro_yet_waits(self):
        # Moonraker restarted before Klipper loaded the new macros (the 500, 2026-12-22): stay at 2, add it next time
        self.assertEqual(tidy(self.m(), {'PID_CALIBRATE_HOTEND', 'INITIALIZE_PA_TUNING'}, 2), (None, 2))
        new, v = tidy(self.m(), {'PID_CALIBRATE_HOTEND', 'INITIALIZE_PA_TUNING', 'SKEW_CORRECTION'}, 2)
        self.assertEqual((names(new, 'Calibration')[-1], v), ('SKEW_CORRECTION', 5))


class Version4(unittest.TestCase):
    """Q656: SKEW_SAVE joins the Calibration group right after SKEW_CORRECTION, while Klipper has that macro."""
    def m(self):
        b = lambda n, p: {'name': n, 'color': 'group', 'pos': p}
        return {'hiddenMacros': [], 'macrogroups': {
            'k': {'name': 'Calibration', 'macros': [b('PID_CALIBRATE_HOTEND', 1), b('SKEW_CORRECTION', 2),
                                                    b('MINE', 3)]}}}

    def test_from_version_3_after_skew_correction(self):
        new, v = tidy(self.m(), {'PID_CALIBRATE_HOTEND', 'SKEW_CORRECTION', 'SKEW_SAVE', 'MINE'}, 3)
        self.assertEqual(v, 4)
        self.assertEqual(names(new, 'Calibration'), ['PID_CALIBRATE_HOTEND', 'SKEW_CORRECTION', 'SKEW_SAVE', 'MINE'])
        self.assertEqual([x['pos'] for x in group(new, 'Calibration')['macros']], [1, 2, 3, 4])

    def test_done_is_not_redone(self):
        self.assertEqual(tidy(self.m(), {'SKEW_CORRECTION', 'SKEW_SAVE'}, 4), (None, 4))


class Version5(unittest.TestCase):
    """Q658: the SKEW_SAVE button goes again once Klipper no longer has the macro; never added from version 3."""
    def m(self, *extra):
        b = lambda n, p: {'name': n, 'color': 'group', 'pos': p}
        ms = [b('PID_CALIBRATE_HOTEND', 1), b('SKEW_CORRECTION', 2)] + [b(n, 3 + i) for i, n in enumerate(extra)]
        return {'hiddenMacros': [], 'macrogroups': {'k': {'name': 'Calibration', 'macros': ms}}}

    def test_from_version_4_button_removed(self):
        new, v = tidy(self.m('SKEW_SAVE', 'MINE'), {'PID_CALIBRATE_HOTEND', 'SKEW_CORRECTION', 'MINE'}, 4)
        self.assertEqual(v, 5)
        self.assertEqual(names(new, 'Calibration'), ['PID_CALIBRATE_HOTEND', 'SKEW_CORRECTION', 'MINE'])
        self.assertEqual([x['pos'] for x in group(new, 'Calibration')['macros']], [1, 2, 3])

    def test_from_version_3_nothing_added(self):
        self.assertEqual(tidy(self.m(), {'PID_CALIBRATE_HOTEND', 'SKEW_CORRECTION'}, 3), (None, 5))

    def test_klipper_still_has_skew_save_waits(self):
        self.assertEqual(tidy(self.m('SKEW_SAVE'), {'SKEW_CORRECTION', 'SKEW_SAVE'}, 4), (None, 4))


if __name__ == '__main__':
    unittest.main()
