// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7, inner step 3 · Toolboards & connection (DESIGN §2 step 7 "Inner step 3", decision 20, mock-up `mockups/app.html#config`).
 * The scan comes from Moonraker on the Pi :
 *  - /machine/peripherals/serial: USB devices by id. A toolboard's firmware is named "<board id>-t<n>", so those are exact matches.
 *  - /machine/peripherals/canbus?interface=can0: the CAN UUIDs that answer (Klipper or Katapult). CAN doesn't say which board it is,
 *    so a CAN toolboard is "Pick the board" until the user picks it (or a saved config already names its UUID, later).
 * The toolboard library is library/boards (toolboards only). Roles, swaps and the driver count are ours (decision 55d).
 */
import type { LibraryPrinter } from './library.js';
import { boardTitle, byDrivers, extrudersOf, isWaitingSerial, toolboardOfSerial, type LibraryBoard } from './boards.js';
import type { CommsMode, McuLink } from './comms.js';

export type Head = 'T0' | 'T1';
export type ToolRole = Head | 'ignore';
export type Wiring = 'board' | 'main';

/** One device the toolboard scan saw. */
export interface ToolUsbDevice {
  path: string;
  /** Beacon: the probe's own USB name (usb-Beacon_…); never a toolboard row, the save writes its path (T6 step 7). */
  app: 'Klipper' | 'Katapult' | 'Beacon';
}
export interface CanNode {
  uuid: string;
  app: 'Klipper' | 'Katapult' | string;
}

export interface ToolScan {
  usb: ToolUsbDevice[];
  can: CanNode[];
  /** "ok" = CAN interface answered; "none" = no CAN interface on the Pi (no adapter, or not set up in step 2); otherwise the error. */
  canState: 'ok' | 'none' | { error: string };
  /** CAN interface that was asked, e.g. "can0". */
  canInterface: string;
  at: string;
}

/** Moonraker's /machine/peripherals/serial answer → the Klipper and Katapult USB devices. */
export function fromMoonrakerSerial(res: unknown): ToolUsbDevice[] {
  const list = (res as { serial_devices?: { path_by_id?: unknown }[] } | null)?.serial_devices;
  if (!Array.isArray(list)) return [];
  const out: ToolUsbDevice[] = [];
  for (const d of list) {
    const p = d?.path_by_id;
    if (typeof p !== 'string') continue;
    if (/\/usb-Klipper_/.test(p)) out.push({ path: p, app: 'Klipper' });
    else if (isWaitingSerial(p)) out.push({ path: p, app: 'Katapult' });
    else if (/\/usb-Beacon_/.test(p)) out.push({ path: p, app: 'Beacon' });
  }
  return out;
}

/** Moonraker's /machine/peripherals/canbus answer → CAN nodes. */
export function fromMoonrakerCan(res: unknown): CanNode[] {
  const list = (res as { can_uuids?: { uuid?: unknown; application?: unknown }[] } | null)?.can_uuids;
  if (!Array.isArray(list)) return [];
  return list
    .filter((n) => typeof n?.uuid === 'string' && /^[0-9a-f]{12}$/i.test(n.uuid))
    .map((n) => ({ uuid: (n.uuid as string).toLowerCase(), app: typeof n.application === 'string' ? n.application : 'Klipper' }));
}

/**
 * How each toolboard can be connected. Ours, from the makers' pages (rough, to be checked like the mock-up data, DESIGN §2):
 * boards not listed go by their library data (CAN only, CAN or USB), else USB.
 */
export const TOOLBOARD_BUS: Record<string, 'CAN / USB' | 'CAN' | 'USB'> = {
  'btt-ebb36-10': 'CAN / USB', 'btt-ebb36-11': 'CAN / USB', 'btt-ebb36-12': 'CAN / USB',
  'btt-ebb42-10': 'CAN / USB', 'btt-ebb42-11': 'CAN / USB', 'btt-ebb42-12': 'CAN / USB', 'btt-ebb42-gen2-10': 'CAN / USB',
  'btt-sb-2209-10-rp': 'CAN / USB', 'btt-sb-2209-10-stm': 'CAN / USB', 'btt-sb-2240-10-stm': 'CAN / USB',
  'ldo-nitehawk-36': 'USB', 'ldo-orbitool-o2': 'USB', 'ldo-orbitool-o2s': 'USB',
};
export const busOf = (b: LibraryBoard) => TOOLBOARD_BUS[b.id] ?? (b.can ? (b.can.only ? 'CAN' : 'CAN / USB') : 'USB');
export const canCapable = (b: LibraryBoard) => busOf(b).includes('CAN');

