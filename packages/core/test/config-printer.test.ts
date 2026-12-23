// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { pullBlockLines } from '../src/printer-block.js';
import { parseCfg } from '../src/klipper-cfg.js';
import { boardPins } from '../src/config-writer.js';
import { printerFrame, vaocCameraSpot } from '../src/printer-frames.js';
import { FILES as LIB, PRINTERS } from './library.js';
import { frameCfg, HYBRID_KINEMATICS, type PrinterInput, stepperSection, writePrinterCfg } from '../src/config-printer.js';

// Made-up printer, board and preset files in RatOS's file shapes (no RatOS data in our repo).
const P = 'configuration/printers/frame-q/';
const FILES: Record<string, string> = {
  [`${P}printer-definition.json`]: JSON.stringify({
    name: 'Frame Q',
    speedLimits: { basic: { accel: 2000, velocity: 200, z_accel: 40, z_velocity: 12, travel_velocity: 250, travel_accel: 2500 }, performance: { accel: 9000, velocity: 700, z_accel: 500, z_velocity: 40 } },
  }),
  [`${P}frame-q.cfg`]: [
    '[include ../base.cfg]',
    '[include limits.cfg]',
    '[printer]',
    'kinematics: ratos_hybrid_corexy',
    'max_velocity: 100',
    'minimum_cruise_ratio: 0.5',
    '[ratos_hybrid_corexy]',
    'inverted: true',
    '[ratos]',
    'enable_gcode_transform: True',
    '[gcode_macro RatOS]',
    'variable_x: 1',
    '[heater_bed]',
    'heater_pin: bed_heat_pin',
    'sensor_pin: bed_sensor_pin',
    'max_temp: 120',
    '[bed_mesh]',
    'split_delta_z: 0.001',
    '[dual_carriage]',
    'axis: x',
    'safe_distance: 60',
  ].join('\n'),
  [`${P}limits.cfg`]: '[stepper_x]\nposition_max: 1\nrotation_distance: 99\n',
  [`${P}250.cfg`]: [
    '[stepper_x]',
    'position_min: -5',
    'position_max: 250',
    'position_endstop: -5',
    '[dual_carriage]',
    'position_max: 260',
    '[stepper_y]',
    'position_max: 250',
    '[z_tilt]',
    'z_positions:',
    '\t0,0',
    '\t250,250',
    'points:',
    '\t10,10',
    '\t240,240',
  ].join('\n'),
  'configuration/boards/main-q/board-definition.json': JSON.stringify({
    id: 'main-q',
    name: 'Main Q',
    motorSlots: {
      M0: { step_pin: 'PA0', dir_pin: 'PA1', enable_pin: 'PA2', uart_pin: 'PA3', cs_pin: 'PA3', diag_pin: 'PA4', endstop_pin: 'PA4' },
      M1: { step_pin: 'PB0', dir_pin: 'PB1', enable_pin: 'PB2', uart_pin: 'PB3', cs_pin: 'PB3', diag_pin: 'PB4', endstop_pin: 'PB4' },
      M2: { step_pin: 'PC0', dir_pin: 'PC1', enable_pin: 'PC2', uart_pin: 'PC3', diag_pin: 'PC4', endstop_pin: 'PC4' },
      M3: { step_pin: 'PD0', dir_pin: 'PD1', enable_pin: 'PD2', uart_pin: 'PD3' },
    },
  }),
  'configuration/boards/main-q/config.cfg':
    '[board_pins q]\naliases:\n  bed_heat_pin=PE0, bed_sensor_pin=PE1, z_endstop_pin=PE2,\n  stepper_spi_mosi_pin=PF0, stepper_spi_miso_pin=PF1, stepper_spi_sclk_pin=PF2\n',
  'configuration/boards/tool-q/board-definition.json': JSON.stringify({ id: 'tool-q', name: 'Tool Q', isToolboard: true }),
  'configuration/boards/tool-q/toolboard-config.cfg': '[board_pins tool-q]\nmcu: toolboard\naliases:\n x_endstop_pin=PA2, e_step_pin=PB3, e_dir_pin=PB4, e_enable_pin=PC14, e_uart_pin=PC13\n',
};

