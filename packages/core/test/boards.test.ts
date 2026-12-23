// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import type { LibraryBoard } from '../src/index.js';
import { describe, expect, it } from 'vitest';
import {
  addBoard,
  boardLine,
  boardTitle,
  chipFromSerial,
  chipShort,
  controllerBoards,
  driverPlan,
  freshBoards,
  boardsFromDefs,
  unknownDevices,
  needsToolboard,
  makersOf,
  motionDriversOf,
  pickForChip,
  mergeRows,
  rowsFromScan,
  searchBoards,
  setRole,
  SAMPLE_UNKNOWN,
  parseAliases,
} from '../src/index.js';
import { BOARDS, FILES, PRINTERS } from './library.js';

const boards = BOARDS;
const byId = (id: string) => boards.find((b) => b.id === id)!;

describe('board library from the engine', () => {
  it('reads every board with its chip: 32 controller boards, 16 toolboards, and the ViViD’s two', () => {
    expect(boards).toHaveLength(50);
    expect(controllerBoards(boards)).toHaveLength(32);
    expect(boards.filter((b) => !b.chip)).toEqual([]);
  });
  it('skips junk and the host', () => {
    expect(boardsFromDefs([null, { id: 1 }, { id: 'rpi', name: 'Pi', isHost: true }])).toEqual([]);
    expect(boardsFromDefs('x')).toEqual([]);
  });
  it('uses our maker names and the BTT short name in titles', () => {
    expect(byId('fysetc-spider-22').maker).toBe('FYSETC');
    expect(boardTitle(byId('btt-octopus-pro-h723-11'))).toBe('BTT Octopus Pro H723 V1.1');
    expect(makersOf(controllerBoards(boards))[0]).toEqual({ name: 'BIGTREETECH', count: 26 });
  });
  it('knows which boards the app can flash', () => {
    expect(byId('btt-octopus-11').autoFlash).toBe(true);
    expect(byId('btt-octopus-pro-429').autoFlash).toBe(false); // no flash script
    expect(byId('btt-octopus-pro-h723').autoFlash).toBe(true); // RatOS switches it off; we don't (Q101)
    // Same sentence as RatOS's board picker.
    expect(boardLine(byId('btt-octopus-pro-429'))).toBe('Control board · 8 motor drivers · manual flashing · motor power 24 / 36 / 48 / 56 V');
    expect(boardLine({ ...byId('btt-octopus-pro-429'), autoFlash: true, voltages: [24] })).toBe('Control board · 8 motor drivers · automatic flashing');
    expect(boardLine({ ...byId('btt-octopus-pro-429'), toolboard: true, drivers: 1, integrated: { extruder: 'BTT-TMC2209-13' } })).toMatch(/^Toolboard · 1 motor driver, built in \(.+\) · /);
  });
  it('searches by name, chip and maker', () => {
    expect(searchBoards(boards, 'm8p').map((b) => b.id).sort()).toEqual(['btt-manta-m8p', 'btt-manta-m8p-11', 'btt-manta-m8p-20']);
    expect(searchBoards(boards, 'h723').every((b) => b.chip === 'stm32h723')).toBe(true);
    expect(searchBoards(boards, 'fysetc spider 2.2').map((b) => b.id)).toEqual(['fysetc-spider-22']);
    expect(searchBoards(boards, '  ')).toEqual([]);
  });
  it('Manta M8P v2.0: the probe header is PD8, BLTouch sensor PD13 / control PD12 (BTT’s V2.0 sample config, not v1.x’s PB2)', () => {
    const pins = new Map(parseAliases(/aliases:\n((?:[ \t]+.*\n?)*)/.exec(FILES['configuration/boards/btt-manta-m8p-20/config.cfg']!)![1]!));
    expect([pins.get('probe_pin'), pins.get('bltouch_sensor_pin'), pins.get('bltouch_control_pin')]).toEqual(['PD8', 'PD13', 'PD12']);
  });
});

