// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { meter, ringAllowed, sharpness } from './focus';

/** a dark nozzle ring on a light background; `blur` = soft edge width in px */
function ring(w: number, h: number, blur: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - w / 2, y - h / 2);
      const edge = (r: number) => 1 / (1 + Math.exp(-(d - r) / Math.max(0.3, blur)));
      const v = 200 - 170 * (edge(60) - edge(110)); // dark band between r 60 and 110
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

describe('sharpness (Q142)', () => {
  it('a sharp ring scores far higher than the same ring out of focus', () => {
    const sharp = sharpness(ring(480, 360, 0.5));
    const soft = sharpness(ring(480, 360, 6));
    const mush = sharpness(ring(480, 360, 20));
    expect(sharp).toBeGreaterThan(soft * 2);
    expect(soft).toBeGreaterThan(mush);
  });
  it('a flat picture is 0', () => {
    expect(sharpness(ring(200, 200, 0.5)) > 0).toBe(true);
    const flat = { width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4).fill(128) };
    expect(sharpness(flat)).toBe(0);
  });
  it('the bar keeps the best mark below the end, the ring only on a usable picture', () => {
    const m = meter(40, 80);
    expect(m.mark).toBeLessThan(100);
    expect(m.fill).toBeCloseTo(m.mark / 2, 5);
    expect(meter(100, 80).fill).toBe(100);
    expect(ringAllowed(true, 99, null)).toBe(false);
    expect(ringAllowed(false, 30, 80)).toBe(false);
    expect(ringAllowed(false, 50, 80)).toBe(true);
    expect(ringAllowed(false, 1, null)).toBe(true);
  });
});