const motor = (axis: string, slot: string, driver: string, stepper = 'generic', voltage = 24, current = 1) => ({
  axis,
  slot,
  driver,
  stepper,
  voltage,
  current,
  base: { rotationDistance: axis.startsWith('extruder') ? 0 : 40, microstepping: 16, homingSpeed: 50 },
});
const MOTORS = [
  motor('x', 'M0', 'BTT-TMC5160-PRO-11', 'generic', 48, 1.4),
  motor('dual_carriage', 'M1', 'BTT-TMC2209-13'),
  motor('y', 'M2', 'BTT-TMC2209-13'),
  motor('z', 'M3', 'BTT-TMC2209-13', 'LDO-42STH48-2504AC', 24, 1.1),
  motor('extruder', 'toolboard', 'LDO-2240-UART', 'generic', 24, 0.7),
];
const pins = boardPins({ files: FILES, main: { id: 'main-q', link: { serial: 's' } }, motors: MOTORS, toolboards: [{ id: 'tool-q', link: { serial: 't' } }] });
const input = (over: Partial<PrinterInput> = {}): PrinterInput => ({
  files: FILES,
  printer: { id: 'frame-q', size: '250' },
  performanceMode: false,
  stealthchop: false,
  motors: MOTORS,
  endstops: { x: ['endstop-toolboard', 'endstop'], y: 'endstop' },
  zProbe: false,
  pins,
  ...over,
});
const sections = (x: PrinterInput) => {
  const S = parseCfg(writePrinterCfg(x).text);
  return (n: string) => S.find((s) => s.name === n)?.options;
};

