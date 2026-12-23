// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it, vi } from 'vitest';

// Units come only from our library (Raven Profiler); tests use stand-ins.
vi.mock('../src/library-mmus.js', () => import('./fixtures/library-mmus.js'));
import {
  isAddonSerial,
  controllerBoards,
  addBoard,
  addonPrepBoards,
  flashesForBus,
  boardWho,
  roleLabel,
  addToolboard,
  defaultBus,
  defaultWires,
  flashRequest,
  flashError,
  boardsFromDefs,
  foundOnPi,
  mergeRows,
  rowsFromScan,
  methodPlan,
  nowLine,
  prepBoards,
  shortVersion,
  upToDate,
  type ControllerRow,
  type EngineCaps,
  type ToolRow,
  BASE_CAPS,
} from '../src/index.js';
import { BOARDS } from './library.js';

const boards = BOARDS;
const byId = (id: string) => boards.find((b) => b.id === id)!;
const FULL: EngineCaps = { canFlash: true, toolboardFlash: true };
const w = defaultWires();
const found: ControllerRow = { key: 'f:btt-octopus-pro-h723-11', kind: 'found', board: byId('btt-octopus-pro-h723-11'), role: 'main' };
const ebbCan: ToolRow = { key: 'n:61755fe321ac', kind: 'chip', bus: 'CAN', uuid: '61755fe321ac', board: byId('btt-ebb36-12'), role: 'T0' };
const versions = { pi: 'v0.13.0-699-gc707dd192', mcus: { mcu: 'v0.12.0-85-gd785b396' } };

