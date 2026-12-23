// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * A printer's Z-drive options (the maker's choices, e.g. the Micron+'s Nema 17 belt drive or its G2Z gearbox): which
 * ones a build size has, and the one picked. Only options with published values are in the library.
 */
import type { ZDrive } from './library-parts.js';

function defOf(files: Record<string, string>, printerId: string): { zDrives?: unknown; defaults?: { zDrive?: unknown } } {
  try {
    return JSON.parse(files[`configuration/printers/${printerId}/printer-definition.json`] ?? '{}') ?? {};
  } catch {
    return {};
  }
}

const isDrive = (z: unknown): z is ZDrive => {
  const d = z as ZDrive;
  return !!d && typeof d.id === 'string' && typeof d.title === 'string' && typeof d.rotationDistance === 'number' && d.rotationDistance > 0 && typeof d.source === 'string';
};

/** The well-formed Z-drive entries of a printer definition. */
export const validZDrives = (drives: unknown): ZDrive[] => (Array.isArray(drives) ? drives.filter(isDrive) : []);

/** The Z drives this build size can have (none = the printer has no options: its rails' values stand). */
export function zDrivesFor(drives: unknown, size: string): ZDrive[] {
  return validZDrives(drives).filter((d) => !d.sizes || d.sizes.includes(size));
}

/**
 * The Z drive to write: the picked one, else the printer's stock one (saved progress from before the choice existed).
 * null = the printer has no Z-drive options. Throws for a pick this build doesn't have.
 */
export function zDriveOf(files: Record<string, string>, printer: { id: string; size: string }, picked: string | undefined): ZDrive | null {
  const def = defOf(files, printer.id);
  const all = Array.isArray(def.zDrives) ? def.zDrives.filter(isDrive) : [];
  if (!all.length) return null;
  const id = picked ?? (typeof def.defaults?.zDrive === 'string' ? def.defaults.zDrive : undefined);
  const d = zDrivesFor(all, printer.size).find((x) => x.id === id);
  if (d) return d;
  const named = all.find((x) => x.id === id);
  throw new Error(
    named
      ? `The ${named.title} Z drive isn’t made for the ${printer.size} build. Pick this printer’s Z drive in Hardware.`
      : 'Pick this printer’s Z drive in Hardware: the one picked isn’t in our library.',
  );
}

/** A Z motor's rail values with the Z drive's (rotation distance, and microsteps where the drive's maker gives them). */
export function withZDrive<B extends Record<string, unknown>>(axis: string, base: B, d: ZDrive | null): B {
  if (!d || !/^z\d*$/.test(axis)) return base;
  return { ...base, rotationDistance: d.rotationDistance, ...(d.microsteps ? { microstepping: d.microsteps } : {}) };
}

/** "G2Z (Galileo 2 Z drive) · as its maker writes it: rotation_distance 40 with gear_ratio 9:1" for the build check. */
export const zDriveLine = (d: ZDrive) => `Z drive: ${d.title}${d.form ? ` · as its maker writes it: rotation_distance ${d.form}` : ''}`;
