# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-screen.sh: KlipperScreen rotation (Q297 = 3), picture (X) and touch (udev) turned together."""
from ravenos_folder import RAVENOS
import json
import os
import subprocess
import tempfile
import unittest

SCRIPT = os.path.join(RAVENOS, 'scripts', 'ravenos-screen.sh')
XCONF = 'etc/X11/xorg.conf.d/90-ravenos-rotate.conf'
URULE = 'etc/udev/rules.d/99-ravenos-touch.rules'


def run(root, *args):
    env = dict(os.environ, RAVENOS_SCREEN_ROOT=root)
    return subprocess.run(['bash', SCRIPT, *args], env=env, capture_output=True, text=True)


def read(root, rel):
    with open(os.path.join(root, rel)) as f:
        return f.read()


class ScreenRotation(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        unit = os.path.join(self.root, 'etc/systemd/system/KlipperScreen.service')
        os.makedirs(os.path.dirname(unit))
        open(unit, 'w').close()

    def tearDown(self):
        self.tmp.cleanup()

    def status(self):
        p = run(self.root, 'status')
        self.assertEqual(p.returncode, 0, p.stderr)
        return json.loads(p.stdout)

    def test_starts_normal(self):
        self.assertEqual(self.status(), {'screen': True, 'rotation': 0})

    def test_each_turn_pairs_picture_and_touch(self):
        pairs = {90: ('right', '0 1 0 -1 0 1 0 0 1'), 180: ('inverted', '-1 0 1 0 -1 1 0 0 1'),
                 270: ('left', '0 -1 1 1 0 0 0 0 1')}  # 270 = the pair proven on a BTT HDMI7
        for deg, (x, m) in pairs.items():
            p = run(self.root, 'rotate', str(deg))
            self.assertEqual(p.returncode, 0, p.stderr)
            xc = read(self.root, XCONF)
            for out in ('HDMI-1', 'HDMI-2', 'HDMI-A-1', 'DSI-1'):
                self.assertIn('Identifier "%s"' % out, xc)
            self.assertEqual(xc.count('Option "Rotate" "%s"' % x), 6)
            rule = read(self.root, URULE)
            self.assertIn('ENV{ID_INPUT_TOUCHSCREEN}=="1"', rule)
            self.assertIn('ENV{LIBINPUT_CALIBRATION_MATRIX}="%s"' % m, rule)
            self.assertEqual(self.status()['rotation'], deg)

    def test_zero_removes_our_files(self):
        run(self.root, 'rotate', '90')
        p = run(self.root, 'rotate', '0')
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertFalse(os.path.exists(os.path.join(self.root, XCONF)))
        self.assertFalse(os.path.exists(os.path.join(self.root, URULE)))
        self.assertEqual(self.status()['rotation'], 0)

    def test_bad_values_refused(self):
        for bad in ('45', '', '90; reboot', '-90'):
            p = run(self.root, 'rotate', bad)
            self.assertNotEqual(p.returncode, 0)
        self.assertFalse(os.path.exists(os.path.join(self.root, XCONF)))

    def test_no_screen(self):
        os.remove(os.path.join(self.root, 'etc/systemd/system/KlipperScreen.service'))
        self.assertEqual(self.status(), {'screen': False, 'rotation': 0})
        p = run(self.root, 'rotate', '90')
        self.assertNotEqual(p.returncode, 0)
        self.assertIn('no touch screen', p.stderr)


if __name__ == '__main__':
    unittest.main()