describe('board preparation', () => {
  it('reads DFU steps and the board folder from the engine', () => {
    expect(byId('btt-octopus-pro-h723-11').dfu?.jumper).toBe(true);
    expect(byId('btt-ebb36-12').dfu?.steps[2]).toMatch(/hold the BOOT button/i);
    expect(byId('btt-skrat-10').path).toMatch(/^\/library\/boards\/btt-skrat-10\/$/);
  });

  it('lists main board, then the toolboard on each toolhead; a toolhead wired to the main board has none', () => {
    const idex = ['T0', 'T1'] as const;
    let tools = addToolboard([ebbCan], byId('btt-ebb36-12'), [...idex], w);
    let list = prepBoards([found], tools, w, [...idex], versions);
    expect(list.map((b) => [b.name, b.role, b.head, b.cur])).toEqual([
      ['BTT Octopus Pro H723 V1.1', 'main', undefined, 'usb'],
      ['BTT EBB36 v1.2', 'tool', 'T0', 'can'],
      ['BTT EBB36 v1.2', 'tool', 'T1', 'new'],
    ]);
    list = prepBoards([found], tools, { T0: 'board', T1: 'main' }, [...idex], versions);
    expect(list).toHaveLength(2);
    expect(nowLine(list[0]!)).toBe('Klipper v0.12.0-85 on USB');
    expect(upToDate(list[0]!, versions)).toBe(false);
    expect(shortVersion(versions.pi)).toBe('v0.13.0-699');
    tools = [];
  });

  it('a board Klipper isn’t connected to takes the version read from it by its USB name (500, 2026-12-12)', () => {
    const ebbUsb: ToolRow = { key: 'f:ebb-t0', kind: 'found', bus: 'USB', board: byId('btt-ebb36-12'), role: 'T0' };
    const v = { pi: 'v0.14.0-17-g9ef7a5b01', mcus: {}, usb: { 'btt-octopus-pro-h723-11': 'v0.14.0-17-g9ef7a5b01', 'btt-ebb36-12-t0': 'v0.14.0-8-gf7e0207c4' } };
    const [main, t0] = prepBoards([found], [ebbUsb], w, ['T0'], v);
    expect(upToDate(main!, v)).toBe(true);
    expect(nowLine(t0!)).toBe('Klipper v0.14.0-8 on USB');
    expect(upToDate(t0!, v)).toBe(false);
    // Klipper's own answer wins over the USB read; a CAN board is never read by USB name
    expect(prepBoards([found], [], w, ['T0'], { ...v, mcus: { mcu: 'v0.12.0-85-gd785b396' } })[0]!.now).toBe('v0.12.0-85-gd785b396');
    expect(prepBoards([], [{ ...ebbCan, kind: 'found' }], w, ['T0'], { ...v, usb: { 'btt-ebb36-12-t0': 'x' } })[0]!.now).toBeUndefined();
  });

  it('flashes an STM32 board running Klipper automatically even when its data says manual (Octopus Pro F429)', () => {
    const [main] = prepBoards([found], [], w, ['T0'], versions);
    const manual = { ...main!, board: { ...main!.board, autoFlash: false, chip: 'stm32f429' } };
    expect(methodPlan(manual, 'USB', FULL).methods).toContain('auto');
    expect(methodPlan({ ...manual, cur: 'new' }, 'USB', FULL).methods).not.toContain('auto');
    expect(methodPlan({ ...manual, board: { ...manual.board, chip: 'lpc1768' } }, 'USB', FULL).methods).not.toContain('auto');
  });

  it('follows the design table: Automatic first, then DFU / BOOT, SD card last', () => {
    const [main, t0, t1] = prepBoards([found], addToolboard([ebbCan], byId('btt-ebb36-12'), ['T0', 'T1'], w), w, ['T0', 'T1'], versions);
    expect(methodPlan(main!, 'USB', FULL)).toMatchObject({ methods: ['auto', 'dfu', 'sd'], best: 'auto', katapult: false });
    expect(methodPlan(t0!, 'CAN', FULL, 1000000)).toMatchObject({ methods: ['can', 'dfu'], best: 'can' });
    const n = methodPlan(t1!, 'CAN', FULL, 1000000);
    expect(n).toMatchObject({ methods: ['dfu'], best: 'dfu', katapult: true });
    expect(n.off.sd).toBe('The EBB36 v1.2 has no SD card slot.');
    expect(n.off.can).toMatch(/first flash is in DFU mode/);
    expect(defaultBus(t1!, true)).toBe('CAN');
    expect(defaultBus(t1!, false)).toBe('USB');
  });

  it('a new main board needs DFU or the SD card; an RP2040 toolboard gets BOOT mode', () => {
    const rows = addBoard([], byId('btt-manta-m8p-20'));
    const [m] = prepBoards(rows, [], w, ['T0'], versions);
    expect(methodPlan(m!, 'USB', FULL)).toMatchObject({ methods: ['dfu', 'sd'], best: 'dfu' });
    const [rp] = prepBoards([], addToolboard([], byId('btt-sb-2209-10-rp'), ['T0'], w), w, ['T0'], versions);
    expect(methodPlan(rp!, 'USB', FULL).methods).toEqual(['boot']);
  });

  it('the stock engine: no CAN flashing, no toolboards; greyed with the reason', () => {
    const [main, t0] = prepBoards([found], [ebbCan], w, ['T0'], versions);
    expect(methodPlan(main!, 'USB', BASE_CAPS).best).toBe('auto');
    const t = methodPlan(t0!, 'CAN', BASE_CAPS);
    expect(t.methods).toEqual([]);
    expect(t.best).toBeUndefined();
    expect(t.off.can).toMatch(/toolhead number|CAN/);
  });

  it('toolboards are flashed by tool number (the flasher finds the board by its USB name)', () => {
    const tools = addToolboard([ebbCan], byId('btt-ebb36-12'), ['T0', 'T1'], w);
    const list = prepBoards([found], tools, w, ['T0', 'T1'], versions);
    expect(list.map((b) => flashRequest(b, 'auto', 'USB'))).toEqual([{ method: 'auto' }, { toolNumber: 0, method: 'auto' }, { toolNumber: 1, method: 'auto' }]);
  });

  it('splits the engine’s flash error into a reason and its output (bench, 2026-12-05)', () => {
    const out =
      "Error invoking remote method 'engine-flash': Error: Could not flash firmware to SKRat v1.0: \n\n An error occured while attempting to run script: \nRunning board script /home/pi/printer_data/config/RatOS/boards/btt-skrat-10/flash.sh\n\n/home/pi/klipper /home/pi/ratos-configurator/src\nFlashing failed.\n/home/pi/ratos-configurator/src\n\n: An error occured while attempting to run script: \nRunning board script /home/pi/printer_data/config/RatOS/boards/btt-skrat-10/flash.sh\n\n/home/pi/klipper /home/pi/ratos-configurator/src\nFlashing failed.\n/home/pi/ratos-configurator/src\n\n";
    expect(flashError(out)).toEqual({
      reason: 'Could not flash firmware to SKRat v1.0',
      output: ['An error occured while attempting to run script:', 'Running board script /home/pi/printer_data/config/RatOS/boards/btt-skrat-10/flash.sh', 'Flashing failed.'],
    });
  });

  it('a missing /dev/RatOS name says to restart the Pi (500 IDEX, 2026-12-06)', () => {
    const r = flashError("Error invoking remote method 'engine-flash': Error: The path /dev/RatOS/btt-octopus-pro-h723-11 does not exist.");
    expect(r.reason).toContain('/dev/RatOS/btt-octopus-pro-h723-11');
    expect(r.reason).toContain('Restart the Pi');
    expect(r.output).toEqual([]);
  });
});

