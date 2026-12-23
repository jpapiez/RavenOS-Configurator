// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Input-shaper fit, written from Klipper's klippy/extras/shaper_defs.py and shaper_calibrate.py
// (GPL-3.0, Dmitry Butyugin): same shapers, same scoring, so "recommended" matches SHAPER_CALIBRATE.

import { MAX_FREQ, normalize } from './dsp';

const SHAPER_VIBRATION_REDUCTION = 20;
const DEFAULT_DAMPING_RATIO = 0.1;
const MAX_SHAPER_FREQ = 150;
const TEST_DAMPING_RATIOS = [0.075, 0.1, 0.15];
const DEFAULT_SCV = 5;

type Shaper = { A: number[]; T: number[] };

function zv(f: number, dr: number): Shaper {
  const df = Math.sqrt(1 - dr * dr);
  const K = Math.exp((-dr * Math.PI) / df);
  const td = 1 / (f * df);
  return { A: [1, K], T: [0, 0.5 * td] };
}

// Klipper's get_mzv_shaper with its defaults (n = 3, t = 0.75): the classic MZV shaper.
function mzv(f: number, dr: number): Shaper {
  const df = Math.sqrt(1 - dr * dr);
  const K = Math.exp((-0.75 * dr * Math.PI) / df);
  const td = 1 / (f * df);
  const a1 = 1 - 1 / Math.SQRT2;
  const a2 = (Math.SQRT2 - 1) * K;
  const a3 = a1 * K * K;
  return { A: [a1, a2, a3], T: [0, 0.375 * td, 0.75 * td] };
}

function zvd(f: number, dr: number): Shaper {
  const df = Math.sqrt(1 - dr * dr);
  const K = Math.exp((-dr * Math.PI) / df);
  const td = 1 / (f * df);
  return { A: [1, 2 * K, K * K], T: [0, 0.5 * td, td] };
}

function ei(f: number, dr: number, vtol = 1 / SHAPER_VIBRATION_REDUCTION): Shaper {
  const df = Math.sqrt(1 - dr * dr);
  const td = 1 / (f * df);
  const a1 = 0.24968 + 0.24961 * vtol + ((0.80008 + 1.23328 * vtol) + (0.49599 + 3.17316 * vtol) * dr) * dr;
  const a3 = 0.25149 + 0.21474 * vtol + ((-0.83249 + 1.41498 * vtol) + (0.85181 - 4.90094 * vtol) * dr) * dr;
  const a2 = 1 - a1 - a3;
  const t2 =
    0.4999 +
    ((0.46159 + 8.57843 * vtol) * vtol + ((4.26169 - 108.644 * vtol) * vtol + (1.75601 + 336.989 * vtol) * vtol * dr) * dr) * dr;
  return { A: [a1, a2, a3], T: [0, t2 * td, td] };
}

function fromExpansion(f: number, dr: number, t: number[][], a: number[][]): Shaper {
  const tau = 1 / f;
  const A: number[] = [];
  const T: number[] = [];
  const k = a[0]!.length;
  for (let i = 0; i < a.length; i++) {
    let u = t[i]![k - 1]!;
    let v = a[i]![k - 1]!;
    for (let j = 0; j < k - 1; j++) {
      u = u * dr + t[i]![k - j - 2]!;
      v = v * dr + a[i]![k - j - 2]!;
    }
    T.push(u * tau);
    A.push(v);
  }
  return { A, T };
}

const hump2 = (f: number, dr: number) =>
  fromExpansion(
    f,
    dr,
    [[0, 0, 0, 0], [0.4989, 0.1627, -0.54262, 6.1618], [0.99748, 0.18382, -1.5827, 8.1712], [1.4992, -0.09297, -0.28338, 1.8571]],
    [[0.16054, 0.76699, 2.2656, -1.2275], [0.33911, 0.45081, -2.5808, 1.7365], [0.34089, -0.61533, -0.68765, 0.42261], [0.15997, -0.60246, 1.0028, -0.93145]],
  );
