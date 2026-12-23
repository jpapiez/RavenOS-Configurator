// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Mainsail UI restore (docs/design-mainsail-restore.md; Q335 = 1, Q336 = 1, Q337 = 2, Q338 = 2).
 * The user picks the file Mainsail's Settings → General → Backup makes (in the app: the "Mainsail UI file"). At step 10,
 * once the printer is finished and checked, the picked parts go into Moonraker's `mainsail` namespace (one item per part,
 * as Mainsail's own Restore does) and the cameras through Moonraker's webcam API. Nothing else of Moonraker's data (Q336 = 1).
 */
import { VAOC_CAMERA_DEVICE, readConfigText } from './config-save.js';
import type { MoonrakerClient } from './moonraker.js';

/** What the add-on keeps: the file's name, its content and the parts switched off (all on by default). */
export interface MainsailUi {
  name: string;
  data: Record<string, unknown>;
  off: MainsailPartId[];
}

export type MainsailPartId = 'dashboard' | 'macros' | 'presets' | 'look' | 'controls' | 'other' | 'cameras';

/** The file's keys per part. Keys not listed here are Mainsail settings too: they go with "other". */
const PART_KEYS: Record<Exclude<MainsailPartId, 'other' | 'cameras'>, string[]> = {
  dashboard: ['dashboard'],
  macros: ['macros'],
  presets: ['presets'],
  look: ['general', 'uiSettings'],
  controls: ['control', 'console', 'view', 'gcodeViewer'],
};
/** Moonraker's own data (Q336 = 1: never brought back) and Mainsail's own bookkeeping. */
const MOONRAKER_KEYS = ['timelapse', 'history', 'history_jobs', 'history_totals'];
const NEVER_KEYS = ['initVersion'];
/** Keys only a Mainsail backup has: the file must have at least one. */
const MAINSAIL_MARKERS = ['dashboard', 'macros', 'presets', 'general', 'uiSettings', 'control', 'console', 'view', 'webcams'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The picked file read: the add-on's value, or the plain reason it was refused. */
export function readMainsailFile(name: string, text: string): MainsailUi | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: `“${name}” isn’t a Mainsail UI file: it can’t be read as JSON.` };
  }
  if (!isObj(data) || !MAINSAIL_MARKERS.some((k) => isObj(data[k]))) {
    return { error: `“${name}” isn’t a Mainsail UI file. Make one in Mainsail: Settings → General → Backup.` };
  }
  return { name, data, off: [] };
}

const keysOf = (ui: MainsailUi, part: MainsailPartId): string[] => {
  if (part === 'cameras') return isObj(ui.data.webcams) ? ['webcams'] : [];
  if (part === 'other') {
    const known = new Set([...Object.values(PART_KEYS).flat(), 'webcams', ...MOONRAKER_KEYS, ...NEVER_KEYS]);
    return Object.keys(ui.data).filter((k) => !known.has(k) && isObj(ui.data[k]));
  }
  return PART_KEYS[part].filter((k) => k in ui.data && isObj(ui.data[k]) && Object.keys(valueFor(ui.data, k) as object).length > 0);
};

/** A key's value as it's written: the cached old axis limits and kinematics are left out (Mainsail rebuilds them). */
function valueFor(data: Record<string, unknown>, key: string): unknown {
  const v = data[key];
  if (key === 'gcodeViewer' && isObj(v)) {
    const { klipperCache: _cache, ...rest } = v;
    return rest;
  }
  return v;
}

interface MacroGroup {
  name?: string;
  macros?: { name?: string }[];
}
const groupsOf = (ui: MainsailUi): MacroGroup[] => {
  const m = ui.data.macros;
  return isObj(m) && isObj(m.macrogroups) ? (Object.values(m.macrogroups).filter(isObj) as MacroGroup[]) : [];
};
const camerasOf = (ui: MainsailUi): Record<string, Record<string, unknown>> =>
  isObj(ui.data.webcams) ? (Object.fromEntries(Object.entries(ui.data.webcams).filter(([, v]) => isObj(v))) as Record<string, Record<string, unknown>>) : {};

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

export interface MainsailPart {
  id: MainsailPartId;
  label: string;
  detail: string;
}

