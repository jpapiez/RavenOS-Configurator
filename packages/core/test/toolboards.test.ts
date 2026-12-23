// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  addToolboard,
  busOf,
  defaultWires,
  fromMoonrakerCan,
  fromMoonrakerSerial,
  headsOf,
  mergeToolRows,
  missingHeads,
  pickToolboard,
  rowsFromScan,
  serialName,
  setToolRole,
  setWiring,
  toolboardsOf,
  toolDrivers,
  toolRowsFromScan,
  toolboardOffWhy,
  toolTitle,
  SAMPLE_CAN,
  SAMPLE_SERIAL,
  type ToolRow,
  type ToolScan,
} from '../src/index.js';
import { BOARDS, PRINTERS } from './library.js';

const boards = BOARDS;
const lib = toolboardsOf(boards);
const byId = (id: string) => boards.find((b) => b.id === id)!;
const printers = PRINTERS;
const single = headsOf(printers.find((p) => p.id === 'v-core-4-1')!);
const idex = headsOf(printers.find((p) => p.id === 'v-core-4-1-idex')!);
const scan = (over: Partial<ToolScan> = {}): ToolScan => ({
  usb: fromMoonrakerSerial(SAMPLE_SERIAL),
  can: fromMoonrakerCan(SAMPLE_CAN),
  canState: 'ok',
  canInterface: 'can0',
  at: '2026-12-05T12:00:00Z',
  ...over,
});

describe('toolboard library and scan', () => {
  it('has the 16 toolboards with their accelerometers, current ones first', () => {
    expect(lib).toHaveLength(16);
    expect(lib.slice(0, 2).map((b) => b.id)).toEqual(['btt-ebb36-12', 'btt-ebb42-12']);
    expect(byId('btt-ebb36-12').accel).toBe('ADXL345');
    expect(byId('btt-ebb42-gen2-10').accel).toBe('LIS2DW');
    expect(busOf(byId('btt-ebb36-12'))).toBe('CAN / USB');
    expect(busOf(byId('ldo-nitehawk-36'))).toBe('USB');
  });

  it('reads Moonraker serial and CAN answers', () => {
    expect(fromMoonrakerSerial(SAMPLE_SERIAL)).toHaveLength(2);
    expect(serialName('/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t0-if00')).toBe('btt-ebb36-12-t0');
    expect(fromMoonrakerCan({ can_uuids: [{ uuid: '3F2A9C1E7B44', application: 'Katapult' }, { uuid: 'bad' }] })).toEqual([{ uuid: '3f2a9c1e7b44', app: 'Katapult' }]);
    expect(fromMoonrakerCan(null)).toEqual([]);
  });

  it('names the EBB36 from its USB name and puts it on T0; a CAN UUID nobody set up is never a row (design-comms-mode §4)', () => {
    const rows = toolRowsFromScan(scan(), lib, single);
    expect(rows.map((r) => [r.kind, r.board?.id, r.role])).toEqual([['found', 'btt-ebb36-12', 'T0']]);
  });

  it('a CAN toolboard already under its role in the config is a row on that toolhead; the config wins over a USB name', () => {
    const links = [{ role: 'toolboard_t0', bus: 'CAN' as const, uuid: '81d04be6a2c3' }, { role: 'mcu', bus: 'CAN' as const, uuid: '0a1b2c3d4e5f' }];
    const rows = toolRowsFromScan(scan(), lib, single, defaultWires(), links);
    expect(rows.map((r) => [r.kind, r.uuid, r.role])).toEqual([
      ['found', undefined, 'ignore'],
      ['chip', '81d04be6a2c3', 'T0'],
    ]);
    expect(toolTitle(rows[1]!)).toBe('Toolboard on CAN running Klipper');
    // [mcu] (the main board) is never a toolboard row; a T1 role on a single-toolhead printer is skipped.
    expect(toolRowsFromScan(scan({ usb: [] }), lib, single, defaultWires(), [{ role: 'toolboard_t1', bus: 'CAN', uuid: '81d04be6a2c3' }])).toEqual([]);
  });

  it('a CAN toolboard from the config goes on T0; a "-t1" toolboard goes on T1 of an IDEX', () => {
    expect(toolRowsFromScan(scan({ usb: [] }), lib, single, defaultWires(), [{ role: 'toolboard_t0', bus: 'CAN', uuid: '81d04be6a2c3' }])[0]!.role).toBe('T0');
    const t1 = scan({ usb: [{ path: '/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t1-if00', app: 'Klipper' }], can: [] });
    expect(toolRowsFromScan(t1, lib, idex)[0]!.role).toBe('T1');
  });

  it('the controller step no longer lists a named toolboard as an unknown board', () => {
    const rows = rowsFromScan({ boards, unknown: [{ path: '/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t0-if00', chip: 'stm32g0b1' }], at: '' });
    expect(rows.filter((r) => r.kind === 'chip')).toHaveLength(0);
  });
});

