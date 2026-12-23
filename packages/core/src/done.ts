// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Step 8 · Reboot, check, backup & done (PLAN A6, DESIGN §2 step 9 = flow step 8).
//
// After the final reboot the app checks that the printer came up by itself:
// Klipper ready, every board connected, no errors in klippy.log since the last
// start. Only a passing check is backed up (no backup of a broken state).

import type { MoonrakerClient } from './moonraker.js';
import { shortVersion } from './updates.js';

export interface DoneCheck {
  id: string;
  label: string;
  /** ok = green, warn = works but worth knowing, bad = stops here. */
  state: 'ok' | 'warn' | 'bad';
  detail?: string;
  /** flash = the fix is flashing boards (step 7 › Board preparation); the screen offers a button. */
  /** flash = Board preparation; config = back to step 9 to save the configuration. */
  action?: 'flash' | 'config';
}

/**
 * Boards mainline Klipper refuses because their firmware is too old ("MCU Protocol error", klippy/extras/error_mcu.py).
 * Boards are only re-flashed then, never just because Klipper was updated (user rule 2026-12-06).
 */
export function boardsToFlash(klippyMessage?: string): { name: string; version: string }[] {
  if (!klippyMessage?.startsWith('MCU Protocol error')) return [];
  const out: { name: string; version: string }[] = [];
  let inList = false;
  for (const line of klippyMessage.split('\n')) {
    if (line.startsWith('MCU(s) which should be updated:')) inList = true;
    else if (line.startsWith('Up-to-date MCU(s):')) break;
    else if (inList) {
      const m = line.match(/^(\S+): Current version (\S+)/);
      if (m) out.push({ name: m[1]!, version: m[2]! });
    }
  }
  return out;
}

/** Klipper's MCU objects: "mcu" (main board) and "mcu <name>" (toolboards, host MCU, …). */
export function mcuObjects(objects: string[]): string[] {
  return objects.filter((o) => o === 'mcu' || o.startsWith('mcu ')).sort((a, b) => (a === 'mcu' ? -1 : b === 'mcu' ? 1 : a.localeCompare(b)));
}

/** "mcu" → "Main board", "mcu host" → "Raspberry Pi (host MCU)", "mcu toolboard_t0" → "toolboard_t0". */
export function mcuLabel(obj: string): string {
  if (obj === 'mcu') return 'Main board';
  const name = obj.slice(4);
  return name === 'host' || name === 'rpi' ? 'Raspberry Pi (host MCU)' : name;
}

/** The chip from mcu_constants ("stm32g0b1xx" → "STM32G0B1"). */
export function mcuChip(constants: Record<string, unknown> | undefined): string | undefined {
  const m = constants?.MCU;
  if (typeof m !== 'string' || /^linux/i.test(m)) return undefined; // the Pi's own host process, not a chip
  const chip = m.replace(/x+$/, '').toUpperCase();
  return chip === 'LINUX' ? undefined : chip;
}

const ERROR_LINE = /\b(error|exception|traceback|shutdown|unable to connect|lost communication|timer too close)\b/i;
/** Lines that contain the words but aren't problems. */
const HARMLESS = [/^webhooks: registering remote method/i, /^Stats /, /shutdown_machine/, /^(Receive|Sent): /, /^Traceback \(most recent call last\)/, /^\s+(File |raise |~|\^)/];

/**
 * Known causes, said in printer terms. Each gives one line, listed before the raw log lines: things that stop
 * Klipper first, then warnings. Drivers that don't answer are only a warning: mainline Klipper logs them and keeps
 * loading (bench 2026-12-06: the real stops were an add-on crash, then unplugged thermistors).
 */