/** One line per part the file has, in the card's order. */
export function mainsailParts(ui: MainsailUi): MainsailPart[] {
  const out: MainsailPart[] = [];
  const has = (p: MainsailPartId) => keysOf(ui, p).length > 0;
  if (has('dashboard')) {
    const d = ui.data.dashboard as Record<string, unknown>;
    const sizes = ['desktop', 'tablet', 'widescreen', 'mobile'].filter((s) => Object.keys(d).some((k) => k.startsWith(s)));
    out.push({ id: 'dashboard', label: 'Dashboard layout', detail: sizes.length ? n(sizes.length, 'screen size') : 'panels' });
  }
  if (has('macros')) {
    const g = groupsOf(ui);
    out.push({ id: 'macros', label: 'Macro groups', detail: `${n(g.length, 'group')} · ${n(g.reduce((a, x) => a + (x.macros?.length ?? 0), 0), 'button')}` });
  }
  if (has('presets')) {
    const p = (ui.data.presets as Record<string, unknown>).presets;
    out.push({ id: 'presets', label: 'Temperature presets', detail: isObj(p) ? n(Object.keys(p).length, 'preset') : 'presets' });
  }
  if (has('look')) {
    const name = mainsailPrinterName(ui);
    out.push({ id: 'look', label: 'Printer name and look', detail: name ? `“${name}”, colours, light/dark` : 'colours, light/dark' });
  }
  if (has('controls')) out.push({ id: 'controls', label: 'Controls and console', detail: 'jog steps, extrude amount, console, tables, temperature chart' });
  if (has('other')) out.push({ id: 'other', label: 'Other Mainsail settings', detail: keysOf(ui, 'other').join(', ') });
  if (has('cameras')) {
    const c = Object.values(camerasOf(ui));
    out.push({ id: 'cameras', label: 'Cameras', detail: c.map((w) => String(w.name ?? 'camera')).join(', ') || n(c.length, 'camera') });
  }
  return out;
}

/** Moonraker data in the file that's not brought back (Q336 = 1), for the card's note. */
export const mainsailLeftOut = (ui: MainsailUi): string[] => MOONRAKER_KEYS.filter((k) => k in ui.data);

/** Q338 = 2: the file's printer name wins (Mainsail shows it at the top). */
export function mainsailPrinterName(ui: MainsailUi): string | null {
  const g = ui.data.general;
  return isObj(g) && typeof g.printername === 'string' && g.printername.trim() ? g.printername : null;
}

/** Buttons in the file's macro groups this printer doesn't have (Q337 = 2: they're taken out before writing). */
export function mainsailMissingMacros(ui: MainsailUi, printerMacros: string[]): string[] {
  const have = new Set(printerMacros.map((m) => m.toUpperCase()));
  const out = new Set<string>();
  for (const g of groupsOf(ui)) for (const m of g.macros ?? []) if (m.name && !have.has(m.name.toUpperCase())) out.add(m.name);
  return [...out].sort();
}

/**
 * False while the Pi still runs its starter config (kinematics "none", before the Summary saves ours): comparing the file
 * with that would list nearly every button as missing and call it "another printer".
 */
export const mainsailCanCompare = (info: MainsailPrinterInfo | null): info is MainsailPrinterInfo => !!info?.kinematics && info.kinematics !== 'none';

/** The Klipper objects list's macros ("gcode_macro START_PRINT" → "START_PRINT"). */
export const macrosFromObjects = (objects: string[]): string[] => objects.filter((o) => o.startsWith('gcode_macro ')).map((o) => o.slice(12));

/**
 * "This Mainsail UI file is from another printer": the file's cached kinematics or axis limits differ from this printer's
 * (still allowed). RatOS's and our kinematics names count as the same; limits within 15 mm (Y max may move with INCREASE_Y_MAX).
 */
