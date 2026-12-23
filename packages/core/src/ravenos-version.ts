// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// RavenOS version numbers (Q386 = 1, Q387, 2026-12-13): the user sees version numbers, never commit numbers, and
// release and internal versions never look alike. Git tags on the RavenOS repo carry them:
//   vX.Y.Z      a release, tagged by hand only (Q175)
//   vX.Y.Z-dev  the start of the work towards release vX.Y.Z
// A Pi reports `git describe --tags --always`; this turns that into the label the screens show.
// Same rules in RavenOS scripts/ravenos-login.sh (the login banner).

/**
 * "v0.1.0" → "v0.1.0" (release) · "v0.1.0-dev" → "v0.1.0-dev" · "v0.1.0-dev-3-g407dc93" → "v0.1.0-dev.3"
 * · "v0.1.0-3-g407dc93" (changes after a release) → "v0.1.0+3" · "407dc93" (no tag at all) → "internal build"
 * · "" → "". A trailing "-dirty" (edited files) is dropped.
 */
export function ravenosVersionLabel(describe: string | undefined): string {
  const d = (describe ?? '').trim().replace(/-dirty$/, '');
  if (!d) return '';
  const m = d.match(/^(.*)-(\d+)-g[0-9a-f]{7,40}$/);
  if (m) {
    const tag = m[1] ?? '';
    const n = m[2] ?? '';
    if (n === '0') return tag;
    return /-dev$/.test(tag) ? `${tag}.${n}` : `${tag}+${n}`;
  }
  if (/^[0-9a-f]{7,40}$/.test(d)) return 'internal build';
  return d;
}

/** true for a release version label ("v0.1.0"); internal ones carry "-dev", "+" or no number */
export function isRavenosRelease(label: string): boolean {
  return /^v\d+\.\d+\.\d+$/.test(label);
}
