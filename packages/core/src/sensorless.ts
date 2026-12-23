// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Sensorless homing (docs/design-ratos-parity.md §4): where it can be picked, and the starting values for the config.
 * They are a start, not a guarantee: the user tunes them before the first print (SENSORLESS_TUNE).
 */
import type { HwOption } from './hardware.js';
import { libraryDriverOf } from './driver-profiles.js';
import { driverOf, splitSlot, stepperOf, type MotionBoard, type Motor } from './motion.js';

/** Drivers that feel the end of the axis (StallGuard) and how Klipper wants them. */
const STALL: Record<string, { diag: 'diag_pin' | 'diag1_pin'; mods: string; driver: string; autotune: string; value: number }> = {
  TMC2209: { diag: 'diag_pin', mods: '^', driver: 'driver_SGTHRS', autotune: 'sg4_thrs', value: 128 },
  TMC2130: { diag: 'diag1_pin', mods: '^!', driver: 'driver_SGT', autotune: 'sgt', value: 0 },
  TMC5160: { diag: 'diag1_pin', mods: '^!', driver: 'driver_SGT', autotune: 'sgt', value: 0 },
  TMC2240: { diag: 'diag1_pin', mods: '^!', driver: 'driver_SGT', autotune: 'sgt', value: 0 },
};
export const stallOf = (driverType: string) => STALL[driverType];

/** mm/s while an axis homes sensorless: too slow and the driver feels nothing. */
export const SENSORLESS_SPEED = 50;

/** Homing current in A: a share of the motor's rating, never above the current it normally runs on. */
export function sensorlessCurrent(axis: 'x' | 'y', stepper: string, runCurrent: number): number {
  const peak = stepperOf(stepper)?.maxPeakCurrent;
  const share = axis === 'x' ? 0.35 : 0.51;
  return Math.round(Math.min(peak ? peak * 0.71 * share : runCurrent * share, runCurrent) * 1000) / 1000;
}

export const SENSORLESS_TUNE =
  'These are starting values: tune them before the first print, or the axis can stop too early or knock against its end. Check first that the driver’s DIAG pin reaches the board (jumper fitted where the board has one, pin on the driver not cut). The steps are in RavenOS/macros/README.md.';

/** Why X or Y can't home sensorless here: short for the list, long for the help. Undefined = it can, or the motor isn't known yet. */
export function sensorlessWhy(axis: 'x' | 'y', idex: boolean, motors: Pick<Motor, 'axis' | 'driver' | 'slot'>[] | null, boards: MotionBoard[]): { short: string; long: string } | undefined {
  if (axis === 'x' && idex) return { short: 'not for X on an IDEX', long: 'On an IDEX both toolheads home X on their own endstop, so X needs endstops.' };
  const m = motors?.find((v) => v.axis === axis);
  if (!m) return undefined;
  const A = axis.toUpperCase();
  const type = libraryDriverOf(m.driver)?.id ?? driverOf(m.driver)?.type;
  if (type && !stallOf(type)) return { short: `not with a ${type}`, long: `The ${A} motor is on a ${type}. RavenOS has no sensorless homing for that driver, so ${A} needs an endstop.` };
  const at = splitSlot(m.slot);
  const board = at ? boards[at.board] : undefined;
  const slot = board?.slots.find((s) => s.key === at!.key);
  if (slot && !slot.diag) return { short: `no DIAG pin on ${slot.title}`, long: `The ${A} motor is on ${slot.title} of the ${board!.name}, which has no DIAG pin. Move it to a slot that has one, or use an endstop.` };
  return undefined;
}

/** The endstop list with "Sensorless Homing" greyed when it can't be used (shown, never hidden). */
export const withSensorless = (options: HwOption[], why: ReturnType<typeof sensorlessWhy>): HwOption[] =>
  why ? options.map((o) => (o.id === 'sensorless' ? { ...o, why: why.short, whyLong: why.long } : o)) : options;
