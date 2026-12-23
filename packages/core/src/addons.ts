// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7 · inner step 5 · our additions after RatOS's cards (DESIGN §2 step 7 "Inner step 5", mock-up `#config?addon2…7`):
 * filament changers (any number of units, each with its own slot count), what happens when a spool runs out,
 * camera & screen (from the Builder), your own macros, anything else, and the add-ons this page brings along.
 * MMU/MCU units come only from our library (Raven Profiler, design-hardware-profiler §3.6a), never from code.
 */
import { libraryDriverOf, libraryDrivers } from './driver-profiles.js';
import type { LibraryAddon } from './library-addon.js';
import { libraryMmuOf, libraryMmus, type LibraryMmu, type MacroSet } from './mmu-profiles.js';
import type { MainsailUi } from './mainsail-ui.js';

/** A unit's library id (library/mmus/<id>.json, made by the Raven Profiler's MMU/MCU guide). No unit is known by code. */
export type MmuType = string;

/**
 * Our own RavenOS MMU macros (BETA, Q203) are written for these add-ons only: a fact about OUR macros, not about any
 * unit. The unit card shows the hint when its library add-on is one of them.
 */
export const RAVENOS_MMU_MACROS_FOR: readonly string[] = ['BIGTREETECH_MMS'];

/** The MMU/MCU units in our library (the Add drop-down). */
export const mmuKinds = (): LibraryMmu[] => libraryMmus();
export const mmuKind =(t: MmuType): LibraryMmu | undefined => libraryMmuOf(t);

/** "BIGTREETECH ViViD · 4 slots", "… · 4–12 slots" (the Add drop-down). */
export function mmuOption(k: LibraryMmu): string {
  return `${k.title} · ${k.slots.length > 1 ? `${k.slots[0]}–${k.slots.at(-1)}` : k.slots[0]} slots`;
}

export interface MmuUnit {
  type: MmuType;
  slots: number;
  /** Toolhead it feeds (index: 0 = T0). */
  feed: number;
  /** Whose MMU macros (Q516 mock-up), when its profile offers a choice; missing = the maker's own. */
  macros?: MacroSet;
}

export type Runout = 'switch' | 'pause';

export interface OwnMacros {
  /** The folder's name on the PC. */
  name: string;
  /** Folder on the Pi, under config/: the picked folder's name by default, changeable (Q326). */
  dir: string;
  /** Only .cfg files are copied, as they are. */
  files: { name: string; text: string }[];
}

/** A single .cfg of yours (not in a folder): straight into config/ next to printer.cfg, one include line each (Q455 = 2). */
export interface OwnLoose {
  /** File name on the printer (the PC's name by default, changeable). */
  name: string;
  text: string;
}

export interface AddonState {
  mmus: MmuUnit[];
  runout: Runout;
  /** Your macro folders, each its own folder on the Pi and include line (design-own-macros-multi). */
  macros: OwnMacros[];
  /** Your single .cfg files, straight into config/ (Q455 = 2). Missing in older saved progress. */
  looseFiles?: OwnLoose[];
  /** Add-ons from GitHub (Community, not checked by us). */
  github: string[];
  /** Own config lines: a separate include file updates never overwrite. */
  configLines: string;
  /** Macros picked on an MMU row while its Units is still 0 (kind id → set), used when units are added. */
  macroPick?: Record<string, MacroSet>;
  /** Mainsail UI restore (design-mainsail-restore): the picked Mainsail UI file, written at step 10. Missing in older saved progress. */
  mainsail?: MainsailUi | null;
}

/** The folder name older versions always used; its include line is still ours to remove. */
export const LEGACY_MACROS_DIR = 'macros-personal';
export const OWN_LINES_FILE = 'r3dtech-own.cfg';
/** Moonraker DB (namespace r3dtech): the macro folder older versions' last save wrote (read only, its include line is ours to remove). */
export const MACROS_DIR_DB_KEY = 'macros_dir';
/** Moonraker DB (namespace r3dtech): the include lines of your files the last save wrote, so a removed or renamed one's line goes. */
export const OWN_INCLUDES_DB_KEY = 'own_includes';