const CAUSES: { re: RegExp; say(names: string[]): string }[] = [
  {
    re: /^((?:\w+Error|\w+Exception): .+)/,
    say: (n) => `Klipper stopped on a software error, not a wiring fault: ${n[0]}`,
  },
  {
    re: /^(?:MCU )?Protocol error$/,
    say: () => 'Board firmware too old: Klipper refuses a board whose firmware no longer matches it. Flash it in step 9 › Board preparation.',
  },
  {
    re: /mcu 'rpi': Unable to connect/,
    say: () => 'Klipper can’t reach the Pi’s own host MCU (mcu rpi). The klipper_mcu service isn’t running or isn’t installed.',
  },
  { re: /mcu '(?!rpi')([^']+)': Unable to connect/, say: (n) => `Klipper can’t reach the board “${n.join('”, “')}”. Check its USB / CAN cable and that it is powered.` },
  {
    re: /^Sensor '([^']+)' temperature \S+ not in range|ADC out of range/,
    say: (n) =>
      `A temperature sensor reads out of range${n.length ? ` (${n.join(', ')})` : ''}. Plug in every thermistor and check its type. ` +
      'Klipper stops on purpose so a heater never runs without a working sensor.',
  },
  {
    re: /^TMC (\S+) failed to init: Unable to read tmc uart/,
    say: (n) =>
      `Warning, not a stop: the stepper drivers don’t answer (${n.join(', ')}). Those motors won’t move until the board has its 24 V motor power and the drivers are fitted.`,
  },
];

/** Problem lines in klippy.log since the last "Start printer at" (newest start only); known causes first, no repeats. */
export function klippyErrors(log: string, max = 8): string[] {
  const at = log.lastIndexOf('Start printer at');
  const tail = at >= 0 ? log.slice(at) : log;
  const out: string[] = [];
  const found = new Map<number, string[]>();
  let inConfig = false;
  for (const raw of tail.split('\n')) {
    const line = raw.trimEnd();
    // The config file copy at the start can contain these words (macro names, comments).
    if (line === '===== Config file =====') inConfig = true;
    else if (inConfig && /^=+$/.test(line)) inConfig = false;
    if (inConfig || !line) continue;
    const c = CAUSES.findIndex((k) => k.re.test(line));
    if (c >= 0) {
      const name = line.match(CAUSES[c]!.re)?.[1];
      const L = found.get(c) ?? [];
      if (name && !L.includes(name)) L.push(name);
      found.set(c, L);
      continue;
    }
    const short = line.length > 240 ? line.slice(0, 240) + '…' : line;
    if (ERROR_LINE.test(line) && !HARMLESS.some((h) => h.test(line)) && !out.includes(short)) out.push(short);
  }
  const causes = [...found.entries()].sort((a, b) => a[0] - b[0]).map(([c, names]) => CAUSES[c]!.say(names));
  return [...causes, ...out].slice(0, max);
}

export interface McuStatus {
  mcu_version?: string;
  mcu_constants?: Record<string, unknown>;
}

export interface HealthInput {
  klippyState?: string;
  klippyMessage?: string;
  /** Klipper's own version (printer.info software_version). */
  klipperVersion?: string;
  mcus: Record<string, McuStatus>;
  logErrors: string[];
  /** False when klippy.log couldn't be read. */
  logRead: boolean;
  /** Klipper's own warnings (configfile.warnings): the ones Mainsail shows in its bell. */
  warnings?: KlipperWarning[];
}

export interface KlipperWarning {
  type?: string;
  message?: string;
}

/**
 * One line per Klipper warning, in printer terms where we know it. The Pi's host MCU (mcu rpi) clock warning comes
 * from Klipper measuring the clock while the Pi is still busy starting up (seen on the 500's Pi 5, 2026-12-12).
 */
