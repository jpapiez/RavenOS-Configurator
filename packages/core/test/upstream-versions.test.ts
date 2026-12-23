// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { applyUpstreamVersions, newestTag, SAMPLE_MANIFEST } from '../src/index.js';

describe('newestTag', () => {
  it('sorts by number, not by list order', () => {
    expect(newestTag(['v.08', 'v0.11.0', 'v0.9.3', 'v0.10.0'])).toBe('v0.11.0');
    expect(newestTag(['v0.13.0', 'v0.14.0', 'v0.12.0'])).toBe('v0.14.0');
    expect(newestTag(['v2026.11.00', 'v2026.12.00', 'v2026.09.00'])).toBe('v2026.12.00');
  });
  it('skips betas and odd tags', () => {
    expect(newestTag(['v0.15.0-rc1', 'v0.14.0', 'latest'])).toBe('v0.14.0');
    expect(newestTag([])).toBeUndefined();
  });
});

describe('applyUpstreamVersions', () => {
  it('replaces only the upstream pieces', () => {
    const m = applyUpstreamVersions(SAMPLE_MANIFEST, { 'Klipper Mainline': 'v0.14.0', Moonraker: 'v0.11.0' });
    const parts = m.os[0]!.releases[0]!.components!;
    expect(parts.find((c) => c.name === 'Klipper Mainline')!.version).toBe('v0.14.0');
    expect(parts.find((c) => c.name === 'Moonraker')!.version).toBe('v0.11.0');
    expect(parts.find((c) => c.name.startsWith('RavenOS'))!.version).toBe('0.1.0');
    // the sample itself is untouched
    expect(SAMPLE_MANIFEST.os[0]!.releases[0]!.components![0]!.version).toBe('v0.13.0');
  });
  it('keeps the manifest when nothing was found', () => {
    expect(applyUpstreamVersions(SAMPLE_MANIFEST, null)).toBe(SAMPLE_MANIFEST);
  });
});