describe('boards inside MMU/MCU units (library profiles)', () => {
  const units = [{ type: 'acme-twin' }, { type: 'acme-rack' }, { type: 'acme-twin' }, { type: 'vivid' }];
  const v = { pi: 'v0.13.0-699-gc707dd192', mcus: { twin: 'v0.12.0-85-gd785b396', twinbuf_3: 'v0.13.0-699-gc707dd192' } };
  const L = addonPrepBoards(units, v);
  it('every board the unit profile names, numbered by unit; unknown units bring none', () => {
    expect(L.map((b) => b.key)).toEqual(['acme-twin1-twin', 'acme-twin1-twinbuf', 'acme-rack2-rack', 'acme-twin3-twin', 'acme-twin3-twinbuf']);
    expect(L.map((b) => b.unit)).toEqual([0, 0, 1, 2, 2]);
    expect(L.map(roleLabel)).toEqual(['MMU · Twin 1 · acme-twin-main', 'MMU · Twin 1 · acme-twin-buffer', 'MMU · Rack 2', 'MMU · Twin 3 · acme-twin-main', 'MMU · Twin 3 · acme-twin-buffer']);
  });
  it('each row names its Klipper section (unit 2+ gets _N), which the flash request carries', () => {
    expect(L.map((b) => b.mcu)).toEqual(['twin', 'twinbuf', 'rack_2', 'twin_3', 'twinbuf_3']);
    expect(boardWho(L[4]!)).toEqual({ mcuName: 'twinbuf_3' });
  });
  it('reads versions by the Klipper names', () => {
    expect(L[0]!.now).toBe('v0.12.0-85-gd785b396');
    expect(L[4]!.now).toBe('v0.13.0-699-gc707dd192');
    expect(upToDate(L[4]!, v)).toBe(true);
    expect(nowLine(L[1]!)).toMatch(/on USB/);
  });
  it('USB only; greyed with the reason while the library has no such board', () => {
    const p = methodPlan(L[0]!, 'USB', FULL);
    expect(p.methods).toEqual([]);
    expect(p.best).toBeUndefined();
    expect(L[0]!.canT).toBe(false);
  });
});

describe('flashesForBus', () => {
  it('a finished flash only counts for the bus it was built for; the rest stays', () => {
    const s = { main: { st: 'done' }, t0: { st: 'done', bus: 'CAN' as const }, t1: { st: 'err' } };
    expect(flashesForBus(s, [{ key: 'main', want: 'USB' }, { key: 't0', want: 'CAN' }, { key: 't1', want: 'CAN' }])).toBe(s);
    expect(Object.keys(flashesForBus(s, [{ key: 'main', want: 'CAN' }, { key: 't0', want: 'CAN' }]))).toEqual(['t0', 't1']);
    expect(Object.keys(flashesForBus(s, [{ key: 'main', want: 'USB' }, { key: 't0', want: 'USB' }]))).toEqual(['main', 't1']);
  });
});


