# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-parts.sh: when the System page offers "Install" for new system parts (design §10b, Q382 = 2)."""
from ravenos_folder import RAVENOS
import os
import subprocess
import tempfile
import unittest

SCRIPT = os.path.join(RAVENOS, 'scripts', 'ravenos-parts.sh')
PARTS = ['ravenos-system.sh', 'ravenos-parts.sh', 'ravenos-ab.sh', 'ravenos-ab-check.sh', 'ravenos-ab-watchdog.sh',
         'ravenos-ab-policy.sh', 'ravenos-screen.sh']


def run(*a):
    return subprocess.run(['bash', SCRIPT, *a], capture_output=True, text=True)


class Sum(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name
        for f in PARTS:
            self.write(f, f'#!/usr/bin/env bash\n# {f}\necho {f}\n')

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, f, text):
        with open(os.path.join(self.d, f), 'w') as fh:
            fh.write(text)

    def s(self):
        p = run('sum', self.d)
        self.assertEqual(p.returncode, 0, p.stderr)
        return p.stdout.strip()

    def test_stable(self):
        self.assertRegex(self.s(), r'^[0-9a-f]{16}$')
        self.assertEqual(self.s(), self.s())

    def test_each_part_counts(self):
        before = self.s()
        for f in PARTS:
            self.write(f, f'#!/usr/bin/env bash\n# {f}\necho {f} changed\n')
            after = self.s()
            self.assertNotEqual(after, before, f)
            before = after

    # Q533: comment-only changes don't ask for an install
    def test_whole_line_comments_and_blank_lines_dont_count(self):
        before = self.s()
        self.write('ravenos-system.sh', '#!/bin/bash\n\n  # a new note\n# ravenos-system.sh\n\t\necho ravenos-system.sh\n# end\n')
        self.assertEqual(self.s(), before)

    def test_comment_after_code_counts(self):
        before = self.s()
        self.write('ravenos-ab.sh', '#!/usr/bin/env bash\n# ravenos-ab.sh\necho ravenos-ab.sh # note\n')
        self.assertNotEqual(self.s(), before)

    def test_hash_in_text_counts(self):
        before = self.s()
        self.write('ravenos-ab.sh', '#!/usr/bin/env bash\n# ravenos-ab.sh\necho "ravenos-ab.sh#"\n')
        self.assertNotEqual(self.s(), before)

    def test_comment_only_file_is_fine(self):
        self.write('ravenos-screen.sh', '# only a comment\n')
        before = self.s()
        self.write('ravenos-screen.sh', '# another comment\n\n')
        self.assertEqual(self.s(), before)

    def test_missing_part_counts(self):
        before = self.s()
        os.remove(os.path.join(self.d, 'ravenos-screen.sh'))
        self.assertNotEqual(self.s(), before)

    def test_other_files_dont_count(self):
        # watchdog, fan and login scripts run from the folder and update with it: no "Install" for them
        before = self.s()
        self.write('ravenos-fan.py', 'changed\n')
        self.write('ravenos-login.sh', 'changed\n')
        self.assertEqual(self.s(), before)

    def test_matches_the_scripts_list_of_the_real_folder(self):
        real = os.path.join(RAVENOS, 'scripts')
        for f in PARTS:
            self.assertTrue(os.path.isfile(os.path.join(real, f)), f)

    def test_status_needs_root(self):
        if os.geteuid() == 0:
            self.skipTest('runs as root')
        p = run('status')
        self.assertEqual(p.returncode, 1)
        self.assertIn('needs root', p.stderr)


if __name__ == '__main__':
    unittest.main()
