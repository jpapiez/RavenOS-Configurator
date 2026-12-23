# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""scripts/ravenos-ab-policy.sh: when the safety copy is refreshed (design-ab-upgrades.md §9, Q290)."""
from ravenos_folder import RAVENOS
import os
import subprocess
import unittest

HELPER = os.path.join(RAVENOS, 'scripts', 'ravenos-ab-policy.sh')
H = 3600
NOW = 1_000_000


def due(spare, fp='new', copy_fp='old', seen_at=NOW, now=NOW, wait=3 * H):
    p = subprocess.run(['bash', '-c', 'set -euo pipefail; . "$1"; shift; ravenos_ab_due "$@"', '_', HELPER,
                        spare, fp, copy_fp, str(seen_at), str(now), str(wait)],
                       capture_output=True, text=True, check=True)
    return p.stdout.strip()


class Due(unittest.TestCase):
    def test_fresh_setup_copies_at_once(self):
        self.assertEqual(due('none'), 'now')
        self.assertEqual(due(''), 'now')

    def test_up_to_date(self):
        self.assertEqual(due('copy', fp='x', copy_fp='x'), 'current')

    def test_change_waits_three_hours(self):
        self.assertEqual(due('copy', seen_at=NOW - 3 * H + 1), 'wait')
        self.assertEqual(due('copy', seen_at=NOW - 3 * H), 'due')

    def test_switch_waits_even_when_same(self):
        # after Go back the side that was left is "previous": kept for 3 hours, then overwritten
        self.assertEqual(due('previous', fp='x', copy_fp='x'), 'wait')
        self.assertEqual(due('previous', fp='x', copy_fp='x', seen_at=NOW - 4 * H), 'due')

    def test_failed_update_can_be_tried_again_first(self):
        self.assertEqual(due('failed'), 'wait')
        self.assertEqual(due('failed', seen_at=NOW - 3 * H), 'due')

    def test_cut_off_copy_is_redone(self):
        self.assertEqual(due('incomplete', fp='x', copy_fp='x', seen_at=NOW - 5 * H), 'due')

    def test_prepared_upgrade_is_never_overwritten(self):
        self.assertEqual(due('ready', seen_at=0), 'never')

    def test_bad_seen_at_counts_as_now(self):
        self.assertEqual(due('copy', seen_at='junk'), 'wait')

    def test_wait_is_three_hours(self):
        p = subprocess.run(['bash', '-c', '. "$1"; echo $RAVENOS_AB_WAIT', '_', HELPER], capture_output=True, text=True)
        self.assertEqual(p.stdout.strip(), str(3 * H))


FILES = ['ravenos-ab.sh', 'ravenos-ab-check.sh', 'ravenos-ab-watchdog.sh', 'ravenos-ab-policy.sh']



if __name__ == '__main__':
    unittest.main()
