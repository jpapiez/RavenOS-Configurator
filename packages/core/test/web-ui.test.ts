// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { DEFAULT_WEB_UI, SAMPLE_MANIFEST, WEB_UIS, getWebUi } from '../src/index.js';

describe('step 3 · Interface', () => {
  it('offers Mainsail only (Fluidd dropped, Q49 = 3)', () => {
    expect(WEB_UIS.map((u) => u.id)).toEqual(['mainsail']);
    expect(DEFAULT_WEB_UI).toBe('mainsail');
    expect(getWebUi('mainsail').recommended).toBe(true);
  });

  it('keeps the web interface off the OS cards (shown in step 3)', () => {
    const names = SAMPLE_MANIFEST.os.flatMap((o) => o.releases.flatMap((r) => (r.components ?? []).map((c) => c.name)));
    expect(names).not.toContain('Mainsail');
  });
});
