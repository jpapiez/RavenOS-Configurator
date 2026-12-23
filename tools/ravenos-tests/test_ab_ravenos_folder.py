# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-ab-policy.sh: Go back also moves the RavenOS folder (design-ab-upgrades.md §10a, Q381 = 1)."""
from ravenos_folder import RAVENOS
import os
import subprocess
import tempfile
import unittest

HELPER = os.path.join(RAVENOS, 'scripts', 'ravenos-ab-policy.sh')
ENV = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@t', GIT_COMMITTER_NAME='t',
           GIT_COMMITTER_EMAIL='t@t', GIT_CONFIG_GLOBAL='/dev/null', LC_ALL='C')


def sh(fn, *args):
    return subprocess.run(['bash', '-c', 'set -uo pipefail; . "$1"; shift; "$@"', '_', HELPER, fn, *args],
                          capture_output=True, text=True, env=ENV)


class Folder(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = os.path.join(self.tmp.name, 'RavenOS')
        os.mkdir(self.d)
        self.git('init', '-q', '-b', 'main')
        self.write('macros/park.cfg', 'old park\n')
        self.write('macros/homing.cfg', 'old homing\n')
        self.write('ravenos.cfg', 'old main\n')
        self.old = self.commit('v1')
        self.write('macros/park.cfg', 'new park\n')
        self.write('macros/homing.cfg', 'new homing\n')
        self.write('macros/new.cfg', 'added in v2\n')
        self.new = self.commit('v2')

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *a):
        return subprocess.run(['git', '-C', self.d, *a], capture_output=True, text=True, env=ENV, check=True).stdout.strip()

    def write(self, rel, text):
        p = os.path.join(self.d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, 'w') as f:
            f.write(text)

    def read(self, rel):
        with open(os.path.join(self.d, rel)) as f:
            return f.read()

    def commit(self, msg):
        self.git('add', '-A')
        self.git('commit', '-q', '-m', msg)
        return self.git('rev-parse', 'HEAD')

    def move(self, rev):
        return sh('ravenos_folder_move', self.d, rev)

    def test_rev(self):
        self.assertEqual(sh('ravenos_folder_rev', self.d).stdout.strip(), self.new)
        self.assertEqual(sh('ravenos_folder_rev', self.tmp.name).stdout.strip(), '')

    def test_clean_move_back_and_forward(self):
        p = self.move(self.old)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout, '')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.old)
        self.assertEqual(self.git('symbolic-ref', '--short', 'HEAD'), 'main')  # Mainsail sees main, behind origin
        self.assertEqual(self.read('macros/park.cfg'), 'old park\n')
        self.assertFalse(os.path.exists(os.path.join(self.d, 'macros/new.cfg')))
        p = self.move(self.new)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(self.read('macros/park.cfg'), 'new park\n')

    def test_same_version_is_quiet(self):
        p = self.move(self.new)
        self.assertEqual((p.returncode, p.stdout), (0, ''))

    def test_edited_file_that_changed_stays_and_is_named(self):
        self.write('macros/park.cfg', 'my park\n')
        p = self.move(self.old)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.split(), ['macros/park.cfg'])
        self.assertEqual(self.read('macros/park.cfg'), 'my park\n')
        self.assertEqual(self.read('macros/homing.cfg'), 'old homing\n')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.old)

    def test_edited_file_that_didnt_change_stays_unnamed(self):
        self.write('ravenos.cfg', 'my main\n')
        p = self.move(self.old)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout, '')
        self.assertEqual(self.read('ravenos.cfg'), 'my main\n')

    def test_edited_new_file_stays(self):
        self.write('macros/new.cfg', 'my new\n')
        p = self.move(self.old)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.split(), ['macros/new.cfg'])
        self.assertEqual(self.read('macros/new.cfg'), 'my new\n')

    def test_deleted_file_stays_deleted(self):
        os.remove(os.path.join(self.d, 'macros/homing.cfg'))
        p = self.move(self.old)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.split(), ['macros/homing.cfg'])
        self.assertFalse(os.path.exists(os.path.join(self.d, 'macros/homing.cfg')))
        self.assertEqual(self.read('macros/park.cfg'), 'old park\n')

    def test_users_own_file_where_the_newer_version_has_none(self):
        # going forward: the user made macros/new.cfg themselves while on v1
        self.move(self.old)
        self.write('macros/new.cfg', 'mine\n')
        p = self.move(self.new)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.split(), ['macros/new.cfg'])
        self.assertEqual(self.read('macros/new.cfg'), 'mine\n')
        self.assertEqual(self.read('macros/park.cfg'), 'new park\n')

    def test_unknown_version_refused_untouched(self):
        p = self.move('0' * 40)
        self.assertEqual(p.returncode, 1)
        self.assertIn("isn't in the folder", p.stderr)
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.new)

    def test_waits_while_git_writes(self):
        open(os.path.join(self.d, '.git', 'index.lock'), 'w').close()
        p = self.move(self.old)
        self.assertEqual(p.returncode, 1)
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.new)

    def test_not_a_git_copy(self):
        p = sh('ravenos_folder_move', self.tmp.name, self.old)
        self.assertEqual(p.returncode, 1)

    def test_owner_run_as_self(self):
        p = sh('ravenos_owner_run', HELPER, self.d, 'ravenos_folder_rev', self.d)
        self.assertEqual(p.stdout.strip(), self.new)


if __name__ == '__main__':
    unittest.main()