const hump3 = (f: number, dr: number) =>
  fromExpansion(
    f,
    dr,
    [[0, 0, 0, 0], [0.49974, 0.23834, 0.44559, 12.472], [0.99849, 0.29808, -2.3646, 23.399], [1.4987, 0.10306, -2.0139, 17.032], [1.9996, -0.28231, 0.61536, 5.4045]],
    [[0.11275, 0.76632, 3.2916, -1.4438], [0.23698, 0.61164, -2.5785, 4.8522], [0.30008, -0.19062, -2.1456, 0.13744], [0.23775, -0.73297, 0.46885, -2.0865], [0.11244, -0.45439, 0.96382, -1.46]],
  );

export const SHAPERS: { name: string; init: (f: number, dr: number) => Shaper; minFreq: number }[] = [
  { name: 'zv', init: zv, minFreq: 21 },
  { name: 'mzv', init: mzv, minFreq: 23 },
  { name: 'zvd', init: zvd, minFreq: 29 },
  { name: 'ei', init: ei, minFreq: 29 },
  { name: '2hump_ei', init: hump2, minFreq: 39 },
  { name: '3hump_ei', init: hump3, minFreq: 48 },
];
/** The ones Klipper's SHAPER_CALIBRATE tries. */
export const AUTOTUNE = ['zv', 'mzv', 'ei', '2hump_ei', '3hump_ei'];

/** Shaper response (remaining amplitude 0–1) at each test frequency. */
export function shaperResponse(s: Shaper, dr: number, freqs: ArrayLike<number>): Float64Array {
  const { A, T } = s;
  const invD = 1 / A.reduce((a, b) => a + b, 0);
  const last = T[T.length - 1]!;
  const out = new Float64Array(freqs.length);
  for (let k = 0; k < freqs.length; k++) {
    const omega = 2 * Math.PI * freqs[k]!;
    const damping = dr * omega;
    const omegaD = omega * Math.sqrt(1 - dr * dr);
    let S = 0;
    let C = 0;
    for (let i = 0; i < A.length; i++) {
      const W = A[i]! * Math.exp(-damping * (last - T[i]!));
      S += W * Math.sin(omegaD * T[i]!);
      C += W * Math.cos(omegaD * T[i]!);
    }
    out[k] = Math.sqrt(S * S + C * C) * invD;
  }
  return out;
}

function remaining(s: Shaper, dr: number, freqs: Float64Array, psd: Float64Array): [number, Float64Array] {
  const vals = shaperResponse(s, dr, freqs);
  let max = 0;
  for (const v of psd) if (v > max) max = v;
  const thr = max / SHAPER_VIBRATION_REDUCTION;
  let rem = 0;
  let all = 0;
  for (let k = 0; k < psd.length; k++) {
    rem += Math.max(vals[k]! * psd[k]! - thr, 0);
    all += Math.max(psd[k]! - thr, 0);
  }
  return [all > 0 ? rem / all : 0, vals];
}

export function smoothing(s: Shaper, accel = 5000, scv = DEFAULT_SCV): number {
  const half = accel * 0.5;
  const { A, T } = s;
  const invD = 1 / A.reduce((a, b) => a + b, 0);
  let ts = 0;
  for (let i = 0; i < T.length; i++) ts += A[i]! * T[i]!;
  ts *= invD;
  let o90 = 0;
  let o180 = 0;
  for (let i = 0; i < T.length; i++) {
    const d = T[i]! - ts;
    if (T[i]! >= ts) o90 += A[i]! * (scv + half * d) * d;
    o180 += A[i]! * half * d * d;
  }
  return Math.max(o90 * invD * Math.SQRT2, o180 * invD);
}

function bisect(fn: (x: number) => boolean): number {
  let left = 1;
  let right = 1;
  if (!fn(1e-9)) return 0;
  while (!fn(left)) {
    right = left;
    left *= 0.5;
  }
  if (right === left) while (fn(right)) right *= 2;
  while (right - left > 1e-8) {
    const mid = (left + right) * 0.5;
    if (fn(mid)) left = mid;
    else right = mid;
  }
  return left;
}

