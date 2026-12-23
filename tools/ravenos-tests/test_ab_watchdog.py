# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-ab-watchdog.sh: kernel_watchdog_timeout=60 in config.txt on A/B drives (Q259)."""
from ravenos_folder import RAVENOS
import os
import subprocess
import tempfile
import unittest

HELPER = os.path.join(RAVENOS, 'scripts', 'ravenos-ab-watchdog.sh')

RPI_OS = """# For more options and information see
# http://rptl.io/configtxt
dtparam=audio=on
camera_auto_detect=1
display_auto_detect=1
auto_initramfs=1
dtoverlay=vc4-kms-v3d
max_framebuffers=2
disable_fw_kms_setup=1
arm_64bit=1
disable_overscan=1
arm_boost=1

[cm4]
otg_mode=1

[cm5]
dtoverlay=dwc2,dr_mode=host

[all]
"""

TAIL = "[all]\n# RavenOS A/B: watchdog until systemd takes over (Q259)\nkernel_watchdog_timeout=60\n"


def run(text):
    with tempfile.TemporaryDirectory() as d:
        f = os.path.join(d, 'config.txt')
        with open(f, 'w') as h:
            h.write(text)
        p = subprocess.run(['bash', '-c', 'set -euo pipefail; . "$1"; ravenos_kernel_watchdog "$2" && echo changed || echo same',
                            '_', HELPER, f], capture_output=True, text=True, check=True)
        with open(f) as h:
            return p.stdout.strip(), h.read()


class KernelWatchdog(unittest.TestCase):
    def test_rpi_os_config_gets_the_line_in_all(self):
        said, out = run(RPI_OS)
        self.assertEqual(said, 'changed')
        self.assertTrue(out.endswith(TAIL), out)
        self.assertEqual(out.count('[all]'), 1)  # Raspberry Pi OS's last [all] isn't doubled
        self.assertIn('[cm5]\ndtoverlay=dwc2,dr_mode=host\n', out)

    def test_second_run_changes_nothing(self):
        _, once = run(RPI_OS)
        said, twice = run(once)
        self.assertEqual(said, 'same')
        self.assertEqual(once, twice)

    def test_no_newline_at_the_end(self):
        said, out = run('arm_64bit=1')
        self.assertEqual(said, 'changed')
        self.assertEqual(out, 'arm_64bit=1\n' + TAIL)

    def test_other_value_or_place_is_replaced(self):
        said, out = run('kernel_watchdog_timeout=30\n[pi4]\narm_boost=1\n')
        self.assertEqual(said, 'changed')
        self.assertEqual(out, '[pi4]\narm_boost=1\n' + TAIL)

    def test_missing_file_is_left_alone(self):
        p = subprocess.run(['bash', '-c', '. "$1"; ravenos_kernel_watchdog /nonexistent/config.txt; echo $?', '_', HELPER],
                           capture_output=True, text=True)
        self.assertEqual(p.stdout.strip(), '1')


if __name__ == '__main__':
    unittest.main()