export function mainsailOtherPrinter(ui: MainsailUi, printer: { kinematics?: string; axisMax?: number[] }): boolean {
  const gv = ui.data.gcodeViewer;
  const c = isObj(gv) && isObj(gv.klipperCache) ? gv.klipperCache : null;
  if (!c) return false;
  const kin = (k: unknown) => String(k ?? '').replace(/^(ratos|raven)_/, '');
  if (printer.kinematics && typeof c.kinematics === 'string' && kin(c.kinematics) !== kin(printer.kinematics)) return true;
  const max = Array.isArray(c.axis_maximum) ? c.axis_maximum.map(Number) : [];
  return !!printer.axisMax && max.length >= 3 && [0, 1, 2].some((i) => Math.abs(max[i]! - (printer.axisMax![i] ?? max[i]!)) > 15);
}

/** The macros value with the buttons this printer lacks taken out of their groups (Q337 = 2). */
function macrosWithout(value: unknown, missing: string[]): unknown {
  if (!missing.length || !isObj(value) || !isObj(value.macrogroups)) return value;
  const drop = new Set(missing.map((m) => m.toUpperCase()));
  const groups = Object.fromEntries(
    Object.entries(value.macrogroups).map(([id, g]) => {
      if (!isObj(g) || !Array.isArray(g.macros)) return [id, g];
      const kept = (g.macros as { name?: string; pos?: number }[]).filter((m) => !m.name || !drop.has(m.name.toUpperCase()));
      return [id, { ...g, macros: kept.map((m, i) => ({ ...m, pos: i + 1 })) }];
    }),
  );
  return { ...value, macrogroups: groups };
}

/** A Mainsail-format camera (urlStream, flipX…) as Moonraker's webcam API takes it. */
export function webcamItem(uid: string, w: Record<string, unknown>): Record<string, unknown> {
  const pick = <T>(a: string, b: string, d: T): T => (w[a] ?? w[b] ?? d) as T;
  return {
    uid,
    name: String(w.name ?? 'Camera'),
    location: pick('location', 'location', 'printer'),
    service: pick('service', 'service', 'mjpegstreamer-adaptive'),
    enabled: pick('enabled', 'enabled', true),
    icon: pick('icon', 'icon', 'mdiWebcam'),
    target_fps: pick('targetFps', 'target_fps', 15),
    target_fps_idle: pick('targetFpsIdle', 'target_fps_idle', 5),
    stream_url: pick('urlStream', 'stream_url', ''),
    snapshot_url: pick('urlSnapshot', 'snapshot_url', ''),
    flip_horizontal: pick('flipX', 'flip_horizontal', false),
    flip_vertical: pick('flipY', 'flip_vertical', false),
    rotation: pick('rotation', 'rotation', 0),
    aspect_ratio: pick('aspectRatio', 'aspect_ratio', '4:3'),
    extra_data: pick('extra_data', 'extra_data', {}),
  };
}

/** The camera path crowsnest gives the VAOC camera ([cam N] with its device → /webcam/ for 1, /webcamN/ else); null = none. */
export function vaocWebcamPath(crowsnestConf: string | null, device: string): string | null {
  if (!crowsnestConf) return null;
  for (const part of crowsnestConf.split(/^(?=\[cam \d+\])/m)) {
    const m = /^\[cam (\d+)\]/.exec(part);
    if (m && new RegExp(`^device:\\s*${device.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\s*$`, 'm').test(part)) return m[1] === '1' ? '/webcam/' : `/webcam${m[1]}/`;
  }
  return null;
}

export interface MainsailRestoreResult {
  /** The Mainsail settings written (the file's keys). */
  written: string[];
  cameras: string[];
  /** Cameras not added: the VAOC camera (Q330 = 1: never on Mainsail's webcam page). */
  skippedCameras: string[];
  /** Buttons taken out of the macro groups (Q337 = 2). */
  removedMacros: string[];
}

type RestoreMr = Pick<MoonrakerClient, 'dbSet' | 'postJson'>;

/**
 * Writes the picked parts. `printerMacros` = the finished printer's macros; `vaocPath` = the VAOC camera's address
 * (a camera in the file on that address, or named VAOC, is skipped).
 */
