// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7, inner step 2 · Main controller (DESIGN §2 step 7, decisions 54 + 55, mock-up `mockups/app.html#config`).
 * The board library (library/boards) and the scan of the Pi's USB (library-data.ts foundOnPi) as our screens use them:
 * chips, makers, search, driver count and the suggestion are worked out here (decision 55d).
 */
import { katapultOffsets } from './flasher.js';
import type { LibraryPrinter } from './library.js';
import { driverOf, slotsOf, type MotorSlot } from './motion.js';

export interface LibraryBoard {
  id: string;
  /** The board's name, e.g. "Octopus Pro H723 V1.1". */
  name: string;
  /** Our maker name, e.g. "BIGTREETECH", "FYSETC". */
  maker: string;
  /** Chip as Klipper names it, e.g. "stm32h723". Undefined when not known. */
  chip?: string;
  drivers: number;
  toolboard: boolean;
  /** Motor voltages the board supports, e.g. [24, 48]. */
  voltages: number[];
  /** The app can flash it without the user pressing anything. */
  autoFlash: boolean;
  /** The library has a photo of it. */
  hasImage: boolean;
  /** Found on the Pi by the scan (its own firmware told the Pi its name). */
  detected: boolean;
  /** Accelerometer on the board, e.g. "ADXL345" or "LIS2DW" (toolboards; offered for input shaping in Hardware & add-ons). */
  accel?: string;
  /** The board's library path (/library/boards/<id>/); the flash calls take it as "boardPath". */
  path?: string;
  /** How to put it into DFU / BOOT mode, from the board's own definition (steps from the library). */
  dfu?: { steps: string[]; jumper: boolean; hasImage: boolean };
  /** A note shown before flashing, e.g. "the SD card slot must be empty". */
  flashNote?: string;
  /** Motor slots from the board definition (Motors & drivers); empty when the board has none. */
  slots?: MotorSlot[];
  /** Built-in drivers per slot key or axis, e.g. a toolboard's { extruder: "BTT-TMC2209-13" }. */
  integrated?: Record<string, string>;
  /** 4-pin fan ports (0 when it has none). */
  fourPinFans?: number;
  /** The board's documentation page (https only). */
  docs?: string;
  /** The board folder has the maker's manual (PDF) / a wiring diagram. */
  hasManual?: boolean;
  /** Q582: the maker's current manual online (https only); opened instead of a stored PDF. */
  manualLink?: string;
  hasWiring?: boolean;
  /** It has an extruderless setup: with one driver short, the extruder runs from a toolboard. */
  extruderless?: boolean;
  /** A board inside an MMU/MCU unit (library board profile, kind "unit"): shown only through its unit, never as a main board or toolboard. */
  addon?: boolean;
  /** Unit boards: the maker's USB name (usb-Klipper_<chip>_<usbName>…). */
  usbName?: string;
  /**
   * CAN facts from the maker's manual (Raven additions): its CAN pins, whether a main board runs as a
   * USB-to-CAN bridge, and whether it takes Katapult (then updates need no buttons). Missing = USB only.
   */
  can?: { pins: string; bridge: boolean; katapult: boolean; /** Talks CAN only (its USB is for flashing). */ only?: boolean; /** Comes with Katapult waiting on CAN at this bitrate. */ shipped?: number };
}

/** A Klipper board on the Pi's USB that the scan couldn't name: only its chip is known. */
export interface UnknownDevice {
  path: string;
  chip?: string;
  /** It isn't running Klipper: it waits in its bootloader (Katapult, or CanBoot, its older name) to be flashed over USB. */
  waiting?: true;
}

export interface BoardScan {
  boards: LibraryBoard[];
  unknown: UnknownDevice[];
  /** When the scan ran (ISO time). */
  at: string;
}

/** Maker names → ours (how the makers write themselves). */
const MAKER_ALIAS: Record<string, string> = { Fysetc: 'FYSETC' };