describe('unit boards from our library', () => {
  const engine = boardsFromDefs([
    { id: 'acme-twin-main', name: 'Twin board', manufacturer: 'ACME', driverCount: 2, isAddonBoard: true, usbName: 'twin', flashScript: 'flash.sh', path: '/x/boards/acme-twin-main/' },
    { id: 'acme-twin-buffer', name: 'Twin buffer', manufacturer: 'ACME', driverCount: 0, isAddonBoard: true, usbName: 'twinbuf', flashScript: 'flash.sh', path: '/x/boards/acme-twin-buffer/' },
  ]);
  it('takes the board and its path from the library, so automatic flashing over USB opens up', () => {
    const L = addonPrepBoards([{ type: 'acme-twin' }], { mcus: {} }, engine);
    expect(L.map((b) => b.name)).toEqual(['ACME Twin board', 'ACME Twin buffer']);
    expect(L[0]!.board.path).toBe('/x/boards/acme-twin-main/');
    expect(methodPlan(L[0]!, 'USB', FULL).methods).toContain('auto');
    expect(methodPlan(L[1]!, 'USB', FULL).best).toBe('auto');
    // USB only, and "found" only when the scan saw that many of them.
    expect(methodPlan(L[0]!, 'USB', FULL).methods).toEqual(['auto']);
    const two = addonPrepBoards([{ type: 'acme-twin' }, { type: 'acme-twin' }], { mcus: {} }, engine, ['/dev/serial/by-id/usb-Klipper_stm32g0b1xx_twin_13002E000F504B4633373520-if00']);
    expect(two.map((b) => b.onUsb)).toEqual([true, false, false, false]);
    expect(nowLine(two[1]!)).toBe('not found on the Pi’s USB');
  });
  it('a board with the unit’s own name is its main board and shows the unit’s photo', () => {
    const named = engine.map((b) => (b.id === 'acme-twin-main' ? { ...b, name: 'Twin' } : b));
    const L = addonPrepBoards([{ type: 'acme-twin' }], { mcus: {} }, named);
    expect(L.map((b) => b.name)).toEqual(['ACME Twin main board', 'ACME Twin buffer']);
    expect(roleLabel(L[0]!)).toBe('MMU · Twin 1 · main board');
    expect(L.map((b) => b.picOf)).toEqual(['acme-twin', undefined]);
  });
  it('unit boards never show in the libraries or as unknown chips (by their USB name)', () => {
    expect(controllerBoards(engine)).toEqual([]);
    expect(isAddonSerial('/dev/serial/by-id/usb-Klipper_stm32g0b1xx_twin_13002E000F504B4633373520-if00', engine)).toBe(true);
    expect(isAddonSerial('/dev/serial/by-id/usb-Klipper_stm32f042x6_twinbuf-if00', engine)).toBe(true);
    expect(isAddonSerial('/dev/serial/by-id/usb-Klipper_stm32g0b1xx_vivid_13002E000F504B4633373520-if00', engine)).toBe(false);
    expect(isAddonSerial('/dev/serial/by-id/usb-Klipper_stm32h723xx_2A0034001951313236343430-if00', engine)).toBe(false);
  });
});

describe('toolNumberOf (fork plan 4.4)', () => {
  it('toolboards get their tool number, other boards none', async () => {
    const { toolNumberOf } = await import('../src/prep.js');
    const base = { key: 'k', board: { id: 'x' }, name: 'X', found: 'USB', cur: 'usb', rp2040: false, sdSlot: false, canT: true } as never as import('../src/prep.js').PrepBoard;
    expect(toolNumberOf({ ...base, role: 'tool', head: 'T0' })).toBe(0);
    expect(toolNumberOf({ ...base, role: 'tool', head: 'T1' })).toBe(1);
    expect(toolNumberOf({ ...base, role: 'main' })).toBeUndefined();
  });
});

