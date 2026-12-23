// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q130 (design-t8-idex §3.12): a big T1 X offset belongs in T1's endstop, not in a G-code offset. RatOS's docs had the
// user copy a corrected [dual_carriage] position_endstop/position_max into printer.cfg by hand; the VAOC page does it.
// Q641 ("order must not matter"): no value is set both in printer.cfg and in ravenos-calibration.cfg, so the two go
// into printer.cfg's own [dual_carriage] lines; the calibration file keeps only what printer.cfg never sets (the focus
// heights). Parking ("auto" = position_max − 2) and T1's printable X follow by themselves (macros/idex/idex.cfg).

export const CAL_FILE = 'ravenos-calibration.cfg';
export const CAL_INCLUDE = `[include ${CAL_FILE}]`;
/** below this, a T1 X offset stays an offset (VAOC's normal job) */
export const MIN_SHIFT = 1;
export const MAX_SHIFT = 10;
const AUTOSAVE = '#*# <---------------------- SAVE_CONFIG ---------------------->';

export interface EndstopPlan {
  oldEndstop: number;
  newEndstop: number;
  oldMax: number;
  newMax: number;
  /** newEndstop − oldEndstop: what goes out of T1's X offset (RatOS sign: T1 lands at reference − offset) */
  shift: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * T1's carriage coordinates move by T1's X offset: at the same spot the carriage then reads `offset` more, so T1
 * lands on T0's reference with offset 0. `xMax` = stepper_x position_max (T1 must still reach it and park beyond).
 */
export function endstopPlan(endstop: number, max: number, xoffset: number, xMax: number): EndstopPlan | { error: string } {
  if (![endstop, max, xoffset, xMax].every(Number.isFinite)) return { error: 'The printer\'s X limits or T1\'s offset are missing.' };
  if (Math.abs(xoffset) < MIN_SHIFT) return { error: `T1's X offset is ${xoffset.toFixed(3)} mm: under ${MIN_SHIFT} mm stays an offset.` };
  if (Math.abs(xoffset) > MAX_SHIFT) return { error: `T1's X offset is ${xoffset.toFixed(3)} mm: more than ${MAX_SHIFT} mm, check the X endstops by hand.` };
  const newEndstop = r3(endstop + xoffset);
  const shift = r3(newEndstop - endstop);
  const newMax = r3(max + shift);
  if (newMax - 2 < xMax) return { error: `T1's X max would be ${newMax.toFixed(3)}: it couldn't reach X ${xMax} and still park. Check the X endstops by hand.` };
  return { oldEndstop: endstop, newEndstop, oldMax: max, newMax, shift };
}

export const HEADER = '# RavenOS calibration, written by the VAOC page. Only values printer.cfg doesn\'t set (Q641).';
const OLD_HEADER = '# RavenOS calibration, written by the VAOC page. printer.cfg includes it last, so these values win.';

/**
 * The calibration file with `section`'s options set to `values`; every other section and line stays as it was
 * (T1's endstop and the focus heights live side by side, Q130 + Q142). A missing section goes at the end.
 */
export function withSection(file: string | null, section: string, values: Record<string, string>, comment?: string): string {
  const lines = (file ?? `${HEADER}\n`).replace(/\s*$/, '').split('\n').map((l) => (l === OLD_HEADER ? HEADER : l));
  const head = `[${section}]`;
  const start = lines.findIndex((l) => l.trim() === head);
  const isKey = (l: string, k: string) => new RegExp(`^${k}\\s*[:=]`).test(l.trim());
  if (start < 0) {
    return [...lines, '', ...(comment ? [`# ${comment}`] : []), head, ...Object.entries(values).map(([k, v]) => `${k}: ${v}`), ''].join('\n');
  }
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  const body = lines.slice(start + 1, end);
  for (const [k, v] of Object.entries(values)) {
    const i = body.findIndex((l) => isKey(l, k));
    if (i >= 0) body[i] = `${k}: ${v}`;
    else {
      let j = body.length;
      while (j > 0 && body[j - 1]!.trim() === '') j--;
      body.splice(j, 0, `${k}: ${v}`);
    }
  }
  return [...lines.slice(0, start + 1), ...body, ...lines.slice(end), ''].join('\n').replace(/\n{3,}/g, '\n\n');
}

/** printer.cfg with T1's endstop in its own [dual_carriage] lines (Q641) */
export function endstopInPrinterCfg(cfg: string, p: EndstopPlan): string {
  return withOptions(cfg, 'dual_carriage', { position_endstop: p.newEndstop.toFixed(3), position_max: p.newMax.toFixed(3) });
}

/** The calibration file without `section` (and the comment lines right above it); every other line stays. */
export function withoutSection(file: string, section: string): string {
  const lines = file.replace(/\s*$/, '').split('\n');
  const start = lines.findIndex((l) => l.trim() === `[${section}]`);
  if (start < 0) return file;
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  // a comment right above the next section belongs to it
  while (end > start + 1 && lines[end - 1]!.trim().startsWith('#')) end--;
  let s = start;
  while (s > 0 && lines[s - 1]!.trim().startsWith('#') && s - 1 > 0) s--;
  return [...lines.slice(0, s), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
}

/**
 * printer.cfg with `section`'s options set (Q641): an existing line keeps its place and its own # comment, only the
 * value changes; a missing option goes at the end of the section, a missing section above Klipper's SAVE_CONFIG block.
 */
export function withOptions(cfg: string, section: string, values: Record<string, string>): string {
  const auto = cfg.indexOf(AUTOSAVE);
  const own = auto < 0 ? cfg : cfg.slice(0, auto);
  const tail = auto < 0 ? '' : cfg.slice(auto);
  const lines = own.replace(/\s*$/, '').split('\n');
  const start = lines.findIndex((l) => l.replace(/[#;].*$/, '').trim() === `[${section}]`);
  if (start < 0) {
    const block = [`[${section}]`, ...Object.entries(values).map(([k, v]) => `${k}: ${v}`)].join('\n');
    return `${lines.join('\n')}\n\n${block}\n${tail ? `\n${tail}` : ''}`;
  }
  let end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  if (end < 0) end = lines.length;
  for (const [k, v] of Object.entries(values)) {
    const re = new RegExp(`^(\\s*${k}\\s*[:=]\\s*)([^#;\\s]*)(.*)$`);
    const i = lines.findIndex((l, n) => n > start && n < end && re.test(l));
    if (i >= 0) lines[i] = lines[i]!.replace(re, (_m, a: string, _old: string, rest: string) => `${a}${v}${rest}`);
    else {
      let j = end;
      // a comment sitting right on the next section belongs to it; then step over blank lines
      if (end < lines.length) while (j > start + 1 && lines[j - 1]!.trim().startsWith('#')) j--;
      while (j > start + 1 && lines[j - 1]!.trim() === '') j--;
      lines.splice(j, 0, `${k}: ${v}`);
      end++;
    }
  }
  return `${lines.join('\n')}\n${tail ? `\n${tail}` : ''}`;
}

/** Q142 (design-t8 §3.17): tool T's focus height over the VAOC camera (machine Z) into the calibration file */
export function focusFile(old: string | null, t: 0 | 1, z: number): string {
  return withSection(old, 'gcode_macro _RAVEN_VAOC_FOCUS', { [`variable_t${t}_z`]: z.toFixed(4) },
    'Each toolhead\'s sharp height over the VAOC camera (machine Z, "Focus T0/T1" on the VAOC page).');
}

/**
 * printer.cfg with the include at the top with the other includes (Q641, the user's rule): right under
 * [include RavenOS.cfg], else under the last include before the first section, else above the first section.
 * Unchanged if it's there anywhere.
 */
export function withInclude(cfg: string): string {
  const lines = cfg.split('\n');
  if (lines.some((l) => l.replace(/[#;].*$/, '').trim() === CAL_INCLUDE)) return cfg;
  const isInc = (l: string) => /^\[include\s/.test(l.trim());
  const isSec = (l: string) => /^\[/.test(l.trim()) && !isInc(l);
  const firstSec = lines.findIndex(isSec);
  const before = firstSec < 0 ? lines.length : firstSec;
  let at = lines.findIndex((l, i) => i < before && l.replace(/[#;].*$/, '').trim() === '[include RavenOS.cfg]');
  if (at < 0) for (let i = 0; i < before; i++) if (isInc(lines[i]!)) at = i;
  if (at >= 0) return [...lines.slice(0, at + 1), CAL_INCLUDE, ...lines.slice(at + 1)].join('\n');
  if (firstSec >= 0) return [...lines.slice(0, firstSec), CAL_INCLUDE, '', ...lines.slice(firstSec)].join('\n');
  return `${CAL_INCLUDE}\n${cfg}`;
}