/** Maker order: most boards first, then A–Z (worked out from the list, no fixed ranking). */
export function makersOf(boards: LibraryBoard[]): { name: string; count: number }[] {
  const m = new Map<string, number>();
  for (const b of boards) m.set(b.maker, (m.get(b.maker) ?? 0) + 1);
  return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** "stm32h723" → "STM32H723", "rp2040" → "RP2040", "lpc1769" → "LPC1769", "atmega2560" → "ATmega2560". */
export function chipLabel(chip?: string): string {
  if (!chip) return '';
  if (chip.startsWith('atmega')) return 'ATmega' + chip.slice(6);
  return chip.toUpperCase();
}

/** The short chip name the mock-up shows on a chip picture: "H7", "G0", "F4", "RP", "LPC". */
export function chipShort(chip?: string): string {
  if (!chip) return '?';
  const m = /^stm32([a-z])(\d)/.exec(chip);
  if (m) return `${m[1]!.toUpperCase()}${m[2]}`;
  if (chip.startsWith('rp')) return 'RP';
  if (chip.startsWith('lpc')) return 'LPC';
  if (chip.startsWith('atmega')) return 'AVR';
  return chip.slice(0, 3).toUpperCase();
}

/** Chip out of a Klipper USB name: /dev/serial/by-id/usb-Klipper_stm32h723xx_2A00…-if00 → "stm32h723". */
export function chipFromSerial(path: string): string | undefined {
  const m = /usb-(?:Klipper|katapult|CanBoot)_([a-z0-9]+?)(xx|x[0-9a-z])?_/i.exec(path);
  if (!m) return undefined;
  return m[1]!.toLowerCase().replace(/(stm32[a-z]\d[0-9a-z]{2})[a-z0-9]*$/, '$1');
}

/** A board waiting in Katapult / CanBoot on USB: usb-CanBoot_stm32f429xx_330019…-if00. */
export const isWaitingSerial = (path: string) => /\/usb-(katapult|CanBoot)_/i.test(path);

/**
 * The device that is this board waiting in its bootloader. The bootloader only tells its chip, so it counts when one
 * device with that chip waits and one board (`same` = the boards not seen running) could be it; otherwise nobody guesses.
 * STM32 only: an RP2040 is flashed in BOOT mode.
 */
export function waitingDevice(chip: string | undefined, waiting: UnknownDevice[], same: (string | undefined)[]): UnknownDevice | undefined {
  if (!chip?.startsWith('stm32') || same.filter((c) => c === chip).length !== 1) return undefined;
  const hits = waiting.filter((d) => d.waiting && d.chip === chip);
  return hits.length === 1 ? hits[0] : undefined;
}

function dfuOf(v: unknown): LibraryBoard['dfu'] {
  if (!v || typeof v !== 'object') return undefined;
  const d = v as Record<string, unknown>;
  const steps = Array.isArray(d.instructions) ? d.instructions.filter((x): x is string => typeof x === 'string') : [];
  if (!steps.length) return undefined;
  return { steps, jumper: d.hasBoot0Jumper === true, hasImage: typeof d.dfuBootImage === 'string' && d.dfuBootImage !== '' };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Board definitions (library-data.ts) → the shape the screens use. Anything unusable is skipped; the Pi itself (host) never shows. */
function canOf(v: unknown, chip: unknown): LibraryBoard['can'] {
  if (!v || typeof v !== 'object') return undefined;
  const c = v as Record<string, unknown>;
  if (typeof c.pins !== 'string' || !/^(P[A-K]\d{1,2}_P[A-K]\d{1,2}(_REMAP)?|gpio\d{1,2}_gpio\d{1,2})$/.test(c.pins)) return undefined;
  const bridge = c.bridge === true;
  return { pins: c.pins, bridge, katapult: typeof c.katapultOffset === 'string' || katapultOffsets(typeof chip === 'string' ? chip : undefined).length > 0, ...(c.only === true ? { only: true } : {}), ...(typeof c.shipped === 'number' ? { shipped: c.shipped } : {}) };
}

export function boardsFromDefs(list: unknown): LibraryBoard[] {
  if (!Array.isArray(list)) return [];
  const out: LibraryBoard[] = [];
  for (const b of list as Record<string, unknown>[]) {
    if (!b || typeof b.id !== 'string' || typeof b.name !== 'string' || b.isHost === true) continue;
    const maker = typeof b.manufacturer === 'string' && b.manufacturer ? MAKER_ALIAS[b.manufacturer] ?? b.manufacturer : 'Other';
    out.push({
      id: b.id,
      name: b.name,
      maker,
      chip: typeof b.chip === 'string' && /^[a-z0-9]{3,20}$/.test(b.chip) ? b.chip : undefined,
      drivers: num(b.driverCount),
      toolboard: b.isToolboard === true,
      voltages: Array.isArray(b.driverVoltages) ? (b.driverVoltages as unknown[]).filter((v): v is number => typeof v === 'number') : [],
      // Q101 (user): disableAutoFlash is not followed; every board with a USB flash path is flashed automatically.
      autoFlash: typeof b.flashScript === 'string' && b.flashScript !== '',
      hasImage: typeof b.boardImageFileName === 'string' && b.boardImageFileName !== '',
      detected: b.detected === true,
      accel: b.ADXL345SPI ? 'ADXL345' : b.LIS2DW ? 'LIS2DW' : undefined,
      path: typeof b.path === 'string' ? b.path : undefined,
      dfu: dfuOf(b.dfu),
      flashNote: typeof b.flashInstructions === 'string' && b.flashInstructions ? b.flashInstructions : undefined,
      slots: slotsOf(b.motorSlots),
      integrated: b.integratedDrivers && typeof b.integratedDrivers === 'object' ? (b.integratedDrivers as Record<string, string>) : undefined,
      fourPinFans: num(b.fourPinFanConnectorCount),
      docs: typeof b.documentationLink === 'string' && /^https:\/\//.test(b.documentationLink) ? b.documentationLink : undefined,
      manualLink: typeof b.manualLink === 'string' && /^https:\/\//.test(b.manualLink) ? b.manualLink : undefined,
      hasManual: typeof b.manualFileName === 'string' && b.manualFileName !== '',
      hasWiring: typeof b.wireDiagramFileName === 'string' && b.wireDiagramFileName !== '',
      extruderless: typeof b.extruderlessConfig === 'string' && b.extruderlessConfig !== '',
      addon: b.isAddonBoard === true,
      usbName: typeof b.usbName === 'string' && /^[a-z][a-z0-9]{0,30}$/.test(b.usbName) ? b.usbName : undefined,
      can: canOf(b.can, b.chip),
    });
  }
  return out;
}

/** A list of /dev/serial/by-id paths → our shape. */
export function unknownDevices(list: unknown): UnknownDevice[] {
  if (!Array.isArray(list)) return [];
  return list.filter((p): p is string => typeof p === 'string' && p.startsWith('/dev/')).map((path) => ({ path, chip: chipFromSerial(path) }));
}

/** Controller boards only (toolboards are inner step 3). */
export const controllerBoards = (boards: LibraryBoard[]) => boards.filter((b) => !b.toolboard && !b.addon);

/** "BTT Octopus Pro H723 V1.1": maker short name + board name. */
export function boardTitle(b: LibraryBoard): string {
  const short = b.maker === 'BIGTREETECH' ? 'BTT' : b.maker;
  return b.name.toLowerCase().startsWith(short.toLowerCase()) ? b.name : `${short} ${b.name}`;
}

/** One line about a board from its library entry, e.g. "Control board · 8 motor drivers · automatic flashing · motor power 24 / 48 V". */
export function boardLine(b: LibraryBoard): string {
  const fixed = Object.values(b.integrated ?? {});
  const titles = [...new Set(fixed.map((id) => driverOf(id)?.title).filter((t): t is string => !!t))];
  const drivers = `${b.drivers} motor driver${b.drivers === 1 ? '' : 's'}`;
  const builtIn = !titles.length ? '' : fixed.length < b.drivers ? ` (${fixed.length} built in: ${titles.join(', ')})` : `, built in (${titles.join(', ')})`;
  const volts = b.voltages.some((v) => v !== 24) ? [`motor power ${b.voltages.join(' / ')} V`] : [];
  return [b.toolboard ? 'Toolboard' : 'Control board', drivers + builtIn, b.autoFlash ? 'automatic flashing' : 'manual flashing', ...volts].join(' · ');
}

/**
 * The extruderless rule: a main board one driver short of the printer's
 * total (motion + extruders) is still offered when it has an extruderless setup, but then a toolboard is required.
 * `need` = motion drivers, `extruders` = extruders on the printer.
 */
export function needsToolboard(b: LibraryBoard, need: number, extruders: number): boolean {
  return !b.toolboard && !!b.extruderless && need > 0 && b.drivers < need + extruders && b.drivers >= need + extruders - 1;
}

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, ' ').trim();

/** Boards matching the search box ("octopus", "m8p", "h723", "spider 2.2"). */
export function searchBoards(boards: LibraryBoard[], query: string): LibraryBoard[] {
  const words = norm(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  return boards.filter((b) => {
    const hay = norm(`${b.maker} ${boardTitle(b)} ${b.name} ${b.chip ?? ''} ${chipLabel(b.chip)} ${b.id}`);
    return words.every((w) => hay.includes(w));
  });
}

/** Most drivers first, then name (newer versions with the same count stay together). */
export const byDrivers = (a: LibraryBoard, b: LibraryBoard) => b.drivers - a.drivers || a.name.localeCompare(b.name, undefined, { numeric: true });

/** Extruders on a printer: two on IDEX, otherwise one. */
export function extrudersOf(p: LibraryPrinter): number {
  return p.kinematics === 'hybrid-corexy-idex' || /idex/i.test(p.id) ? 2 : 1;
}

/** Motion drivers a printer needs: its driver count without the extruders (those are counted in inner step 3). */
export function motionDriversOf(p: LibraryPrinter): number {
  return Math.max(0, p.drivers - extrudersOf(p));
}

export type BoardRole = 'main' | 'extra' | 'ignore';

/** One row on the Main controller screen: a found board, a found chip, or a board added from the library. */
export interface ControllerRow {
  key: string;
  kind: 'found' | 'chip' | 'added';
  /** The board, once known (found by name, picked for a chip, or added). */
  board?: LibraryBoard;
  /** For kind "chip": the device the scan found; for a board found by its USB name: that device (A16: its real path is shown). */
  device?: UnknownDevice;
  role: BoardRole;
  /**
   * How it talks to the Pi (design-comms-mode.md): from the comms mode, in Mix the board's own switch. Missing = USB.
   * uuid = the canbus_uuid under its role, filled in by Board preparation after a CAN flash or read from the config.
   */
  bus?: 'USB' | 'CAN';
  uuid?: string;
}

/**
 * Controller boards that can sit on the CAN bus as a node: the ones with CAN pins in their library entry.
 * A USB-to-CAN bridge (e.g. Leviathan) talks to the Pi over USB, so it's never a CAN node.
 */
export const canControllerBoards = (boards: LibraryBoard[]) => controllerBoards(boards).filter((b) => b.can != null && !b.can.bridge);

/** Drivers on hand and what the screen suggests (mock-up: "How many controller boards?"). */
export function driverPlan(rows: ControllerRow[], need: number) {
  const main = rows.find((r) => r.role === 'main');
  const extra = rows.filter((r) => r.role === 'extra');
  const mainD = main?.board?.drivers ?? 0;
  const extraD = extra.reduce((s, r) => s + (r.board?.drivers ?? 0), 0);
  const have = mainD + extraD;
  return { main, extra, mainD, extraD, have, need, fit: have >= need, suggestMulti: !!main && need > mainD };
}

/**
 * Set a row's role. Only one main board: picking another moves the old one to Extra MCU.
 * Taking the main role away hands it to the first other row that isn't ignored (or any row).
 * "remove" (added rows only) drops the row.
 */
export function setRole(rows: ControllerRow[], key: string, role: BoardRole | 'remove'): ControllerRow[] {
  const was = rows.find((r) => r.key === key)?.role;
  let next = role === 'remove' ? rows.filter((r) => r.key !== key) : rows.map((r) => (r.key === key ? { ...r, role } : role === 'main' && r.role === 'main' ? { ...r, role: 'extra' as const } : r));
  if (was === 'main' && role !== 'main' && !next.some((r) => r.role === 'main')) {
    const heir = next.find((r) => r.key !== key && r.role !== 'ignore') ?? next.find((r) => r.key !== key);
    if (heir) next = next.map((r) => (r === heir ? { ...r, role: 'main' as const } : r));
  }
  return next;
}

/** The name a Klipper/Katapult USB device gives itself: /dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t0-if00 → "btt-ebb36-12-t0". */
export function serialName(path: string): string | undefined {
  return /usb-(?:Klipper|katapult|CanBoot)_[a-z0-9]+_(.+?)-if\d+$/i.exec(path)?.[1];
}

/** A USB name that is a toolboard's: "<board id>" or "<board id>-t<n>" (RatOS names toolboards per toolhead). */
export function toolboardOfSerial(path: string, boards: LibraryBoard[]): { board: LibraryBoard; tool?: number } | undefined {
  const name = serialName(path);
  if (!name) return undefined;
  const m = /^(.*?)(?:-t(\d+))?$/.exec(name)!;
  const board = boards.find((b) => b.toolboard && b.id === m[1]);
  return board ? { board, tool: m[2] != null ? Number(m[2]) : undefined } : undefined;
}

/** The rows a fresh scan starts with: found boards (the first is the main board), then chip-only devices (ignored until picked). Toolboards are left to inner step 3. */
/** A unit's board on USB, by the maker's USB name in our library (usb-Klipper_<chip>_<usbName>[_<chip id>]-if00): not a controller. */
export const isAddonSerial = (path: string, boards: LibraryBoard[]) =>
  boards.some((b) => b.addon && b.usbName && new RegExp(`/usb-Klipper_[a-z0-9]+_${b.usbName}(_[0-9A-F]+)?-if\\d+$`).test(path));

/**
 * A controller board by its USB name: RatOS firmware names the board after its id, version included
 * (usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00 → "BTT Octopus Pro H723 V1.1"), so the exact board is
 * known even when the Pi's /dev links aren't there yet (udev rules added after the board was plugged in).
 */
export function controllerOfSerial(path: string, boards: LibraryBoard[]): LibraryBoard | undefined {
  const name = serialName(path);
  return name ? controllerBoards(boards).find((b) => b.id === name) : undefined;
}

export function rowsFromScan(scan: BoardScan): ControllerRow[] {
  const found = controllerBoards(scan.boards).filter((b) => b.detected);
  const rows: ControllerRow[] = found.map((b, i) => ({ key: `f:${b.id}`, kind: 'found', board: b, role: i === 0 ? 'main' : 'extra' }));
  for (const d of scan.unknown.filter((u) => !toolboardOfSerial(u.path, scan.boards) && !isAddonSerial(u.path, scan.boards))) {
    const named = controllerOfSerial(d.path, scan.boards);
    if (named && rows.some((r) => r.board?.id === named.id)) continue;
    if (named) rows.push({ key: `f:${named.id}`, kind: 'found', board: named, device: d, role: rows.some((r) => r.role === 'main') ? 'extra' : 'main' });
    else rows.push({ key: `c:${d.path}`, kind: 'chip', device: d, role: rows.length ? 'ignore' : 'main' });
  }
  return rows;
}

/** A board you added, or one found before, that now waits in its bootloader keeps its own row instead of a second one for its chip. */
function adoptWaiting(before: ControllerRow[], scanned: ControllerRow[]): { old: ControllerRow[]; fresh: ControllerRow[] } {
  const old = before.map((r) => (r.kind !== 'chip' && r.device?.waiting ? { ...r, device: undefined } : r)); // an earlier scan's answer
  const gone = old.filter((r) => r.kind !== 'chip' && !r.uuid && r.board && !scanned.some((f) => f.board?.id === r.board!.id));
  const waits = scanned.flatMap((r) => (r.kind === 'chip' && r.device?.waiting ? [r.device] : []));
  const fresh = scanned.map((r) => {
    const mine = r.kind === 'chip' && gone.find((g) => waitingDevice(g.board!.chip, waits, gone.map((x) => x.board!.chip)) === r.device);
    return mine && r.device?.waiting ? { ...mine, device: r.device } : r;
  });
  return { old, fresh };
}

/**
 * After a scan: fresh rows keep the role and board you gave them; boards you added stay, and so does a board on CAN (it has
 * a UUID): a USB scan can't see it. Back on USB it's a fresh row again, without the UUID.
 */
export function mergeRows(before: ControllerRow[], scanned: ControllerRow[]): ControllerRow[] {
  const { old, fresh } = adoptWaiting(before, scanned);
  // A board you added that the scan now finds for the first time is the same board: one row, with the role you gave it.
  const same = new Map<ControllerRow, ControllerRow>();
  for (const r of fresh) {
    if (!r.board || old.some((x) => x.key === r.key)) continue;
    const a = old.find((x) => x.kind === 'added' && x.board?.id === r.board!.id);
    if (a) same.set(a, { ...r, role: a.role });
  }
  const adopted = [...same.values()];
  const merged = [
    ...fresh.map((r) => {
      const o = old.find((x) => x.key === r.key);
      return o ? { ...r, role: o.role, board: o.board ?? r.board } : (adopted.find((x) => x.key === r.key) ?? r);
    }),
    ...old.filter((r) => !same.has(r) && !fresh.some((f) => f.key === r.key) && (r.kind === 'added' || r.uuid)),
  ];
  const kept = adopted.find((r) => r.role === 'main') ?? old.find((r) => r.role === 'main' && merged.includes(r));
  const out = kept ? merged.map((r) => (r !== kept && r.role === 'main' ? { ...r, role: 'extra' as const } : r)) : merged;
  return out.length && !out.some((r) => r.role === 'main') ? [{ ...out[0]!, role: 'main' }, ...out.slice(1)] : out;
}

/** Add a board from the library (once): main board if there is none yet, otherwise Extra MCU. */
export function addBoard(rows: ControllerRow[], b: LibraryBoard): ControllerRow[] {
  if (rows.some((r) => r.board?.id === b.id && r.kind === 'added')) return rows;
  return [...rows, { key: `a:${b.id}`, kind: 'added', board: b, role: rows.some((r) => r.role === 'main') ? 'extra' : 'main' }];
}

/** Pick the board for a chip-only row; an ignored row becomes an Extra MCU (or main if there is none). */
export function pickForChip(rows: ControllerRow[], key: string, b: LibraryBoard): ControllerRow[] {
  const hasMain = rows.some((r) => r.role === 'main' && r.key !== key);
  return rows.map((r) => (r.key === key ? { ...r, board: b, role: r.role === 'ignore' ? (hasMain ? 'extra' : 'main') : r.role } : r));
}

/** A saved setup keeps a copy of each picked board: take today's library entry instead, so corrected board data counts. */
export const freshBoards = <T extends { board?: LibraryBoard }>(rows: T[], library: LibraryBoard[]): T[] =>
  rows.map((r) => {
    const b = r.board && library.find((x) => x.id === r.board!.id);
    return b ? { ...r, board: b } : r;
  });
