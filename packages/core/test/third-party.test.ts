// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// T4: every package's licence fits GPL-3.0 and THIRD-PARTY.md matches package-lock.json.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { badLicences, build, licenceFits } from '../../../scripts/third-party.mjs';

const ROOT = path.resolve(__dirname, '../../..');

describe('THIRD-PARTY.md (T4)', () => {
  it('knows which licences fit GPL-3.0', () => {
    expect(licenceFits('MIT')).toBe(true);
    expect(licenceFits('(MIT OR Apache-2.0)')).toBe(true);
    expect(licenceFits('MIT AND Zlib')).toBe(true);
    expect(licenceFits('SSPL-1.0')).toBe(false);
    expect(licenceFits('')).toBe(false);
    expect(badLicences([{ name: 'scichart', version: '1', license: 'MIT', dev: false }])).toHaveLength(1);
  });

  it('every package has a licence that fits GPL-3.0', () => {
    const { bad } = build(ROOT);
    expect(bad.map((p: { name: string; license: string }) => `${p.name}: ${p.license || 'none'}`)).toEqual([]);
  });

  it('THIRD-PARTY.md is up to date (run: node scripts/third-party.mjs)', () => {
    const { text } = build(ROOT);
    expect(fs.readFileSync(path.join(ROOT, 'THIRD-PARTY.md'), 'utf8')).toBe(text);
  });
});