export function klipperWarningLines(w: KlipperWarning[] | undefined): string[] {
  const out: string[] = [];
  for (const x of w ?? []) {
    const msg = (x.message ?? '').trim();
    if (!msg) continue;
    const clock = msg.match(/^MCU '([^']+)' configured for (\d+)Mhz but running at (\d+)Mhz!?$/);
    const line = !clock
      ? msg
      : clock[1] === 'rpi'
        ? `The Pi’s own host MCU (mcu rpi) clock read ${clock[3]} MHz instead of ${clock[2]} MHz: Klipper measured it while the Pi was still busy starting up. Harmless; it goes away with the next Klipper restart.`
        : `${mcuLabel(`mcu ${clock[1]}`)} runs at ${clock[3]} MHz, but its firmware says ${clock[2]} MHz: flash it again with the right clock reference (crystal) in step 9 › Board preparation.`;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/** "v0.13.0-699-gc707dd192" and "v0.14.0-7-ge6c3e65fd-dirty" → compare without hash / dirty. */
function sameKlipper(a?: string, b?: string): boolean {
  return !!a && !!b && shortVersion(a) === shortVersion(b);
}

export function healthChecks(i: HealthInput): DoneCheck[] {
  const checks: DoneCheck[] = [];
  const ready = i.klippyState === 'ready';
  checks.push({
    id: 'klipper',
    label: 'Klipper is ready',
    state: ready ? 'ok' : 'bad',
    detail: ready ? shortVersion(i.klipperVersion) : `Klipper says “${i.klippyState ?? 'no answer'}”${i.klippyMessage ? `: ${i.klippyMessage.split('\n')[0]}` : ''}`,
  });
  const stale = boardsToFlash(i.klippyMessage);
  if (i.klippyMessage?.startsWith('MCU Protocol error'))
    checks.push({
      id: 'flash',
      label: 'Board firmware too old',
      state: 'bad',
      action: 'flash',
      detail: `Klipper (${shortVersion(i.klipperVersion)}) refuses ${stale.length ? stale.map((b) => `${mcuLabel(b.name === 'mcu' ? 'mcu' : `mcu ${b.name}`)} (${shortVersion(b.version)})`).join(', ') : 'a board'}. Flash ${stale.length === 1 ? 'it' : 'them'} in step 9 › Board preparation; nothing else needs changing.`,
    });
  const names = Object.keys(i.mcus);
  // Only the Pi's host process (RatOS's starter setup, initial-setup.cfg): Klipper is "ready", but the printer isn't set up.
  if (ready && names.length && names.every((n) => /^linux/i.test(String(i.mcus[n]!.mcu_constants?.MCU ?? ''))))
    checks.push({
      id: 'setup',
      label: 'Printer configuration',
      state: 'bad',
      action: 'config',
      detail: 'Not saved yet: Klipper runs the starter setup and talks to no printer board. Go back to Hardware configuration › Summary and press Confirm and save.',
    });
  if (ready && names.length === 0) checks.push({ id: 'mcu', label: 'Boards', state: 'warn', detail: 'Klipper uses no boards yet (no [mcu] in the config).' });
  for (const name of names) {
    const m = i.mcus[name]!;
    const chip = mcuChip(m.mcu_constants);
    const fw = shortVersion(m.mcu_version);
    const connected = ready && !!m.mcu_version;
    const label = `${mcuLabel(name)}${chip ? ` · ${chip}` : ''}`;
    if (!connected) checks.push({ id: name, label, state: 'bad', detail: 'Not connected.' });
    else if (!sameKlipper(m.mcu_version, i.klipperVersion))
      // Klipper accepted it, so no re-flash is needed (only when Klipper refuses a board, see boardsToFlash).
      checks.push({ id: name, label, state: 'ok', detail: `Connected · ${fw} (the Pi runs ${shortVersion(i.klipperVersion)}; Klipper accepts it, no re-flash needed)` });
    else checks.push({ id: name, label, state: 'ok', detail: `Connected · ${fw}` });
  }
  checks.push(
    !i.logRead
      ? { id: 'log', label: 'Klipper log', state: 'warn', detail: 'Couldn’t read klippy.log.' }
      : i.logErrors.length
        ? { id: 'log', label: 'Klipper log', state: 'bad', detail: `${i.logErrors.length === 1 ? 'One problem' : `${i.logErrors.length} problems`} since the last start:\n${i.logErrors.join('\n')}` }
        : { id: 'log', label: 'Klipper log', state: 'ok', detail: 'No errors since the last start' },
  );
  const warned = klipperWarningLines(i.warnings);
  if (warned.length) checks.push({ id: 'warnings', label: 'Klipper warnings', state: 'warn', detail: warned.join('\n') });
  return checks;
}

/** Backup allowed: nothing bad. Warnings don't stop it. */
export const checksPass = (c: DoneCheck[]): boolean => c.length > 0 && c.every((x) => x.state !== 'bad');

/** 2026-12-05 09:30 → "2026-12-05_0930" (local time). */
export function backupStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

/** A printer name safe as one folder name on Linux, Windows and macOS. */
export function folderName(name: string): string {
  const s = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 63);
  return s || 'printer';
}

