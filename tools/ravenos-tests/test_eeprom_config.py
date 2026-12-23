# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-ab-watchdog.sh ravenos_eeprom_config: bootloader watchdog only, boot order untouched
(design-ab-failover.md §2, Q513)."""
from ravenos_folder import RAVENOS
import os
import subprocess
import unittest

HELPER = os.path.join(RAVENOS, 'scripts', 'ravenos-ab-watchdog.sh')

THE_300 = "[all]\nBOOT_UART=0\nWAKE_ON_GPIO=1\nPOWER_OFF_ON_HALT=0\n"
BENCH = "BOOT_WATCHDOG_TIMEOUT=60\n[all]\nBOOT_UART=0\nWAKE_ON_GPIO=1\nENABLE_SELF_UPDATE=1\nBOOT_ORDER=0xf14\n"


def run(cur):
    p = subprocess.run(['bash', '-c', 'set -euo pipefail; . "$1"; ravenos_eeprom_config', '_', HELPER],
                       input=cur, capture_output=True, text=True, check=True)
    return p.stdout


class EepromConfig(unittest.TestCase):
    def test_the_300_gets_only_the_watchdog_on_top(self):
        self.assertEqual(run(THE_300), "BOOT_WATCHDOG_TIMEOUT=60\n" + THE_300)

    def test_already_right_prints_nothing(self):
        self.assertEqual(run(BENCH), '')

    def test_old_watchdog_replaced_not_doubled(self):
        out = run("BOOT_WATCHDOG_TIMEOUT=30\n[all]\nBOOT_UART=0\n")
        self.assertEqual(out, "BOOT_WATCHDOG_TIMEOUT=60\n[all]\nBOOT_UART=0\n")

    def test_boot_order_never_added(self):
        self.assertNotIn('BOOT_ORDER', run(THE_300))

    def test_own_boot_order_kept(self):
        out = run("[all]\nBOOT_ORDER=0xf41\n")
        self.assertEqual(out, "BOOT_WATCHDOG_TIMEOUT=60\n[all]\nBOOT_ORDER=0xf41\n")


if __name__ == '__main__':
    unittest.main()