export function maxAccel(s: Shaper, scv = DEFAULT_SCV): number {
  return bisect((a) => smoothing(s, a, scv) <= 0.12);
}

export interface ShaperResult {
  name: string;
  freq: number;
  /** remaining vibrations, 0–1 */
  vibrs: number;
  smoothing: number;
  score: number;
  maxAccel: number;
  /** shaper response on `bins` (for the graph) */
  vals: Float64Array;
  bins: Float64Array;
}

/** Klipper's fit_shaper for one shaper type: [selected, ...all tried]. `psdSum` must be normalised. */
export function fitShaper(name: string, freqBins: Float64Array, psdSum: Float64Array, scv = DEFAULT_SCV): ShaperResult[] {
  const cfg = SHAPERS.find((s) => s.name === name)!;
  const end = MAX_SHAPER_FREQ;
  const start = Math.min(cfg.minFreq, end - 1e-7);
  const tests: number[] = [];
  for (let f = start; f < end - 1e-9; f += 0.2) tests.push(f);
  let n = 0;
  while (n < freqBins.length && freqBins[n]! <= MAX_FREQ) n++;
  const bins = freqBins.subarray(0, n);
  const p = psdSum.subarray(0, n);
  let best: ShaperResult | null = null;
  const results: ShaperResult[] = [];
  for (let i = tests.length - 1; i >= 0; i--) {
    const f = tests[i]!;
    const s = cfg.init(f, DEFAULT_DAMPING_RATIO);
    const sm = smoothing(s, 5000, scv);
    let vibrs = 0;
    let vals = new Float64Array(n);
    for (const dr of TEST_DAMPING_RATIOS) {
      const [v, sv] = remaining(s, dr, bins, p);
      for (let k = 0; k < n; k++) vals[k] = Math.max(vals[k]!, sv[k]!);
      if (v > vibrs) vibrs = v;
    }
    const r: ShaperResult = {
      name,
      freq: f,
      vibrs,
      smoothing: sm,
      score: sm * (vibrs ** 1.5 + vibrs * 0.2 + 0.01),
      maxAccel: 0,
      vals,
      bins,
    };
    results.push(r);
    if (!best || best.vibrs > r.vibrs) best = r;
  }
  let selected = best!;
  for (let i = results.length - 1; i >= 0; i--) {
    const r = results[i]!;
    if (r.vibrs < best!.vibrs * 1.1 + 0.0005 && r.score < selected.score) selected = r;
  }
  return [selected, ...results];
}

const withAccel = (r: ShaperResult, scv: number) => {
  if (!r.maxAccel) r.maxAccel = maxAccel(SHAPERS.find((s) => s.name === r.name)!.init(r.freq, DEFAULT_DAMPING_RATIO), scv);
  return r;
};

/** Klipper's find_best_shaper over AUTOTUNE: every shaper's pick, and the recommended one. */
export function findBestShaper(freqs: Float64Array, rawPsd: Float64Array, scv = DEFAULT_SCV): { all: ShaperResult[]; best: ShaperResult } {
  const p = normalize(freqs, rawPsd);
  const all: ShaperResult[] = [];
  let best: ShaperResult | null = null;
  for (const name of AUTOTUNE) {
    const [first, ...results] = fitShaper(name, freqs, p, scv);
    let shaper = first!;
    if (!best || shaper.score * 1.2 < best.score || (shaper.score * 1.05 < best.score && shaper.smoothing * 1.1 < best.smoothing)) best = shaper;
    for (let i = results.length - 1; i >= 0; i--) {
      const s = results[i]!;
      if (s.vibrs < best.vibrs && s.smoothing < best.smoothing) best = shaper = s;
    }
    all.push(withAccel(shaper, scv));
  }
  if (best!.name === 'zv') {
    const better = all.find((s) => s.name !== 'zv' && s.vibrs * 1.1 < best!.vibrs);
    if (better) best = better;
  }
  return { all, best: withAccel(best!, scv) };
}
