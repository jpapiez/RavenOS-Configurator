// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LIBRARY } from '../../../scripts/read-library.mjs';
import { printerFrame } from '../src/printer-frames.js';
import { FILES as LIB } from './library.js';
import { boardDocFile, boardsFromFiles, chipOfFirmwareConfig, foundOnPi, libraryFileSet, pictureFile, printersFromFiles } from '../src/library-data.js';

const board = (o: Record<string, unknown>) => JSON.stringify({ $schema: '../board-definition.schema.json', manufacturer: 'BIGTREETECH', driverCount: 8, ...o });

const FILES: Record<string, string> = {
  'configuration/boards/btt-octopus-pro-h723-11/board-definition.json': board({ id: 'btt-octopus-pro-h723-11', name: 'Octopus Pro H723 V1.1', boardImageFileName: 'board.webp', flashScript: 'flash.sh', manualFileName: 'manual.pdf', wireDiagramFileName: 'wiring.drawio.svg' }),
  'configuration/boards/btt-octopus-pro-h723-11/firmware.config': 'CONFIG_LOW_LEVEL_OPTIONS=y\nCONFIG_MCU="stm32h723xx"\n',
  'configuration/boards/btt-ebb36-12/board-definition.json': board({ name: 'EBB36 v1.2', isToolboard: true, driverCount: 1 }),
  'configuration/boards/btt-ebb36-12/firmware.config': 'CONFIG_MCU="stm32g0b1xx" \n',
  'configuration/boards/broken/board-definition.json': '{ not json',
  'configuration/boards/btt-sb-2209-10-stm32/board-definition.json': board({ id: 'btt-sb-2209-10-stm', name: 'SB2209', isToolboard: true, boardImageFileName: 'board.png' }),
  'configuration/boards/btt-sb-2209-10-stm32/firmware.config': 'CONFIG_MCU="stm32g0b1xx"',
  'configuration/boards/bad-id/board-definition.json': board({ id: '../x', name: 'X' }),
  'configuration/boards/rpi/board-definition.json': board({ id: 'klipper_host_mcu', name: 'Raspberry Pi', isHost: true }),
  'configuration/printers/v-core-4-idex/printer-definition.json': JSON.stringify({
    name: 'V-Core 4 IDEX',
    manufacturer: 'Rat Rig',
    kinematics: 'hybrid-corexy-idex',
    driverCountRequired: 9,
    image: 'v-core-4-idex.png',
    sizes: { '500': { x: 500, y: 500, z: 500 }, '300': { x: 300, y: 300, z: 300 } },
  }),
  'configuration/printers/bad/printer-definition.json': JSON.stringify({ name: 'Bad', sizes: 5 }),
};

describe('library files → lists', () => {
  it('reads the chip out of firmware.config', () => {
    expect(chipOfFirmwareConfig('CONFIG_MCU="stm32h723xx"')).toBe('stm32h723');
    expect(chipOfFirmwareConfig('CONFIG_MCU="stm32f042x6"')).toBe('stm32f042');
    expect(chipOfFirmwareConfig('CONFIG_MCU="rp2040"')).toBe('rp2040');
    expect(chipOfFirmwareConfig('CONFIG_MCU="atmega2560"')).toBe('atmega2560');
    expect(chipOfFirmwareConfig('nothing')).toBeUndefined();
  });

  it('builds the board list: id from the folder, chip from firmware, bad files skipped and reported, host hidden', () => {
    const { boards, failed } = boardsFromFiles(FILES);
    const ids = boards.map((b) => b.id);
    expect(ids).toContain('btt-octopus-pro-h723-11');
    expect(ids).not.toContain('rpi');
    expect(ids).not.toContain('klipper_host_mcu');
    expect(boards.find((b) => b.id === 'btt-octopus-pro-h723-11')).toMatchObject({ chip: 'stm32h723', drivers: 8, hasImage: true, autoFlash: true, detected: false });
    expect(boards.find((b) => b.id === 'btt-ebb36-12')).toMatchObject({ chip: 'stm32g0b1', toolboard: true });
    expect(failed.map((f) => f.file).sort()).toEqual(['configuration/boards/bad-id/board-definition.json', 'configuration/boards/broken/board-definition.json']);
    // The id wins over the folder name (folder btt-sb-2209-10-stm32 holds id btt-sb-2209-10-stm).
    expect(boards.find((b) => b.id === 'btt-sb-2209-10-stm')).toMatchObject({ chip: 'stm32g0b1', toolboard: true });
  });

  it('takes CAN data only from the board files: none unless the entry carries it', () => {
    expect(boardsFromFiles(FILES).boards.find((b) => b.id === 'btt-ebb36-12')?.can).toBeUndefined();
    const def = JSON.parse(FILES['configuration/boards/btt-ebb36-12/board-definition.json']!);
    const lib = { ...FILES, 'configuration/boards/btt-ebb36-12/board-definition.json': JSON.stringify({ ...def, can: { pins: 'PB0_PB1', katapultOffset: '2000' } }) };
    expect(boardsFromFiles(lib).boards.find((b) => b.id === 'btt-ebb36-12')?.can).toEqual({ pins: 'PB0_PB1', bridge: false, katapult: true });
    expect(boardsFromFiles(lib).boards.filter((b) => b.addon)).toEqual([]);
  });

  it('the maker’s manual link: only https links count (Q582)', () => {
    const id = 'btt-octopus-pro-h723-11';
    const lay = (manualLink: string) => boardsFromFiles(libraryFileSet({ [id]: { 'board-definition.json': JSON.stringify({ id, name: 'Pro', manufacturer: 'BIGTREETECH', manualLink }) } })).boards[0]!;
    expect(lay('https://example.com/manual.pdf')).toMatchObject({ manualLink: 'https://example.com/manual.pdf', hasManual: false });
    expect(lay('javascript:alert(1)').manualLink).toBeUndefined();
  });

  it('builds the printer list and skips a printer that fails our checks', () => {
    const { printers, failed } = printersFromFiles(FILES);
    expect(printers.map((p) => p.id)).toEqual(['v-core-4-idex']);
    expect(printers[0]).toMatchObject({ name: 'V-Core 4 IDEX', brand: 'Rat Rig', kinematics: 'hybrid-corexy-idex', drivers: 9, inLibrary: true });
    expect(printers[0]!.sizes.map((s) => s.id)).toEqual(['300', '500']);
    expect(failed).toEqual([{ file: 'configuration/printers/bad/printer-definition.json', reason: 'sizes is not an object' }]);
  });

  it('finds the picture files the cards ask for', () => {
    expect(pictureFile('printer', 'v-core-4-idex', FILES)).toBe('configuration/printers/v-core-4-idex/v-core-4-idex.png');
    expect(pictureFile('board', 'btt-octopus-pro-h723-11', FILES)).toBe('configuration/boards/btt-octopus-pro-h723-11/board.webp');
    expect(pictureFile('board', 'btt-ebb36-12', FILES)).toBeUndefined();
    expect(pictureFile('board', 'btt-sb-2209-10-stm', FILES)).toBe('configuration/boards/btt-sb-2209-10-stm32/board.png');
    expect(pictureFile('board', '../etc', FILES)).toBeUndefined();
  });

  it('marks "found on this Pi" from Moonraker\'s serial list and gives every board its library folder (T7, Q56 ends)', () => {
    const { boards } = boardsFromFiles(FILES);
    expect(boards.find((b) => b.id === 'btt-sb-2209-10-stm')!.path).toBe('/library/boards/btt-sb-2209-10-stm32/');
    const serial = {
      serial_devices: [
        { path_by_id: '/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00' },
        { path_by_id: '/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-sb-2209-10-stm-t0-if00' },
        { path_by_id: '/dev/serial/by-id/usb-Klipper_stm32f446xx_400032000F51313133353932-if00' },
        { path_by_id: '/dev/serial/by-id/usb-Beacon_Beacon_RevH_ABC-if00' },
      ],
    };
    const r = foundOnPi(boards, serial);
    const o = r.boards.find((b) => b.id === 'btt-octopus-pro-h723-11')!;
    expect(o.detected).toBe(true);
    expect(o.drivers).toBe(8);
    expect(r.boards.find((b) => b.id === 'btt-sb-2209-10-stm')!.detected).toBe(false);
    expect(r.unknown).toEqual([{ path: '/dev/serial/by-id/usb-Klipper_stm32f446xx_400032000F51313133353932-if00', chip: 'stm32f446' }]);
    expect(foundOnPi(boards, null).unknown).toEqual([]);
  });
});