/** Folders in config/ that belong to RavenOS, RatOS or add-ons: never your macro folder. */
const RESERVED_DIRS = ['ravenos', 'ratos', 'mmu', 'helixscreen', 'klipperscreen', 'timelapse', 'firmware', 'gcodes', 'logs'];
/**
 * Q326 (user 2026-12-12): the macro folder on the Pi takes the picked folder's name; the user may change it.
 * One plain folder name (letters, digits, - _ .), no path, not one of ours. null = fine, else the reason.
 */
export function macroDirError(dir: string): string | null {
  if (!dir) return 'Give the folder a name';
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(dir) || dir.includes('..')) return 'Letters, digits, - _ and . only (no spaces or /), starting with a letter or digit';
  if (RESERVED_DIRS.includes(dir.toLowerCase())) return `“${dir}” is used by RavenOS or an add-on; pick another name`;
  return null;
}
/** Several folders of yours can't share a name on the printer: the error for folder `n`, its name rules first. */
export function macroDirErrorAt(list: OwnMacros[], n: number): string | null {
  const d = list[n]!.dir;
  const bad = macroDirError(d);
  if (bad) return bad;
  return list.some((m, i) => i !== n && m.dir.toLowerCase() === d.toLowerCase()) ? 'Another folder of yours already uses this name' : null;
}

