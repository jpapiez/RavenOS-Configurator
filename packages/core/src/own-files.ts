// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7 · Summary · save stage "Write your own files" (DESIGN §2 step 7 Add-ons + Summary; decision on own macros 2026-12-04).
 * After RavenOS.cfg and printer.cfg are written: your macro folder's .cfg files → config/<its folder name>/ (as they are; Q326: the picked folder's name, changeable),
 * your own config lines → config/r3dtech-own.cfg, and printer.cfg gets one include line per thing, right under
 * `[include RavenOS.cfg]` so your files can override it. Through Moonraker's file API; nothing restarts.
 * The MMU unit files (mmu/<type>-N.cfg) come with the add-on catalogue, not from here.
 */
import { LEGACY_MACROS_DIR, MACROS_DIR_DB_KEY, OWN_INCLUDES_DB_KEY, OWN_LINES_FILE, macroDirError, ownIncludes, ownNamesError, unitIncludes, type AddonState } from './addons.js';
import type { MoonrakerClient } from './moonraker.js';
import type { AutotuneDb } from './autotune.js';

const dirLine = (d: string) => `[include ${d}/*.cfg]`;
/**
 * Every include line this app may own in printer.cfg (removed again when the thing is gone): the old fixed macro folder's,
 * the lines the last save wrote for your folders and files (`last`), the ones `s` needs now, your own lines and our library units'.
 */
const ourLines = (s: AddonState, last: string[]) =>
  [...new Set([dirLine(LEGACY_MACROS_DIR), ...last, ...ownIncludes(s), `[include ${OWN_LINES_FILE}]`, ...unitIncludes()])];
const SAVE_CONFIG = /^#\*# <-+ SAVE_CONFIG -+>/m;

/**
 * printer.cfg with exactly the include lines `s` needs: missing ones added under `[include RavenOS.cfg]`, unneeded ones
 * removed. `last` = the include lines of your files the last save wrote.
 */
export function withOwnIncludes(printerCfg: string, s: AddonState, last: string[] = []): string {
  const want = ownIncludes(s);
  const OUR_LINES = ourLines(s, last);
  const lines = printerCfg.split('\n');
  const kept = lines.filter((l) => !OUR_LINES.includes(l.trim()) || want.includes(l.trim()));
  const missing = want.filter((w) => !kept.some((l) => l.trim() === w));
  if (!missing.length) return kept.join('\n');
  const gen = kept.findIndex((l) => /^\[include\s+RavenOS\.cfg\]\s*$/.test(l.trim()));
  // After RavenOS.cfg's include (and after ours already there); else before SAVE_CONFIG's block; else at the end.
  let at: number;
  if (gen >= 0) {
    at = gen + 1;
    while (at < kept.length && OUR_LINES.includes(kept[at]!.trim())) at++;
  } else {
    const sc = kept.findIndex((l) => SAVE_CONFIG.test(l));
    at = sc >= 0 ? sc : kept.length && kept[kept.length - 1] === '' ? kept.length - 1 : kept.length;
  }
  return [...kept.slice(0, at), ...missing, ...kept.slice(at)].join('\n');
}

/** A macro file name we write: one level, .cfg, no path tricks. Files in sub-folders aren't picked up by the include, so they're skipped. */
export const macroNameOk = (n: string) => /^[\w][\w .+-]*\.cfg$/i.test(n) && !n.includes('..');

export interface OwnWriteResult {
  written: string[];
  removed: string[];
  skipped: string[];
  printerCfg: 'changed' | 'unchanged';
  /** Q348: files of yours on the printer the save left as they are (you changed them there, or they're not in your folder). */
  kept?: OwnNote[];
}

/** What the app last uploaded per file of yours (path → fingerprint), so a file you edit on the printer is told apart. */
export const OWN_SAVED_DB_KEY = 'own_saved';

/**
 * Q348 = 1: a file of yours on the printer the app leaves alone. edited = in your folder too, but you changed the printer's
 * copy; extra = on the printer only (you added it there, or it left your folder after you changed it there).
 * "Use Configurator's" = take the PC copy (edited) or remove it (extra): its path goes into the save's `useOurs`.
 */
export interface OwnNote {
  path: string;
  kind: 'edited' | 'extra';
}
export const ownNoteText = (n: OwnNote) =>
  n.kind === 'edited'
    ? `${n.path}: you changed it on the printer, so the printer’s copy is kept.`
    : `${n.path}: on the printer but not in your folder, so it is kept.`;

