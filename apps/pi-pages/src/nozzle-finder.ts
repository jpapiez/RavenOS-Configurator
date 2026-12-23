// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// VAOC Auto align (T8 step D, design-t8-idex §3.6): find the nozzle tip in a VAOC camera picture.
// Our own code: grey crop of the middle → shrink → smooth → Sobel edges → two-stage Hough vote
// (centre from the gradient directions, then the radius) → least-squares circle fit on the full-size
// edges near that circle for a sub-pixel centre. No libraries.

export interface Picture {
  width: number;
  height: number;
  /** RGBA, 4 bytes per pixel (ImageData.data) */
  data: Uint8ClampedArray | Uint8Array;
}

export interface Circle {
  /** centre and radius in the picture's own pixels (pixel i spans i … i+1, as on a canvas) */
  x: number;
  y: number;
  r: number;
  /** 0..1, how clearly the circle stood out */
  score: number;
}

export interface FindOptions {
  /** part of the shorter side, centred, that is searched (default 0.7) */
  crop?: number;
  /** longest side of the shrunk crop used for the vote (default 320) */
  work?: number;
  /** radius range as part of the crop side (default 0.04 … 0.48) */
  rMin?: number;
  rMax?: number;
  /** search the whole picture (all of its width too) with no pull toward the middle: a nozzle the setup's camera spot
   *  put off centre (one-click VAOC, 2026-12-21: T0 3.6 mm off, at the picture's edge) */
  whole?: boolean;
}

/** Luma of a rectangle of the picture, as floats. */
function grey(p: Picture, x0: number, y0: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let i = ((y0 + y) * p.width + x0) * 4;
    for (let x = 0; x < w; x++, i += 4) out[y * w + x] = 0.299 * p.data[i]! + 0.587 * p.data[i + 1]! + 0.114 * p.data[i + 2]!;
  }
  return out;
}

/** Box-average shrink by an integer factor. */
function shrink(src: Float32Array, w: number, h: number, k: number): { a: Float32Array; w: number; h: number } {
  if (k <= 1) return { a: src, w, h };
  const W = Math.floor(w / k);
  const H = Math.floor(h / k);
  const a = new Float32Array(W * H);
  const n = k * k;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let j = 0; j < k; j++) {
        const row = (y * k + j) * w + x * k;
        for (let i = 0; i < k; i++) s += src[row + i]!;
      }
      a[y * W + x] = s / n;
    }
  return { a, w: W, h: H };
}

/** Separable 1-4-6-4-1 smoothing (close to a small Gaussian). */
function smooth(a: Float32Array, w: number, h: number): Float32Array {
  const k = [1, 4, 6, 4, 1];
  const t = new Float32Array(w * h);
  const o = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -2; i <= 2; i++) s += k[i + 2]! * a[y * w + Math.min(w - 1, Math.max(0, x + i))]!;
      t[y * w + x] = s / 16;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -2; i <= 2; i++) s += k[i + 2]! * t[Math.min(h - 1, Math.max(0, y + i)) * w + x]!;
      o[y * w + x] = s / 16;
    }
  return o;
}

interface Edges {
  gx: Float32Array;
  gy: Float32Array;
  mag: Float32Array;
  /** indexes of the strong edge pixels */
  idx: Int32Array;
}

/** Sobel; the strongest ~8 % of pixels (and at least a minimum contrast) count as edges. */
function sobel(a: Float32Array, w: number, h: number, keep = 0.08): Edges {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = a[i - w - 1]!, tc = a[i - w]!, tr = a[i - w + 1]!;
      const ml = a[i - 1]!, mr = a[i + 1]!;
      const bl = a[i + w - 1]!, bc = a[i + w]!, br = a[i + w + 1]!;
      const X = tr + 2 * mr + br - tl - 2 * ml - bl;
      const Y = bl + 2 * bc + br - tl - 2 * tc - tr;
      gx[i] = X;
      gy[i] = Y;
      mag[i] = Math.hypot(X, Y);
    }
  // threshold from a histogram of the magnitudes
  let max = 0;
  for (let i = 0; i < mag.length; i++) if (mag[i]! > max) max = mag[i]!;
  const bins = 512;
  const hist = new Uint32Array(bins);
  if (max > 0) for (let i = 0; i < mag.length; i++) hist[Math.min(bins - 1, Math.floor((mag[i]! / max) * bins))]!++;
  let want = Math.floor(mag.length * keep);
  let b = bins - 1;
  for (; b > 0 && want > 0; b--) want -= hist[b]!;
  const thr = Math.max((b / bins) * max, 24); // 24 ≈ a 6-level step in grey: below that it's noise
  const list: number[] = [];
  for (let i = 0; i < mag.length; i++) if (mag[i]! >= thr) list.push(i);
  return { gx, gy, mag, idx: Int32Array.from(list) };
}

