// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q142 = 3 (design-t8-idex §3.17): focus per tool by moving Z. The page shows how sharp the middle of the VAOC
// picture is, as a help for the eye: the mean squared Sobel edge strength (Tenengrad) of a grey, shrunk centre crop.
// Higher = sharper; the number only means something compared with itself (same camera, light and sharpness setting).
import type { Picture } from './nozzle-finder';

/** Sharpness of the picture's centre (`crop` = part of the shorter side), shrunk to at most `work` px a side. */
export function sharpness(p: Picture, crop = 0.5, work = 200): number {
  const side = Math.max(8, Math.floor(Math.min(p.width, p.height) * crop));
  const x0 = Math.floor((p.width - side) / 2);
  const y0 = Math.floor((p.height - side) / 2);
  const k = Math.max(1, Math.ceil(side / work));
  const n = Math.floor(side / k);
  const g = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let dy = 0; dy < k; dy++) {
        let i = ((y0 + y * k + dy) * p.width + x0 + x * k) * 4;
        for (let dx = 0; dx < k; dx++, i += 4) s += 0.299 * p.data[i]! + 0.587 * p.data[i + 1]! + 0.114 * p.data[i + 2]!;
      }
      g[y * n + x] = s / (k * k);
    }
  let sum = 0;
  for (let y = 1; y < n - 1; y++)
    for (let x = 1; x < n - 1; x++) {
      const a = (dx: number, dy: number) => g[(y + dy) * n + x + dx]!;
      const gx = a(1, -1) + 2 * a(1, 0) + a(1, 1) - a(-1, -1) - 2 * a(-1, 0) - a(-1, 1);
      const gy = a(-1, 1) + 2 * a(0, 1) + a(1, 1) - a(-1, -1) - 2 * a(0, -1) - a(1, -1);
      sum += gx * gx + gy * gy;
    }
  // per pixel, scaled down so a sharp nozzle reads in the tens to hundreds
  return sum / ((n - 2) * (n - 2)) / 100;
}

/** The bar: `score` and the best seen as 0..100 %, with headroom so the best isn't pinned to the end. */
export function meter(score: number, best: number): { fill: number; mark: number } {
  const top = Math.max(best * 1.15, score, 1e-9);
  return { fill: Math.min(100, (100 * score) / top), mark: Math.min(100, (100 * best) / top) };
}

/** Ring only on a usable picture: nothing moving, and (when the tool's sharp score is known) at least half of it. */
export function ringAllowed(locked: boolean, score: number, refScore: number | null): boolean {
  if (locked) return false;
  return refScore === null || score >= refScore * 0.5;
}