/** Files in config/ that RavenOS, RatOS, the interfaces or this app write: never a loose file of yours. */
const RESERVED_FILES = ['printer.cfg', 'ravenos.cfg', 'ratos.cfg', OWN_LINES_FILE, 'mainsail.cfg', 'fluidd.cfg', 'timelapse.cfg', 'moonraker.cfg'];
/** A loose file's name on the printer: one plain .cfg name, not one of ours, not twice. null = fine, else the reason. */
export function looseNameError(list: OwnLoose[], n: number): string | null {
  const f = list[n]!.name;
  if (!/^[A-Za-z0-9][\w.+-]{0,62}\.cfg$/i.test(f) || f.includes('..')) return 'A plain file name ending in .cfg: letters, digits, - _ + and . only, no spaces or /';
  if (RESERVED_FILES.includes(f.toLowerCase())) return `“${f}” is written by RavenOS or the printer’s interface; pick another name`;
  return list.some((x, i) => i !== n && x.name.toLowerCase() === f.toLowerCase()) ? 'Another file of yours already uses this name' : null;
}
/** A PC file's name made into a valid name on the printer ("My Park.cfg" → "My-Park.cfg"). */
export function looseNameFrom(name: string): string {
  const base = name.replace(/\.cfg$/i, '').replace(/[^\w.+-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').replace(/-+$/, '').slice(0, 58) || 'macros';
  return `${base}.cfg`;
}

/** The first problem with your folder or file names (Save refuses while there is one), or null. */
export function ownNamesError(s: AddonState): string | null {
  for (let n = 0; n < s.macros.length; n++) {
    const e = macroDirErrorAt(s.macros, n);
    if (e) return `Your macro folder “${s.macros[n]!.dir}”: ${e}.`;
  }
  const L = s.looseFiles ?? [];
  for (let n = 0; n < L.length; n++) {
    const e = looseNameError(L, n);
    if (e) return `Your file “${L[n]!.name}”: ${e}.`;
  }
  return null;
}

/** Saved progress of older versions (one macro folder or none) read as the list. */
export function normAddons(s: AddonState): AddonState {
  const m = s.macros as unknown;
  const macros = Array.isArray(m) ? (m as OwnMacros[]) : m ? [m as OwnMacros] : [];
  return { ...s, macros, looseFiles: s.looseFiles ?? [] };
}

/** Add folders (same name as one you have = its files replaced) and loose files (same name = its text replaced). */
export function addOwn(s: AddonState, folders: OwnMacros[], loose: { name: string; text: string }[]): AddonState {
  const macros = [...s.macros];
  for (const f of folders) {
    const i = macros.findIndex((m) => m.name === f.name);
    if (i >= 0) macros[i] = { ...macros[i]!, files: f.files };
    else macros.push(f);
  }
  const L = [...(s.looseFiles ?? [])];
  for (const f of loose) {
    const name = looseNameFrom(f.name);
    const i = L.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) L[i] = { ...L[i]!, text: f.text };
    else L.push({ name, text: f.text });
  }
  return { ...s, macros, looseFiles: L };
}

/** The picked folder's name made into a valid folder name on the Pi ("My Macros" → "My-Macros"). */
export function macroDirFrom(name: string): string {
  const d = name.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').replace(/-+$/, '').slice(0, 63) || 'macros';
  return macroDirError(d) ? `${d}-macros`.slice(0, 63) : d;
}

export const emptyAddons = (): AddonState => ({ mmus: [], runout: 'switch', macros: [], looseFiles: [], github: [], configLines: '' });

export function addMmu(s: AddonState, t: MmuType): AddonState {
  const k = mmuKind(t);
  return k ? { ...s, mmus: [...s.mmus, { type: t, slots: k.slots[0]!, feed: 0 }] } : s;
}
/**
 * Add a kind as its own row (Q536), starting at 1 unit. With several toolheads it feeds the first toolhead that has no
 * row of this kind yet; a kind already on every toolhead isn't added (raise that row's Units counter instead).
 */
export function addRow(s: AddonState, t: MmuType, heads = 1): AddonState {
  const k = mmuKind(t);
  if (!k) return s;
  const feed = Array.from({ length: Math.max(1, heads) }, (_, i) => i).find((h) => !s.mmus.some((u) => u.type === t && u.feed === h));
  return feed === undefined ? s : { ...s, mmus: [...s.mmus, { type: t, slots: k.slots[0]!, feed }] };
}
/** The kinds the Add drop-down offers: those that can still get a row (see addMmu). */
export const addableKinds = (s: AddonState, heads = 1): LibraryMmu[] => mmuKinds().filter((k) => addRow(s, k.id, heads) !== s);
/** Units whose profile isn't in our library (any more) are dropped when saved progress is read. */
export const knownMmus = (s: AddonState): AddonState => (s.mmus.every((u) => mmuKind(u.type)) ? s : { ...s, mmus: s.mmus.filter((u) => mmuKind(u.type)) });
export function removeMmu(s: AddonState, n: number): AddonState {
  return { ...s, mmus: s.mmus.filter((_, i) => i !== n) };
}
export function setMmu(s: AddonState, n: number, patch: Partial<Pick<MmuUnit, 'slots' | 'feed'>>): AddonState {
  return { ...s, mmus: s.mmus.map((u, i) => (i === n ? { ...u, ...patch } : u)) };
}

/** Q536: a row on the Accessories page = one kind of unit with a Units counter (1–4); an MMU and its buffer are one set (Q534). */
export const MAX_ROW_UNITS = 4;

/**
 * One row per kind on the Accessories page (Q536): consecutive units of the same kind feeding the same toolhead.
 * `first` = index of its first unit in `mmus` (units count from 0 across the group), `count` = its Units counter.
 */
export interface MmuRow {
  type: MmuType;
  feed: number;
  first: number;
  count: number;
}
export function mmuRows(units: MmuUnit[]): MmuRow[] {
  const rows: MmuRow[] = [];
  units.forEach((u, i) => {
    const last = rows.at(-1);
    if (last && last.type === u.type && last.feed === u.feed && last.count < MAX_ROW_UNITS) last.count++;
    else rows.push({ type: u.type, feed: u.feed, first: i, count: 1 });
  });
  return rows;
}

/** Set a row's Units counter (1–4): units are added or removed at the end of that row; the others keep their order. */
export function setRowUnits(s: AddonState, first: number, count: number): AddonState {
  const row = mmuRows(s.mmus).find((r) => r.first === first);
  if (!row) return s;
  const n = Math.max(1, Math.min(MAX_ROW_UNITS, Math.floor(count)));
  const unit = s.mmus[first]!;
  const mmus = [...s.mmus.slice(0, first), ...Array.from({ length: n }, () => ({ ...unit })), ...s.mmus.slice(first + row.count)];
  return { ...s, mmus };
}
/** A setting of the row (feed) applied to all its units. */
export function setRow(s: AddonState, first: number, patch: Partial<Pick<MmuUnit, 'feed' | 'macros'>>): AddonState {
  const row = mmuRows(s.mmus).find((r) => r.first === first);
  if (!row) return s;
  return { ...s, mmus: s.mmus.map((u, i) => (i >= first && i < first + row.count ? { ...u, ...patch } : u)) };
}
/** Remove a row with all its units. */
export function removeRow(s: AddonState, first: number): AddonState {
  const row = mmuRows(s.mmus).find((r) => r.first === first);
  if (!row) return s;
  return { ...s, mmus: s.mmus.filter((_, i) => i < first || i >= first + row.count) };
}
/** The macro sets a kind offers (the Macros drop-down only shows with more than one). */
export const macroSets = (k: LibraryMmu | undefined): MacroSet[] => k?.macros ?? ['maker'];
/** "RavenOS MMU macros (beta)" / "BTT's own macros". */
export function macroLabel(k: LibraryMmu | undefined, m: MacroSet): string {
  if (m === 'ravenos') return 'RavenOS MMU macros (beta)';
  const maker = k?.maker === 'BIGTREETECH' ? 'BTT' : (k?.maker ?? 'The maker');
  return `${maker}’s own macros`;
}

/**
 * "ViViD · unit 1", "ViViD · units 1–2". Q543: MMU units count from 1 across the group, as the maker's own config names
 * them (BTT: [mcu vivid], then [mcu vivid_2]); we never rename their firmware or macros. Slots still count from 0.
 */
export function rowName(units: MmuUnit[], r: MmuRow): string {
  const name = mmuKind(r.type)?.name ?? r.type;
  return r.count > 1 ? `${name} · units ${r.first + 1}–${r.first + r.count}` : `${name} · unit ${r.first + 1}`;
}
/** The row's tools: first tool of its first unit to last tool of its last unit. */
export function rowTools(units: MmuUnit[], r: MmuRow): { first: number; last: number; slots: number } {
  const a = toolRange(units, r.first);
  const b = toolRange(units, r.first + r.count - 1);
  return { first: a.first, last: b.last, slots: b.last - a.first + 1 };
}

/**
 * Tools are numbered across all units in order: unit 1 = T0–T3, unit 2 = T4–T11, …
 * This is the default of the tool → slot map; the map itself is a variable on the Pi (change it any time).
 */
export function toolRange(units: MmuUnit[], n: number): { first: number; last: number } {
  const first = units.slice(0, n).reduce((a, u) => a + u.slots, 0);
  return { first, last: first + units[n]!.slots - 1 };
}

/**
 * The tool → slot map as written to the Pi: one entry per tool, which unit and which slot.
 * Q702: slots count from 0 on every MMU/AMS (4 slots = 0–3), same as the Accessories page. Units count from 1 (Q543).
 */
export function toolMap(units: MmuUnit[]): { tool: number; unit: number; slot: number }[] {
  return units.flatMap((u, n) => Array.from({ length: u.slots }, (_, i) => ({ tool: toolRange(units, n).first + i, unit: n + 1, slot: i })));
}

/** Units are named by type and position: "BTT ViViD 1", "ERCF v2 2". */
export const unitName = (units: MmuUnit[], n: number) => `${mmuKind(units[n]!.type)?.title ?? units[n]!.type} ${n + 1}`;

export interface WillInstall {
  name: string;
  repo: string;
  /** What brings it: "Beacon probe", "BIGTREETECH ViViD", "Community". */
  forWhat: string;
  community?: boolean;
  /** Upstream marks it beta (shown as BETA, e.g. the TMC4671 plugin). */
  beta?: boolean;
  /** Installed on the Pi by RavenOS: "beacon" (comes with the printer data) or a library add-on's name. None = by GitHub link (`community`). */
  piId?: string;
}

/** Add-ons that come with the printer data, not the Profiler (RavenOS/scripts/ravenos-addon.sh). */
export const BUILTIN_ADDON_IDS = ['beacon', 'cartographer'] as const;
export type ProbeAddon = 'beacon' | 'cartographer';

/** The library probes that need a Klipper add-on (their library entry's `addon`; a test holds the two together). */
export const PROBE_ADDONS: Readonly<Record<string, ProbeAddon>> = { beacon: 'beacon', 'micron-beacon': 'beacon', 'micron-cartographer': 'cartographer' };
export const probeAddon = (id: string | null | undefined): ProbeAddon | undefined => (id ? PROBE_ADDONS[id] : undefined);

/**
 * Klipper TMC Autotune: on every printer (Q605 = 3, replaces Q593/Q596), installed by the save like the library's add-ons.
 * Not hardware, so not in the library.
 */
export const AUTOTUNE_ADDON: LibraryAddon = {
  name: 'klipper_tmc_autotune',
  repo: 'https://github.com/andrewmcgr/klipper_tmc_autotune.git',
  branch: 'main',
  licence: 'GPL-3.0',
  files: ['autotune_tmc.py', 'motor_constants.py', 'motor_database.cfg'],
  moonraker:
    '[update_manager klipper_tmc_autotune]\ntype: git_repo\nchannel: dev\npath: ~/klipper_tmc_autotune\norigin: https://github.com/andrewmcgr/klipper_tmc_autotune.git\nprimary_branch: main\nmanaged_services: klipper\n',
};
const isAutotune = (url: string): boolean => githubName(url)?.toLowerCase() === githubName(AUTOTUNE_ADDON.repo)!.toLowerCase();
/** The add-ons the user linked. A setup saved while TMC Autotune came by link (Q596) still names it: it comes by itself now. */
export const linkedAddons = (s: AddonState): string[] => s.github.filter((g) => !isAutotune(g));

/** Every add-on the app may install or remove by itself: TMC Autotune and the library's (drivers', MMU/MCU units'). Linked ones: github-addon.ts. */
export function libraryAddons(): LibraryAddon[] {
  const all = [AUTOTUNE_ADDON, ...libraryDrivers().flatMap((d) => (d.addon ? [d.addon] : [])), ...libraryMmus().map((m) => m.addon)];
  return all.filter((a, i) => all.findIndex((x) => x.name === a.name) === i);
}
export const libraryAddonOf = (name: string): LibraryAddon | undefined => libraryAddons().find((a) => a.name === name);
export const isPiAddonId = (x: string): boolean => (BUILTIN_ADDON_IDS as readonly string[]).includes(x) || !!libraryAddonOf(x);

/** The library add-ons this printer doesn't need: removed on Save ("not installed" when it never had them). */
export function willRemove(install: WillInstall[]): string[] {
  return libraryAddons().map((a) => a.name).filter((id) => !install.some((x) => x.piId === id));
}

/**
 * ravenos-addon's answer: exit 0 + last line "… <id> installed" (changed, Klipper must restart) or "… already
 * installed". Anything else: the last line it printed (stdout first, then stderr) as the error.
 */
export function addonScriptResult(code: number, output: string): { state: 'installed' | 'already' | 'removed' | 'absent'; error?: undefined } | { state?: undefined; error: string } {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => l.replace(/^ravenos-addon: /, ''));
  const last = lines.at(-1);
  // A RavenOS from before Cartographer came in (RavenOS a93ded7): its installer doesn't know the name.
  if (lines.some((l) => /unknown add-on 'cartographer'/.test(l))) return { error: 'Update RavenOS to use Cartographer: this printer’s RavenOS can’t install its plugin yet. Update RavenOS in Mainsail’s Update Manager, then save again.' };
  if (code === 0 && last && / already installed$/.test(last)) return { state: 'already' };
  if (code === 0 && last && / not installed$/.test(last)) return { state: 'absent' };
  if (code === 0 && last && / installed$/.test(last)) return { state: 'installed' };
  if (code === 0 && last && / removed$/.test(last)) return { state: 'removed' };
  return { error: last ?? `The add-on installer stopped (exit ${code}).` };
}

