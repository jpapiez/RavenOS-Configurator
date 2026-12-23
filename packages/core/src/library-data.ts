// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Our library's files (path → text) → the lists the screens, the config writer and the flasher use (Q523 L5). Pure: the
 * desktop app reads library/ from disk (library-data.cjs). Here: our checks, the chip out of firmware.config, the file
 * names of pictures and documents, and "found on this Pi" from Moonraker (Q56).
 */
import { chipFromSerial, boardsFromDefs, isWaitingSerial, type LibraryBoard, type UnknownDevice } from './boards.js';
import { printersFromDefs, type LibraryPrinter } from './library.js';

/** A library file that didn't pass our checks: skipped and shown, never a crash. */
export interface LibraryFailure {
  file: string;
  reason: string;
}

/** For the library line above the printer list. */
export interface LibraryStatus {
  failed: LibraryFailure[];
}

const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
/** Ids inside a definition may also have "_". */
const DEF_ID = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const BOARD_DEF = /^configuration\/boards\/([^/]+)\/board-definition\.json$/;
const PRINTER_DEF = /^configuration\/printers\/([^/]+)\/printer-definition\.json$/;

/** Accessory folders (one sub-folder per part with a *-definition.json): step 9's lists (T9 §3b). */
export const ACCESSORY_FOLDERS = ['filament-sensors', 'chamber-lighting', 'chamber-air-filters', 'toolhead-alignment-systems'] as const;

/** firmware.config → Klipper's chip name: CONFIG_MCU="stm32h723xx" → "stm32h723", "rp2040", "lpc1769", "atmega2560". */
export function chipOfFirmwareConfig(text: string): string | undefined {
  const m = /^CONFIG_MCU="([a-z0-9]+)"\s*$/m.exec(text);
  if (!m) return undefined;
  return m[1]!.replace(/^(stm32[a-z]\d[0-9a-z]{2})[a-z0-9]*$/, '$1');
}

const isStr = (v: unknown) => typeof v === 'string' && v !== '';
const isNumOrMissing = (v: unknown) => v === undefined || (typeof v === 'number' && Number.isFinite(v));
const isObjOrMissing = (v: unknown) => v === undefined || (!!v && typeof v === 'object' && !Array.isArray(v));

/** Our check of a board-definition.json (the fields we use, right types). Returns the reason it fails, or null. */
export function checkBoardDef(d: unknown): string | null {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'not a JSON object';
  const b = d as Record<string, unknown>;
  if (!isStr(b.name)) return 'no name';
  if (b.id !== undefined && !(typeof b.id === 'string' && DEF_ID.test(b.id))) return 'id is not a plain board id';
  if (!isNumOrMissing(b.driverCount)) return 'driverCount is not a number';
  if (b.driverVoltages !== undefined && !(Array.isArray(b.driverVoltages) && b.driverVoltages.every((v) => typeof v === 'number'))) return 'driverVoltages is not a list of numbers';
  if (!isObjOrMissing(b.motorSlots)) return 'motorSlots is not an object';
  if (!isObjOrMissing(b.dfu)) return 'dfu is not an object';
  return null;
}

/** Our check of a printer-definition.json. */
export function checkPrinterDef(d: unknown): string | null {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return 'not a JSON object';
  const p = d as Record<string, unknown>;
  if (!isStr(p.name)) return 'no name';
  if (!isNumOrMissing(p.driverCountRequired)) return 'driverCountRequired is not a number';
  if (!isObjOrMissing(p.sizes)) return 'sizes is not an object';
  return null;
}

function parse(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return Symbol.for('bad-json');
  }
}

/** The board's id: the one inside its definition, else the folder name. */
const boardIdOf = (d: Record<string, unknown>, folder: string) => (typeof d.id === 'string' && DEF_ID.test(d.id) ? d.id : folder);

/** Our library's boards (id → file name → text) and its rendered printers and parts (libraryAsFiles) as one file list. */
export function libraryFileSet(boards: Record<string, Record<string, string>>, parts: Record<string, string> = {}): Record<string, string> {
  const files = { ...parts };
  for (const [id, own] of Object.entries(boards)) for (const [name, text] of Object.entries(own)) files[`configuration/boards/${id}/${name}`] = text;
  return files;
}

/**
 * Library files (path → text) → the board list. Every board is checked; one that fails is skipped and reported.
 * The chip comes from the board's firmware.config. The Pi itself (isHost) never shows.
 */
export function boardsFromFiles(files: Record<string, string>): { boards: LibraryBoard[]; failed: LibraryFailure[] } {
  const failed: LibraryFailure[] = [];
  const raw: Record<string, unknown>[] = [];
  for (const [file, text] of Object.entries(files)) {
    const m = BOARD_DEF.exec(file);
    if (!m) continue;
    const folder = m[1]!;
    const d = parse(text);
    if (typeof d === 'symbol') {
      failed.push({ file, reason: 'not valid JSON' });
      continue;
    }
    const why = checkBoardDef(d);
    if (why) {
      failed.push({ file, reason: why });
      continue;
    }
    const id = boardIdOf(d as Record<string, unknown>, folder);
    const fw = files[`configuration/boards/${folder}/firmware.config`];
    const chip = fw !== undefined ? chipOfFirmwareConfig(fw) : undefined;
    // T7: the board's path names its library folder (the flasher reads its files by it), not a path on the Pi.
    raw.push({ ...(d as Record<string, unknown>), id, chip, detected: false, path: `${BOARD_PATH}${folder}/` });
  }
  raw.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return { boards: boardsFromDefs(raw), failed };
}