describe('extra main boards (fork plan 3.1)', () => {
  it('main boards 2–4 get their number and boardNumber in the flash request', () => {
    const second = { ...found, key: 'f:2', role: 'extra' as const };
    const third = { ...found, key: 'f:3', role: 'extra' as const };
    const [main, b2, b3] = prepBoards([second, found, third], [], w, ['T0'], { ...versions, mcus: { ...versions.mcus, board2: 'v0.12.0-85' } });
    expect([main!.number, b2!.number, b3!.number]).toEqual([undefined, 2, 3]);
    expect(b2!.now).toBe('v0.12.0-85');
    expect(flashRequest(b3!, 'auto', 'USB')).toEqual({ boardNumber: 3, method: 'auto' });
    expect(flashRequest(main!, 'auto', 'USB')).toEqual({ method: 'auto' });
  });
});

describe('CAN flashing (fork plan 4.2)', () => {
  const [main, t0, t1] = prepBoards([found], addToolboard([ebbCan], byId('btt-ebb36-12'), ['T0', 'T1'], w), w, ['T0', 'T1'], versions);
  it('reads the CAN facts from the engine', () => {
    expect(byId('btt-ebb36-12').can).toEqual({ pins: 'PB0_PB1', bridge: false, katapult: true });
    expect(byId('btt-skrat-10').can).toEqual({ pins: 'PD0_PD1', bridge: false, katapult: true });
    expect(byId('ldo-leviathan-12').can).toEqual({ pins: 'PB12_PB13', bridge: true, katapult: true });
    expect(byId('btt-octopus-pro-h723-11').can).toBeUndefined();
  });
  it('a main board without CAN pins in its data stays on USB, with the reason', () => {
    expect(main!.canT).toBe(false);
    expect(main!.canWhy).toMatch(/no CAN pins/);
  });
  it('no bitrate on the Pi: every CAN method greyed with the reason', () => {
    const p = methodPlan(t0!, 'CAN', FULL, null);
    expect(p.methods).toEqual([]);
    expect(p.why).toMatch(/bitrate/);
  });
  it('the flash request: over CAN with the UUID, DFU for CAN looks for the new UUID', () => {
    expect(flashRequest(t0!, 'can', 'CAN', 1000000)).toEqual({ toolNumber: 0, method: 'can', canBitrate: 1000000, uuid: '61755fe321ac' });
    expect(flashRequest(t1!, 'dfu', 'CAN', 1000000)).toEqual({ toolNumber: 1, method: 'dfu', canBitrate: 1000000, findUuid: true });
    expect(flashRequest(main!, 'auto', 'USB', 1000000)).toEqual({ method: 'auto' });
  });
  it('a board on USB moving to CAN gets Katapult with no buttons, DFU mode as the fallback', () => {
    const usbEbb: ToolRow = { key: 'u:ebb', kind: 'found', bus: 'USB', board: byId('btt-ebb36-12'), role: 'T0' };
    const [, t] = prepBoards([found], [usbEbb], w, ['T0'], versions);
    const p = methodPlan(t!, 'CAN', FULL, 1000000);
    expect(p.methods).toEqual(['auto', 'dfu']);
    expect(p.katapult).toBe(true);
    expect(flashRequest(t!, 'auto', 'CAN', 1000000)).toEqual({ toolNumber: 0, method: 'auto', canBitrate: 1000000, findUuid: true });
    // and back: a board that talks CAN has no USB name to be flashed by
    expect(methodPlan(t0!, 'USB', FULL).methods).toEqual(['dfu']);
  });
  it('a USB-to-CAN bridge gets Katapult, over its USB cable', () => {
    const rows = addBoard([], byId('ldo-leviathan-12'));
    const [lev] = prepBoards(rows, [], w, ['T0'], versions);
    expect(lev!.canT).toBe(true);
    const p = methodPlan({ ...lev!, cur: 'usb' }, 'CAN', FULL, 1000000);
    expect(p.methods).not.toContain('can');
    expect(p.katapult).toBe(true);
  });
});