describe('toolheads, swaps and drivers', () => {
  const w = defaultWires();
  it('never two boards on one toolhead: picking a taken toolhead swaps', () => {
    let rows = toolRowsFromScan(scan(), lib, idex, w, [{ role: 'toolboard_t1', bus: 'CAN' as const, uuid: '81d04be6a2c3' }]);
    rows = pickToolboard(rows, 'n:81d04be6a2c3', byId('btt-ebb42-12'), idex, w);
    expect(rows.map((r) => r.role)).toEqual(['T0', 'T1']);
    rows = setToolRole(rows, 'n:81d04be6a2c3', 'T0');
    expect(rows.map((r) => r.role)).toEqual(['T1', 'T0']);
    rows = setToolRole(rows, 'n:81d04be6a2c3', 'ignore');
    expect(rows.map((r) => r.role)).toEqual(['T1', 'ignore']);
  });

  it('adds from the library onto the first missing toolhead (same model again for T1); Remove drops it', () => {
    let rows = toolRowsFromScan(scan({ can: [] }), lib, idex);
    expect(missingHeads(rows, idex, w)).toEqual(['T1']);
    rows = addToolboard(rows, byId('btt-ebb36-12'), idex, w);
    rows = addToolboard(rows, byId('btt-ebb36-12'), idex, w); // no toolhead free: not added twice
    expect(rows.map((r) => [r.kind, r.role])).toEqual([['found', 'T0'], ['added', 'T1']]);
    const two = addToolboard(addToolboard([], byId('btt-ebb36-12'), idex, w), byId('btt-ebb36-12'), idex, w);
    expect(two.map((r) => [r.key, r.role])).toEqual([['a:btt-ebb36-12:1', 'T0'], ['a:btt-ebb36-12:2', 'T1']]);
    expect(rows[1]!.bus).toBe('CAN');
    expect(toolDrivers(rows, idex, w)).toBe(2);
    expect(setToolRole(rows, rows[1]!.key, 'remove')).toHaveLength(1);
  });

  it('wired to the main board: the toolhead needs no toolboard and its board goes to Ignore', () => {
    const rows = toolRowsFromScan(scan({ can: [] }), lib, idex);
    const r = setWiring(rows, w, 'T0', 'main');
    expect(r.rows[0]!.role).toBe('ignore');
    expect(missingHeads(r.rows, idex, r.wire)).toEqual(['T1']);
    expect(toolDrivers(r.rows, idex, r.wire)).toBe(0);
  });

  it('scan again keeps the user’s choices and the added boards', () => {
    const links = [{ role: 'toolboard_t0', bus: 'CAN' as const, uuid: '81d04be6a2c3' }];
    let rows = toolRowsFromScan(scan(), lib, single, w, links);
    rows = setToolRole(rows, 'n:81d04be6a2c3', 'T0');
    rows = addToolboard(rows, byId('ldo-nitehawk-36'), single, w);
    const merged = mergeToolRows(rows, toolRowsFromScan(scan(), lib, single, w, links));
    expect(merged.map((r) => [r.key, r.role])).toEqual([
      ['u:/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t0-if00', 'ignore'],
      ['n:81d04be6a2c3', 'T0'],
      ['a:ldo-nitehawk-36:1', 'ignore'],
    ]);
  });
});

describe('mergeToolRows: added, then found', () => {
  const ebb = byId('btt-ebb36-12');
  const add = (n: number, role: 'T0' | 'T1') => ({ key: `a:${ebb.id}:${n}`, kind: 'added', board: ebb, role, bus: 'USB' }) as ToolRow;
  const found = (role: 'T0' | 'T1') => ({ key: `u:${role}`, kind: 'found', board: ebb, role, bus: 'USB' }) as ToolRow;
  it('is one row on your toolhead; a second one of the same model stays', () => {
    expect(mergeToolRows([add(1, 'T0')], [found('T0')]).map((r) => [r.key, r.role])).toEqual([['u:T0', 'T0']]);
    expect(mergeToolRows([add(1, 'T0'), add(2, 'T1')], [found('T1')]).map((r) => [r.key, r.role])).toEqual([['u:T1', 'T1'], [`a:${ebb.id}:1`, 'T0']]);
  });
});

describe('toolboards and the comms mode (design-comms-mode §2)', () => {
  it('USB mode: no CAN-only toolboards; CAN mode: no USB-only ones (Mix for that); Mix: any', () => {
    const nh = byId('ldo-nitehawk-36');
    const ebb = byId('btt-ebb36-12');
    expect(toolboardOffWhy(ebb, 'usb')).toBeNull();
    expect(toolboardOffWhy(ebb, 'can')).toBeNull();
    expect(toolboardOffWhy(nh, 'can')).toMatch(/USB only.*Mix/);
    expect(toolboardOffWhy(nh, 'mix')).toBeNull();
    expect(toolboardOffWhy({ ...ebb, id: 'can-only-test' } as never, 'usb')).toBeNull(); // unknown boards count as USB
  });
});
