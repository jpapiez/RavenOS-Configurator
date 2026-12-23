// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { isRavenosRelease, ravenosVersionLabel as l } from '../src/ravenos-version.js';

describe('ravenosVersionLabel (Q386/Q387)', () => {
  it('shows a release as its number', () => {
    expect(l('v0.1.0')).toBe('v0.1.0');
    expect(l('v1.2.3-0-g407dc93')).toBe('v1.2.3');
  });
  it('marks internal versions so they never look like a release', () => {
    expect(l('v0.1.0-dev')).toBe('v0.1.0-dev');
    expect(l('v0.1.0-dev-3-g407dc93')).toBe('v0.1.0-dev.3');
    expect(l('v0.1.0-3-g407dc93')).toBe('v0.1.0+3');
    expect(l('v0.1.0-dev-3-g407dc93-dirty')).toBe('v0.1.0-dev.3');
  });
  it('never shows a bare commit number', () => {
    expect(l('407dc93')).toBe('internal build');
    expect(l('407dc93-dirty')).toBe('internal build');
    expect(l('')).toBe('');
    expect(l(undefined)).toBe('');
  });
  it('tells releases from internal labels', () => {
    expect(isRavenosRelease('v0.1.0')).toBe(true);
    for (const x of ['v0.1.0-dev', 'v0.1.0-dev.3', 'v0.1.0+3', 'internal build', '']) expect(isRavenosRelease(x)).toBe(false);
  });
});
