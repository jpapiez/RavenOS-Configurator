// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { jogFloor, parseZ, searchFloorError, zBand } from './switch-z';

describe('Get Z-offset rules (design-t8 §3.14)', () => {
  it('rates the Z offset with RatOS bands', () => {
    expect(zBand(0.01).word).toBe('perfect');
    expect(zBand(-0.037).word).toBe('good');
    expect(zBand(0.07)).toEqual({ word: 'high', ok: false });
    expect(zBand(-0.15).word).toBe('bad');
    expect(zBand(0.3).word).toBe('unacceptable');
  });
  it('jog floor: RatOS + 0.5 until clicks are saved, then 0.5 above the higher click', () => {
    expect(jogFloor(-7)).toBe(-6.5);
    expect(jogFloor(-7, -7.214, -7.251)).toBeCloseTo(-6.714, 6);
    expect(jogFloor(-7, -7.9, -7.2)).toBeCloseTo(-6.7, 6);
  });
  it('search box accepts RatOS −7 down to −10 only', () => {
    expect(searchFloorError('−7.50', -7)).toBeNull();
    expect(searchFloorError('-10', -7)).toBeNull();
    expect(searchFloorError('-7', -7)).toBeNull();
    expect(searchFloorError('-6.9', -7)).toMatch(/between −?-?7\.00 and -10\.00/);
    expect(searchFloorError('-10.1', -7)).not.toBeNull();
    expect(searchFloorError('abc', -7)).toMatch(/number/);
    expect(searchFloorError('', -7)).toMatch(/number/);
    expect(parseZ('−7,5')).toBe(-7.5);
  });
});