/** A short fingerprint (FNV-1a + length): enough to see "the printer's copy is still what the app wrote". */
export function ownPrint(t: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16)}-${t.length}`;
}

export interface OwnPlan {
  uploads: { path: string; text: string }[];
  deletes: string[];
  skipped: string[];
  notes: OwnNote[];
  /** The fingerprint record after this save. */
  saved: Record<string, string>;
  /** A13: each file of yours against the printer's copy (path → new / update / same / edited). */
  states: Record<string, OwnFileState>;
  /**
   * printer.cfg as the config's writer leaves it (before) and with your include lines (after), as the build checks read
   * it. Set by the save's checks: the writer then writes exactly `after`, and stops if printer.cfg isn't `before`.
   */
  top?: { before: string; after: string };
}

/** A13: what the save does with one file of yours. */
export type OwnFileState = 'new' | 'update' | 'same' | 'edited';
/** What the Summary needs: the files the save leaves alone (Q348) and each file's state (A13). */
export interface OwnCheck {
  notes: OwnNote[];
  states: Record<string, OwnFileState>;
}

type OwnMr = Pick<MoonrakerClient, 'uploadFile' | 'deleteFile' | 'downloadText' | 'listFiles' | 'dbGet' | 'dbSet'>;

async function savedPrints(mr: Pick<MoonrakerClient, 'dbGet'>): Promise<Record<string, string>> {
  try {
    const v = await mr.dbGet('r3dtech', OWN_SAVED_DB_KEY);
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
  } catch {
    // never saved (or an old Moonraker)
  }
  return {};
}

/**
 * Q348 = 1: what the save does with your files (never overwrites a change you made on the printer).
 * A file in your folder: written when missing or when the printer's copy is still what the app wrote last; the same text =
 * nothing to do; a copy you changed on the printer is kept and listed. A .cfg on the printer that's not in your folder: removed
 * only when it's still what the app wrote, else kept and listed. Paths in `useOurs` take the PC side.
 */
export async function planOwnFiles(mr: Pick<MoonrakerClient, 'downloadText' | 'listFiles' | 'dbGet'>, s: AddonState, useOurs: string[] = []): Promise<OwnPlan> {
  const bad = ownNamesError(s);
  if (bad) throw new Error(bad);
  const last = await savedPrints(mr);
  const saved = { ...last };
  const plan: OwnPlan = { uploads: [], deletes: [], skipped: [], notes: [], saved, states: {} };
  const want: { path: string; text: string }[] = [];
  if (s.configLines.trim()) want.push({ path: OWN_LINES_FILE, text: s.configLines.replace(/\s*$/, '\n') });
  for (const m of s.macros)
    for (const f of m.files) {
      if (macroNameOk(f.name)) want.push({ path: `${m.dir}/${f.name}`, text: f.text });
      else plan.skipped.push(`${m.dir}/${f.name}`);
    }
  for (const f of s.looseFiles ?? []) want.push({ path: f.name, text: f.text });
  if (!want.length) return plan;
  const onPi = new Set((await mr.listFiles('config')).map((e) => e.path));
  const take = (p: string) => useOurs.includes(p);
  for (const w of want) {
    const pi = onPi.has(w.path) ? await mr.downloadText('config', w.path) : null;
    if (pi === w.text) {
      saved[w.path] = ownPrint(w.text);
      plan.states[w.path] = 'same';
    } else if (pi === null || take(w.path) || last[w.path] === ownPrint(pi)) {
      plan.uploads.push(w);
      saved[w.path] = ownPrint(w.text);
      plan.states[w.path] = pi === null ? 'new' : 'update';
    } else {
      plan.notes.push({ path: w.path, kind: 'edited' });
      plan.states[w.path] = 'edited';
    }
  }
  const mine = new Set(want.map((w) => w.path));
  for (const dir of s.macros.map((m) => m.dir)) {
    for (const p of [...onPi].filter((p) => p.startsWith(`${dir}/`) && /\.cfg$/i.test(p) && !p.slice(dir.length + 1).includes('/') && !mine.has(p)).sort()) {
      if (take(p) || (last[p] !== undefined && last[p] === ownPrint(await mr.downloadText('config', p)))) {
        plan.deletes.push(p);
        delete saved[p];
      } else plan.notes.push({ path: p, kind: 'extra' });
    }
  }
  return plan;
}

/** The include lines of your files the last save wrote (the older single-folder key too). */
export async function lastIncludes(mr: Pick<MoonrakerClient, 'dbGet'>): Promise<string[]> {
  const out: string[] = [];
  try {
    const v = await mr.dbGet('r3dtech', OWN_INCLUDES_DB_KEY);
    if (Array.isArray(v)) out.push(...v.filter((x): x is string => typeof x === 'string' && /^\[include [^\]]+\]$/.test(x)));
  } catch {
    // never saved by this version
  }
  try {
    const v = await mr.dbGet('r3dtech', MACROS_DIR_DB_KEY);
    if (typeof v === 'string' && !macroDirError(v)) out.push(dirLine(v));
  } catch {
    // never saved (or an old Moonraker)
  }
  return out;
}

/**
 * Write your own files to the Pi (Q348: see planOwnFiles). A folder or file you removed is left alone on the Pi, only its
 * include line goes.
 */
export async function writeOwnFiles(mr: OwnMr, s: AddonState, useOurs: string[] = [], planned?: OwnPlan): Promise<OwnWriteResult> {
  // `planned`: the plan the build checks were made of (the save writes exactly that, never a re-read of the Pi).
  const plan = planned ?? (await planOwnFiles(mr, s, useOurs));
  const out: OwnWriteResult = { written: [], removed: [], skipped: plan.skipped, printerCfg: 'unchanged', ...(plan.notes.length ? { kept: plan.notes } : {}) };
  // A checked plan: printer.cfg must still be what the checks read, else nothing of yours is written.
  const cfgNow = plan.top ? await mr.downloadText('config', 'printer.cfg') : null;
  if (plan.top && cfgNow !== plan.top.before)
    throw new Error('printer.cfg changed on the printer during the save, so your own files weren’t written. Check the build checks again, then save.');
  // The lines the last save wrote: a removed or renamed folder's / file's include goes (the folder or file itself stays, untouched).
  const last = await lastIncludes(mr);
  for (const u of plan.uploads) {
    await mr.uploadFile('config', u.path, u.text);
    out.written.push(u.path);
  }
  for (const p of plan.deletes) {
    await mr.deleteFile('config', p);
    out.removed.push(p);
  }
  const before = await savedPrints(mr);
  if (JSON.stringify(before) !== JSON.stringify(plan.saved)) await mr.dbSet('r3dtech', OWN_SAVED_DB_KEY, plan.saved).catch(() => {});
  const cfg = cfgNow ?? (await mr.downloadText('config', 'printer.cfg'));
  const next = plan.top ? plan.top.after : withOwnIncludes(cfg, s, last);
  if (next !== cfg) {
    await mr.uploadFile('config', 'printer.cfg', next);
    out.printerCfg = 'changed';
  }
  const mineNow = ownIncludes(s).filter((l) => l !== `[include ${OWN_LINES_FILE}]` && !unitIncludes().includes(l));
  if (JSON.stringify(mineNow) !== JSON.stringify(last)) await mr.dbSet('r3dtech', OWN_INCLUDES_DB_KEY, mineNow).catch(() => {});
  return out;
}

/** Is there anything of yours to write (the stage says "nothing of yours to write" otherwise)? */
export const hasOwnFiles = (s: AddonState) => !!s.configLines.trim() || s.macros.length > 0 || (s.looseFiles?.length ?? 0) > 0;

/**
 * Your own macro files (and own config lines) that define a [motor_constants X] TMC Autotune's database on the Pi already
 * has: Klipper then refuses to start ("Option 'resistance' is not valid in section 'motor_constants X'"). Found on the 500,
 * 2026-12-12 (an old tmc_autotune.cfg). A motor Autotune lacks is fine to define.
 */
export function motorConstantClashes(s: AddonState, db: AutotuneDb | null | undefined): { file: string; motor: string }[] {
  if (!db) return [];
  const out: { file: string; motor: string }[] = [];
  const scan = (file: string, text: string) => {
    for (const m of text.matchAll(/^\[\s*motor_constants\s+(\S+?)\s*\]/gim)) if (db.has(m[1]!.toLowerCase())) out.push({ file, motor: m[1]! });
  };
  for (const m of s.macros) for (const f of m.files) scan(`${m.dir}/${f.name}`, f.text);
  for (const f of s.looseFiles ?? []) scan(f.name, f.text);
  if (s.configLines.trim()) scan(OWN_LINES_FILE, s.configLines);
  return out;
}

/** The plain message for one clash (Add-ons card and Summary). */
export const motorClashText = (c: { file: string; motor: string }) =>
  `${c.file} defines [motor_constants ${c.motor}], which TMC Autotune already has. Klipper won’t start with both. Delete that section from your file (the motor works without it), then add it again.`;
