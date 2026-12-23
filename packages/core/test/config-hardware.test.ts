// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { parseCfg } from '../src/klipper-cfg.js';
import type { BoardPins } from '../src/config-writer.js';
import { fanChoice, type HardwareInput, meshArea, writeHardwareCfg } from '../src/config-hardware.js';
import type { HwHead } from '../src/hardware.js';
import { FILES as LIB } from './library.js';

// Made-up boards and parts in RatOS's file shapes (no RatOS data in our repo).
const B = 'configuration/boards/';
const FILES: Record<string, string> = {
  [`${B}main-q/board-definition.json`]: JSON.stringify({
    id: 'main-q',
    name: 'Main Q V2',
    ADXL345SPI: { cs_pin: 'PC1', software: { sclk: 'PC2', mosi: 'PC3', miso: 'PC4' } },
    alternativePT1000Resistor: 1000,
  }),
  [`${B}main-q/config.cfg`]: '[board_pins main-q]\naliases: x=PA1\n[temperature_sensor Main]\nsensor_type: temperature_mcu\n',
  [`${B}tool-q/board-definition.json`]: JSON.stringify({
    id: 'tool-q',
    name: 'Tool Q',
    isToolboard: true,
    thermistorPullup: 2200,
    hasMcuTempSensor: true,
    invertPinLogic: ['PB5'],
    ADXL345SPI: { cs_pin: 'PA4', hardware: { bus: 'spi1' }, axesMap: 'y, z, x' },
    hotendHeater: { maxPower: { value: 0.9 } },
    toolheadCoolingFan: { maxPower: { value: 0.5 }, inputVoltagePwmCycleTime: { value: 0.0001 } },
    outputPins: [{ name: '_led', pin: 'led_pin', value: 1 }],
    customSections: {
      adc_temperature: { name: 'q_scale', isPerToolhead: false, parameters: { temperature1: 0, voltage1: 0 } },
      temperature_sensor: { name: 'power', parameters: { sensor_pin: 'power_pin', sensor_type: 'q_scale' } },
    },
  }),
  'configuration/printers/frame-q/printer-definition.json': JSON.stringify({ sizes: { '300': { x: 300, y: 300, z: 300 } }, bedMargin: { x: [10, 10], y: [5, 30] } }),
  'configuration/hotends/hot-q.cfg': '[extruder]\nheater_pin: e_heater_pin\nsensor_pin: e_sensor_pin\nsensor_type: Generic 3950\nmax_temp: 300\nnozzle_diameter: 0.4\n[firmware_retraction]\nretract_length: 0.5\n',
  'configuration/extruders/ext-q.cfg': '[extruder]\nrotation_distance: 5.5\nfilament_diameter: 1.750\n[firmware_retraction]\nretract_speed: 40\n[include ../steppers/x.cfg]\n',
  'configuration/z-probe/beacon-q.cfg': [
    '[beacon]',
    'serial: /dev/beacon',
    'x_offset: 0',
    'y_offset: 20',
    '[beacon_true_zero_correction]',
    '[gcode_macro RatOS]',
    'variable_x: 1',
    '[bed_mesh]',
    'mesh_min: 1,1',
  ].join('\n'),
  'configuration/z-probe/touch-q.cfg': '[bltouch]\nsensor_pin: ^bltouch_sensor_pin\ncontrol_pin: bltouch_control_pin\nx_offset: -30\ny_offset: 0\n[probe_extra]\nactivate_gcode: X\n',
  'configuration/z-probe/dock-q.cfg': '# Configurator Metadata\n# { "type": "stowable-probe", "title": "Dock Q" }\n\n[include stowable-probe.cfg]\n[gcode_macro RatOS]\nvariable_stowable_probe_position_dock: [ 1, 2 ]\n[ratos_homing]\nz_hop: 25\n[probe]\npin: ^bltouch_sensor_pin\nx_offset: -30\ny_offset: 0\n',
  'configuration/z-probe/pin-q.cfg': '[output_pin Q_ENABLE]\npin: bltouch_control_pin\nvalue: 0\n[gcode_macro Q_DEPLOY]\ngcode:\n  X\n[probe]\npin: ^bltouch_sensor_pin\nactivate_gcode:\n  Q_DEPLOY\n  G4 P1\ndeactivate_gcode:\n  Q_STOW\nx_offset: 0\ny_offset: 0\n',
};
const MAIN: [string, string][] = [
  ['e_heater_pin', 'PA2'],
  ['e_sensor_pin', 'PA3'],
  ['fan_part_cooling_pin', 'PA5'],
  ['fan_toolhead_cooling_pin', 'PA6'],
  ['fan_controller_board_pin', 'PA7'],
  ['4p_controller_board_pin', 'PA8'],
  ['4p_controller_board_tach_pin', 'PA9'],
  ['bltouch_sensor_pin', 'PB1'],
  ['bltouch_control_pin', 'PB2'],
  ['filament_sensor_runout_pin', 'PC5'],
];
const TOOL: [string, string][] = [
  ['e_heater_pin', 'PB1'],
  ['e_sensor_pin', 'PB2'],
  ['fan_part_cooling_pin', 'PB4'],
  ['fan_toolhead_cooling_pin', 'PB5'],
  ['4p_fan_part_cooling_pin', 'PB6'],
  ['4p_fan_part_cooling_tach_pin', 'PB7'],
  ['4p_fan_part_cooling_enable_pin', 'PB8'],
  ['led_pin', 'PB9'],
  ['power_pin', 'PB10'],
  ['filament_sensor_runout_pin', 'PB11'],
  ['filament_sensor_motion_pin', 'PB12'],
];
const head = (o: Partial<HwHead> = {}): HwHead => ({
  hotend: 'hot-q',
  extruder: 'ext-q',
  nozzleType: 'Regular',
  nozzle: 0.6,
  probe: null,
  filamentSensor: null,
  xAccelerometer: null,
  yAccelerometer: null,
  ...o,
});
const input = (o: Partial<HardwareInput> = {}, toolboards: (string | null)[] = [null]): HardwareInput => ({
  files: FILES,
  printer: { id: 'frame-q', size: '300' },
  boards: { main: 'main-q', toolboards },
  hw: { heads: [head()] },
  pins: { main: MAIN, toolboards: toolboards.map((t) => (t ? TOOL : null)) } as BoardPins,
  ...o,
});
const sections = (text: string) => new Map(parseCfg(text).map((s) => [s.name, s.options]));