/**
 * Find the nozzle tip circle. Returns null when nothing round stands out.
 * The centre of all the nozzle's rings (tip, orifice) is the same, so the centre vote is what matters;
 * the radius is the strongest ring and only used for drawing.
 */
export function findNozzle(p: Picture, opt: FindOptions = {}): Circle | null {
  const side = Math.floor(Math.min(p.width, p.height) * (opt.whole ? 1 : opt.crop ?? 0.7));
  if (side < 32) return null;
  // searched rectangle: a centred square, or the whole picture
  const SW = opt.whole ? p.width : side;
  const SH = opt.whole ? p.height : side;
  const x0 = Math.floor((p.width - SW) / 2);
  const y0 = Math.floor((p.height - SH) / 2);
  const full = grey(p, x0, y0, SW, SH);
  const k = Math.max(1, Math.ceil(side / (opt.work ?? 320)));
  const s = shrink(full, SW, SH, k);
  const w = s.w;
  const hgt = s.h;
  const a = smooth(s.a, w, hgt);
  const e = sobel(a, w, hgt);
  if (e.idx.length < 20) return null;
  const ws = Math.min(w, hgt);
  const rMin = Math.max(3, Math.floor(ws * (opt.rMin ?? 0.04)));
  const rMax = Math.floor(ws * (opt.rMax ?? 0.48));

  // 1) centre vote: every edge pixel votes along its gradient line (both ways: dark-on-light or light-on-dark)
  const acc = new Float32Array(w * hgt);
  for (const i of e.idx) {
    const x = i % w;
    const y = (i - x) / w;
    const m = e.mag[i]!;
    const dx = e.gx[i]! / m;
    const dy = e.gy[i]! / m;
    for (const sgn of [1, -1])
      for (let r = rMin; r <= rMax; r++) {
        const cx = Math.round(x + sgn * dx * r);
        const cy = Math.round(y + sgn * dy * r);
        if (cx < 0 || cy < 0 || cx >= w || cy >= hgt) break;
        acc[cy * w + cx]! += 1;
      }
  }
  const accS = smooth(acc, w, hgt);
  // prefer the middle a little: the nozzle is brought over the camera, so it's near the centre
  let best = -1;
  let bestV = 0;
  let sum = 0;
  const mid = w / 2;
  for (let y = 0; y < hgt; y++)
    for (let x = 0; x < w; x++) {
      const v = accS[y * w + x]!;
      sum += v;
      const d = Math.hypot(x - mid, y - mid) / mid;
      const wv = opt.whole ? v : v * (1 - 0.3 * d * d);
      if (wv > bestV) ((bestV = wv), (best = y * w + x));
    }
  if (best < 0) return null;
  // sub-pixel peak (weighted 3×3)
  const bx0 = best % w;
  const by0 = (best - bx0) / w;
  let sw = 0, sx = 0, sy = 0;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const xx = bx0 + i, yy = by0 + j;
      if (xx < 0 || yy < 0 || xx >= w || yy >= hgt) continue;
      const v = accS[yy * w + xx]!;
      sw += v; sx += v * xx; sy += v * yy;
    }
  const cx = sx / sw;
  const cy = sy / sw;
  const peak = accS[best]!;
  const mean = sum / (w * hgt);

  // 2) radius: edge pixels whose gradient points along the line to the centre vote for their distance
  const rh = new Float32Array(rMax + 2);
  for (const i of e.idx) {
    const x = i % w;
    const y = (i - x) / w;
    const vx = x - cx, vy = y - cy;
    const d = Math.hypot(vx, vy);
    if (d < rMin || d > rMax) continue;
    const cos = Math.abs((vx * e.gx[i]! + vy * e.gy[i]!) / (d * e.mag[i]!));
    if (cos < 0.9) continue;
    // a ring of radius d has ~2πd pixels: normalise so big rings don't win by size alone
    rh[Math.round(d)]! += 1 / Math.sqrt(d);
  }
  // the innermost clear ring wins (orifice / tip), not simply the strongest: on a real VAOC picture the LED's
  // reflections make outer rings that aren't quite concentric, and picking between them by strength flips the
  // centre by a few pixels from one snapshot to the next (seen on the 500, 2026-12-08)
  const rv = new Float32Array(rMax + 2);
  let rV = 0;
  for (let r = rMin; r <= rMax; r++) {
    rv[r] = (rh[r - 1] ?? 0) + rh[r]! + (rh[r + 1] ?? 0);
    if (rv[r]! > rV) rV = rv[r]!;
  }
  let rBest = 0;
  for (let r = rMin; r <= rMax && !rBest; r++) {
    if (rv[r]! < 0.6 * rV) continue;
    let peak = true;
    for (let d = -3; d <= 3 && peak; d++) if (d && r + d >= rMin && r + d <= rMax && rv[r + d]! > rv[r]!) peak = false;
    if (peak) rBest = r;
  }
  if (!rBest) return null;

  // 3) refine at full size: edges near the found circle, then a least-squares circle (Kasa) with one outlier pass
  let fx = cx * k + (k - 1) / 2;
  let fy = cy * k + (k - 1) / 2;
  let fr = rBest * k;
  const band = Math.max(3, 1.5 * k);
  const bx = Math.max(1, Math.floor(fx - fr - band - 2));
  const by = Math.max(1, Math.floor(fy - fr - band - 2));
  const ex = Math.min(SW - 2, Math.ceil(fx + fr + band + 2));
  const ey = Math.min(SH - 2, Math.ceil(fy + fr + band + 2));
  if (ex - bx > 8 && ey - by > 8) {
    const rw = ex - bx + 1, rhh = ey - by + 1;
    const sub = new Float32Array(rw * rhh);
    for (let y = 0; y < rhh; y++) for (let x = 0; x < rw; x++) sub[y * rw + x] = full[(by + y) * SW + bx + x]!;
    const sm = smooth(sub, rw, rhh);
    const fe = sobel(sm, rw, rhh, 0.25);
    for (let pass = 0; pass < 3; pass++) {
      const pts: [number, number, number][] = [];
      for (const i of fe.idx) {
        const lx = i % rw;
        const ly = (i - lx) / rw;
        const x = lx + bx, y = ly + by;
        const vx = x - fx, vy = y - fy;
        const d = Math.hypot(vx, vy);
        if (Math.abs(d - fr) > (pass === 0 ? band : Math.max(1.5, band / 2))) continue;
        const cos = Math.abs((vx * fe.gx[i]! + vy * fe.gy[i]!) / (d * fe.mag[i]!));
        if (cos < 0.85) continue;
        pts.push([x, y, fe.mag[i]!]);
      }
      if (pts.length < 12) break;
      const c = fitCircle(pts);
      if (!c || Math.hypot(c.x - fx, c.y - fy) > band * 2) break;
      fx = c.x; fy = c.y; fr = c.r;
    }
  }
  // 4) the centre of the whole disc: the orifice is a dark (or, lit differently, bright) blob, and the weighted
  //    centre of all its pixels is far steadier than any fit of its soft edge (on the 500 the edge fit settled
  //    in one of two places 2.6 px apart). Threshold halfway between the disc and the ring around it.
  for (let it = 0; it < 3; it++) {
    const R = fr;
    const x1 = Math.max(0, Math.floor(fx - 1.7 * R)), x2 = Math.min(SW - 1, Math.ceil(fx + 1.7 * R));
    const y1 = Math.max(0, Math.floor(fy - 1.7 * R)), y2 = Math.min(SH - 1, Math.ceil(fy + 1.7 * R));
    let si = 0, ni = 0, sa = 0, na = 0;
    for (let y = y1; y <= y2; y++)
      for (let x = x1; x <= x2; x++) {
        const d = Math.hypot(x - fx, y - fy) / R;
        const v = full[y * SW + x]!;
        if (d < 0.7) ((si += v), ni++);
        else if (d > 1.3 && d < 1.6) ((sa += v), na++);
      }
    if (!ni || !na) break;
    const inside = si / ni, ring = sa / na;
    if (Math.abs(inside - ring) < 8) break; // no clear disc: keep the circle fit
    const T = (inside + ring) / 2;
    const sgnD = inside < ring ? 1 : -1;
    let sw2 = 0, sx2 = 0, sy2 = 0;
    for (let y = y1; y <= y2; y++)
      for (let x = x1; x <= x2; x++) {
        if (Math.hypot(x - fx, y - fy) > 1.2 * R) continue;
        const w = sgnD * (T - full[y * SW + x]!);
        if (w <= 0) continue;
        sw2 += w; sx2 += w * x; sy2 += w * y;
      }
    if (!sw2) break;
    const nx = sx2 / sw2, ny = sy2 / sw2;
    const moved = Math.hypot(nx - fx, ny - fy);
    if (moved > R * 0.5) break; // ran off to something else: keep what we have
    fx = nx; fy = ny;
    if (moved < 0.02) break;
  }
  const score = Math.min(1, (peak - mean) / (peak + 1e-9));
  // pixel indexes → picture coordinates (pixel i covers i … i+1, so its centre is i + 0.5, as canvas drawing uses)
  return { x: fx + x0 + 0.5, y: fy + y0 + 0.5, r: fr, score };
}