export async function restoreMainsailUi(mr: RestoreMr, ui: MainsailUi, printerMacros: string[], vaocPath: string | null): Promise<MainsailRestoreResult> {
  const res: MainsailRestoreResult = { written: [], cameras: [], skippedCameras: [], removedMacros: [] };
  const on = (p: MainsailPartId) => !ui.off.includes(p);
  for (const part of ['dashboard', 'macros', 'presets', 'look', 'controls', 'other'] as const) {
    if (!on(part)) continue;
    for (const key of keysOf(ui, part)) {
      let value = valueFor(ui.data, key);
      if (key === 'macros') {
        res.removedMacros = mainsailMissingMacros(ui, printerMacros);
        value = macrosWithout(value, res.removedMacros);
      }
      await mr.dbSet('mainsail', key, value);
      res.written.push(key);
    }
  }
  if (on('cameras')) {
    for (const [uid, w] of Object.entries(camerasOf(ui))) {
      const item = webcamItem(uid, w);
      const name = String(item.name);
      if (/vaoc/i.test(name) || (vaocPath && String(item.stream_url).startsWith(vaocPath))) {
        res.skippedCameras.push(name);
        continue;
      }
      // Run 4 (2026-12-13): with a uid, Moonraker only UPDATES the camera that has it ("Webcam with UID … not found" on
      // a fresh printer, whose cameras have new uids). Without it, Moonraker adds the camera by name, or updates the one
      // with that name.
      const { uid: _oldUid, ...byName } = item;
      await mr.postJson('/server/webcams/item', byName);
      res.cameras.push(name);
    }
  }
  return res;
}

export interface MainsailPrinterInfo {
  macros: string[];
  kinematics?: string;
  axisMax?: number[];
}

/** What the card and step 10 compare the file with: the printer's macros, kinematics and axis limits (as Klipper runs now). */
export async function mainsailPrinterInfo(mr: Pick<MoonrakerClient, 'objectsList' | 'get'>): Promise<MainsailPrinterInfo> {
  const macros = macrosFromObjects(await mr.objectsList());
  const q = await mr
    .get<{ status?: { toolhead?: { axis_maximum?: number[] }; configfile?: { settings?: { printer?: { kinematics?: string } } } } }>('/printer/objects/query?toolhead=axis_maximum&configfile=settings')
    .catch(() => null);
  return { macros, kinematics: q?.status?.configfile?.settings?.printer?.kinematics, axisMax: q?.status?.toolhead?.axis_maximum };
}

/**
 * Q367: Mainsail fills its settings from config/.theme/default.json (our theme) the first time a browser opens it, but only
 * while Moonraker has no `mainsail` namespace yet (Mainsail's checkDatabases → initDb, whole keys). Run 2's "wrong" Mainsail
 * data was exactly that, after the restore had been skipped. So when the namespace is new, the restore does Mainsail's
 * first start itself (theme first, your file on top): the result is the same whether Mainsail or the restore comes first.
 */
export async function mainsailThemeFirst(mr: Pick<MoonrakerClient, 'databaseNamespaces' | 'downloadText' | 'dbSet'>): Promise<string[]> {
  if ((await mr.databaseNamespaces()).includes('mainsail')) return [];
  let theme: unknown;
  try {
    theme = JSON.parse(await mr.downloadText('config', '.theme/default.json'));
  } catch {
    return [];
  }
  if (!isObj(theme)) return [];
  const written: string[] = [];
  for (const [key, value] of Object.entries(theme)) {
    // as Mainsail: webcams/timelapse go into their own namespaces, one item per entry
    if ((key === 'webcams' || key === 'timelapse') && isObj(value)) {
      for (const [k, v] of Object.entries(value)) await mr.dbSet(key, k, v);
    } else await mr.dbSet('mainsail', key, value);
    written.push(key);
  }
  return written;
}

/** Step 10: the restore on the finished printer (its macros now, the VAOC camera's address from crowsnest.conf). */
export async function restoreMainsailOnPrinter(mr: Pick<MoonrakerClient, 'objectsList' | 'get' | 'downloadText' | 'dbSet' | 'postJson' | 'databaseNamespaces'>, ui: MainsailUi): Promise<MainsailRestoreResult> {
  await mainsailThemeFirst(mr);
  const info = await mainsailPrinterInfo(mr);
  const vaoc = vaocWebcamPath(await readConfigText(mr, 'crowsnest.conf').catch(() => null), VAOC_CAMERA_DEVICE);
  return restoreMainsailUi(mr, ui, info.macros, vaoc);
}