/**
 * The add-ons this page brings (installed after the Summary, each registers with Moonraker's update manager).
 * `drivers`: the motors' driver ids; a library driver with a Klipper add-on (the TMC4671) brings it. MMU/MCU units bring
 * their library add-on.
 */
export function willInstall(s: AddonState, probes: (string | null | undefined)[], drivers: string[] = []): WillInstall[] {
  const P: WillInstall[] = [{ name: 'Klipper TMC Autotune', repo: githubName(AUTOTUNE_ADDON.repo)!, forWhat: `Driver tuning · ${AUTOTUNE_ADDON.licence}`, piId: AUTOTUNE_ADDON.name }];
  const addons = new Set(probes.map(probeAddon));
  if (addons.has('beacon')) P.push({ name: 'Beacon plugin', repo: 'beacon_klipper', forWhat: 'Beacon probe', piId: 'beacon' });
  if (addons.has('cartographer')) P.push({ name: 'Cartographer plugin', repo: 'Cartographer3D/cartographer3d-plugin', forWhat: 'Cartographer probe · GPL-3.0', piId: 'cartographer' });
  const seen = new Set<string>();
  for (const id of new Set(drivers)) {
    const d = libraryDriverOf(id);
    if (!d?.addon || seen.has(d.addon.name)) continue;
    seen.add(d.addon.name);
    P.push({ name: `${d.id} plugin`, repo: githubName(d.addon.repo) ?? d.addon.repo, forWhat: `${d.id} driver · ${d.addon.licence}`, beta: true, piId: d.addon.name });
  }
  for (const u of s.mmus) {
    const k = mmuKind(u.type);
    if (!k || seen.has(k.addon.name)) continue;
    seen.add(k.addon.name);
    P.push({ name: `${k.name} plugin (${k.addon.name})`, repo: githubName(k.addon.repo) ?? k.addon.repo, forWhat: `${k.title} · ${k.addon.licence}`, piId: k.addon.name });
  }
  for (const url of linkedAddons(s)) P.push({ name: githubName(url) ?? url, repo: url, forWhat: 'Community', community: true });
  return P;
}