/** Weighted algebraic circle fit (Kasa): minimise Σ w (x² + y² + Dx + Ey + F)². */
export function fitCircle(pts: [number, number, number][]): { x: number; y: number; r: number } | null {
  // centre the points for numerical stability
  let mx = 0, my = 0, sw = 0;
  for (const [x, y, w] of pts) ((mx += w * x), (my += w * y), (sw += w));
  mx /= sw; my /= sw;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y, w] of pts) {
    const u = x - mx, v = y - my;
    suu += w * u * u; svv += w * v * v; suv += w * u * v;
    suuu += w * u * u * u; svvv += w * v * v * v; suvv += w * u * v * v; svuu += w * v * u * u;
  }
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (b2 * suu - b1 * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / sw);
  return { x: uc + mx, y: vc + my, r };
}

/** Median of several finds; null when one is missing or they spread more than `maxSpread` pixels. */
export function medianCircle(list: (Circle | null)[], maxSpread = 2): { circle: Circle | null; spread: number; missing: number } {
  const ok = list.filter((c): c is Circle => !!c);
  const missing = list.length - ok.length;
  if (!ok.length) return { circle: null, spread: Infinity, missing };
  const med = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  };
  const c: Circle = { x: med(ok.map((o) => o.x)), y: med(ok.map((o) => o.y)), r: med(ok.map((o) => o.r)), score: med(ok.map((o) => o.score)) };
  const spread = Math.max(...ok.map((o) => Math.hypot(o.x - c.x, o.y - c.y)));
  return { circle: missing || spread > maxSpread ? null : c, spread, missing };
}