/** A file path from Moonraker's list that may be written under the backup folder. */
export function safeRelPath(p: string): boolean {
  if (!p || p.length > 400 || p.startsWith('/') || p.includes('\\') || /^[a-zA-Z]:/.test(p)) return false;
  return p.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Config sub-folders that are installed software (linked repos), not your settings. */
export const SOFTWARE_FOLDERS = ['RatOS'];

/**
 * Top-level config folders to leave out of a backup: the known ones plus every
 * [update_manager x] whose path lies inside the config folder (it comes back from GitHub).
 */
export function softwareFolders(serverConfig: Record<string, Record<string, unknown>> | undefined): string[] {
  const out = new Set(SOFTWARE_FOLDERS);
  for (const [section, opts] of Object.entries(serverConfig ?? {})) {
    if (!section.startsWith('update_manager ') || typeof opts.path !== 'string') continue;
    const m = opts.path.match(/printer_data\/config\/([^/]+)\/?$/);
    if (m) out.add(m[1]!);
  }
  return [...out].sort();
}

// ---- Running it against a Pi (shared by the desktop app and the server) ----------------

/** Read Klipper, its boards and klippy.log, and turn them into the checks. */
export async function readHealth(mr: MoonrakerClient, logMr: MoonrakerClient = mr): Promise<{ checks: DoneCheck[]; klipperVersion?: string }> {
  const info = await mr.printerInfo().catch(() => undefined);
  const mcus: Record<string, McuStatus> = {};
  let warnings: KlipperWarning[] = [];
  if (info?.state === 'ready') {
    const w = await mr.queryObjects({ configfile: ['warnings'] }).catch(() => undefined);
    const list = (w?.status.configfile as { warnings?: unknown } | undefined)?.warnings;
    if (Array.isArray(list)) warnings = list as KlipperWarning[];
    const names = mcuObjects(await mr.objectsList().catch(() => [] as string[]));
    if (names.length) {
      const r = await mr.queryObjects(Object.fromEntries(names.map((n) => [n, ['mcu_version', 'mcu_constants']]))).catch(() => undefined);
      for (const n of names) mcus[n] = (r?.status[n] as McuStatus | undefined) ?? {};
    }
  }
  let log = '';
  let logRead = false;
  try {
    log = await logMr.downloadText('logs', 'klippy.log');
    logRead = true;
  } catch {
    /* shown as a warning */
  }
  const checks = healthChecks({
    klippyState: info?.state,
    klippyMessage: info?.state_message,
    klipperVersion: info?.software_version,
    mcus,
    logErrors: logRead ? klippyErrors(log) : [],
    logRead,
    warnings,
  });
  return { checks, klipperVersion: info?.software_version };
}

export interface BackupMeta {
  app: string;
  appVersion: string;
  printer: string;
  address: string;
}

/**
 * Copy the config folder, the Moonraker database and an info file through write(relPath, data).
 * The caller decides where relPath lands (and refuses anything outside its folder).
 */
export async function collectBackup(
  mr: MoonrakerClient,
  write: (relPath: string, data: Uint8Array | string) => Promise<void>,
  meta: BackupMeta,
  onProgress: (n: number, total: number, what: string) => void = () => undefined,
): Promise<{ files: number; bytes: number; skipped: string[]; softwareSkipped: string[] }> {
  const software = softwareFolders(await mr.serverConfig().catch(() => undefined));
  const all = (await mr.listFiles('config')).filter((f) => safeRelPath(f.path));
  const files = all.filter((f) => !software.includes(f.path.split('/')[0]!));
  const softwareSkipped = software.filter((s) => all.some((f) => f.path.startsWith(`${s}/`)));
  const total = files.length + 1;
  let bytes = 0;
  for (const [i, f] of files.entries()) {
    onProgress(i + 1, total, f.path);
    const data = await mr.downloadFile('config', f.path);
    await write(`config/${f.path}`, data);
    bytes += data.length;
  }
  onProgress(total, total, 'Moonraker database');
  const namespaces: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const ns of await mr.databaseNamespaces().catch(() => [] as string[])) {
    try {
      namespaces[ns] = await mr.databaseNamespace(ns);
    } catch {
      skipped.push(ns);
    }
  }
  const enc = new TextEncoder();
  const db = JSON.stringify({ namespaces, skipped }, null, 2);
  await write('moonraker-database.json', db);
  const klipperVersion = await mr.printerInfo().then((p) => p.software_version, () => undefined);
  const info = JSON.stringify(
    { ...meta, date: new Date().toISOString(), klipperVersion, configFiles: files.length, softwareFoldersSkipped: softwareSkipped, databaseNamespaces: Object.keys(namespaces), skippedNamespaces: skipped },
    null,
    2,
  );
  await write('info.json', info);
  return { files: files.length, bytes: bytes + enc.encode(db).length + enc.encode(info).length, skipped, softwareSkipped };
}
