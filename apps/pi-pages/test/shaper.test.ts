// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Expected numbers come from Klipper's own shaper_calibrate.py (numpy) run on the 500 IDEX
// (Klipper with bulk_sensor, 2026-12-07) on exactly this synthetic signal.
import { describe, expect, it } from 'vitest';
import { spectrum, type Sample } from '../src/dsp';
import { findBestShaper } from '../src/shaper';

const fs = 3200;
const N = fs * 20;
const samples: Sample[] = [];
for (let i = 0; i < N; i++) {
  const t = i / fs;
  const P = 2 * Math.PI;
  samples.push([
    t,
    900 * Math.sin(P * 42 * t) + 300 * Math.sin(P * 96 * t + 1) + 50 * Math.sin(P * 7 * t) + 40 * Math.sin(P * (5 + 3 * t) * t),
    700 * Math.sin(P * 47 * t + 0.3) + 200 * Math.sin(P * 120 * t),
    100 * Math.sin(P * 30 * t),
  ]);
}

describe('matches Klipper SHAPER_CALIBRATE', () => {
  const s = spectrum(samples)!;
  it('PSD (Welch, Kaiser 6, 2048-point windows)', () => {
    expect(s.freqs.length).toBe(1025);
    expect(s.x[27]).toBeCloseTo(173499.910213, 2);
    expect(s.sum[30]).toBeCloseTo(105923.902061, 2);
  });
  it('shaper fit and recommendation', () => {
    const { all, best } = findBestShaper(s.freqs, s.sum);
    expect(best.name).toBe('mzv');
    expect(best.freq).toBeCloseTo(44.2, 1);
    const want: [string, number, number, number, number][] = [
      ['zv', 43.8, 0.017223, 0.085416, 7476.4],
      ['mzv', 44.2, 0, 0.104252, 5755.3],
      ['ei', 54.4, 0, 0.11134, 5388.9],
      ['2hump_ei', 69.8, 0, 0.116225, 5162.4],
      ['3hump_ei', 87.6, 0.0002, 0.117823, 5092.4],
    ];
    want.forEach(([name, f, v, sm, acc], i) => {
      const r = all[i]!;
      expect(r.name).toBe(name);
      expect(r.freq).toBeCloseTo(f, 1);
      expect(r.vibrs).toBeCloseTo(v, 5);
      expect(r.smoothing).toBeCloseTo(sm, 5);
      expect(r.maxAccel).toBeCloseTo(acc, 0);
    });
  });
});