/**
 * Camera scale from two test moves of +d mm in X and in Y: pixel = M · mm.
 * Returns the inverse (mm per pixel) so a pixel difference turns into machine mm,
 * plus the scale and tilt for the report. Works for any camera rotation or mirror.
 */
export function learnScale(p0: { x: number; y: number }, pX: { x: number; y: number }, pY: { x: number; y: number }, d: number) {
  const a = (pX.x - p0.x) / d, c = (pX.y - p0.y) / d; // pixels per mm of X
  const b = (pY.x - p0.x) / d, e = (pY.y - p0.y) / d; // pixels per mm of Y
  const det = a * e - b * c;
  const sx = Math.hypot(a, c), sy = Math.hypot(b, e);
  if (Math.abs(det) < 1e-6 || sx < 5 || sy < 5) return null;
  // the two test moves should be about square to each other in the picture
  const cosXY = (a * b + c * e) / (sx * sy);
  return {
    pxPerMm: (sx + sy) / 2,
    /** X and Y scale differ by this part (should be ~0) */
    aspect: Math.abs(sx - sy) / ((sx + sy) / 2),
    /** degrees between the camera's x axis and the machine's X */
    tilt: (Math.atan2(c, a) * 180) / Math.PI,
    skewCos: cosXY,
    /** pixel difference → mm (machine X, Y) */
    toMm(dx: number, dy: number): [number, number] {
      return [(e * dx - b * dy) / det, (-c * dx + a * dy) / det];
    },
  };
}