describe('chips', () => {
  it('reads the chip from a Klipper USB name', () => {
    expect(chipFromSerial(SAMPLE_UNKNOWN[0]!)).toBe('stm32h723');
    expect(chipFromSerial('/dev/serial/by-id/usb-Klipper_stm32f072xb_33001E-if00')).toBe('stm32f072');
    expect(chipFromSerial('/dev/serial/by-id/usb-Klipper_rp2040_E66138935F-if00')).toBe('rp2040');
    expect(chipFromSerial('/dev/ttyACM0')).toBeUndefined();
    expect(unknownDevices([...SAMPLE_UNKNOWN, 5, 'bad'])).toEqual([{ path: SAMPLE_UNKNOWN[0], chip: 'stm32h723' }]);
  });
  it('short names for the chip picture', () => {
    expect(chipShort('stm32h723')).toBe('H7');
    expect(chipShort('stm32g0b1')).toBe('G0');
    expect(chipShort('rp2040')).toBe('RP');
  });
});

describe('mergeRows', () => {
  const b = (id: string) => ({ id }) as LibraryBoard;
  const usb = { key: 'f:skr', kind: 'found' as const, board: b('skr'), role: 'main' as const };
  it('a main board that became the USB-to-CAN bridge stays, with its UUID', () => {
    const can = { ...usb, uuid: 'aabbccddeeff' };
    expect(mergeRows([can], [])).toEqual([can]);
    expect(mergeRows([can], [{ ...usb, key: 'f:other', board: b('other') }]).map((r) => [r.key, r.role])).toEqual([['f:other', 'extra'], ['f:skr', 'main']]);
    expect(mergeRows([can], [usb])).toEqual([usb]); // flashed back to USB
  });
  it('a USB board that is gone goes; your roles and added boards stay', () => {
    expect(mergeRows([usb], [])).toEqual([]);
    const added = { key: 'a:x', kind: 'added' as const, board: b('x'), role: 'extra' as const };
    expect(mergeRows([usb, added], []).map((r) => r.role)).toEqual(['main']);
    expect(mergeRows([{ ...usb, role: 'ignore' as const }, { ...added, role: 'main' as const }], [usb]).map((r) => r.role)).toEqual(['ignore', 'main']);
  });
  it('a board you added that the scan then finds is one row with your role (300, 2026-12-19: two Octopus rows)', () => {
    const added = { key: 'a:skr', kind: 'added' as const, board: b('skr'), role: 'main' as const };
    expect(mergeRows([added], [usb])).toEqual([usb]);
    const other = { key: 'f:other', kind: 'found' as const, board: b('other'), role: 'main' as const };
    expect(mergeRows([added], [other, { ...usb, role: 'extra' as const }]).map((r) => [r.key, r.role])).toEqual([['f:other', 'extra'], ['f:skr', 'main']]);
    expect(mergeRows([{ ...added, role: 'extra' as const }, other], [other, usb]).map((r) => [r.key, r.role])).toEqual([['f:other', 'main'], ['f:skr', 'extra']]);
    // found before already, and added on purpose as a second one: both stay
    expect(mergeRows([usb, { ...added, role: 'extra' as const }], [usb]).map((r) => r.key)).toEqual(['f:skr', 'a:skr']);
  });
});

describe('freshBoards', () => {
  it('a saved setup gets today’s board data; boards no longer in the library and unpicked rows stay as they are', () => {
    const old = { key: 'a:s', role: 'main', uuid: 'aabbccddeeff', board: { ...byId('btt-skrat-10'), can: { pins: 'PD0_PD1', bridge: false, katapult: false } } };
    const gone = { key: 'a:g', board: { id: 'gone' } as LibraryBoard };
    const none = { key: 'c:x' };
    expect(freshBoards<{ key: string; board?: LibraryBoard }>([old, gone, none], boards)).toEqual([{ ...old, board: byId('btt-skrat-10') }, gone, none]);
  });
});

