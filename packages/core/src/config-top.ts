// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 step 5: the top-level printer_data/config/printer.cfg (DESIGN-OWN-ENGINE §3.2, Q81 = 1).
 *
 * Laid out as the user's own printer.cfg (2026-12-12): our heading, `[include RavenOS.cfg]` (+ the includes of your own
 * files), then the YOUR PRINTER block (printer-block.ts) and Klipper's SAVE_CONFIG block at the end. No separate
 * "YOUR OWN LINES" part: your lines go anywhere, the app only changes its own lines and keeps the rest as it is.
 * Older files with a YOUR OWN LINES heading are read; their lines stay, the heading goes.
 */
import type { WrittenFile } from './config-writer.js';
import { BLOCK_MARKER, OLD_USER_MARKER } from './printer-block.js';

export const TOP_PATH = 'printer.cfg';
/** Q99 = 1: printer.cfg loads the one generated file, as RatOS's printer.cfg loads RatOS.cfg. */
export const RAVENOS_INCLUDE = '[include RavenOS.cfg]';
/** The old layout's marker line (before 2026-12-12): read, never written. */
export const USER_MARKER = OLD_USER_MARKER;
const TITLE = '### RAVENOS PRINTER CONFIG';

const RULE = '#'.repeat(109);
/** Klipper's SAVE_CONFIG block starts at this line (klippy/configfile.py AUTOSAVE_HEADER). */
const AUTOSAVE = '#*# <---------------------- SAVE_CONFIG ---------------------->';

const head = (includes: string[]) => [
  RULE,
  TITLE,
  '### The include below loads RavenOS.cfg: this printer’s setup, written by the RavenOS Configurator.',
  '### Change the printer in the Configurator; put your own lines below as you need.',
  RULE,
  RAVENOS_INCLUDE,
  // your macro folder / config lines (Add-ons step): right after RavenOS.cfg, so they can override it
  ...includes,
  '',
];

const STARTER = [
  '# How RavenOS prints (START_PRINT, END_PRINT, pause, filament): un-comment the section line and the lines you',
  '# want to change. Run RAVENOS in the console to see every choice and its value. Coming from an older setup? Copy',
  '# your variable_… lines here unchanged, under [gcode_macro RavenOS].',
  '#[gcode_macro RavenOS]',
  '#variable_preheat_extruder_temp: 150',
  '#variable_calibrate_bed_mesh: True',
  '#variable_nozzle_priming: "primeblob"',
  '#variable_start_print_park_in: "back"',
  '#variable_end_print_park_in: "back"',
  '#variable_pause_print_park_in: "back"',
].join('\n');
/** The same starter as written before 2026-12-18 (Pis set up until then still have it). */
const STARTER_OLD = STARTER.replace('Coming from an older setup? Copy\n# your variable_… lines', 'Coming from RatOS? Copy your\n# [gcode_macro RatOS] variable_… lines');

export interface TopPrinterCfg extends WrittenFile {
  /**
   * The old file was not ours (not our heading, e.g. RatOS's printer.cfg). Its own lines (carryRatosLines, Q109) and its
   * SAVE_CONFIG block were carried over; the save's review (Keep mine · Merge · Take theirs) and the backup show the rest.
   */
  foreign: boolean;
}

/** Ours = our heading, the old YOUR OWN LINES heading or the YOUR PRINTER block. */
const isOurs = (text: string) => text.split('\n').some((l) => [TITLE, OLD_USER_MARKER, BLOCK_MARKER].includes(l.trim()));

