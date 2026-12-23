# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""The login banner shows version numbers, never commit numbers (Q386/Q387); same rules as core ravenos-version.ts."""
from ravenos_folder import RAVENOS
import pathlib
import re
import subprocess
import unittest

SCRIPT = pathlib.Path(RAVENOS) / "scripts" / "ravenos-login.sh"


def label(describe):
    fn = re.search(r"^version_label\(\) \{.*?^\}", SCRIPT.read_text(), re.S | re.M).group(0)
    return subprocess.run(["bash", "-c", fn + '\nversion_label "$1"', "_", describe],
                          capture_output=True, text=True, check=True).stdout.strip()


class LoginVersion(unittest.TestCase):
    def test_release(self):
        self.assertEqual(label("v0.1.0"), "v0.1.0")
        self.assertEqual(label("v1.2.3-0-g407dc93"), "v1.2.3")

    def test_internal(self):
        self.assertEqual(label("v0.1.0-dev"), "v0.1.0-dev")
        self.assertEqual(label("v0.1.0-dev-3-g407dc93"), "v0.1.0-dev.3")
        self.assertEqual(label("v0.1.0-3-g407dc93"), "v0.1.0+3")
        self.assertEqual(label("v0.1.0-dev-3-g407dc93-dirty"), "v0.1.0-dev.3")

    def test_no_commit_numbers(self):
        self.assertEqual(label("407dc93"), "internal build")
        self.assertEqual(label(""), "not found")


if __name__ == "__main__":
    unittest.main()
