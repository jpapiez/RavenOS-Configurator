// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultSockets, guideSlots, handEdited, motorMapLabel, printerSockets, withSockets } from '../src/wiring.js';
import { ravenFiles, type RavenSaveState } from '../src/config-save.js';
import { buildChecks, unconfirmed } from '../src/build-check.js';
import { SAVE_CONFIG_MARK } from '../src/gone-parts.js';
import { slotLookup } from '../src/config-writer.js';
import { fromPrinterDefaults, optionsFrom } from '../src/hardware.js';
import { hwDefaultsFromData, hwListsFromData } from '../src/hw-lists.js';
import { cpapPinFrom, libraryFanChoice } from '../src/fan-profiles.js';
import { motorsFromDefaults } from '../src/motion.js';
import { FILES } from './library.js';

const FX = path.join(__dirname, 'fixtures', 'same-output');
const V24 = JSON.parse(fs.readFileSync(path.join(FX, 'voron-v24.state.json'), 'utf8')) as RavenSaveState;
const defaults = (id: string) => JSON.parse(FILES[`configuration/printers/${id}/printer-definition.json`]!).defaults;
const AXES = ['x', 'y', 'z', 'z1', 'z2', 'z3', 'extruder'];

describe('build-guide sockets', () => {
  it('switching maps moves only main-board sockets: currents and toolboard motors stay', () => {
    const boards = [{ name: 'Octopus', voltages: [24], slots: [] }];
    const motors = V24.motors.map((m) => (m.axis === 'z' ? { ...m, current: 1.23 } : m));
    const out = withSockets(motors, guideSlots(defaults('voron-v24'), 'btt-octopus-11', AXES)!, boards);
    expect(out.map((m) => m.slot)).toEqual(motors.map((m) => ({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR2', z1: 'MOTOR3', z2: 'MOTOR4', z3: 'MOTOR5', extruder: 'MOTOR6' })[m.axis as 'x']));
    expect(out.find((m) => m.axis === 'z')!.current).toBe(1.23);
    expect(withSockets([{ ...motors[0]!, slot: 'toolboard', axis: 'extruder' }], { extruder: 'MOTOR6' }, boards)[0]!.slot).toBe('toolboard');
  });
  it('V2.4 on an Octopus and a Kraken, V0.1 on a Manta M4P; none for a board the guide doesn’t cover', () => {
    expect(guideSlots(defaults('voron-v24'), 'btt-octopus-11', AXES)).toEqual({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR2', z1: 'MOTOR3', z2: 'MOTOR4', z3: 'MOTOR5', extruder: 'MOTOR6' });
    expect(guideSlots(defaults('voron-v24'), 'btt-kraken', ['z', 'extruder'])).toEqual({ z: 'MOTOR4', extruder: 'MOTOR2' });
    expect(guideSlots(defaults('voron-v01'), 'btt-manta-m4p', ['x', 'y', 'z', 'extruder'])).toEqual({ x: 'MOTOR0', y: 'MOTOR1', z: 'MOTOR2', extruder: 'MOTOR3' });
    expect(guideSlots(defaults('voron-v24'), 'btt-skr-14', AXES)).toBeNull();
    expect(guideSlots(defaults('voron-v01'), 'btt-manta-m4p', ['x', 'z1'])).toBeNull();
    expect(guideSlots(defaults('v-core-4'), 'btt-octopus-11', AXES)).toBeNull();
  });
  it('every guide socket is one of its board’s sockets', () => {
    for (const id of ['voron-v24', 'voron-trident', 'voron-v01'])
      for (const [board, slots] of Object.entries(defaults(id).guideWiring.boards as Record<string, Record<string, string>>)) {
        const def = JSON.parse(FILES[`configuration/boards/${board}/board-definition.json`]!);
        for (const s of Object.values(slots)) expect(def.motorSlots[s], `${id} ${board} ${s}`).toBeTruthy();
      }
  });
});

describe('the sockets in the printer’s running config', () => {
  const ravenos = {
    'board_pins btt-octopus-11': { aliases: '\nx_step_pin=PF13, z0_step_pin=PC13,\nz1_step_pin=PE2, e_step_pin=PF11' },
    'board_pins toolboard_t0': { mcu: 'toolboard_t0', aliases: '\ne_step_pin=PD0' },
    stepper_x: { step_pin: 'x_step_pin' },
    stepper_z: { step_pin: 'z0_step_pin' },
    stepper_z1: { step_pin: '!z1_step_pin' },
    extruder: { step_pin: 'e_step_pin' },
  };
  it('through [board_pins] names (RavenOS) and as raw pins', () => {
    expect(printerSockets(FILES, 'btt-octopus-11', ravenos, ['x', 'z', 'z1', 'extruder'])).toEqual({ slots: { x: 'MOTOR0', z: 'MOTOR5', z1: 'MOTOR6', extruder: 'MOTOR2' } });
    const raw = { stepper_x: { step_pin: 'PF13' }, stepper_z: { step_pin: 'mcu:pf9' } };
    expect(printerSockets(FILES, 'btt-octopus-11', raw, ['x', 'z'])).toEqual({ slots: { x: 'MOTOR0', z: 'MOTOR4' } });
  });
  it('per motor: a toolboard motor is left out, an unknown or missing one is yours to pick; "none" only for a config Klipper read without [stepper_x]', () => {
    expect(printerSockets(FILES, 'btt-octopus-11', { ...ravenos, extruder: { step_pin: 'toolboard_t0:e_step_pin' } }, ['x', 'z', 'extruder'])).toEqual({ slots: { x: 'MOTOR0', z: 'MOTOR5' } });
    expect(printerSockets(FILES, 'btt-octopus-11', { ...ravenos, stepper_z: { step_pin: 'PZ9' } }, ['x', 'y', 'z'])).toEqual({ slots: { x: 'MOTOR0', y: null, z: null } });
    expect(printerSockets(FILES, 'btt-octopus-11', { stepper_x: { step_pin: 'PZ9' } }, ['x'])).toBeNull();
    expect(printerSockets(FILES, 'btt-octopus-11', { mcu: { serial: '/dev/x' }, printer: { kinematics: 'none' } }, ['x'])).toBe('none');
    // Klipper's {} after a config it couldn't read: nothing to go by, so not a new install
    expect(printerSockets(FILES, 'btt-octopus-11', {}, ['x'])).toBeNull();
  });
  it('a new install gets the guide; an existing printer keeps its own or the board’s map, never the guide', () => {
    const guide = { x: 'MOTOR0', z: 'MOTOR2' };
    const board = slotLookup(FILES, 'btt-octopus-11', ['x', 'z'], false);
    const printer = { slots: { x: 'MOTOR0', z: 'MOTOR7' } };
    expect(defaultSockets({ guide, board, printer: 'none' })).toEqual({ slots: guide, map: 'guide' });
    expect(defaultSockets({ guide, board, printer })).toEqual({ slots: printer.slots, map: 'printer' });
    // a motor the config doesn't place on the main board keeps the board's socket; one it can't place is yours to pick
    expect(defaultSockets({ guide, board, printer: { slots: { x: null } } })).toEqual({ slots: { x: null, z: board.z }, map: 'printer' });
    expect(defaultSockets({ guide, board, printer: null })).toEqual({ slots: board, map: 'board' });
    expect(defaultSockets({ guide, board, printer: undefined })).toEqual({ slots: board, map: 'board' });
    expect(defaultSockets({ guide: null, board, printer: 'none' })).toEqual({ slots: board, map: 'board' });
    expect(motorMapLabel('guide', defaults('voron-v24').guideWiring.source)).toBe('Voron build guide (VoronDesign/Voron-2@7b32e40)');
    expect(motorMapLabel(undefined)).toBe('saved with the board’s default map (RatOS)');
  });
});

describe('Voron V2.4: Z homes on its switch, the probe levels the gantry', () => {
  const write = (hw: Partial<RavenSaveState['hw']>, serials: string[] = []) => {
    const g = ravenFiles({ files: FILES, printer: V24.printer, hw: { ...V24.hw, ...hw }, motors: V24.motors, main: V24.main, toolboards: V24.toolboards, serials, canInterface: V24.canInterface, editable: false, autotune: null }, null, []);
    return g.ravenos.text + g.top.text;
  };
  // RavenOS.cfg and printer.cfg each hold part of a section.
  const sec = (t: string, name: string) => [...t.matchAll(new RegExp(`^\\[${name}\\]\\n((?:(?!\\[).*\\n)*)`, 'gm'))].map((m) => m[1]).join('');
  it('switch: the board’s Z endstop, the guide’s values, RavenOS’s safe home; no [safe_z_home]', () => {
    const t = write({ zHome: 'switch', zSwitchXY: '233.5, 248' });
    const z = sec(t, 'stepper_z');
    expect(z).toContain('endstop_pin: z_endstop_pin');
    expect(z).toMatch(/^position_endstop: -0\.5$/m);
    expect(z).toMatch(/^homing_speed: 8$/m);
    expect(z).toMatch(/^second_homing_speed: 3$/m);
    expect(z).toMatch(/^homing_retract_dist: 3$/m);
    expect(sec(t, 'gcode_macro RavenOS')).toMatch(/variable_safe_home_x: 233\.5\nvariable_safe_home_y: 248/);
    expect(t).not.toContain('[safe_z_home]');
    expect(t).toMatch(/^\[quad_gantry_level\]/m);
    expect(t).not.toContain('probe:z_virtual_endstop');
  });
  it('probe (or no choice): as before', () => {
    expect(write({ zHome: 'probe' })).toBe(write({}));
    expect(sec(write({}), 'stepper_z')).toContain('probe:z_virtual_endstop');
  });
  it('a Cartographer levelling with Z on the switch: the switch keeps the guide’s 3 mm retract (two touches); on the Cartographer, 0', () => {
    const carto = (zHome: 'switch' | 'probe') => {
      const hw = { zHome, zSwitchXY: '233.5,248', heads: V24.hw.heads.map((h, i) => (i === 0 ? { ...h, probe: 'micron-cartographer' } : h)) };
      return sec(write(hw, ['/dev/serial/by-id/usb-cartographer_cartographer_42-if00']), 'stepper_z');
    };
    const onSwitch = carto('switch');
    expect(onSwitch).toContain('endstop_pin: z_endstop_pin');
    expect(onSwitch).toMatch(/^homing_retract_dist: 3$/m);
    expect(onSwitch).not.toMatch(/^homing_retract_dist: 0$/m);
    const onCarto = carto('probe');
    expect(onCarto).toContain('endstop_pin: probe:z_virtual_endstop');
    expect(onCarto).toMatch(/^homing_retract_dist: 0$/m);
  });
  it('the build check refuses a switch without its X,Y and tells you to calibrate with one', () => {
    const probe = (hw: Partial<RavenSaveState['hw']>) => buildChecks(FILES, { ...V24, hw: { ...V24.hw, ...hw } }, write(hw)).find((c) => c.id === 'probe')!;
    expect(probe({ zHome: 'switch' }).wrong).toEqual(['Z homes on a switch: enter where the nozzle sits over it (X,Y) in Hardware.']);
    const ok = probe({ zHome: 'switch', zSwitchXY: '233.5,248' });
    expect(ok.wrong).toBeUndefined();
    expect(ok.lines).toContain('Z homes on a switch with the nozzle at 233.5,248 ([gcode_macro RavenOS] variable_safe_home_x/y) · position_endstop -0.5');
    expect(ok.lines).toContain('Before the first print: run Z_ENDSTOP_CALIBRATE (position_endstop -0.5 is only the build guide’s starting value)');
    // the calibrated Z zero is part of what you confirm: another value reads differently
    const cal = buildChecks(FILES, { ...V24, hw: { ...V24.hw, zHome: 'switch', zSwitchXY: '233.5,248' } }, `${write({ zHome: 'switch', zSwitchXY: '233.5,248' })}\n${SAVE_CONFIG_MARK}\n[stepper_z]\nposition_endstop: 0.812\n`).find((c) => c.id === 'probe')!;
    expect(cal.lines).toContain('Z homes on a switch with the nozzle at 233.5,248 ([gcode_macro RavenOS] variable_safe_home_x/y) · position_endstop 0.812');
    const pe = (v: string) => buildChecks(FILES, { ...V24, hw: { ...V24.hw, zHome: 'switch', zSwitchXY: '233.5,248' } }, `${write({ zHome: 'switch', zSwitchXY: '233.5,248' })}\n[stepper_z]\nposition_endstop:${v}\n`).find((c) => c.id === 'probe')!.wrong;
    expect(pe('')).toEqual([expect.stringMatching(/^Z homes on a switch, but \[stepper_z\] has no position_endstop it can read/)]);
    expect(pe(' 1e999')).toEqual([expect.stringMatching(/has no position_endstop it can read/)]);
    expect(pe(' 0')).toBeUndefined();
  });
  it('the check reads the config as the printer will: a kept safe home or probe endstop, or a spot outside the travel, is refused', () => {
    const hw = { zHome: 'switch' as const, zSwitchXY: '233.5,248' };
    const st = { ...V24, hw: { ...V24.hw, ...hw } };
    const wrong = (text: string) => buildChecks(FILES, st, text).find((c) => c.id === 'probe')!.wrong ?? [];
    const t = write(hw);
    expect(wrong(`${t}\n[gcode_macro RavenOS]\nvariable_safe_home_x: "middle"\n`)[0]).toMatch(/^Z homes on a switch, but \[gcode_macro RavenOS\] variable_safe_home_x\/y on the printer are "middle", 248/);
    expect(wrong(`${t}\n[gcode_macro RavenOS]\nvariable_safe_home_x: 10\n`)[0]).toMatch(/you entered 233\.5,248, but the config on the printer puts the nozzle at 10,248/);
    expect(wrong(`${t}\n[stepper_z]\nendstop_pin: probe:z_virtual_endstop\n`)).toContainEqual(expect.stringMatching(/^You picked a Z switch, but the config on the printer homes Z on the probe/));
    expect(buildChecks(FILES, { ...V24, hw: { ...V24.hw, zHome: 'switch', zSwitchXY: '233.5,900' } }, write({ ...hw, zSwitchXY: '233.5,900' })).find((c) => c.id === 'probe')!.wrong![0]).toMatch(/outside the Y travel/);
  });
  it('back on the probe: a saved position_endstop is ignored by Klipper and stays; one written in the config is refused', () => {
    const wrong = (text: string) => buildChecks(FILES, V24, text).find((c) => c.id === 'probe')!.wrong ?? [];
    expect(wrong(`${write({})}\n${SAVE_CONFIG_MARK}\n[stepper_z]\nposition_endstop: 0.812\n`)).toEqual([]);
    expect(wrong(`${write({})}\n[stepper_z]\nposition_endstop: 0.812\n`)).toContainEqual(expect.stringMatching(/^\[stepper_z\] position_endstop 0\.812 is in the config but Z homes on the probe/));
  });
});

describe('the build check names the socket map and where it differs from the guide', () => {
  const lines = (st: Partial<RavenSaveState>) => buildChecks(FILES, { ...V24, ...st }, '').find((c) => c.id === 'sockets')!.lines;
  it('a save from before maps were kept: RatOS’s map, and the guide’s other sockets', () => {
    const l = lines({});
    expect(l[0]).toBe('Socket map: saved with the board’s default map (RatOS)');
    expect(l[1]).toBe('Voron’s guide puts Z on MOTOR2 (you have MOTOR5), Z1 on MOTOR3 (you have MOTOR6), Z2 on MOTOR4 (you have MOTOR7), Z3 on MOTOR5 (you have MOTOR4), the extruder on MOTOR6 (you have MOTOR2)');
  });
  it('the guide’s map: no differences', () => {
    const g = defaults('voron-v24').guideWiring.boards['btt-octopus-11'];
    const l = lines({ motorMap: 'guide', motors: V24.motors.map((m) => ({ ...m, slot: g[m.axis] })) });
    expect(l[0]).toBe('Socket map: Voron build guide (VoronDesign/Voron-2@7b32e40)');
    expect(l[1]).not.toMatch(/guide puts/);
  });
  it('no line for a printer without a guide on its board’s map', () => {
    expect(lines({ main: { id: 'btt-skr-14' } })[0]).not.toMatch(/Socket map/);
  });
});

describe('Voron printers on Voron’s socket map: the config follows the guide’s pins; other maps stay as they were', () => {
  /** A new setup of `id` on `board`, its motors on `map`'s sockets (the guide's, or RatOS's). */
  const setup = (id: string, board: string, map: 'guide' | 'board', files = FILES): RavenSaveState => {
    const d = hwDefaultsFromData(files, id) as { rails: { axis: string }[]; zSwitch?: unknown };
    const axes = d.rails.map((r) => r.axis);
    const slots = map === 'guide' ? guideSlots(d, board, axes)! : slotLookup(files, board, axes, false);
    const motors = motorsFromDefaults(d.rails, { toolboards: [null], toolboardDrivers: [undefined], slots: Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, v ?? undefined])), idex: false, performanceMode: false });
    const hw = { ...fromPrinterDefaults(d, ['T0']), ...(d.zSwitch ? { zHome: 'switch' as const, zSwitchXY: '100,100' } : {}) };
    if (id !== 'voron-v01') hw.heads[0]!.probe = 'voron-inductive';
    return { printer: { id, size: id === 'voron-v01' ? '120' : '300' }, hw, motors, main: { id: board }, toolboards: [null], motorMap: map } as RavenSaveState;
  };
  const gen = (st: RavenSaveState, files = FILES) => {
    const g = ravenFiles({ files, printer: st.printer, hw: st.hw, motors: st.motors, main: st.main, toolboards: st.toolboards, serials: [], editable: false, autotune: null, motorMap: st.motorMap, ...(st.guidePins !== undefined ? { guidePins: st.guidePins } : {}) }, null, []);
    return g.ravenos.text + g.top.text;
  };
  const opt = (t: string, name: string, key: string) => new RegExp(`^${key}: (.*)$`, 'm').exec([...t.matchAll(new RegExp(`^\\[${name}\\]\\n((?:(?!\\[).*\\n)*)`, 'gm'))].map((m) => m[1]).join(''))?.[1];
  it('V2.4 on a Spider 2.2: Voron’s probe port, its Z endstop pull-up, its FAN0 hotend / FAN1 part fan and BED OUT as the SSR output', () => {
    const t = gen(setup('voron-v24', 'fysetc-spider-22', 'guide'));
    expect(opt(t, 'probe', 'pin')).toBe('^PA3');
    expect(opt(t, 'stepper_z', 'endstop_pin')).toBe('^z_endstop_pin');
    // the board names PA13 the part fan and PA14 the hotend fan; Voron's guide has them the other way round
    expect(opt(t, 'fan', 'pin')).toBe('!fan_toolhead_cooling_pin');
    expect(opt(t, 'heater_fan toolhead_cooling_fan', 'pin')).toBe('fan_part_cooling_pin');
    expect(opt(t, 'heater_bed', 'heater_pin')).toBe('heater_bed_heating_pin');
    const st = setup('voron-v24', 'fysetc-spider-22', 'guide');
    expect(buildChecks(FILES, st, t).find((c) => c.id === 'heaters')!.lines).toContain('Bed heater: PB4 is the BED OUT output on Spider v2.2. It drives the bed’s SSR (Voron’s guide): the SSR’s control wire goes there, the bed heater on the SSR.');
    // RatOS's map: as before
    const legacy = gen(setup('voron-v24', 'fysetc-spider-22', 'board'));
    expect(opt(legacy, 'probe', 'pin')).toBe('~!probe_pin');
    expect(opt(legacy, 'stepper_z', 'endstop_pin')).toBe('z_endstop_pin');
    expect(opt(legacy, 'fan', 'pin')).toBe('!fan_part_cooling_pin');
    expect(opt(legacy, 'heater_fan toolhead_cooling_fan', 'pin')).toBe('fan_toolhead_cooling_pin');
  });
  it('V2.4 on an Octopus: the bed on HE1 (PA3), the docs’ SSR wiring; RatOS’s map keeps BED_OUT', () => {
    expect(opt(gen(setup('voron-v24', 'btt-octopus-11', 'guide')), 'heater_bed', 'heater_pin')).toBe('PA3');
    expect(opt(gen(setup('voron-v24', 'btt-octopus-11', 'board')), 'heater_bed', 'heater_pin')).toBe('heater_bed_heating_pin');
  });
  it('V0.1 on a Manta M4P and an SKR 3 EZ (no z_endstop_pin of their own): the guide’s Z endstop; the SKR 3 EZ’s fans as the guide wires them', () => {
    const m4p = gen(setup('voron-v01', 'btt-manta-m4p', 'guide'));
    expect(opt(m4p, 'stepper_z', 'endstop_pin')).toBe('^z0_endstop_pin');
    expect(opt(m4p, 'fan', 'pin')).toBe('!fan_part_cooling_pin');
    const ez = gen(setup('voron-v01', 'btt-skr-3-ez', 'guide'));
    expect(opt(ez, 'stepper_z', 'endstop_pin')).toBe('^z0_endstop_pin');
    expect(opt(ez, 'fan', 'pin')).toBe('!fan_toolhead_cooling_pin');
    expect(opt(ez, 'heater_fan toolhead_cooling_fan', 'pin')).toBe('fan_part_cooling_pin');
    // RatOS's map is left exactly as it was (it has no Z endstop pin to write)
    expect(() => gen(setup('voron-v01', 'btt-manta-m4p', 'board'))).toThrow(/z_endstop_pin/);
  });
  it('no Z endstop pin from the guide on a board with none of its own: the Z socket’s plug, and the check says so', () => {
    const def = 'configuration/printers/voron-v24/printer-definition.json';
    const j = JSON.parse(FILES[def]!);
    delete j.defaults.guideWiring.zEndstop['btt-manta-m8p'];
    const files = { ...FILES, [def]: JSON.stringify(j) };
    const st = setup('voron-v24', 'btt-manta-m8p', 'guide', files);
    const t = gen(st, files);
    expect(opt(t, 'stepper_z', 'endstop_pin')).toBe('z0_endstop_pin');
    expect(buildChecks(files, st, t).find((c) => c.id === 'probe')!.lines).toContainEqual(expect.stringMatching(/^Z endstop: Voron’s guide gives no Z endstop pin for this board, and the board has no Z endstop pin of its own, so Z homes on the endstop plug of the Z motor’s socket \(z0_endstop_pin = PF5 on .*\)\. Plug the Z switch in there\.$/));
    // with the guide's pin: no such line
    const ok = setup('voron-v24', 'btt-manta-m8p', 'guide');
    expect(buildChecks(FILES, ok, gen(ok)).find((c) => c.id === 'probe')!.lines.some((l) => l.startsWith('Z endstop:'))).toBe(false);
  });
  it('the printer’s default probe stands for the guide’s: an untouched V2.4 on a Spider 2.2 reads it on Voron’s port', () => {
    const st = setup('voron-v24', 'fysetc-spider-22', 'guide');
    st.hw.heads[0]!.probe = (defaults('voron-v24').toolheads[0] as { probe: string }).probe;
    expect(opt(gen(st), 'probe', 'pin')).toBe('^PA3');
  });
  it('another probe on the main board keeps its own pin, and the check says the guide’s is open', () => {
    const st = setup('voron-v24', 'fysetc-spider-22', 'guide');
    st.hw.heads[0]!.probe = 'bltouch';
    const t = gen(st);
    expect(opt(t, 'bltouch', 'sensor_pin')).not.toMatch(/PA3/);
    const lines = buildChecks(FILES, st, t).find((c) => c.id === 'probe')!.lines;
    expect(lines).toContainEqual(expect.stringMatching(/^Open in Voron’s guide: it reads its own probe on \^PA3; the .+ keeps its own pin \(.+\)\. Check that it is the port your probe is plugged into/));
    // the guide's own probe: no such line
    const own = setup('voron-v24', 'fysetc-spider-22', 'guide');
    expect(buildChecks(FILES, own, gen(own)).find((c) => c.id === 'probe')!.lines.some((l) => /reads its own probe/.test(l))).toBe(false);
  });
  it('a CPAP blower on a Spider 2.2 on the guide’s map goes on the guide’s part fan port (PA14), clear of the hotend fan', () => {
    const blower = (map: 'guide' | 'board') => {
      const st = setup('voron-v24', 'fysetc-spider-22', map);
      st.hw.heads[0]!.partFan = libraryFanChoice('CPAP-BLOWER');
      return gen(st);
    };
    const t = blower('guide');
    expect(t).toMatch(/^aliases: cpap_pin_t0=PA14$/m);
    expect(opt(t, 'heater_fan toolhead_cooling_fan', 'pin')).toBe('fan_part_cooling_pin');
    expect(blower('board')).toMatch(/^aliases: cpap_pin_t0=PA13$/m);
    // the screen offers the same ports
    const ports = (guidePins: boolean) => {
      const L = hwListsFromData(FILES, { printer: 'voron-v24', controlboard: 'fysetc-spider-22', ...(guidePins ? { guidePins } : {}), toolheads: [{ axis: 'x', toolNumber: 0, hotendFan: '2pin' }] });
      return optionsFrom(L.heads[0]!.partFan).find((o) => o.id === 'fan:CPAP-BLOWER')!.ports;
    };
    expect(cpapPinFrom(ports(true), [{ partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin' }], 0)).toBe('PA14');
    expect(cpapPinFrom(ports(false), [{ partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin' }], 0)).toBe('PA13');
  });
  it('a socket moved by hand after the guide’s map keeps its pins (and the check says so); the board’s map, or a save without the flag, doesn’t', () => {
    const st = setup('voron-v24', 'btt-octopus-11', 'guide');
    const moved = { ...st, motorMap: 'own' as const, motors: st.motors.map((m) => (m.axis === 'z3' ? { ...m, slot: 'MOTOR7' } : m)) };
    const kept = { ...moved, guidePins: true };
    expect(opt(gen(kept), 'heater_bed', 'heater_pin')).toBe('PA3');
    expect(buildChecks(FILES, kept, '').find((c) => c.id === 'sockets')!.lines).toContainEqual(expect.stringMatching(/^The other pins stay .*guide.*’s \(the bed’s SSR output, the Z endstop, the probe and the fans\)$/));
    for (const s of [{ ...moved, guidePins: false }, moved]) {
      expect(opt(gen(s), 'heater_bed', 'heater_pin')).toBe('heater_bed_heating_pin');
      expect(buildChecks(FILES, s, '').find((c) => c.id === 'sockets')!.lines.some((l) => l.startsWith('The other pins stay'))).toBe(false);
    }
  });
  it('a guide setup saved before the flag was kept (no guidePins), then a socket moved by hand: the guide’s pins stay', () => {
    expect(handEdited({ motorMap: 'guide' })).toEqual({ motorMap: 'own', guidePins: true });
    expect(handEdited({ motorMap: 'board' })).toEqual({ motorMap: 'own', guidePins: false });
    expect(handEdited({ motorMap: 'own', guidePins: true })).toEqual({ motorMap: 'own', guidePins: true });
    const st = { ...setup('voron-v24', 'btt-octopus-11', 'guide'), ...handEdited({ motorMap: 'guide' }) };
    expect(opt(gen(st), 'heater_bed', 'heater_pin')).toBe('PA3');
  });
  it('a CPAP blower pin the app wrote before the fans moved to the guide’s ports moves with them; one you set stays, and the save is refused while it clashes', () => {
    const st = (map: 'guide' | 'board') => {
      const s = setup('voron-v24', 'fysetc-spider-22', map);
      s.hw.heads[0]!.partFan = libraryFanChoice('CPAP-BLOWER');
      return s;
    };
    const save = (s: RavenSaveState, disk: string | null, lastTop: string | null) => {
      const g = ravenFiles({ files: FILES, printer: s.printer, hw: s.hw, motors: s.motors, main: s.main, toolboards: s.toolboards, serials: [], editable: false, autotune: null, motorMap: s.motorMap }, disk, [], { lastTop });
      return { top: g.top.text, base: g.top.base, all: g.ravenos.text + g.top.text };
    };
    const clash = (s: RavenSaveState, all: string) => buildChecks(FILES, s, all).find((c) => c.id === 'heaters')!.wrong ?? [];
    const board = save(st('board'), null, null).top;
    expect(board).toMatch(/^aliases: cpap_pin_t0=PA13$/m);
    // the app wrote PA13 and nobody changed it: on the guide's map it moves to PA14, clear of the hotend fan on PA13
    const fresh = save(st('board'), null, null);
    const moved = save(st('guide'), board, fresh.base);
    expect(moved.top).toMatch(/^aliases: cpap_pin_t0=PA14$/m);
    expect(moved.top).not.toMatch(/cpap_pin_t0=PA13/);
    expect(clash(st('guide'), moved.all)).toEqual([]);
    // and back on RatOS's map: back to PA13
    expect(save(st('board'), moved.top, moved.base).top).toMatch(/^aliases: cpap_pin_t0=PA13$/m);
    // PA13 written by you (not what the app last saved): it stays, and the build check refuses the save
    const yours = save(st('guide'), board, board.replace('cpap_pin_t0=PA13', 'cpap_pin_t0=PB0'));
    expect(yours.top).toMatch(/^aliases: cpap_pin_t0=PA13$/m);
    const wrong = clash(st('guide'), yours.all);
    expect(wrong).toEqual([expect.stringMatching(/^The CPAP blower’s cpap_pin_t0 = PA13 on .+ is the pin \[heater_fan toolhead_cooling_fan\] uses too \(fan_part_cooling_pin\): Klipper won’t start with one pin used twice\. Change cpap_pin_t0 in printer\.cfg/)]);
    expect(unconfirmed(buildChecks(FILES, st('guide'), yours.all), undefined)).toMatch(/^Not saved: The CPAP blower’s cpap_pin_t0/);
    // PA13 set by you on the guide's map where it is free (no hotend fan on the main board): it stays, save after save
    const free = () => {
      const s = st('guide');
      delete s.hw.heads[0]!.hotendFan;
      return s;
    };
    const first = save(free(), null, null);
    expect(first.top).toMatch(/^aliases: cpap_pin_t0=PA14$/m);
    let saved = { top: first.top.replace('cpap_pin_t0=PA14', 'cpap_pin_t0=PA13'), base: first.base };
    for (let n = 0; n < 2; n++) {
      saved = save(free(), saved.top, saved.base);
      expect(saved.top).toMatch(/^aliases: cpap_pin_t0=PA13$/m);
    }
    expect(clash(free(), save(free(), saved.top, saved.base).all)).toEqual([]);
  });
});