describe('printer.cfg (T6 step 2)', () => {
  const sec = sections(input());

  it('goes to RavenOS/printer/printer.cfg with our header', () => {
    const out = writePrinterCfg(input());
    expect(out.path).toBe('RavenOS/printer/printer.cfg');
    expect(out.text).toContain('Written by the RavenOS Configurator');
  });
  it('speed limits from the printer definition, the rest of [printer] from the frame file', () => {
    expect(sec('printer')).toEqual({ kinematics: HYBRID_KINEMATICS, max_velocity: '200', max_accel: '2000', max_z_velocity: '12', max_z_accel: '40', minimum_cruise_ratio: '0.5' });
    expect(sections(input({ performanceMode: true }))('printer')).toMatchObject({ max_velocity: '700', max_accel: '9000' });
    expect(sec(HYBRID_KINEMATICS)).toEqual({ inverted: 'true' });
    // Q353: inverted belts are checked at every start-up
    expect(sec('delayed_gcode _RAVEN_VERIFY_HYBRID')).toEqual({ initial_duration: '1', gcode: 'VERIFY_HYBRID_INVERTED' });
  });
  it('leaves RatOS-only sections and macros out', () => {
    const text = writePrinterCfg(input()).text;
    expect(text).not.toMatch(/\[ratos\]|gcode_macro RatOS|include|ratos_hybrid_corexy|variable_x/);
  });
  it('steppers use the boards.cfg pin names, motor values from the rails, limits from the size file', () => {
    expect(sec('stepper_x')).toEqual({
      step_pin: 'x_step_pin',
      dir_pin: 'x_dir_pin',
      enable_pin: '!x_enable_pin',
      microsteps: '16',
      rotation_distance: '40',
      homing_speed: '50',
      endstop_pin: 'toolboard_t0:x_endstop_pin',
      position_max: '250',
      position_min: '-5',
      position_endstop: '-5',
    });
    expect(sec('dual_carriage')).toMatchObject({ endstop_pin: 'dual_carriage_endstop_pin', position_max: '260', safe_distance: '60', axis: 'x' });
    expect(sec('stepper_y')!.endstop_pin).toBe('y_endstop_pin');
    expect(sec('stepper_z')!.endstop_pin).toBe('z_endstop_pin');
    expect(sections(input({ zProbe: true }))('stepper_z')!.endstop_pin).toBe('probe:z_virtual_endstop');
  });
  it('drivers: SPI with the board’s software SPI pins, UART, sense resistor', () => {
    expect(sec('tmc5160 stepper_x')).toEqual({
      cs_pin: 'x_cs_pin',
      spi_software_mosi_pin: 'stepper_spi_mosi_pin',
      spi_software_miso_pin: 'stepper_spi_miso_pin',
      spi_software_sclk_pin: 'stepper_spi_sclk_pin',
      run_current: '1.4',
      sense_resistor: '0.075',
      stealthchop_threshold: '0',
      interpolate: 'True',
    });
    expect(sec('tmc2209 dual_carriage')).toMatchObject({ uart_pin: 'dual_carriage_uart_pin', sense_resistor: '0.11' });
    expect(sec('tmc2209 stepper_y')!.diag_pin).toBeUndefined();
  });
  it('sensorless homing: diag pin, sensitivity, speed, one run, homing current', () => {
    const single = MOTORS.filter((m) => m.axis !== 'dual_carriage');
    const s = sections(input({ motors: single, endstops: { x: ['sensorless'], y: 'sensorless' } }));
    // Klipper wants diag1_pin on the SPI drivers, diag_pin on the 2209
    expect(s('tmc5160 stepper_x')).toMatchObject({ diag1_pin: '^!x_diag_pin', driver_sgt: '0' });
    expect(s('tmc5160 stepper_x')!.diag_pin).toBeUndefined();
    expect(s('tmc2209 stepper_y')).toMatchObject({ diag_pin: '^y_diag_pin', driver_sgthrs: '128' });
    expect(s('stepper_x')).toMatchObject({ endstop_pin: 'tmc5160_stepper_x:virtual_endstop', homing_speed: '50', homing_retract_dist: '0' });
    // 2.8 A peak × 0.71 × 0.35; Y would be 1.014 A but runs on 1 A
    expect(s('gcode_macro RavenOS')).toMatchObject({ variable_sensorless_x_current: '0.696', variable_sensorless_y_current: '1' });
    expect(writePrinterCfg(input({ motors: single, endstops: { x: ['sensorless'], y: 'endstop' } })).text).toMatch(/# X homes sensorless\. .*tune them before the first print/);
  });
  it('sensorless homing: with Autotune the sensitivity goes into its section', () => {
    const tuned = MOTORS.filter((m) => m.axis !== 'dual_carriage').map((m) => ({ ...m, autotune: { motor: 'ldo-42sth48-2504ac', goal: 'performance' as const } }));
    const s = sections(input({ motors: tuned, endstops: { x: ['sensorless'], y: 'sensorless' } }));
    expect(s('autotune_tmc stepper_x')!.sgt).toBe('0');
    expect(s('autotune_tmc stepper_y')!.sg4_thrs).toBe('128');
    expect(s('tmc2209 stepper_y')!.driver_sgthrs).toBeUndefined();
    expect(s('autotune_tmc stepper_z')!.sg4_thrs).toBeUndefined();
  });
  it('sensorless homing: X on an IDEX is refused, Y works', () => {
    expect(() => writePrinterCfg(input({ endstops: { x: ['sensorless', 'endstop'], y: 'endstop' } }))).toThrow(/X needs endstops/);
    const s = sections(input({ endstops: { x: ['endstop-toolboard', 'endstop'], y: 'sensorless' } }));
    expect(s('stepper_y')!.endstop_pin).toBe('tmc2209_stepper_y:virtual_endstop');
    expect(s('gcode_macro RavenOS')!.variable_sensorless_x_current).toBeUndefined();
  });
  it('the extruder sits on its toolboard; its rotation distance is left to hardware.cfg', () => {
    expect(sec('extruder')).toEqual({ step_pin: 'toolboard_t0:e_step_pin', dir_pin: 'toolboard_t0:e_dir_pin', enable_pin: '!toolboard_t0:e_enable_pin', microsteps: '16' });
    expect(sec('tmc2240 extruder')).toEqual({ uart_pin: 'toolboard_t0:e_uart_pin', run_current: '0.7', stealthchop_threshold: '0', interpolate: 'True' });
  });
  it('no tuning: Klipper’s defaults, no driver registers and no autotune section', () => {
    expect(Object.keys(sec('tmc2209 stepper_z')!).filter((k) => k.startsWith('driver_'))).toEqual([]);
    expect(sec('autotune_tmc stepper_z')).toBeUndefined();
    expect(sec('stepper_z')!.full_steps_per_rotation).toBeUndefined();
  });
  it('Fixed values write the four driver values; an Autotune motor never gets them (Q494)', () => {
    const r = { tbl: 2, toff: 3, hend: 0, hstrt: 6 };
    const motors = MOTORS.map((m) => (m.axis === 'z' ? { ...m, registers: r } : m.axis === 'y' ? { ...m, registers: r, autotune: { motor: 'ldo-42sth48-2504ac', goal: 'performance' as const } } : m));
    const s = sections(input({ motors }));
    expect(s('tmc2209 stepper_z')).toMatchObject({ driver_tbl: '2', driver_toff: '3', driver_hend: '0', driver_hstrt: '6' });
    expect(Object.keys(s('tmc2209 stepper_y')!).filter((k) => k.startsWith('driver_'))).toEqual([]);
  });
  it('square corner velocity from the mode’s block, only when the printer definition has one (Q498)', () => {
    expect(sec('printer')!.square_corner_velocity).toBeUndefined();
    const def = JSON.parse(FILES[P + 'printer-definition.json']!);
    def.speedLimits.basic.square_corner_velocity = 5;
    def.speedLimits.performance.square_corner_velocity = 10;
    const files = { ...FILES, [P + 'printer-definition.json']: JSON.stringify(def) };
    expect(sections(input({ files }))('printer')!.square_corner_velocity).toBe('5');
    expect(sections(input({ files, performanceMode: true }))('printer')!.square_corner_velocity).toBe('10');
    // Stealthchop beats performance mode: the normal block.
    expect(sections(input({ files, performanceMode: true, stealthchop: true }))('printer')!.square_corner_velocity).toBe('5');
  });
  it('stealthchop caps the limits like RatOS and beats performance mode (Q498)', () => {
    for (const performanceMode of [false, true]) {
      expect(sections(input({ stealthchop: true, performanceMode }))('printer')).toEqual({
        kinematics: HYBRID_KINEMATICS,
        max_velocity: '135',
        max_accel: '1000',
        max_z_velocity: '10',
        max_z_accel: '40',
        minimum_cruise_ratio: '0.25',
      });
    }
  });
  it('performance switch (§4b): both speed blocks and both sets per motor that switches, the app’s mode', () => {
    const r = { tbl: 2, toff: 3, hend: 0, hstrt: 6 };
    const motors = MOTORS.map((m) =>
      m.axis === 'z' ? { ...m, modes: { normal: { current: 1.1, registers: { tbl: 1, toff: 3, hend: 0, hstrt: 0 } }, performance: { current: 1.6, registers: r } } } : m,
    );
    const s = sections(input({ motors, performanceMode: true }));
    expect(s('raven_performance')).toEqual({
      mode: 'performance',
      normal_max_velocity: '200', normal_max_accel: '2000', normal_max_z_velocity: '12', normal_max_z_accel: '40',
      normal_stepper_z: '1.1, 1, 3, 0, 0',
      performance_max_velocity: '700', performance_max_accel: '9000', performance_max_z_velocity: '40', performance_max_z_accel: '500',
      performance_stepper_z: '1.6, 2, 3, 0, 6',
    });
    expect(s('output_pin performance_mode')).toEqual({});
    // Survives the step that drops empty sections from RavenOS.cfg
    expect(pullBlockLines(writePrinterCfg(input({ motors, performanceMode: true })).text).ravenos).toContain('[output_pin performance_mode]');
    // The printer starts on the mode's values, which the switch compares against.
    expect(s('printer')).toMatchObject({ max_velocity: '700', max_accel: '9000' });
  });
  it('performance switch: none when the maker gives one set only (Q499)', () => {
    const def = JSON.parse(FILES[P + 'printer-definition.json']!);
    delete def.speedLimits.performance;
    const files = { ...FILES, [P + 'printer-definition.json']: JSON.stringify(def) };
    const s = sections(input({ files }));
    expect(s('raven_performance')).toBeUndefined();
    expect(s('output_pin performance_mode')).toBeUndefined();
  });
  it('performance switch with stealthchop: the speed caps in both modes', () => {
    const s = sections(input({ stealthchop: true }))('raven_performance')!;
    expect([s.normal_max_velocity, s.performance_max_velocity, s.normal_max_accel, s.performance_max_accel]).toEqual(['135', '135', '1000', '1000']);
  });
  it('a motor tuned by TMC Autotune gets [autotune_tmc] with motor, voltage and always its goal (Q156, Q605)', () => {
    const motors = MOTORS.map((m) =>
      m.axis === 'z' ? { ...m, autotune: { motor: 'ldo-42sth48-2504ac', goal: 'performance' as const }, fullSteps: 200 } : m.axis === 'x' ? { ...m, autotune: { motor: 'ldo-42sth48-2504macf', goal: 'silent' as const }, fullSteps: 400 } : m,
    );
    const s = sections(input({ motors }));
    expect(s('autotune_tmc stepper_z')).toEqual({ motor: 'ldo-42sth48-2504ac', voltage: '24', tuning_goal: 'performance' });
    expect(s('autotune_tmc stepper_x')).toEqual({ motor: 'ldo-42sth48-2504macf', voltage: '48', tuning_goal: 'silent' });
    expect(s('stepper_x')!.full_steps_per_rotation).toBe('400');
    expect(s('stepper_z')!.full_steps_per_rotation).toBeUndefined();
    // The [tmc…] section keeps its pins, current and sense resistor.
    expect(s('tmc2209 stepper_z')).toMatchObject({ run_current: '1.1', sense_resistor: '0.11' });
  });
  it('a library motor the Pi’s Autotune list lacks brings its [motor_constants], written once (A3)', () => {
    const constants = { resistance: 1.1, inductance: 0.0023, holdingTorque: 0.883, maxCurrent: 3, steps: 200 as const };
    const motors = MOTORS.map((m) => (m.axis === 'x' || m.axis === 'y' ? { ...m, autotune: { motor: 'acme-42x', goal: 'performance' as const, constants } } : m));
    const text = writePrinterCfg(input({ motors })).text;
    expect(text.match(/^\[motor_constants acme-42x\]$/gm)).toHaveLength(1);
    const s = sections(input({ motors }));
    expect(s('motor_constants acme-42x')).toEqual({ resistance: '1.1', inductance: '0.0023', holding_torque: '0.883', max_current: '3', steps_per_revolution: '200' });
    expect(s('autotune_tmc stepper_y')).toEqual({ motor: 'acme-42x', voltage: '24', tuning_goal: 'performance' });
  });
  it('interpolate as RatOS: on below 64 microsteps or with stealthchop, off at 64+ (Q333-2)', () => {
    const m64 = MOTORS.map((m) => (m.axis === 'extruder' ? { ...m, base: { ...m.base, microstepping: 64 } } : m));
    expect(sections(input({ motors: m64 }))('tmc2240 extruder')!.interpolate).toBe('False');
    expect(sections(input({ motors: m64, stealthchop: true }))('tmc2240 extruder')!.interpolate).toBe('True');
    expect(sections(input({ motors: m64 }))('tmc2209 stepper_y')!.interpolate).toBe('True');
  });
  it('stealthchop on the motion motors only', () => {
    const s = sections(input({ stealthchop: true }));
    expect(s('tmc2209 stepper_y')!.stealthchop_threshold).toBe('999999');
    expect(s('tmc2240 extruder')!.stealthchop_threshold).toBe('0');
  });
  it('a second motor on an axis gets no homing or limits (Klipper refuses them)', () => {
    const motors = [...MOTORS, motor('z1', 'M2', 'BTT-TMC2209-13')].filter((m) => m.axis !== 'y');
    const p = boardPins({ files: FILES, main: { id: 'main-q', link: { serial: 's' } }, motors, toolboards: [{ id: 'tool-q', link: { serial: 't' } }] });
    const s = sections(input({ motors, pins: p }));
    expect(Object.keys(s('stepper_z1')!)).toEqual(['step_pin', 'dir_pin', 'enable_pin', 'microsteps', 'rotation_distance']);
  });
  it('bed, mesh and Z tilt from the frame, split_delta_z raised to mainline’s minimum', () => {
    expect(sec('heater_bed')).toEqual({ heater_pin: 'bed_heat_pin', sensor_pin: 'bed_sensor_pin', max_temp: '120' });
    expect(sec('bed_mesh')).toEqual({ split_delta_z: '0.01', speed: '250' });
    expect(sec('z_tilt')).toEqual({ z_positions: '0,0\n250,250', points: '10,10\n240,240', speed: '250' });
  });
  it('macro, mesh and Z tilt travel at the printer’s travel limits (RatOS’s rule), slower with stealthchop', () => {
    expect(sec('gcode_macro RavenOS')).toEqual({
      variable_macro_travel_speed: '250',
      variable_macro_travel_accel: '2500',
      variable_toolchange_travel_speed: '250',
      variable_toolchange_travel_accel: '2500',
    });
    const quiet = sections(input({ stealthchop: true }));
    expect(quiet('z_tilt')!.speed).toBe('135');
    expect(quiet('gcode_macro RavenOS')).toMatchObject({ variable_macro_travel_speed: '135', variable_macro_travel_accel: '1000' });
    const single = sections(input({ motors: MOTORS.filter((m) => m.axis !== 'dual_carriage') }));
    expect(single('gcode_macro RavenOS')!.variable_toolchange_travel_speed).toBeUndefined();
  });
  it('VAOC camera spot: from the printer’s library entry, unknown printer stops the Save', () => {
    expect(vaocCameraSpot(printerFrame(LIB, 'v-core-4-idex'), { x: 500, y: 500 })).toEqual({ x: 212.5, y: 530.5, z: 10 });
    expect(vaocCameraSpot(printerFrame(LIB, 'v-core-4-1-idex'), { x: 300, y: 300 })).toEqual({ x: 112.5, y: 330.5, z: 10 });
    expect(vaocCameraSpot(printerFrame(LIB, 'v-core-3-idex'), { x: 300, y: 300 })).toBeNull();
    expect(() => sections(input({ vaoc: true }))).toThrow(/doesn't know where the VAOC camera sits on the frame-q/);
    expect(sec('gcode_macro RavenOS')!.variable_vaoc_camera_x).toBeUndefined();
  });
  it('frame files: own-folder includes first, the size file last', () => {
    const x = frameCfg(FILES, 'frame-q', '250').find((s) => s.name === 'stepper_x')!;
    expect(x.options).toMatchObject({ position_max: '250', rotation_distance: '99' });
    expect(() => frameCfg(FILES, 'frame-q', '999')).toThrow(/no 999 size file/);
  });
  it('drivers sharing one UART pin (Prusa Buddy, SKR Mini E3 3.0): address + TX pin from the slot, distinct addresses checked', () => {
    const withSlots = (m2: Record<string, string>, m3: Record<string, string>) => {
      const def = JSON.parse(FILES['configuration/boards/main-q/board-definition.json']!);
      Object.assign(def.motorSlots.M2, { uart_pin: 'PC9', tx_pin: 'PC8', ...m2 });
      Object.assign(def.motorSlots.M3, { uart_pin: 'PC9', tx_pin: 'PC8', ...m3 });
      const files = { ...FILES, 'configuration/boards/main-q/board-definition.json': JSON.stringify(def) };
      const p = boardPins({ files, main: { id: 'main-q', link: { serial: 's' } }, motors: MOTORS, toolboards: [{ id: 'tool-q', link: { serial: 't' } }] });
      return input({ files, pins: p });
    };
    const s = sections(withSlots({ uart_address: '3' }, { uart_address: '1' }));
    expect(s('tmc2209 stepper_y')).toMatchObject({ uart_pin: 'y_uart_pin', tx_pin: 'y_tx_pin', uart_address: '3' });
    expect(s('tmc2209 stepper_z')).toMatchObject({ uart_pin: 'y_uart_pin', tx_pin: 'y_tx_pin', uart_address: '1' }); // one name per pin, or Klipper refuses it
    // A board without shared UART writes neither.
    expect(sec('tmc2209 stepper_y')!.uart_address).toBeUndefined();
    expect(sec('tmc2209 stepper_y')!.tx_pin).toBeUndefined();
    expect(() => writePrinterCfg(withSlots({ uart_address: '1' }, { uart_address: '1' }))).toThrow(/Y \(address 1\), Z \(address 1\) share the driver UART pin PC9/);
    expect(() => writePrinterCfg(withSlots({ uart_address: '1' }, {}))).toThrow(/Z \(no address\) share the driver UART pin PC9/);
  });
  it('one-size printer (Prusa MINI, V-Minion …): everything in <id>.cfg, no size file needed; several sizes still need each', () => {
    const d = 'configuration/printers/';
    const one = {
      [`${d}mini/printer-definition.json`]: JSON.stringify({ sizes: { '180': { x: 180, y: 180, z: 180 } } }),
      [`${d}mini/mini.cfg`]: '[stepper_x]\nposition_max: 180\nrotation_distance: 32\n',
    };
    expect(frameCfg(one, 'mini', '180').find((s) => s.name === 'stepper_x')!.options).toMatchObject({ position_max: '180' });
    expect(() => frameCfg(one, 'mini', '200')).toThrow(/no 200 size file/);
    const two = { ...one, [`${d}mini/printer-definition.json`]: JSON.stringify({ sizes: { '180': {}, '250': {} } }) };
    expect(() => frameCfg(two, 'mini', '180')).toThrow(/no 180 size file/);
  });
  it('names a pin the boards don’t have instead of writing a broken file', () => {
    const p = { ...pins, toolboards: [pins.toolboards[0]!.filter(([n]) => n !== 'x_endstop_pin')] };
    expect(() => writePrinterCfg(input({ pins: p }))).toThrow(/toolboard_t0:x_endstop_pin/);
  });
  it('stepper section names', () => {
    expect(['x', 'y1', 'z2', 'dual_carriage', 'extruder1'].map(stepperSection)).toEqual(['stepper_x', 'stepper_y1', 'stepper_z2', 'dual_carriage', 'extruder1']);
  });
});

describe('Q109: directions, limits and safe distance from the printer’s library entry', () => {
  // The same made-up frame files, filed under the V-Core 4 IDEX, with its library facts.
  const V = 'configuration/printers/v-core-4-idex/';
  const files: Record<string, string> = { ...FILES };
  for (const [k, v] of Object.entries(FILES)) if (k.startsWith(P)) files[k.replace(P, V).replace('frame-q.cfg', 'v-core-4-idex.cfg')] = v;
  files[`${V}printer-definition.json`] = JSON.stringify({
    ...JSON.parse(FILES[`${P}printer-definition.json`]!),
    sizes: { '250': { x: 250, y: 250, z: 300 } },
    bedMargin: { x: [5, 10], y: [3, 7] },
  });
  files[`${V}raven-frame.json`] = LIB[`${V}raven-frame.json`]!;
  const x = input({ files, printer: { id: 'v-core-4-idex', size: '250' } });
  const text = writePrinterCfg(x).text;
  const sec = sections(x);

  it('reverses Y and Z (RatOS template), not X, dual carriage or the extruder', () => {
    expect(sec('stepper_x')!.dir_pin).toBe('x_dir_pin');
    expect(sec('dual_carriage')!.dir_pin).toBe('dual_carriage_dir_pin');
    expect(sec('stepper_y')!.dir_pin).toBe('!y_dir_pin');
    expect(sec('stepper_z')!.dir_pin).toBe('!z0_dir_pin');
    expect(sec('extruder')!.dir_pin).toBe('toolboard_t0:e_dir_pin');
  });
  it('Q251: Y homes first where RatOS does it', () => {
    expect(sec('gcode_macro RavenOS')!.variable_home_y_first).toBe('True');
    expect(PRINTERS.map((p) => p.id).filter((id) => printerFrame(LIB, id)?.homeYFirst)).toEqual([
      'v-chonk', 'v-chonk-3z', 'v-core-3-hybrid', 'v-core-3-idex', 'v-core-4', 'v-core-4-1', 'v-core-4-1-hybrid', 'v-core-4-1-idex', 'v-core-4-hybrid', 'v-core-4-idex',
    ]);
  });
  it('limits from size + bed margin win over the frame files', () => {
    expect(sec('stepper_x')).toMatchObject({ position_min: '-5', position_max: '250', position_endstop: '-5' });
    expect(sec('dual_carriage')).toMatchObject({ position_min: '0', position_max: '260', position_endstop: '260' });
    expect(sec('stepper_y')).toMatchObject({ position_min: '-3', position_max: '257', position_endstop: '-3' });
    expect(sec('stepper_z')).toMatchObject({ position_min: '-7', position_max: '300' });
  });
  it('safe_distance 55 from the library, written once', () => {
    expect(text.match(/safe_distance/g)).toHaveLength(1);
    expect(sec('dual_carriage')!.safe_distance).toBe('55');
  });
  it('a printer without facts keeps the frame values, no reversed motors', () => {
    const plain = writePrinterCfg(input()).text;
    expect(plain).not.toMatch(/dir_pin: !/);
    expect(plain.match(/safe_distance: 60/g)).toHaveLength(1);
  });
});
