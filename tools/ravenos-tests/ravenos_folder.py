# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
"""Where the RavenOS repo is: next to this repo (../RavenOS), or the RAVENOS environment variable."""
import os

RAVENOS = os.path.abspath(os.environ.get("RAVENOS") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "RavenOS"))
if not os.path.isfile(os.path.join(RAVENOS, "ravenos.cfg")):
    raise SystemExit("No RavenOS folder at %s: set RAVENOS=<folder>" % RAVENOS)