describe('writeHardwareCfg', () => {
  it('merges hotend + extruder data with the picked thermistor, nozzle and the board heater values', () => {
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ thermistor: 'PT1000' })] } })).text);
    expect(s.get('extruder')).toMatchObject({
      rotation_distance: '5.5',
      heater_pin: 'e_heater_pin',
      sensor_pin: 'e_sensor_pin',
      sensor_type: 'PT1000',
      pullup_resistor: '1000',
      nozzle_diameter: '0.6',
      max_temp: '300',
    });
    expect(s.get('firmware_retraction')).toEqual({ retract_length: '0.5', retract_speed: '40' });
    // The board's alternative PT1000 resistor only applies to PT1000.
    expect(sections(writeHardwareCfg(input()).text).get('extruder')!.pullup_resistor).toBeUndefined();
  });

  it('gives the bed thermistor the main board’s pull-up (LDO Leviathan: 2200 Ω on PA2, LDO voron2_leviathan.cfg)', () => {
    expect(sections(writeHardwareCfg(input()).text).get('heater_bed')).toBeUndefined();
    const def = JSON.parse(FILES[`${B}main-q/board-definition.json`]!);
    const files = { ...FILES, [`${B}main-q/board-definition.json`]: JSON.stringify({ ...def, thermistorPullup: 2200 }) };
    expect(sections(writeHardwareCfg(input({ files })).text).get('heater_bed')).toEqual({ pullup_resistor: '2200' });
    const lev = LIB['configuration/boards/ldo-leviathan-12/config.cfg']!;
    expect(lev).toMatch(/^\s+heater_bed_sensor_pin=PA2,/m);
    expect(lev).toMatch(/^\s+e_sensor_pin=PA1,/m);
    expect(JSON.parse(LIB['configuration/boards/ldo-leviathan-12/board-definition.json']!).thermistorPullup).toBe(2200);
  });

  it('every board whose drivers share a software SPI bus names its pins, so an SPI driver (TMC5160) gets them', () => {
    // Found on the Micron+ (Leviathan, LDO TMC5160 on X/Y): without these names [tmc5160] got only cs_pin, and Klipper
    // would look for the drivers on its default SPI bus.
    const boards = Object.keys(LIB).filter((k) => /^configuration\/boards\/[^/]+\/board-definition\.json$/.test(k));
    const withSpi = boards.flatMap((k) => {
      const sw = JSON.parse(LIB[k]!).stepperSPI?.software as { mosi: string; miso: string; sclk: string } | undefined;
      const cfg = k.replace('board-definition.json', 'config.cfg');
      return sw && LIB[cfg] !== undefined ? [[cfg, sw] as const] : [];
    });
    expect(withSpi.length).toBeGreaterThan(10);
    for (const [cfg, sw] of withSpi) {
      const text = LIB[cfg]!;
      for (const w of ['mosi', 'miso', 'sclk'] as const) expect(text, `${cfg} ${w}`).toMatch(new RegExp(`^\\s+stepper_spi_${w}_pin=${sw[w]},`, 'm'));
    }
  });

  it('uses the toolboard pins, its pullup and heater limits', () => {
    const s = sections(writeHardwareCfg(input({}, ['tool-q'])).text);
    expect(s.get('extruder')).toMatchObject({ heater_pin: 'toolboard_t0:e_heater_pin', pullup_resistor: '2200', max_power: '0.9', sensor_type: 'Generic 3950' });
  });

  it('single tool: [fan] and toolhead_cooling_fan; IDEX: part_fan_tN and _tN names (Q88/Q89)', () => {
    const one = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: '2pin', hotendFan: '2pin' })] } })).text);
    expect(one.get('fan')).toEqual({ pin: 'fan_part_cooling_pin' });
    expect(one.get('heater_fan toolhead_cooling_fan')).toEqual({ heater: 'extruder', pin: 'fan_toolhead_cooling_pin' });
    const two = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: '2pin' }), head({ partFan: '2pin-toolboard', hotendFan: '2pin-toolboard' })] } }, [null, 'tool-q'])).text);
    expect(two.has('fan')).toBe(false);
    expect(two.get('fan_generic part_fan_t0')).toEqual({ pin: 'fan_part_cooling_pin' });
    expect(two.get('fan_generic part_fan_t1')).toEqual({ pin: 'toolboard_t1:fan_part_cooling_pin' });
    expect(two.get('heater_fan toolhead_cooling_fan_t1')).toMatchObject({ heater: 'extruder1', pin: '!toolboard_t1:fan_toolhead_cooling_pin', cycle_time: '0.0001', max_power: '0.5' });
  });

  it('CPAP BLOWER (C17, Q426): the user\'s cpap_pin_tN and the library values, single tool and IDEX', () => {
    const lib = { max_power: '0.8', cycle_time: '0.005', hardware_pwm: 'False', kick_start_time: '0.1', off_below: '0.1', shutdown_speed: '0' };
    const one = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin' })] } })).text);
    expect(one.get('fan')).toEqual({ pin: 'cpap_pin_t0', ...lib });
    const two = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin-toolboard' }), head({ partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin-toolboard' })] } }, ['tool-q', 'tool-q'])).text);
    expect(two.get('fan_generic part_fan_t0')).toEqual({ pin: 'cpap_pin_t0', ...lib });
    expect(two.get('fan_generic part_fan_t1')).toEqual({ pin: 'cpap_pin_t1', ...lib });
    // a library fan id that isn't in the library is refused, never guessed
    expect(() => writeHardwareCfg(input({ hw: { heads: [head({ partFan: 'fan:NOPE' })] } }))).toThrow(/Unknown fan wiring/);
  });

  it('4-pin fans: inverted on a 2-pin port unless the board already inverts it; dedicated port with tach and enable', () => {
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: '4pin-dedicated-toolboard', hotendFan: '4pin-toolboard' })], controllerFan: '4pin' } }, ['tool-q'])).text);
    expect(s.get('fan')).toEqual({
      pin: 'toolboard_t0:4p_fan_part_cooling_pin',
      cycle_time: '0.00004',
      tachometer_pin: '^toolboard_t0:4p_fan_part_cooling_tach_pin',
      tachometer_ppr: '2',
      tachometer_poll_interval: '0.0005',
      enable_pin: 'toolboard_t0:4p_fan_part_cooling_enable_pin',
    });
    expect(s.get('heater_fan toolhead_cooling_fan')).toMatchObject({ pin: 'toolboard_t0:fan_toolhead_cooling_pin', cycle_time: '0.00004' });
    expect(s.get('controller_fan MCU_Cooling_Fan')).toEqual({ pin: '!fan_controller_board_pin', cycle_time: '0.00004' });
    const d = sections(writeHardwareCfg(input({ hw: { heads: [head()], controllerFan: '4pin-dedicated' } })).text);
    expect(d.get('controller_fan MCU_Cooling_Fan')).toMatchObject({ pin: '4p_controller_board_pin', tachometer_pin: '^4p_controller_board_tach_pin' });
  });

  it("2-pin ports with the board's own speed wire and enable (Orbitool O2S): RPM + enable for 2/3-wire fans; none = nothing", () => {
    const pins = { main: MAIN, toolboards: [[...TOOL, ['fan_part_cooling_tach_pin', 'PB7'], ['fan_part_cooling_enable_pin', 'PB8'], ['fan_toolhead_cooling_tach_pin', 'PB13']]] } as BoardPins;
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: '2pin-toolboard', hotendFan: '2pin-toolboard' })] }, pins }, ['tool-q'])).text);
    expect(s.get('fan')).toEqual({
      pin: 'toolboard_t0:fan_part_cooling_pin',
      tachometer_pin: 'toolboard_t0:fan_part_cooling_tach_pin',
      tachometer_ppr: '2',
      tachometer_poll_interval: '0.0005',
      enable_pin: 'toolboard_t0:fan_part_cooling_enable_pin',
    });
    expect(s.get('heater_fan toolhead_cooling_fan')).toEqual({
      heater: 'extruder',
      pin: '!toolboard_t0:fan_toolhead_cooling_pin',
      cycle_time: '0.0001',
      max_power: '0.5',
      tachometer_pin: 'toolboard_t0:fan_toolhead_cooling_tach_pin',
      tachometer_ppr: '2',
      tachometer_poll_interval: '0.0005',
    });
    // a board without them (TOOL as is): no speed or enable lines on the 2-pin ports
    const n = sections(writeHardwareCfg(input({ hw: { heads: [head({ partFan: '2pin-toolboard', hotendFan: '2pin-toolboard' })] } }, ['tool-q'])).text);
    expect(n.get('fan')).toEqual({ pin: 'toolboard_t0:fan_part_cooling_pin' });
    expect(n.get('heater_fan toolhead_cooling_fan')!.tachometer_pin).toBeUndefined();
  });

  it('chamber light and air filter on the main board (Q110); none picked = no sections', () => {
    const pins = { main: [...MAIN, ['chamber_lighting_pin', 'PD1'], ['chamber_filter_4p_fan_pin', 'PD2'], ['chamber_filter_4p_fan_enable_pin', 'PD3']], toolboards: [null] } as BoardPins;
    const hw = { heads: [head()], chamberLighting: { id: 'light-q', connectedTo: 'controlboard' }, chamberAirFilter: { id: 'filter-q', connectedTo: 'controlboard' } };
    const s = sections(writeHardwareCfg(input({ hw, pins })).text);
    expect(s.get('output_pin chamber_light')).toEqual({ pin: 'chamber_lighting_pin', value: '1' });
    expect(s.get('fan_generic filter')).toEqual({ pin: '!chamber_filter_4p_fan_pin', enable_pin: 'chamber_filter_4p_fan_enable_pin' });
    const none = sections(writeHardwareCfg(input({ pins })).text);
    expect(none.has('output_pin chamber_light') || none.has('fan_generic filter')).toBe(false);
    // A board without the pins, or a part on a toolboard, stops the Save.
    expect(() => writeHardwareCfg(input({ hw }))).toThrow(/no chamber_lighting_pin for the chamber light/);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head()], chamberAirFilter: { id: 'f', connectedTo: 'toolboard' } }, pins }))).toThrow(/main board only/);
  });

  it('VAOC light, fan and nozzle switch on the main board, IDEX only (steps C, C2)', () => {
    const pins = { main: [...MAIN, ['e1_heater_pin', 'PA1'], ['e1_sensor_pin', 'PA2'], ['ratrig_vaoc_led_pin', 'PB10'], ['ratrig_vaoc_fan_pin', 'PD13'], ['ratrig_vaoc_probe_pin', 'PG10']], toolboards: [null, null] } as BoardPins;
    const vaoc = { id: 'rat-rig-vaoc', connectedTo: 'controlboard' };
    const two = () => input({ hw: { heads: [head(), head()], toolheadAlignmentSystem: vaoc }, pins }, [null, null]);
    const s = sections(writeHardwareCfg(two()).text);
    expect(s.get('neopixel VAOC_LED')).toEqual({ pin: 'ratrig_vaoc_led_pin', chain_count: '6', color_order: 'GRB' });
    expect(s.get('heater_fan VAOC_fan')).toEqual({ pin: 'ratrig_vaoc_fan_pin', heater: 'heater_bed', heater_temp: '50', fan_speed: '1' });
    expect(s.get('raven_nozzle_probe')).toEqual({
      pin: '^ratrig_vaoc_probe_pin', x_offset: '37.5', y_offset: '0', z_offset: '-7', speed: '3', lift_speed: '15', samples: '5',
      samples_drop: '1', sample_retract_dist: '3', samples_result: 'median', samples_tolerance: '0.005', samples_tolerance_retries: '10',
    });
    expect(s.has('z_offset_probe')).toBe(false);
    // the camera's own settings (Q136/Q137): autofocus off + sharpness 4, by raven_vaoc_camera.py
    expect(s.get('raven_vaoc_camera')).toEqual({ device: '/dev/RavenOS/vaoc-camera', sharpness: '4' });
    // a board without the switch pin: light and fan, no switch
    const noSwitch = { main: pins.main.filter(([n]) => n !== 'ratrig_vaoc_probe_pin'), toolboards: [null, null] } as BoardPins;
    const s2 = sections(writeHardwareCfg(input({ hw: { heads: [head(), head()], toolheadAlignmentSystem: vaoc }, pins: noSwitch }, [null, null])).text);
    expect(s2.has('neopixel VAOC_LED') && !s2.has('raven_nozzle_probe')).toBe(true);
    // one toolhead: no VAOC, even when picked
    const one = sections(writeHardwareCfg(input({ hw: { heads: [head()], toolheadAlignmentSystem: vaoc }, pins })).text);
    expect(one.has('neopixel VAOC_LED') || one.has('raven_vaoc_camera')).toBe(false);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head(), head()], toolheadAlignmentSystem: vaoc }, pins: { main: [...MAIN, ['e1_heater_pin', 'PA1'], ['e1_sensor_pin', 'PA2']], toolboards: [null, null] } as BoardPins }, [null, null]))).toThrow(
      /no ratrig_vaoc_led_pin \/ ratrig_vaoc_fan_pin for the VAOC/,
    );
  });

  it('fan ids', () => {
    expect(fanChoice('4pin-dedicated-toolboard')).toEqual({ mode: '4pin-dedicated', toolboard: true });
    expect(fanChoice('none')).toBeNull();
    expect(() => fanChoice('3pin')).toThrow(/Unknown fan/);
  });

  it('Beacon: only its own section, our serial and mesh area; RatOS modules and macros left out (Q87)', () => {
    expect(() => writeHardwareCfg(input({ hw: { heads: [head({ probe: 'beacon-q' })] } }))).toThrow(/Beacon's serial/);
    const text = writeHardwareCfg(input({ hw: { heads: [head({ probe: 'beacon-q' })] }, probeSerial: '/dev/serial/by-id/b' })).text;
    const s = sections(text);
    expect(s.get('beacon')).toMatchObject({ serial: '/dev/serial/by-id/b', y_offset: '20', contact_mesh_min: '20,20', contact_mesh_max: '280,280' });
    expect(s.get('bed_mesh')).toEqual({ mesh_min: '20,20', mesh_max: '280,280' });
    expect(s.get('gcode_macro RavenOS')).toEqual({ variable_bed_size: '[300, 300]' });
    expect(text).not.toMatch(/true_zero|RatOS/);
  });

  it('BLTouch on the toolboard when it has the pins, else on the main board; offsets shape the mesh', () => {
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ probe: 'touch-q' })] } })).text);
    expect(s.get('bltouch')).toMatchObject({ sensor_pin: '^bltouch_sensor_pin', control_pin: 'bltouch_control_pin' });
    expect(s.has('probe_extra')).toBe(false);
    expect(s.get('bed_mesh')).toEqual({ mesh_min: '20,20', mesh_max: '280,280' });
    expect(meshArea({ x: 300, y: 300 }, { x: [0, 0], y: [0, 0] }, { x: -30, y: 25 })).toEqual({ min: [20, 25], max: [270, 280] });
  });

  it('a probe with a dock: our module, the higher lift, 20 mm mesh travel, and never a dock position from the data', () => {
    const { text } = writeHardwareCfg(input({ hw: { heads: [head({ probe: 'dock-q' })] } }));
    const s = sections(text);
    expect(s.get('raven_dock_probe')).toEqual({});
    expect(s.get('gcode_macro RavenOS')).toEqual({ variable_homing_z_hop: '25' });
    expect(s.get('bed_mesh')).toMatchObject({ horizontal_move_z: '20' });
    expect(text).not.toMatch(/stowable|ratos/i);
  });
  it('a dock probe from our library (lift in the metadata) homes with that lift too', () => {
    const x = input({ hw: { heads: [head({ probe: 'dock-q' })] } });
    const files = { ...x.files, 'configuration/z-probe/dock-q.cfg': '# Configurator Metadata\n# {"type":"stowable-probe","title":"Dock Q","zHop":25}\n\n[probe]\npin: ^bltouch_sensor_pin\nx_offset: -30\ny_offset: 0\n' };
    expect(sections(writeHardwareCfg({ ...x, files }).text).get('gcode_macro RavenOS')).toEqual({ variable_homing_z_hop: '25' });
  });
  it('a probe with a switched pin: our own lines drive it, no macros from the data', () => {
    const { text } = writeHardwareCfg(input({ hw: { heads: [head({ probe: 'pin-q' })] } }));
    const s = sections(text);
    expect(s.get('output_pin Q_ENABLE')).toEqual({ pin: 'bltouch_control_pin', value: '0' });
    expect(s.get('probe')).toMatchObject({ activate_gcode: 'SET_PIN PIN=Q_ENABLE VALUE=1\nG4 P500', deactivate_gcode: 'SET_PIN PIN=Q_ENABLE VALUE=0' });
    expect(s.has('raven_dock_probe')).toBe(false);
    expect(s.get('bed_mesh')).not.toHaveProperty('horizontal_move_z');
    expect(text).not.toMatch(/Q_DEPLOY|Q_STOW/);
  });

  it('accelerometers: toolboard built-in always, main board / Pi when picked; resonance tester at the bed centre', () => {
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ xAccelerometer: 'controlboard', yAccelerometer: 'toolboard' })] } }, ['tool-q'])).text);
    expect(s.get('adxl345 toolboard_t0')).toEqual({ axes_map: 'y, z, x', cs_pin: 'toolboard_t0:PA4', spi_bus: 'spi1' });
    expect(s.get('adxl345 controlboard')).toEqual({ cs_pin: 'PC1', spi_software_sclk_pin: 'PC2', spi_software_mosi_pin: 'PC3', spi_software_miso_pin: 'PC4' });
    expect(s.get('resonance_tester')).toEqual({ accel_chip_x: 'adxl345 controlboard', accel_chip_y: 'adxl345 toolboard_t0', probe_points: '150,150,20' });
    const pi = sections(writeHardwareCfg(input({ hw: { heads: [head({ xAccelerometer: 'sbc', yAccelerometer: 'sbc' })] } })).text);
    expect(pi.get('adxl345 rpi')).toEqual({ cs_pin: 'rpi:None' });
    expect(pi.get('resonance_tester')).toMatchObject({ accel_chip: 'adxl345 rpi' });
  });

  it('MCU temperatures and the board extras, per toolhead; shared sections once', () => {
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head({ hotendFan: undefined }), head()] } }, ['tool-q', 'tool-q'])).text);
    expect(s.get('temperature_sensor Main_Q_V2')).toEqual({ sensor_type: 'temperature_mcu' });
    expect(s.get('temperature_sensor Tool_Q_T1')).toEqual({ sensor_type: 'temperature_mcu', sensor_mcu: 'toolboard_t1' });
    expect(s.get('output_pin _led_t0')).toEqual({ pin: 'toolboard_t0:led_pin', value: '1' });
    expect(s.get('temperature_sensor power_t1')).toEqual({ sensor_pin: 'toolboard_t1:power_pin', sensor_type: 'q_scale' });
    const text = writeHardwareCfg(input({ hw: { heads: [head(), head()] } }, ['tool-q', 'tool-q'])).text;
    expect(text.match(/\[adc_temperature q_scale\]/g)).toHaveLength(1);
  });

  it('stops with the missing pin names and clear part errors', () => {
    expect(() => writeHardwareCfg(input({ hw: { heads: [head({ partFan: '4pin-dedicated' })] } }))).toThrow(/4p_fan_part_cooling_pin/);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head({ hotend: 'nope' })] } }))).toThrow(/hotends file "nope"/);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head({ partFan: '2pin-toolboard' })] } }))).toThrow(/has none/);
  });
  it('filament sensors: switch + RavenOS macros; Orbiter button (Smart = tangle lever); one main-board input', () => {
    const fs = (id: string, connectedTo: string) => ({ filamentSensor: { id, connectedTo } });
    const s = sections(writeHardwareCfg(input({ hw: { heads: [head(fs('orbiter-smart-sensor', 'toolboard'))] } }, ['tool-q'])).text);
    expect(s.get('filament_switch_sensor toolhead_filament_sensor_t0')).toEqual({
      switch_pin: '^toolboard_t0:filament_sensor_runout_pin',
      pause_on_runout: 'False',
      event_delay: '1.0',
      runout_gcode: '_RAVEN_RUNOUT TOOLHEAD=0',
      insert_gcode: '_RAVEN_INSERT TOOLHEAD=0',
    });
    expect(s.get('gcode_button filament_sensor_button_t0')).toEqual({ pin: '^toolboard_t0:filament_sensor_motion_pin', press_gcode: '_RAVEN_FILAMENT_BUTTON TOOLHEAD=0 TANGLE=1' });
    const plain = sections(writeHardwareCfg(input({ hw: { heads: [head(fs('orbiter-sensor', 'toolboard'))] } }, ['tool-q'])).text);
    expect(plain.get('gcode_button filament_sensor_button_t0')!.press_gcode).toBe('_RAVEN_FILAMENT_BUTTON TOOLHEAD=0');
    const inv = sections(writeHardwareCfg(input({ hw: { heads: [head(fs('generic-inverted', 'controlboard'))] } })).text);
    expect(inv.get('filament_switch_sensor toolhead_filament_sensor_t0')!.switch_pin).toBe('!filament_sensor_runout_pin');
    expect(inv.has('gcode_button filament_sensor_button_t0')).toBe(false);
    // The main board has one sensor input; a missing button pin is reported like any pin.
    expect(() => writeHardwareCfg(input({ hw: { heads: [head(fs('generic', 'controlboard')), head(fs('generic', 'controlboard'))] } }, [null, null]))).toThrow(/one filament sensor input, used by T0/);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head(fs('orbiter-sensor', 'controlboard'))] } }))).toThrow(/filament_sensor_motion_pin/);
    expect(() => writeHardwareCfg(input({ hw: { heads: [head(fs('generic', 'toolboard'))] } }))).toThrow(/T0 has none/);
    // No board picked = nothing written, never the main board's pins (run 3 2026-12-12).
    expect(() => writeHardwareCfg(input({ hw: { heads: [head(fs('orbiter-smart-sensor', ''))] } }, ['tool-q']))).toThrow(/T0's filament sensor: pick the board/);
  });
});
