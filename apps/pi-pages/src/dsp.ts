// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Vibration spectrum (power spectral density) of accelerometer samples, Welch's method.
// Written from Klipper's klippy/extras/shaper_calibrate.py (GPL-3.0, Dmitry Butyugin) so our
// numbers match Klipper's own SHAPER_CALIBRATE: Kaiser window (beta 6), half overlap, detrend
// per window, one-sided spectrum doubled except DC and Nyquist, 0.5 s windows.

export const MIN_FREQ = 5;
export const MAX_FREQ = 200;
export const WINDOW_T_SEC = 0.5;

/** One accelerometer sample: [time s, x, y, z] in mm/s². */
export type Sample = [number, number, number, number];

export interface Spectrum {
  freqs: Float64Array;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  /** x + y + z */
  sum: Float64Array;
  sampleRate: number;
}

// Modified Bessel function of the first kind, order 0 (series), for the Kaiser window.
function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 60; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

const windows = new Map<number, Float64Array>();
export function kaiser(n: number, beta = 6): Float64Array {
  const key = n * 1000 + beta;
  const hit = windows.get(key);
  if (hit) return hit;
  const w = new Float64Array(n);
  const d = bessel0(beta);
  for (let i = 0; i < n; i++) {
    const r = (2 * i) / (n - 1) - 1;
    w[i] = bessel0(beta * Math.sqrt(Math.max(0, 1 - r * r))) / d;
  }
  windows.set(key, w);
  return w;
}

/** In-place radix-2 FFT; re/im length must be a power of 2. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

/** Welch PSD of one axis (Klipper's _psd). Returns nfft/2+1 bins. */
export function psd(x: ArrayLike<number>, fs: number, nfft: number): Float64Array {
  const win = kaiser(nfft);
  let wsum = 0;
  for (let i = 0; i < nfft; i++) wsum += win[i]! * win[i]!;
  const scale = 1 / wsum;
  const overlap = nfft >> 1;
  const step = nfft - overlap;
  const nWin = Math.floor((x.length - overlap) / step);
  const bins = (nfft >> 1) + 1;
  const out = new Float64Array(bins);
  if (nWin < 1) return out;
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (let w = 0; w < nWin; w++) {
    const off = w * step;
    let mean = 0;
    for (let i = 0; i < nfft; i++) mean += x[off + i]!;
    mean /= nfft;
    for (let i = 0; i < nfft; i++) {
      re[i] = win[i]! * (x[off + i]! - mean);
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < bins; k++) out[k] = out[k]! + re[k]! * re[k]! + im[k]! * im[k]!;
  }
  for (let k = 0; k < bins; k++) {
    let v = (out[k]! / nWin) * (scale / fs);
    if (k > 0 && k < bins - 1) v *= 2;
    out[k] = v;
  }
  return out;
}

/** Klipper's window size: 0.5 s of samples rounded up to a power of 2. */
export function windowSize(sampleRate: number): number {
  const v = Math.max(1, Math.floor(sampleRate * WINDOW_T_SEC - 1));
  return 1 << Math.ceil(Math.log2(v + 1));
}

/** Klipper's calc_freq_response: PSD of x, y, z and their sum. null if too few samples. */
export function spectrum(samples: ArrayLike<Sample>, nfftOverride?: number): Spectrum | null {
  const n = samples.length;
  if (n < 2) return null;
  const t = samples[n - 1]![0] - samples[0]![0];
  if (!(t > 0)) return null;
  const fs = n / t;
  const m = nfftOverride ?? windowSize(fs);
  if (n <= m) return null;
  const ax = new Float64Array(n);
  const ay = new Float64Array(n);
  const az = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples[i]!;
    ax[i] = s[1];
    ay[i] = s[2];
    az[i] = s[3];
  }
  const x = psd(ax, fs, m);
  const y = psd(ay, fs, m);
  const z = psd(az, fs, m);
  const freqs = new Float64Array(x.length);
  const sum = new Float64Array(x.length);
  for (let k = 0; k < x.length; k++) {
    freqs[k] = (k * fs) / m;
    sum[k] = x[k]! + y[k]! + z[k]!;
  }
  return { freqs, x, y, z, sum, sampleRate: fs };
}

/** Klipper's normalize_to_frequencies (done before fitting a shaper): divide by f, damp < 10 Hz. Returns a copy. */
export function normalize(freqs: Float64Array, p: Float64Array): Float64Array {
  const out = new Float64Array(p.length);
  for (let k = 0; k < p.length; k++) {
    const f = freqs[k]!;
    let v = p[k]! / (f + 0.1);
    if (f < 2 * MIN_FREQ) v *= Math.exp(-((2 * MIN_FREQ / (f + 0.1)) ** 2) + 1);
    out[k] = v;
  }
  return out;
}

/** Biggest peak between lo and hi Hz: [freq, value]. */
export function peak(freqs: Float64Array, p: Float64Array, lo = MIN_FREQ, hi = MAX_FREQ): [number, number] {
  let bf = 0;
  let bv = -1;
  for (let k = 0; k < p.length; k++) {
    const f = freqs[k]!;
    if (f < lo || f > hi) continue;
    if (p[k]! > bv) {
      bv = p[k]!;
      bf = f;
    }
  }
  return [bf, Math.max(0, bv)];
}

/** Local maxima above `rel` × the biggest value, at least `minGap` Hz apart, biggest first. */
export function peaks(freqs: Float64Array, p: Float64Array, rel = 0.25, minGap = 8, lo = MIN_FREQ, hi = MAX_FREQ): [number, number][] {
  const [, top] = peak(freqs, p, lo, hi);
  const found: [number, number][] = [];
  for (let k = 1; k < p.length - 1; k++) {
    const f = freqs[k]!;
    if (f < lo || f > hi) continue;
    if (p[k]! >= p[k - 1]! && p[k]! >= p[k + 1]! && p[k]! >= top * rel) found.push([f, p[k]!]);
  }
  found.sort((a, b) => b[1] - a[1]);
  const kept: [number, number][] = [];
  for (const c of found) if (kept.every((k) => Math.abs(k[0] - c[0]) >= minGap)) kept.push(c);
  return kept;
}