/** "https://github.com/owner/repo(.git)(/…)" → "owner/repo"; anything else → null. */
export function githubName(url: string): string | null {
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Only .cfg files from the picked folder; the folder name from the first path ("my-macros/start.cfg"). */
export function macrosFromFolder(files: { path: string; text: string }[]): OwnMacros | null {
  const cfg = files.filter((f) => /\.cfg$/i.test(f.path));
  if (!cfg.length) return null;
  const name = cfg[0]!.path.includes('/') ? cfg[0]!.path.split('/')[0]! : 'macros';
  return { name, dir: macroDirFrom(name), files: cfg.map((f) => ({ name: f.path.split('/').slice(1).join('/') || f.path, text: f.text })).sort((a, b) => a.name.localeCompare(b.name)) };
}

/** Include lines printer.cfg gets: your own files, then each picked unit's include line (from its library add-on). */
export function ownIncludes(s: AddonState): string[] {
  const L: string[] = [];
  for (const m of s.macros) L.push(`[include ${m.dir}/*.cfg]`);
  for (const f of s.looseFiles ?? []) L.push(`[include ${f.name}]`);
  if (s.configLines.trim()) L.push(`[include ${OWN_LINES_FILE}]`);
  for (const u of s.mmus) {
    const inc = mmuKind(u.type)?.addon.include;
    if (inc && !L.includes(inc)) L.push(inc);
  }
  return L;
}

/** Every unit include line our library knows (removed from printer.cfg when its unit isn't picked any more). */
export const unitIncludes = (): string[] => [...new Set(libraryMmus().flatMap((m) => (m.addon.include ? [m.addon.include] : [])))];

/** Camera & screen from what the Pi runs (Moonraker's update manager), as the Builder installed them. */
export function cameraScreen(components: string[]): { camera: string; screen: string } {
  const has = (re: RegExp) => components.find((c) => re.test(c));
  const scr = has(/^klipperscreen$/i) ? 'KlipperScreen' : 'none';
  return { camera: has(/^crowsnest$/i) ? 'crowsnest' : 'none', screen: scr };
}
