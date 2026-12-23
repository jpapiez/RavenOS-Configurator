# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""moonraker/ravenos.py: every handler it registers is a method of the RavenOS class (a method that ended up below
load_component once kept the whole part from loading: all /server/ravenos/* answered 404)."""
from ravenos_folder import RAVENOS
import ast
import os
import re
import unittest

SRC = os.path.join(RAVENOS, 'moonraker', 'ravenos.py')


class Part(unittest.TestCase):
    def setUp(self):
        with open(SRC) as f:
            self.src = f.read()
        self.tree = ast.parse(self.src)
        cls = [n for n in self.tree.body if isinstance(n, ast.ClassDef) and n.name == 'RavenOS']
        self.assertEqual(len(cls), 1)
        self.methods = {f.name for f in cls[0].body if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))}

    def test_registered_handlers_are_methods(self):
        used = set(re.findall(r'self\.(_[A-Za-z_]+)\)', self.src))
        used |= {m for m in re.findall(r'RequestType\.[A-Z| .]+, self\.(_[A-Za-z_]+)', self.src)}
        self.assertTrue(used)
        self.assertEqual(sorted(u for u in used if u not in self.methods), [])

    def test_nothing_but_load_component_outside_the_class(self):
        funcs = [n.name for n in self.tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
        self.assertEqual(funcs, ['load_component'])

    def test_endpoints(self):
        for ep in ('/server/ravenos/ab', '/server/ravenos/parts', '/server/ravenos/parts/install'):
            self.assertIn(f'"{ep}"', self.src)


if __name__ == '__main__':
    unittest.main()