describe('main board on CAN (fork plan 4.1 / 4.2)', () => {
  it('a main board on CAN is flashed by its UUID, over its USB cable', () => {
    const row: ControllerRow = { key: 'u:skrat', kind: 'found', bus: 'CAN', uuid: '0a1b2c3d4e5f', role: 'main', board: byId('btt-skrat-10') };
    const [p] = prepBoards([row], [], w, ['T0'], versions);
    expect([p!.found, p!.cur, p!.uuid]).toEqual(['CAN', 'can', '0a1b2c3d4e5f']);
    expect(methodPlan(p!, 'CAN', { ...FULL, canBridge: true }, 1000000).best).toBe('auto');
  });
});

describe('CAN mode: the main board is the USB-to-CAN bridge (design-comms-mode §3)', () => {
  const skrat: ControllerRow = { key: 'f:btt-skrat-10', kind: 'found', bus: 'CAN', role: 'main', board: byId('btt-skrat-10') };
  const BRIDGE: EngineCaps = { ...FULL, canBridge: true };
  it('a main board found on USB, set to CAN: still on USB now, going to CAN', () => {
    const [p] = prepBoards([skrat], [], w, ['T0'], versions);
    expect([p!.found, p!.cur, p!.want]).toEqual(['USB', 'usb', 'CAN']);
  });
  it('running Klipper on USB: becomes the bridge with no buttons, with Katapult, never over the CAN cable', () => {
    const [p] = prepBoards([skrat], [], w, ['T0'], versions);
    const plan = methodPlan(p!, 'CAN', BRIDGE, 1000000);
    expect(plan.methods).toEqual(['auto', 'dfu', 'sd']);
    expect(plan.katapult).toBe(true);
    expect(flashRequest(p!, 'auto', 'CAN', 1000000)).toEqual({ method: 'auto', canBitrate: 1000000, findUuid: true, bridge: true });
    const [fresh] = prepBoards([{ ...skrat, kind: 'added' }], [], w, ['T0'], versions);
    expect(methodPlan(fresh!, 'CAN', BRIDGE, 1000000).methods).toEqual(['dfu', 'sd']);
    expect(plan.why).toMatch(/USB-to-CAN bridge/);
  });
  it('an engine without canBridge greys it with the reason (boards marked bridge still work)', () => {
    const [p] = prepBoards([skrat], [], w, ['T0'], versions);
    expect(methodPlan(p!, 'CAN', FULL, 1000000).methods).toEqual([]);
    expect(methodPlan(p!, 'CAN', FULL, 1000000).why).toMatch(/SKRat .* can’t be built as the USB-to-CAN bridge/);
    const [lev] = prepBoards(addBoard([], byId('ldo-leviathan-12')).map((r) => ({ ...r, bus: 'CAN' as const })), [], w, ['T0'], versions);
    expect(methodPlan(lev!, 'CAN', FULL, 1000000).methods).toContain('dfu');
  });
  it('the request asks for the bridge and reads its UUID, skipping the toolboards’ UUIDs', () => {
    const [p, t] = prepBoards([skrat], [ebbCan], w, ['T0'], versions);
    expect(flashRequest(p!, 'dfu', 'CAN', 1000000, [t!.uuid, p!.uuid])).toEqual({ method: 'dfu', canBitrate: 1000000, findUuid: true, bridge: true, skip: ['61755fe321ac'] });
    expect(flashRequest(p!, 'dfu', 'USB', 1000000)).toEqual({ method: 'dfu' });
  });
  it('already the bridge (UUID under [mcu]): updated with no buttons, asked by its UUID', () => {
    const [p] = prepBoards([{ ...skrat, uuid: '0a1b2c3d4e5f' }], [], w, ['T0'], versions);
    expect(p!.cur).toBe('can');
    expect(methodPlan(p!, 'CAN', BRIDGE, 1000000).methods).toEqual(['auto', 'dfu']);
    expect(flashRequest(p!, 'auto', 'CAN', 1000000)).toEqual({ method: 'auto', canBitrate: 1000000, uuid: '0a1b2c3d4e5f', bridge: true });
    // the same when it was added from the library and then flashed for CAN
    const [added] = prepBoards([{ ...skrat, kind: 'added', uuid: '0a1b2c3d4e5f' }], [], w, ['T0'], versions);
    expect([added!.cur, methodPlan(added!, 'CAN', BRIDGE, 1000000).best]).toEqual(['can', 'auto']);
  });
});