/** Current, widely used toolboards first (ours; the rest follow by drivers and name). Also the quick picks for an unnamed CAN board. */
export const TOOLBOARD_ORDER = ['btt-ebb36-12', 'btt-ebb42-12', 'btt-sb-2209-10-rp', 'btt-sb-2240-10-stm', 'btt-ebb42-gen2-10', 'ldo-nitehawk-36', 'mellow-fly-sht-36-v3', 'ldo-orbitool-o2s'];
const rank = (b: LibraryBoard) => {
  const i = TOOLBOARD_ORDER.indexOf(b.id);
  return i < 0 ? TOOLBOARD_ORDER.length : i;
};

/** The toolboard library: toolboards only, current ones first, then most drivers and name. */
export const toolboardsOf = (boards: LibraryBoard[]) => boards.filter((b) => b.toolboard).sort((a, b) => rank(a) - rank(b) || byDrivers(a, b));

/** Toolheads of a printer: IDEX has T0 (left) and T1 (right), everything else one. */
export function headsOf(p: LibraryPrinter): Head[] {
  return extrudersOf(p) > 1 ? ['T0', 'T1'] : ['T0'];
}
export function headLabel(h: Head, idex: boolean, long = false): string {
  if (!idex) return 'Toolhead';
  return h === 'T0' ? (long ? 'T0 · left carriage' : 'T0 · left') : long ? 'T1 · right carriage' : 'T1 · right';
}

/** One row on the Toolboards screen. */
export interface ToolRow {
  key: string;
  /** found = named by its firmware · chip = seen but not named (CAN UUID) · added = picked from the library. */
  kind: 'found' | 'chip' | 'added';
  bus: 'CAN' | 'USB';
  board?: LibraryBoard;
  /** USB by-id path (found on USB). */
  path?: string;
  /** CAN UUID (found on CAN). */
  uuid?: string;
  /** What runs on it: Klipper, or only Katapult (flashed in Board preparation). */
  app?: string;
  role: ToolRole;
}

export type WireMap = Record<Head, Wiring>;
export const defaultWires = (): WireMap => ({ T0: 'board', T1: 'board' });

/** First toolhead set to "Toolboard" that has none yet. */
export function freeHead(rows: ToolRow[], heads: Head[], wire: WireMap): Head | undefined {
  return heads.find((h) => wire[h] === 'board' && !rows.some((r) => r.role === h));
}

/** "toolboard_t1" → T1 (the roles our config uses, design-comms-mode §1). */
const headOfRole = (role: string): Head | undefined => (/^toolboard_t0$/i.test(role) ? 'T0' : /^toolboard_t1$/i.test(role) ? 'T1' : undefined);

/**
 * Rows a fresh scan starts with. Named toolboards first: one named "-t1" goes on T1 if there is a T1, otherwise the next free toolhead.
 * CAN (design-comms-mode §4): a found CAN UUID is never a row by itself, so the user never picks a UUID. A CAN toolboard
 * is a row only when its UUID is already under its role in the config ([mcu toolboard_t0] canbus_uuid), on that toolhead;
 * a new one is added from the library and gets its UUID in Board preparation.
 */
export function toolRowsFromScan(scan: ToolScan, library: LibraryBoard[], heads: Head[], wire: WireMap = defaultWires(), links: McuLink[] = []): ToolRow[] {
  const rows: ToolRow[] = [];
  for (const d of scan.usb) {
    if (d.app !== 'Klipper') continue;
    const t = toolboardOfSerial(d.path, library);
    if (t) rows.push({ key: `u:${d.path}`, kind: 'found', bus: 'USB', board: t.board, path: d.path, app: d.app, role: 'ignore' });
  }
  for (const l of links) {
    const h = l.bus === 'CAN' && l.uuid ? headOfRole(l.role) : undefined;
    if (!h || !heads.includes(h)) continue;
    const node = scan.can.find((n) => n.uuid === l.uuid);
    const free = wire[h] === 'board' && !rows.some((o) => o.role === h);
    rows.push({ key: `n:${l.uuid}`, kind: 'chip', bus: 'CAN', uuid: l.uuid, app: node?.app, role: free ? h : 'ignore' });
  }
  for (const r of rows) {
    if (r.kind === 'chip') continue;
    const want = r.path ? toolboardOfSerial(r.path, library)?.tool : undefined;
    const h = want != null ? heads[want] : undefined;
    r.role = h && wire[h] === 'board' && !rows.some((o) => o.role === h) ? h : (freeHead(rows, heads, wire) ?? 'ignore');
  }
  return rows;
}