describe('boardDocFile (T9: manuals and wiring drawings)', () => {
  it('finds the manual and the wiring diagram by board id', () => {
    expect(boardDocFile('manual', 'btt-octopus-pro-h723-11', FILES)).toBe('configuration/boards/btt-octopus-pro-h723-11/manual.pdf');
    expect(boardDocFile('wiring', 'btt-octopus-pro-h723-11', FILES)).toBe('configuration/boards/btt-octopus-pro-h723-11/wiring.drawio.svg');
  });
  it('none for a board without one, an unknown board or a bad id', () => {
    expect(boardDocFile('manual', 'btt-ebb36-12', FILES)).toBeUndefined();
    expect(boardDocFile('manual', 'nope', FILES)).toBeUndefined();
    expect(boardDocFile('manual', '../x', FILES)).toBeUndefined();
  });
});

// Q523: the real library/.
describe('our library', () => {
  it('every board, printer and picture is there and passes our checks', () => {
    const { boards, failed } = boardsFromFiles(LIB);
    expect([...failed, ...printersFromFiles(LIB).failed]).toEqual([]);
    expect(boards.length).toBeGreaterThanOrEqual(50);
    expect(boards.every((b) => !!b.chip && b.path === `/library/boards/${b.id}/`)).toBe(true);
    for (const { id } of boards)
      for (const f of [pictureFile('board', id, LIB), pictureFile('dfu', id, LIB), boardDocFile('manual', id, LIB), boardDocFile('wiring', id, LIB)])
        if (f) expect(existsSync(path.join(LIBRARY, f.replace('configuration/', ''))), f).toBe(true);
  });
  it('the same 19 printers, each with its picture, motor directions and starting heater values', () => {
    const { printers } = printersFromFiles(LIB);
    expect(printers.map((p) => p.id)).toEqual([
      'micron-plus', 'prusa-mini', 'prusa-mk3s', 'v-chonk', 'v-chonk-3z', 'v-core-3', 'v-core-3-hybrid', 'v-core-3-idex', 'v-core-4', 'v-core-4-1', 'v-core-4-1-hybrid',
      'v-core-4-1-idex', 'v-core-4-hybrid', 'v-core-4-idex', 'v-core-pro', 'v-minion', 'voron-trident', 'voron-v01', 'voron-v24',
    ]);
    for (const { id } of printers) {
      const f = printerFrame(LIB, id)!;
      for (const a of ['x', 'y', 'z']) expect(typeof f.axes[a]?.inverted, `${id} ${a}`).toBe('boolean');
      expect(f.heaters?.bed && f.heaters.extruder, id).toBeTruthy();
      expect(existsSync(path.join(LIBRARY, pictureFile('printer', id, LIB)!.replace('configuration/', ''))), id).toBe(true);
    }
  });
});
