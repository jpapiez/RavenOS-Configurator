// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Shared by the recording screen and the graph picture (Q645): the picture shows exactly the numbers of the screen.

import { clip } from './chart';
import { peaks, type Spectrum } from './dsp';

/** Linear interpolation of ys(xs) at the points `at` (xs ascending). */
export function interp(xs: ArrayLike<number>, ys: ArrayLike<number>, at: ArrayLike<number>): Float64Array {
  const out = new Float64Array(at.length);
  let j = 0;
  for (let i = 0; i < at.length; i++) {
    const x = at[i]!;
    while (j < xs.length - 2 && xs[j + 1]! < x) j++;
    const x0 = xs[j]!;
    const x1 = xs[j + 1] ?? x0;
    const t = x1 > x0 ? Math.min(1, Math.max(0, (x - x0) / (x1 - x0))) : 0;
    out[i] = ys[j]! + ((ys[j + 1] ?? ys[j]!) - ys[j]!) * t;
  }
  return out;
}

/** Belt comparison: how alike the two spectra are (%), the paired main peaks [fa, fb, va, vb] and the unpaired ones. */
export function beltStats(a: Spectrum, b: Spectrum, an: string, bn: string): { alike: number; pairs: [number, number, number, number][]; unpaired: string[] } {
  const n = clip(a.freqs);
  const f = a.freqs.subarray(0, n);
  const pa = a.sum.subarray(0, n);
  const pb = interp(b.freqs, b.sum, f);
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < n; i++) {
    if (f[i]! < 5) continue;
    dot += pa[i]! * pb[i]!;
    na += pa[i]! * pa[i]!;
    nb += pb[i]! * pb[i]!;
  }
  const alike = na && nb ? (dot / Math.sqrt(na * nb)) * 100 : 0;
  const ka = peaks(f, pa, 0.2);
  const kb = peaks(f, pb, 0.2);
  const used = new Set<number>();
  const pairs: [number, number, number, number][] = [];
  for (const [fa, va] of ka) {
    const j = kb.findIndex(([fb], i) => !used.has(i) && Math.abs(fb - fa) <= 8);
    if (j >= 0) {
      used.add(j);
      pairs.push([fa, kb[j]![0], va, kb[j]![1]]);
    }
  }
  const unpaired = [...ka.filter(([fa]) => !pairs.some((p) => p[0] === fa)).map(([f0]) => `${an} ${f0.toFixed(0)} Hz`), ...kb.filter((_, i) => !used.has(i)).map(([f0]) => `${bn} ${f0.toFixed(0)} Hz`)];
  return { alike, pairs, unpaired };
}