describe('nowLine for the bridge', () => {
  it('a main board on CAN is the bridge, not Katapult', () => {
    const skrat: ControllerRow = { key: 'f:s', kind: 'found', bus: 'CAN', uuid: '0a1b2c3d4e5f', role: 'main', board: byId('btt-skrat-10') };
    const [p, t] = prepBoards([skrat], [ebbCan], w, ['T0'], versions);
    expect(nowLine(p!)).toBe('Klipper v0.12.0-85 · USB-to-CAN bridge');
    expect(nowLine(t!)).toMatch(/Katapult, on CAN/);
  });
});

describe('Q574: RP2040 on CAN', () => {
  const rp = (can: object, cur = 'new', uuid?: string) =>
    ({ key: 'k', board: { id: 'x', name: 'X', chip: 'rp2040', path: '/b/x/', autoFlash: true, can: { pins: 'gpio1_gpio0', bridge: false, katapult: true, ...can } }, name: 'X', role: 'tool', head: 'T0', found: 'CAN', cur, want: 'CAN', rp2040: true, sdSlot: false, canT: true, uuid }) as never as import('../src/prep.js').PrepBoard;
  it('shipped with Katapult at the bus’s bitrate: over the CAN cable right away, the app finds it', () => {
    const b = rp({ shipped: 1000000 });
    expect(methodPlan(b, 'CAN', FULL, 1000000)).toMatchObject({ methods: ['can', 'boot'], best: 'can', katapult: false });
    expect(flashRequest(b, 'can', 'CAN', 1000000, ['aaaaaaaaaaaa'])).toEqual({ toolNumber: 0, method: 'can', canBitrate: 1000000, findUuid: true, skip: ['aaaaaaaaaaaa'] });
  });
  it('another bitrate, or not shipped with it: BOOT mode first, CAN stays pickable', () => {
    expect(methodPlan(rp({ shipped: 1000000 }), 'CAN', FULL, 500000)).toMatchObject({ methods: ['boot', 'can'], best: 'boot', why: expect.stringMatching(/1000 kbit.*500 kbit/) });
    expect(methodPlan(rp({}), 'CAN', FULL, 1000000)).toMatchObject({ best: 'boot', katapult: true });
    expect(methodPlan(rp({}, 'usb'), 'CAN', FULL, 1000000).methods).toEqual(['boot']);
  });
  it('once it’s on CAN: as every other CAN board', () => {
    expect(methodPlan(rp({}, 'can', 'bbbbbbbbbbbb'), 'CAN', FULL, 1000000)).toMatchObject({ methods: ['can', 'boot'], best: 'can' });
  });
});