describe('roles and drivers', () => {
  const scan = { boards: boards.map((b) => ({ ...b, detected: b.id === 'btt-octopus-pro-h723-11' })), unknown: unknownDevices(SAMPLE_UNKNOWN), at: '' };
  const rows = rowsFromScan(scan);
  it('starts with the found board as main and the unknown chip ignored', () => {
    expect(rows.map((r) => [r.kind, r.role])).toEqual([['found', 'main'], ['chip', 'ignore']]);
  });
  it('knows the exact board (version included) from its USB name when the engine only saw a chip', () => {
    const r = rowsFromScan({ boards: boards.map((b) => ({ ...b, detected: false })), unknown: unknownDevices(['/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00', ...SAMPLE_UNKNOWN]), at: '' });
    expect(r.map((x) => [x.kind, x.role, x.board?.id])).toEqual([['found', 'main', 'btt-octopus-pro-h723-11'], ['chip', 'ignore', undefined]]);
    // A16: the screen shows its real path, not a RatOS /dev/RatOS/ name
    expect(r[0]!.device?.path).toBe('/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00');
    // already detected by the engine: no second row
    const both = rowsFromScan({ ...scan, unknown: unknownDevices(['/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00']) });
    expect(both.map((x) => x.board?.id)).toEqual(['btt-octopus-pro-h723-11']);
  });
  it('only one main board; taking main away hands it on', () => {
    const r1 = setRole(rows, rows[1]!.key, 'main');
    expect(r1.map((r) => r.role)).toEqual(['extra', 'main']);
    const r2 = setRole(r1, r1[1]!.key, 'ignore');
    expect(r2.map((r) => r.role)).toEqual(['main', 'ignore']);
  });
  it('counts drivers and suggests a second board when the main one is short', () => {
    const idex = PRINTERS.find((p) => p.id === 'v-core-4-1-idex')!;
    expect(motionDriversOf(idex)).toBe(7);
    expect(driverPlan(rows, 7)).toMatchObject({ mainD: 8, have: 8, fit: true, suggestMulti: false });
    const small = setRole(addBoard(rows, byId('btt-manta-m5p')), 'a:btt-manta-m5p', 'main');
    expect(driverPlan(small, 7)).toMatchObject({ mainD: 5, extraD: 8, have: 13, suggestMulti: true });
  });
  it('picking the board for a chip makes it an extra MCU and counts it', () => {
    const r = pickForChip(rows, rows[1]!.key, byId('btt-kraken'));
    expect(r[1]).toMatchObject({ role: 'extra', board: { id: 'btt-kraken' } });
    expect(driverPlan(r, 7).have).toBe(16);
  });
  it('adds a library board once; removing it works', () => {
    const r = addBoard(addBoard(rows, byId('btt-skr-3')), byId('btt-skr-3'));
    expect(r).toHaveLength(3);
    expect(setRole(r, 'a:btt-skr-3', 'remove')).toHaveLength(2);
  });

  it('carries the docs link, manual, wiring diagram and extruderless setup from the board data', () => {
    const skrat = byId('btt-skrat-10');
    expect(skrat.docs).toMatch(/^https:\/\/github\.com\/bigtreetech\//);
    expect(skrat.extruderless).toBe(true);
    expect(byId('btt-octopus-max-ez')).toMatchObject({ manualLink: expect.stringMatching(/^https:/), hasWiring: true, extruderless: false });
    expect(boardsFromDefs([{ id: 'x', name: 'X', driverCount: 5, documentationLink: 'javascript:alert(1)' }])[0]?.docs).toBeUndefined();
  });

  it('needs a toolboard only when an extruderless board is one driver short (RatOS rule)', () => {
    const skrat = byId('btt-skrat-10'); // 5 drivers
    expect(needsToolboard(skrat, 5, 1)).toBe(true); // 6 needed, 5 + toolboard
    expect(needsToolboard(skrat, 4, 1)).toBe(false); // enough on its own
    expect(needsToolboard(skrat, 6, 1)).toBe(false); // short by 2: not offered by RatOS either
    expect(needsToolboard(byId('btt-skr-3'), 5, 1)).toBe(false); // no extruderless setup
  });
});
