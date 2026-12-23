# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""moonraker/ravenos.py _empty_groups: empty Mainsail groups hidden, shown again once they have buttons (Q526 rule 3)."""
from ravenos_folder import RAVENOS
import ast
import copy
import os
import unittest
from typing import Any, Dict

SRC = os.path.join(RAVENOS, 'moonraker', 'ravenos.py')


def load():
    src = open(SRC).read()
    cls = next(n for n in ast.parse(src).body if isinstance(n, ast.ClassDef) and n.name == 'RavenOS')
    fn = next(f for f in cls.body if isinstance(f, ast.FunctionDef) and f.name == '_empty_groups')
    fn.decorator_list = []
    ns = {'Any': Any, 'Dict': Dict}
    exec(compile(ast.Module(body=[fn], type_ignores=[]), SRC, 'exec'), ns)
    return ns['_empty_groups']


eg = load()
ON = {'showInStandby': True, 'showInPause': True, 'showInPrinting': True}
OFF = {'showInStandby': False, 'showInPause': False, 'showInPrinting': False}
B = {'name': 'IDEX_PARK', 'color': 'group'}


def m(**groups):
    return {'mode': 'expert', 'macrogroups': groups}


class EmptyGroups(unittest.TestCase):
    def test_empty_named_group_hidden_and_remembered(self):
        src = m(i=dict(name='IDEX', macros=[], **ON), f=dict(name='Filament', macros=[B], **ON))
        before = copy.deepcopy(src)
        new, hid = eg(src, {})
        self.assertEqual(src, before)
        self.assertEqual({k: new['macrogroups']['i'][k] for k in OFF}, OFF)
        self.assertEqual(new['macrogroups']['f'], src['macrogroups']['f'])
        self.assertEqual(hid, {'i': ON})

    def test_second_run_changes_nothing(self):
        new, hid = eg(m(i=dict(name='IDEX', macros=[], **ON)), {})
        self.assertEqual(eg(new, hid), (None, hid))

    def test_shown_again_with_old_flags_when_buttons_come_back(self):
        old = {'showInStandby': True, 'showInPause': False, 'showInPrinting': True}
        new, hid = eg(m(c=dict(name='Chamber', macros=[B], **OFF)), {'c': old})
        self.assertEqual({k: new['macrogroups']['c'][k] for k in OFF}, old)
        self.assertEqual(hid, {})

    def test_shown_by_a_switch_just_forgotten(self):
        self.assertEqual(eg(m(c=dict(name='Chamber', macros=[B], **ON)), {'c': ON}), (None, {}))

    def test_user_hidden_group_never_shown(self):
        self.assertEqual(eg(m(c=dict(name='Chamber', macros=[B], **OFF)), {}), (None, {}))
        self.assertEqual(eg(m(c=dict(name='Chamber', macros=[], **OFF)), {}), (None, {}))

    def test_deleted_group_forgotten(self):
        self.assertEqual(eg(m(), {'gone': ON}), (None, {}))

    def test_unnamed_left_alone_and_no_settings_wait(self):
        self.assertEqual(eg(m(a=dict(name='', macros=[], **ON)), {}), (None, {}))
        self.assertEqual(eg(None, {'x': ON}), (None, {'x': ON}))


if __name__ == '__main__':
    unittest.main()