/** After "Scan again": fresh rows keep the role and picked board the user gave them; added rows stay. */
export function mergeToolRows(old: ToolRow[], fresh: ToolRow[]): ToolRow[] {
  // A toolboard you added that the scan now finds for the first time is the same board: one row, on the toolhead you gave it.
  const same = new Set<ToolRow>();
  const merged = fresh.map((r) => {
    const o = old.find((x) => x.key === r.key);
    if (o) return { ...r, role: o.role, board: r.board ?? o.board };
    const twins = old.filter((x) => x.kind === 'added' && !same.has(x) && r.board && x.board?.id === r.board.id && (!x.uuid || x.uuid === r.uuid));
    const a = twins.find((x) => x.role === r.role) ?? twins[0];
    if (!a) return r;
    same.add(a);
    return { ...r, role: a.role };
  });
  const added = old.filter((r) => r.kind === 'added' && !same.has(r));
  const out = [...merged, ...added];
  // Never two boards on one toolhead: a fresh row loses to the user's earlier choice.
  const seen = new Set<string>();
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i]!;
    if (r.role === 'ignore') continue;
    if (seen.has(r.role)) out[i] = { ...r, role: 'ignore' };
    else seen.add(r.role);
  }
  return out;
}

/** Set a row's toolhead. Picking a taken toolhead swaps: the other board gets this row's old toolhead (or Ignore). "remove" drops an added row. */
export function setToolRole(rows: ToolRow[], key: string, role: ToolRole | 'remove'): ToolRow[] {
  if (role === 'remove') return rows.filter((r) => r.key !== key);
  const prev = rows.find((r) => r.key === key)?.role ?? 'ignore';
  return rows.map((r) => (r.key === key ? { ...r, role } : role !== 'ignore' && r.role === role ? { ...r, role: prev } : r));
}

/**
 * Add a toolboard from the library: it goes on the first toolhead still missing one. The same model can be added again
 * for another toolhead (IDEX with two EBB36s); with no toolhead free it's only added once, on Ignore.
 */
export function addToolboard(rows: ToolRow[], b: LibraryBoard, heads: Head[], wire: WireMap): ToolRow[] {
  const fh = freeHead(rows, heads, wire);
  if (!fh && rows.some((r) => r.kind === 'added' && r.board?.id === b.id)) return rows;
  let n = 1;
  while (rows.some((r) => r.key === `a:${b.id}:${n}`)) n++;
  return [...rows, { key: `a:${b.id}:${n}`, kind: 'added', bus: busOf(b) === 'USB' ? 'USB' : 'CAN', board: b, role: fh ?? 'ignore' }];
}

/** Pick the board for an unnamed row; an ignored row moves onto a free toolhead. */
export function pickToolboard(rows: ToolRow[], key: string, b: LibraryBoard, heads: Head[], wire: WireMap): ToolRow[] {
  const others = rows.filter((r) => r.key !== key);
  const fh = freeHead(others, heads, wire);
  return rows.map((r) => (r.key === key ? { ...r, board: b, role: r.role === 'ignore' && fh ? fh : r.role } : r));
}

/** Switch a toolhead between a toolboard and "wired to the main board"; its toolboard (if any) goes to Ignore. */
export function setWiring(rows: ToolRow[], wire: WireMap, h: Head, w: Wiring): { rows: ToolRow[]; wire: WireMap } {
  return { wire: { ...wire, [h]: w }, rows: w === 'main' ? rows.map((r) => (r.role === h ? { ...r, role: 'ignore' as const } : r)) : rows };
}

export const onHead = (rows: ToolRow[], h: Head) => rows.find((r) => r.role === h);

/** Drivers on the toolboards in use (a toolhead wired to the main board uses a main-board driver, already counted there). */
export function toolDrivers(rows: ToolRow[], heads: Head[], wire: WireMap): number {
  return heads.reduce((s, h) => s + (wire[h] === 'board' ? (onHead(rows, h)?.board?.drivers ?? 0) : 0), 0);
}

/**
 * Can this toolboard be used in this comms mode? USB mode: not a CAN-only board. CAN mode: not a USB-only board (Mix is
 * for that, design-comms-mode §8). Mix: any. Returns the reason it's greyed, or null.
 */
export function toolboardOffWhy(b: LibraryBoard, mode: CommsMode): string | null {
  const bus = busOf(b);
  if (mode === 'usb' && bus === 'CAN') return 'Talks CAN only, and your boards are set to USB. Change Communication in Main controller to CAN or Mix to use it.';
  if (mode === 'can' && bus === 'USB') return 'Talks USB only, and your boards are set to CAN. Pick Mix in Main controller to use it on USB.';
  return null;
}

/** Toolheads set to "Toolboard" without one. */
export function missingHeads(rows: ToolRow[], heads: Head[], wire: WireMap): Head[] {
  return heads.filter((h) => wire[h] === 'board' && !onHead(rows, h));
}

/** "BTT EBB36 v1.2", or for an unnamed CAN node "Toolboard on CAN running Klipper". */
export function toolTitle(r: ToolRow): string {
  if (r.board) return boardTitle(r.board);
  return `Toolboard on ${r.bus} running ${r.app === 'Katapult' ? 'Katapult only' : 'Klipper'}`;
}