/** Skips a ### heading block (rule, ### lines, rule) that starts at or just before `i`; returns the line after it. */
function afterHeading(lines: string[], i: number): number {
  let j = i + 1;
  while (lines[j]?.startsWith('### ')) j++;
  if (/^#{3,}$/.test(lines[j]?.trim() ?? '')) j++;
  return j;
}

/**
 * Our printer.cfg (without SAVE_CONFIG) in parts: `extraIncludes` = include lines right under RavenOS.cfg's that the head
 * doesn't write itself (kept), `pre` = your lines between the head and the block, `region` = the block's lines
 * (null = no block yet), `user` = your lines after it (an old layout's YOUR OWN LINES part, or all of them without a block).
 */
function splitOurs(body: string, includes: string[]): { extraIncludes: string[]; pre: string; region: string | null; user: string } {
  const lines = body.split('\n');
  let i = lines.findIndex((l) => l.trim() === RAVENOS_INCLUDE || l.trim() === STARTER_INCLUDE);
  if (i < 0) {
    const t = lines.findIndex((l) => l.trim() === TITLE);
    i = t < 0 ? -1 : afterHeading(lines, t) - 1;
  }
  let j = i + 1;
  const extraIncludes: string[] = [];
  while (j < lines.length && /^\[include\s/.test(lines[j]!.trim())) {
    if (!includes.includes(lines[j]!.trim())) extraIncludes.push(lines[j]!);
    j++;
  }
  const rest = lines.slice(Math.max(j, 0));
  const b = rest.findIndex((l) => l.trim() === BLOCK_MARKER);
  const m = rest.findIndex((l) => l.trim() === OLD_USER_MARKER);
  const ruleBefore = (k: number) => (k > 0 && /^#{3,}$/.test(rest[k - 1]!.trim()) ? k - 1 : k);
  const userAfter = (k: number) => (k < 0 ? '' : rest.slice(afterHeading(rest, k)).join('\n'));
  if (b >= 0) {
    const preEnd = m >= 0 && m < b ? ruleBefore(m) : ruleBefore(b);
    const regionEnd = m > b ? ruleBefore(m) : rest.length;
    return {
      extraIncludes,
      pre: rest.slice(0, preEnd).join('\n'),
      region: rest.slice(afterHeading(rest, b), regionEnd).join('\n'),
      user: m > b ? userAfter(m) : m >= 0 ? rest.slice(afterHeading(rest, m), ruleBefore(b)).join('\n') : '',
    };
  }
  if (m >= 0) return { extraIncludes, pre: '', region: null, user: userAfter(m) };
  return { extraIncludes, pre: '', region: null, user: rest.join('\n') };
}

/** Klipper's SAVE_CONFIG block (from its header line to the end), or ''. */
export function autosaveBlock(text: string): string {
  const i = text.indexOf(AUTOSAVE);
  return i < 0 ? '' : text.slice(i).replace(/\s*$/, '\n');
}

/** Your lines in our printer.cfg: everything outside the head and the SAVE_CONFIG block (block included); null = not ours. */
export function userLines(existing: string): string | null {
  if (!isOurs(existing)) return null;
  const i = existing.indexOf(AUTOSAVE);
  const p = splitOurs(i < 0 ? existing : existing.slice(0, i), []);
  return [p.pre, p.region ?? '', p.user].map(trimBoth).filter(Boolean).join('\n\n');
}

/** Q334: writes the YOUR PRINTER block from the block on the printer and your other lines; returns it and the lines left. */
export type BlockWriter = (x: { region: string | null; userPart: string }) => { text: string; userPart: string };

const trimBoth = (t: string) => t.replace(/^\s*\n/, '').replace(/\s*$/, '');

/**
 * printer.cfg as the app writes it; `existing` = the file on the printer now (null = none), `includes` = the include
 * lines of your own files (own-files.ts ownIncludes), placed right under RavenOS.cfg's; `idex` = two toolheads on X.
 */
export function writeTopPrinterCfg(existing: string | null, includes: string[] = [], idex = true, block?: BlockWriter): TopPrinterCfg {
  let saved = existing === null ? '' : autosaveBlock(existing);
  const body = existing === null ? '' : saved ? existing.slice(0, existing.indexOf(AUTOSAVE)) : existing;
  const ours = existing !== null && isOurs(existing);
  let parts: { extraIncludes: string[]; pre: string; region: string | null; user: string };
  if (ours) parts = splitOurs(body, includes);
  else {
    // the Z offset RatOS saved for its nozzle touch at print start means the same in our module (raven_probe.py)
    saved = saved.replace(/^#\*# \[beacon_user_z_offset\]/m, '#*# [raven_probe]');
    parts = { extraIncludes: [], pre: '', region: null, user: existing === null ? '' : carryRatosLines(existing, idex) };
  }
  const HEAD = head([...includes, ...parts.extraIncludes]);
  const chunks: string[] = [];
  if (trimBoth(parts.pre)) chunks.push(trimBoth(parts.pre));
  let user = parts.user;
  if (block) {
    // the commented starter (no block yet): the block's print choices replace it
    const r = block({ region: parts.region, userPart: parts.region === null ? withoutStarter(user) : user });
    chunks.push(trimBoth(r.text));
    user = r.userPart;
  } else if (parts.region !== null) chunks.push(trimBoth(parts.region));
  if (trimBoth(user)) chunks.push(trimBoth(user));
  else if (!block && !ours && existing === null) chunks.push(STARTER);
  const text = `${HEAD.join('\n')}\n${chunks.join('\n\n')}\n${saved ? `\n${saved}` : ''}`;
  return { path: TOP_PATH, text, foreign: existing !== null && !ours && existing.trim() !== '' };
}

/** The commented starter (old layout): the block's print choices replace it. */
function withoutStarter(user: string): string {
  const s = [STARTER, STARTER_OLD].find((t) => user.includes(t));
  return s ? user.replace(s, '') : user;
}

/** Before step 9 (T9): the Pi's include = RavenOS's starter (host MCU only, so Klipper says "ready"). */
export const STARTER_INCLUDE = '[include RavenOS/starter.cfg]';

/**
 * The printer.cfg a new install starts with (T9, design-t9 §2.1): our own layout with the starter include in the head and
 * the usual user part, so step 9's save sees our marker, swaps the head (RavenOS.cfg) and keeps the user part.
 */
export function starterPrinterCfg(): string {
  const text = writeTopPrinterCfg(null).text;
  return text
    .replace('### The include below loads RavenOS.cfg: this printer’s setup, written by the RavenOS Configurator.', '### The include below loads RavenOS’s starter (no printer yet): step 9 of the RavenOS Configurator sets it up.')
    .replace(RAVENOS_INCLUDE, STARTER_INCLUDE);
}

/** RatOS-only lines of its printer.cfg that mainline Klipper + RavenOS can't load (Q109). */
const RATOS_INCLUDE = /^\[include\s+(RatOS\.cfg|RatOS\/.*|ratos_generated\/.*)\]/i;
const RATOS_SECTION = /^\[(ratos|ratos_[a-z0-9_ ]+)\]/i;

/**
 * Q109 = 1: switching a RatOS printer.cfg to RavenOS keeps its own lines (motor directions, limits, safe distance,
 * extra sensors, the [gcode_macro RatOS] choices …) after the YOUR PRINTER block, so the printer runs as it did. Left out:
 * RatOS's banner comments, its includes (RatOS.cfg, RatOS/…, ratos_generated/…), [ratos…] sections (RatOS's own
 * Klipper modules) and the SAVE_CONFIG block (carried separately). [gcode_macro RatOS] becomes [gcode_macro RavenOS]
 * (same variable names). RavenOS has no slicer version check, so [ratos] allow_unsupported_slicer_versions goes.
 * Settings under RatOS's other macros: settingsOnly(). '' when nothing is left.
 */
export function carryRatosLines(existing: string, idex = true): string {
  const i = existing.indexOf(AUTOSAVE);
  const lines = (i < 0 ? existing : existing.slice(0, i)).split('\n');
  const out: string[] = [];
  let drop = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    const t = line.trim();
    if (/^\[[^\]]+\]/.test(t)) {
      if (RATOS_INCLUDE.test(t)) { drop = false; continue; } // one line: what follows it stays
      drop = RATOS_SECTION.test(t);
      if (drop) continue;
      out.push(/^\[gcode_macro RatOS\]/i.test(t) ? line.replace(/RatOS/, 'RavenOS') : line);
      continue;
    }
    if (drop) continue;
    if (t.startsWith('###')) continue; // RatOS's banner blocks
    // their own macros read and set the choices by RatOS's name
    out.push(line.replace(/(gcode_macro\s+|\bMACRO=\s*["']?)RatOS\b/gi, '$1RavenOS'));
  }
  // no runs of blank lines, none at the ends
  const text = settingsOnly(out, idex).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const all = text;
  if (!all) return '';
  return `# Carried over from your previous printer.cfg when this printer switched to RavenOS: your own settings, so the\n# printer runs as before. Your print settings are now under [gcode_macro RavenOS] (same variable names).\n\n${all}\n`;
}

/**
 * RatOS users also set choices under [gcode_macro T0] and [gcode_macro _VAOC]. Without the macro itself Klipper stops on
 * such a section ("Option 'gcode' … must be specified"), so a section with only settings moves:
 *   T0 on a single-tool printer   → [gcode_macro RavenOS] (an IDEX has its own T0 / T1, the section stays)
 *   _VAOC                         → auto_z_offset_calibration to [gcode_macro RavenOS], the rest commented out
 * The user's own full macros (with a gcode: option) stay as they are.
 */
function settingsOnly(lines: string[], idex: boolean): string[] {
  const out = [...lines];
  for (let i = 0; i < out.length; i++) {
    const name = /^\[gcode_macro\s+(T0|_VAOC)\s*\]/i.exec(out[i]!.trim())?.[1]?.toUpperCase();
    if (!name || (name === 'T0' && idex)) continue;
    let end = i + 1;
    while (end < out.length && !/^\[[^\]]+\]/.test(out[end]!.trim())) end++;
    if (out.slice(i + 1, end).some((l) => /^(gcode|rename_existing)\s*[:=]/i.test(l))) continue;
    out[i] = `[gcode_macro RavenOS] # was [gcode_macro ${name}]`;
    if (name !== '_VAOC') continue;
    for (let j = i + 1; j < end; j++) if (/^[a-z]/i.test(out[j]!) && !/^variable_auto_z_offset_calibration\s*[:=]/i.test(out[j]!)) out[j] = `# not used by RavenOS: ${out[j]}`;
  }
  return out;
}
