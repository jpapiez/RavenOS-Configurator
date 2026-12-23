// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q109 = 1 (T8 step B): per-printer motor directions, axis limits and IDEX safe distance; Q212 = 1: starting heater values.
 * They are the `facts` of the printer's library entry (library/printers/<id>/printer.json).
 *
 * Limits (stepper sections, first motor of an axis only), from the printer's size and printer-definition.json
 * bedMargin {x: [min, max], y: [min, max]}:
 *   min:  'margin' = −bedMargin[axis][0] · a number
 *   max:  'size' = size[axis] · 'size+margin' = size[axis] + bedMargin[axis][1] · 'sizeY' = size.y (prusa-mk3s Z)
 *   endstop: 'min' | 'max' = position_endstop at that end (no endstop line for Z, which homes on a probe/endstop pin)
 */
export type LimitMin = 'margin' | number;
export type LimitMax = 'size' | 'size+margin' | 'sizeY';
export interface AxisFrame {
  inverted: boolean;
  limits?: { min: LimitMin; max: LimitMax; endstop?: 'min' | 'max' };
}
/** A heater's starting `control` (Q212): PID [Kp, Ki, Kd], or Klipper's simple on/off control. */
export type HeaterStart = [number, number, number] | 'watermark';
export interface PrinterFrame {
  /** Starting heater values until the printer is PID tuned (heater-start.ts); none = Klipper's example values. */
  heaters?: { bed: HeaterStart; extruder: HeaterStart };
  axes: Record<string, AxisFrame>;
  /** G28 homes Y before X (Q251 = 1: variable_home_y_first in printer.cfg wins). */
  homeYFirst?: true;
  /** Both tools have an oozeguard to wipe the nozzle on at their parking spot (IDEX). */
  oozeguard?: true;
  /** [dual_carriage] safe_distance (IDEX). */
  safeDistance?: number;
  /**
   * Where a fixed VAOC camera sits (IDEX): X = size.x / 2 + x, Y = size.y + y (past the bed's back edge), focus height z.
   */
  vaocCamera?: { x: number; y: number; z: number };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Klipper limit options for one axis's first motor, or null when the printer has none. `axis` = x, y, z, dual_carriage
 * (dual_carriage uses X's size and margin).
 */
export function frameLimits(
  frame: PrinterFrame | undefined,
  axis: string,
  size: { x: number; y: number; z: number },
  bedMargin: { x?: [number, number]; y?: [number, number] } | undefined,
): [string, number][] | null {
  const l = frame?.axes[axis]?.limits;
  if (!l) return null;
  const dim = axis === 'dual_carriage' ? 'x' : (axis as 'x' | 'y' | 'z');
  const m = dim === 'z' ? ([0, 0] as [number, number]) : (bedMargin?.[dim] ?? [0, 0]);
  const min = l.min === 'margin' ? -m[0] : l.min;
  const max = l.max === 'size' ? size[dim] : l.max === 'sizeY' ? size.y : size[dim] + m[1];
  const out: [string, number][] = [['position_min', round(min)], ['position_max', round(max)]];
  if (l.endstop) out.push(['position_endstop', round(l.endstop === 'min' ? min : max)]);
  return out;
}

/** The VAOC camera spot for this printer and size (toolhead coordinates), or null when the printer has none. */
export function vaocCameraSpot(pf: PrinterFrame | undefined, size: { x: number; y: number } | undefined): { x: number; y: number; z: number } | null {
  if (!pf?.vaocCamera || !size) return null;
  return { x: size.x / 2 + pf.vaocCamera.x, y: size.y + pf.vaocCamera.y, z: pf.vaocCamera.z };
}

/** The frame facts of one printer out of its library entry (raven-frame.json, library-render.ts); undefined = it has none. */
export function printerFrame(files: Record<string, string>, id: string): PrinterFrame | undefined {
  const text = files[`configuration/printers/${id}/raven-frame.json`];
  return text === undefined ? undefined : (JSON.parse(text) as PrinterFrame);
}