describe('a board waiting in its bootloader (300, 2026-12-19: usb-CanBoot_… showed as a new board and asked for DFU)', () => {
  const P = '/dev/serial/by-id/usb-CanBoot_stm32f429xx_330019000851313133353932-if00';
  const octo = byId('btt-octopus-pro-429');
  const scanOf = (...paths: string[]) => ({ ...foundOnPi(boards, { serial_devices: paths.map((path_by_id) => ({ path_by_id })) }), at: '' });
  const prep = (rows: ControllerRow[], scan: ReturnType<typeof scanOf>) => prepBoards(rows, [], w, ['T0'], versions, scan.unknown);

  it('the scan sees it, by its old and its new name', () => {
    expect(scanOf(P).unknown).toEqual([{ path: P, chip: 'stm32f429', waiting: true }]);
    expect(scanOf(P.replace('CanBoot', 'katapult')).unknown[0]).toMatchObject({ chip: 'stm32f429', waiting: true });
  });
  it('the board you added keeps one row, says it waits and is flashed over USB', () => {
    const scan = scanOf(P);
    const rows = mergeRows(addBoard([], octo), rowsFromScan(scan));
    expect(rows).toMatchObject([{ key: 'a:btt-octopus-pro-429', kind: 'added', role: 'main', device: { path: P } }]);
    const [b] = prep(rows, scan);
    expect(nowLine(b!)).toBe('waiting in its bootloader');
    const plan = methodPlan(b!, 'USB', FULL);
    expect(plan).toMatchObject({ best: 'auto', methods: ['auto', 'dfu', 'sd'] });
    expect(plan.why).toMatch(/^Waiting in its bootloader/);
    expect(flashRequest(b!, 'auto', 'USB')).toEqual({ method: 'auto' });
  });
  it('a board found before that now waits stays; once it is gone or runs Klipper again it no longer waits', () => {
    const K = P.replace(/usb-.*/, 'usb-Klipper_stm32f429xx_btt-octopus-pro-429-if00');
    const before = rowsFromScan(scanOf(K));
    const waits = mergeRows(before, rowsFromScan(scanOf(P)));
    expect(waits).toMatchObject([{ key: 'f:btt-octopus-pro-429', role: 'main', device: { waiting: true } }]);
    expect(prep(waits, scanOf(P))[0]).toMatchObject({ cur: 'new', waiting: true });
    const back = mergeRows(waits, rowsFromScan(scanOf(K)));
    expect(back).toHaveLength(1);
    expect(back[0]!.device?.waiting).toBeUndefined();
    expect(prep(back, scanOf(K))[0]).toMatchObject({ cur: 'usb' });
    const gone = mergeRows(mergeRows(addBoard([], octo), rowsFromScan(scanOf(P))), rowsFromScan(scanOf()));
    expect(gone[0]!.device).toBeUndefined();
    expect(methodPlan(prep(gone, scanOf())[0]!, 'USB', FULL).best).toBe('dfu');
  });
  it('not added yet: a row with its chip, and it waits once you pick the board', () => {
    const rows = rowsFromScan(scanOf(P));
    expect(rows).toMatchObject([{ kind: 'chip', device: { chip: 'stm32f429', waiting: true } }]);
    expect(prep([{ ...rows[0]!, board: octo }], scanOf(P))[0]).toMatchObject({ waiting: true });
  });
  it('never guesses: another chip, or two waiting with the same chip, is not this board', () => {
    const two = scanOf(P, P.replace('330019', '440019'));
    expect(mergeRows(addBoard([], octo), rowsFromScan(two))).toHaveLength(3);
    expect(prep(addBoard([], octo), two)[0]!.waiting).toBeUndefined();
    expect(prep(addBoard([], octo), scanOf(P.replace('f429xx', 'h723xx')))[0]!.waiting).toBeUndefined();
  });
  it('a USB toolboard waits too; an RP2040 keeps BOOT mode', () => {
    const E = P.replace('stm32f429xx', 'stm32g0b1xx');
    const ebb: ToolRow = { key: 'a:e', kind: 'added', bus: 'USB', board: byId('btt-ebb36-12'), role: 'T0' };
    expect(methodPlan(prepBoards([found], [ebb], w, ['T0'], versions, scanOf(E).unknown)[1]!, 'USB', FULL).best).toBe('auto');
    const rp: ToolRow = { ...ebb, board: byId('btt-sb-2209-10-rp') };
    expect(methodPlan(prepBoards([found], [rp], w, ['T0'], versions, scanOf(P.replace('stm32f429xx', 'rp2040')).unknown)[1]!, 'USB', FULL).best).toBe('boot');
  });
});