/** Library files → the printer list (id = folder name). */
export function printersFromFiles(files: Record<string, string>): { printers: LibraryPrinter[]; failed: LibraryFailure[] } {
  const failed: LibraryFailure[] = [];
  const raw: Record<string, unknown>[] = [];
  for (const [file, text] of Object.entries(files)) {
    const m = PRINTER_DEF.exec(file);
    if (!m) continue;
    const d = parse(text);
    if (typeof d === 'symbol') {
      failed.push({ file, reason: 'not valid JSON' });
      continue;
    }
    const why = checkPrinterDef(d);
    if (why) {
      failed.push({ file, reason: why });
      continue;
    }
    raw.push({ ...(d as Record<string, unknown>), id: m[1]! });
  }
  raw.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return { printers: printersFromDefs(raw), failed };
}

/** The picture file names the library may ask for (board photo, DFU picture, printer picture), as raw paths. */
export function pictureFile(kind: 'board' | 'dfu' | 'printer', id: string, files: Record<string, string>): string | undefined {
  if (!ID.test(id)) return undefined;
  const isPic = (n: unknown): n is string => typeof n === 'string' && /^[\w.-]+\.(png|jpe?g|webp|gif)$/i.test(n);
  if (kind === 'printer') {
    const d = parse(files[`configuration/printers/${id}/printer-definition.json`]) as Record<string, unknown> | undefined;
    return d && typeof d === 'object' && isPic(d.image) ? `configuration/printers/${id}/${d.image}` : undefined;
  }
  for (const [file, text] of Object.entries(files)) {
    const m = BOARD_DEF.exec(file);
    if (!m) continue;
    const d = parse(text) as Record<string, unknown> | undefined;
    if (!d || typeof d !== 'object' || boardIdOf(d, m[1]!) !== id) continue;
    const name = kind === 'board' ? d.boardImageFileName : (d.dfu as Record<string, unknown> | undefined)?.dfuBootImage;
    return isPic(name) ? `configuration/boards/${m[1]}/${name}` : undefined;
  }
  return undefined;
}

/** A board's manual (PDF) or wiring diagram as a raw path . */
export function boardDocFile(kind: 'manual' | 'wiring', id: string, files: Record<string, string>): string | undefined {
  if (!ID.test(id)) return undefined;
  for (const [file, text] of Object.entries(files)) {
    const m = BOARD_DEF.exec(file);
    if (!m) continue;
    const d = parse(text) as Record<string, unknown> | undefined;
    if (!d || typeof d !== 'object' || boardIdOf(d, m[1]!) !== id) continue;
    const name = kind === 'manual' ? d.manualFileName : d.wireDiagramFileName;
    return typeof name === 'string' && /^[\w.-]+\.(pdf|svg|png|jpe?g|webp)$/i.test(name) ? `configuration/boards/${m[1]}/${name}` : undefined;
  }
  return undefined;
}

/** A library board's path: "/library/boards/<id>/" (flasher.folderOfBoardPath reads the folder back, also from older saved paths). */
export const BOARD_PATH = '/library/boards/';

/**
 * T7 (Q56 ends): "found on this Pi" from Moonraker's /machine/peripherals/serial. A main board runs Klipper under its
 * own id (usb-Klipper_<chip>_<id>-if00); toolboards (<id>-t<n>) and main boards 2–4 (<id>-b<n>) are known too but
 * belong to other screens. Any other Klipper device is one we can't name (shown with its chip).
 */
export function foundOnPi(boards: LibraryBoard[], serialRes: unknown): { boards: LibraryBoard[]; unknown: UnknownDevice[] } {
  const list = (serialRes as { serial_devices?: { path_by_id?: unknown }[] } | null)?.serial_devices;
  const paths = (Array.isArray(list) ? list : []).map((d) => d?.path_by_id).filter((p): p is string => typeof p === 'string');
  const ids = new Set(boards.map((b) => b.id));
  const main = new Set<string>();
  const unknown: UnknownDevice[] = [];
  for (const p of paths) {
    if (isWaitingSerial(p)) {
      unknown.push({ path: p, chip: chipFromSerial(p), waiting: true });
      continue;
    }
    const m = /\/usb-Klipper_[a-z0-9]+_([A-Za-z0-9][A-Za-z0-9_-]*?)-if\d\d$/.exec(p);
    if (!m) continue;
    const serial = m[1]!;
    if (ids.has(serial)) main.add(serial);
    else if (!(/-(t\d|b\d)$/.test(serial) && ids.has(serial.replace(/-(t\d|b\d)$/, '')))) unknown.push({ path: p, chip: chipFromSerial(p) });
  }
  return { boards: boards.map((b) => (main.has(b.id) ? { ...b, detected: true } : b)), unknown };
}
