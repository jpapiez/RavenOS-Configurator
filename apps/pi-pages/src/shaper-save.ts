// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Will Klipper use a value that "Use this" saves in config/Analysis/input-shaper.cfg?

const includes = (text: string, file: string) =>
  text.split('\n').some((l) => /^\[include\s+(.+?)\]/.exec(l)?.[1] === file);

/** printer.cfg loads the RavenOS settings, itself or through RavenOS.cfg (where the app writes the include), and those load Analysis/ */
export function loadsAnalysis(printerCfg: string, ravenCfg: string, ravenosCfg: string): boolean {
  const base = includes(printerCfg, 'RavenOS/ravenos.cfg')
    || (includes(printerCfg, 'RavenOS.cfg') && includes(ravenCfg, 'RavenOS/ravenos.cfg'));
  return base && includes(ravenosCfg, '../Analysis/*.cfg');
}

/** IDEX (Q642 = 1): Klipper refuses [input_shaper] values with a [dual_carriage], so "Use this" saves per tool mode
 *  (0 = T0, 1 = T1, 2 = copy, 3 = mirror) in [save_variables]. A T0 sweep: X for T0, Y for T0 and T1; a T1 sweep: T1 only.
 *  Copy and mirror stay empty until they're measured. */
export function idexModes(axis: 'x' | 'y', carriage: number): number[] {
  if (carriage === 1) return [1];
  return axis === 'y' ? [0, 1] : [0];
}

/** The G-code that saves it, then applies the shaper of the mode in use now (_RAVEN_IDEX_SHAPER without INDEX). */
export function idexShaperGcode(axis: 'x' | 'y', carriage: number, name: string, freq: number): string {
  const type = name.toLowerCase().replace(/[^a-z0-9_]/g, '');
  return [
    ...idexModes(axis, carriage).flatMap((n) => [
      `SAVE_VARIABLE VARIABLE=shaper_${axis}_type_${n} VALUE='"${type}"'`,
      `SAVE_VARIABLE VARIABLE=shaper_${axis}_freq_${n} VALUE=${freq.toFixed(1)}`,
    ]),
    '_RAVEN_IDEX_SHAPER',
  ].join('\n');
}

export const IDEX_MODE_NAMES = ['T0', 'T1', 'copy', 'mirror'];
