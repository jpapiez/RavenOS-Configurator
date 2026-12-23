// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Get Z-offset on the VAOC switch (design-t8 §3.14, Q133/Q135): the small rules the VAOC page uses.

/** How far below [raven_nozzle_probe] z_offset the search may go (raven_nozzle_probe.py MAX_EXTRA_DEPTH). */
export const MAX_EXTRA_DEPTH = 3;

/** RatOS's Z-offset rating (same bands as the _RAVEN_VAOC_Z_REPORT macro). */
export function zBand(z: number): { word: string; ok: boolean } {
  const a = Math.abs(z);
  if (a < 0.02) return { word: 'perfect', ok: true };
  if (a < 0.05) return { word: 'good', ok: true };
  if (a < 0.1) return { word: 'high', ok: false };
  if (a < 0.2) return { word: 'bad', ok: false };
  return { word: 'unacceptable', ok: false };
}

/** Lowest Z hand jogging may reach: 0.5 mm above the higher click (so jogging never presses the switch),
 *  or 0.5 mm above RatOS's floor before any click height is saved. */
export function jogFloor(zOffset: number, t0z?: number, t1z?: number): number {
  if (t0z === undefined || t1z === undefined || !Number.isFinite(t0z) || !Number.isFinite(t1z)) return zOffset + 0.5;
  return Math.max(t0z, t1z) + 0.5;
}

/** The "Search down to" box: null = OK, else why it can't be saved. */
export function searchFloorError(text: string, zOffset: number): string | null {
  const v = Number(text.replace('−', '-').replace(',', '.').trim());
  const lo = zOffset - MAX_EXTRA_DEPTH;
  if (text.trim() === '' || !Number.isFinite(v)) return 'Enter a number, e.g. −7.50';
  if (v > zOffset + 1e-9 || v < lo - 1e-9) return `Must be between ${zOffset.toFixed(2)} and ${lo.toFixed(2)}`;
  return null;
}

export const parseZ = (text: string) => Number(text.replace('−', '-').replace(',', '.').trim());
