// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { findNozzle, fitCircle, learnScale, medianCircle, type Picture } from './nozzle-finder';

/** Seeded noise so the tests are repeatable. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/**
 * A fake VAOC picture: dark background, bright LED-lit tip ring (outer radius R) with a dark orifice
 * (radius R·0.35) at (cx, cy), anti-aliased by 4×4 supersampling, plus noise and a soft light gradient.
 */
function fakeNozzle(w: number, h: number, cx: number, cy: number, R: number, opt: { noise?: number; seed?: number; invert?: boolean; blob?: boolean } = {}): Picture {
  const data = new Uint8ClampedArray(w * h * 4);
  const rnd = rng(opt.seed ?? 1);
  const noise = opt.noise ?? 8;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) {
          const d = Math.hypot(x + (i + 0.5) / 4 - cx, y + (j + 0.5) / 4 - cy);
          let s = 25 + (20 * x) / w; // background with a light gradient
          if (d < R * 1.6) s = 55; // the nozzle's hex body, dim
          if (d < R) s = 170; // the flat tip, lit by the LED ring
          if (d < R * 0.35) s = 15; // the orifice
          v += s;
        }
      v /= 16;
      if (opt.blob && Math.hypot(x - w * 0.2, y - h * 0.25) < 30) v = 200; // a stray reflection
      if (opt.invert) v = 255 - v;
      v += (rnd() - 0.5) * 2 * noise;
      const k = (y * w + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = v;
      data[k + 3] = 255;
    }
  return { width: w, height: h, data };
}

describe('findNozzle', () => {
  it('whole: finds a nozzle at the picture\'s edge that the middle square misses (500, 2026-12-21: x 1826 of 1920)', () => {
    const p = fakeNozzle(1920, 1080, 1790, 485, 120, { noise: 20, seed: 4 });
    const mid = findNozzle(p);
    expect(!mid || Math.hypot(mid.x - 1790, mid.y - 485) > 20).toBe(true);
    const c = findNozzle(p, { whole: true })!;
    expect(c).not.toBeNull();
    expect(Math.hypot(c.x - 1790, c.y - 485)).toBeLessThan(1);
  });
  it('finds a centred nozzle within 0.3 px', () => {
    const c = findNozzle(fakeNozzle(640, 480, 320, 240, 60))!;
    expect(c).not.toBeNull();
    expect(Math.hypot(c.x - 320, c.y - 240)).toBeLessThan(0.3);
  });

  it('finds sub-pixel off-centre positions within 0.3 px', () => {
    for (const [cx, cy, seed] of [[331.4, 228.7, 2], [298.25, 251.6, 3], [340.8, 262.1, 4]] as const) {
      const c = findNozzle(fakeNozzle(640, 480, cx, cy, 55, { seed }))!;
      expect(Math.hypot(c.x - cx, c.y - cy)).toBeLessThan(0.3);
    }
  });

  it('works on a big picture (1920 × 1080) with heavy noise', () => {
    const c = findNozzle(fakeNozzle(1920, 1080, 977.3, 531.8, 170, { noise: 30, seed: 9 }))!;
    expect(Math.hypot(c.x - 977.3, c.y - 531.8)).toBeLessThan(0.5);
  });

  it('works on an inverted picture (dark tip on a bright background)', () => {
    const c = findNozzle(fakeNozzle(640, 480, 312.6, 244.2, 60, { invert: true }))!;
    expect(Math.hypot(c.x - 312.6, c.y - 244.2)).toBeLessThan(0.3);
  });

  it('is not pulled away by a stray reflection', () => {
    const c = findNozzle(fakeNozzle(640, 480, 325, 238, 60, { blob: true }))!;
    expect(Math.hypot(c.x - 325, c.y - 238)).toBeLessThan(0.5);
  });

  it('a 1 px move of the nozzle shows as 1 px (±0.15)', () => {
    const a = findNozzle(fakeNozzle(640, 480, 320, 240, 60, { seed: 5 }))!;
    const b = findNozzle(fakeNozzle(640, 480, 321, 240, 60, { seed: 6 }))!;
    expect(b.x - a.x).toBeGreaterThan(0.85);
    expect(b.x - a.x).toBeLessThan(1.15);
  });

  it('returns null on an empty picture', () => {
    const w = 320, h = 240;
    const data = new Uint8ClampedArray(w * h * 4).fill(40);
    expect(findNozzle({ width: w, height: h, data })).toBeNull();
  });
});

describe('fitCircle', () => {
  it('fits exact points', () => {
    const pts: [number, number, number][] = [];
    for (let a = 0; a < 2 * Math.PI; a += 0.1) pts.push([10 + 5 * Math.cos(a), -3 + 5 * Math.sin(a), 1]);
    const c = fitCircle(pts)!;
    expect(c.x).toBeCloseTo(10, 6);
    expect(c.y).toBeCloseTo(-3, 6);
    expect(c.r).toBeCloseTo(5, 6);
  });
});

describe('medianCircle', () => {
  const C = (x: number, y: number) => ({ x, y, r: 50, score: 0.5 });
  it('takes the median and accepts a tight spread', () => {
    const m = medianCircle([C(10, 10), C(10.4, 10), C(9.8, 10.2), C(10.1, 9.9), C(10, 10.3)]);
    expect(m.circle!.x).toBeCloseTo(10, 6);
    expect(m.spread).toBeLessThan(2);
  });
  it('refuses a wide spread or a missing find', () => {
    expect(medianCircle([C(10, 10), C(10, 10), C(14, 10), C(10, 10), C(10, 10)]).circle).toBeNull();
    expect(medianCircle([C(10, 10), null, C(10, 10)]).circle).toBeNull();
  });
});

describe('learnScale', () => {
  it('undoes a rotated, mirrored camera', () => {
    // camera: 200 px/mm, rotated 3°, picture y mirrored (machine Y+ = picture up)
    const k = 200, t = (3 * Math.PI) / 180;
    const toPx = (mx: number, my: number) => ({ x: 400 + k * (Math.cos(t) * mx - Math.sin(t) * my), y: 300 - k * (Math.sin(t) * mx + Math.cos(t) * my) });
    const s = learnScale(toPx(0, 0), toPx(0.5, 0), toPx(0, 0.5), 0.5)!;
    expect(s.pxPerMm).toBeCloseTo(200, 6);
    const p = toPx(0.123, -0.045);
    const [dx, dy] = s.toMm(p.x - 400, p.y - 300);
    expect(dx).toBeCloseTo(0.123, 9);
    expect(dy).toBeCloseTo(-0.045, 9);
  });
  it('refuses when a test move didn\'t show in the picture', () => {
    expect(learnScale({ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 0, y: 100 }, 0.5)).toBeNull();
  });
});
