// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { cpapPinFrom } from '../src/fan-profiles.js';
import { FILES as LIBRARY } from './library.js';
import { describe, expect, it } from 'vitest';
import { accessories, hwDefaultsFromData, hwListsFromData, partList, partMeta } from '../src/hw-lists.js';
import { fitToLists, optionsFrom, fromPrinterDefaults, needsBoard, withAllSensors, type HwLists } from '../src/hardware.js';

// Made-up boards and parts in RatOS's file shapes (no RatOS data in our repo).
const B = 'configuration/boards/';
const meta = (o: object) => `# WARNING\n\n# Configurator Metadata\n${JSON.stringify(o, null, 2).split('\n').map((l) => `# ${l}`).join('\n')}\n\n[extruder]\n`;
const acc = (folder: string, id: string, title: string, pins?: string[]) => ({ [`configuration/${folder}/${id}/x-definition.json`]: JSON.stringify({ title, pins }) });
const FILES: Record<string, string> = {
  [`${B}main-q/board-definition.json`]: JSON.stringify({ id: 'main-q', name: 'Main Q', ADXL345SPI: { cs_pin: 'PC1' } }),
  [`${B}main-q/config.cfg`]: '[board_pins main-q]\naliases:\n  filament_sensor_runout_pin=PG12, filament_sensor_motion_pin=PG13,\n  chamber_lighting_pin=PB1, chamber_filter_4p_fan_pin=null\n',
  [`${B}main-four/board-definition.json`]: JSON.stringify({ id: 'main-four', name: 'Four', fourPinFanConnectorCount: 2 }),
  [`${B}main-four/config.cfg`]: '[board_pins main-four]\naliases: x=PA1\n',
  [`${B}tool-q/board-definition.json`]: JSON.stringify({ id: 'tool-q', name: 'Tool Q', isToolboard: true, LIS2DW: { cs_pin: 'PA4' }, fourPinFanConnectorCount: 1 }),
  [`${B}tool-q/toolboard-config.cfg`]: '[board_pins tool-q]\naliases: filament_sensor_runout_pin=PB3\n',
  'configuration/hotends/alpha.cfg': meta({ type: 'hotend', title: 'Alpha', thermistor: 'PT1000' }),
  'configuration/hotends/beta.cfg': meta({ type: 'hotend', title: 'Beta', thermistor: 'Generic 3950' }),
  'configuration/hotends/no-meta.cfg': '[extruder]\n',
  'configuration/z-probe/beacon.cfg': meta({ type: 'static-probe', title: 'Beacon' }),
  'configuration/z-probe/micro-q.cfg': '[output_pin x]\npin: a\n[probe]\npin: b\n',
  'configuration/z-probe/shared-q.cfg': '[gcode_macro X]\ngcode:\n',
  'configuration/z-probe/klicky/klicky.cfg': meta({ type: 'stowable-probe', title: 'Old Klicky' }),
  ...acc('filament-sensors', 'generic', 'Generic Filament Sensor', ['filament_sensor_runout_pin']),
  ...acc('filament-sensors', 'orbiter-sensor', 'Orbiter Filament Sensor', ['filament_sensor_runout_pin', 'filament_sensor_motion_pin']),
  ...acc('filament-sensors', 'future', 'No pins'),
  ...acc('chamber-lighting', 'dayspring', 'Rat Rig Dayspring', ['chamber_lighting_pin']),
  ...acc('chamber-air-filters', 'rat-pack', 'Rat Rig Rat Pack', ['chamber_filter_4p_fan_pin', 'chamber_filter_4p_fan_enable_pin']),
  ...acc('toolhead-alignment-systems', 'rat-rig-vaoc', 'Rat Rig VAOC', ['ratrig_vaoc_probe_pin', 'ratrig_vaoc_led_pin', 'ratrig_vaoc_fan_pin']),
  'configuration/printers/idex-q/printer-definition.json': JSON.stringify({
    name: 'IDEX Q',
    defaults: {
      board: 'main-q',
      toolheadAlignmentSystem: { id: 'rat-rig-vaoc', connectedTo: 'controlboard' },
      toolheads: [
        { axis: 'x', hotend: 'beta', extruder: 'e', probe: 'beacon' },
        { axis: 'dual_carriage', hotend: 'alpha', thermistor: 'Generic 3950', nozzle: { type: 'CHT', diameter: 0.6 } },
      ],
      rails: [{ axis: 'x' }],
    },
  }),
};
const ids = (L: { id: string; connectedTo?: string }[]) => L.map((o) => (o.connectedTo ? `${o.id}@${o.connectedTo}` : o.id));
const idex = (over: Record<string, unknown>[] = [{}, {}], extra: Record<string, unknown> = {}) => ({
  printer: 'idex-q',
  controlboard: 'main-q',
  toolheads: [
    { axis: 'x', toolNumber: 0, toolboard: 'tool-q', ...over[0] },
    { axis: 'dual_carriage', toolNumber: 1, toolboard: null, ...over[1] },
  ],
  ...extra,
});

describe('step 9 lists from RatOS data (T9 §3b)', () => {
  it('reads the part metadata block, skips files without one and sub-folders, Z → A', () => {
    expect(partMeta(FILES['configuration/hotends/alpha.cfg']!)).toEqual({ type: 'hotend', title: 'Alpha', thermistor: 'PT1000' });
    expect(partMeta('[extruder]\n')).toBeNull();
    expect(partList(FILES, 'hotends')).toEqual([
      { id: 'beta', title: 'Beta', thermistor: 'Generic 3950' },
      { id: 'alpha', title: 'Alpha', thermistor: 'PT1000' },
    ]);
    // a probe file without a title is listed under its file name; a shared include without a probe isn't
    expect(partList(FILES, 'z-probe')).toEqual([{ id: 'micro-q', title: 'Micro q' }, { id: 'beacon', title: 'Beacon' }]);
  });

  it('accessories: known templates only, with the pins they need', () => {
    expect(accessories(FILES, 'filament-sensors')).toEqual([
      { id: 'orbiter-sensor', title: 'Orbiter Filament Sensor', pins: ['filament_sensor_runout_pin', 'filament_sensor_motion_pin'] },
      { id: 'generic', title: 'Generic Filament Sensor', pins: ['filament_sensor_runout_pin'] },
    ]);
  });

  it('T0 with a toolboard: both boards; T1 without: no main-board endstop/fans for the dual carriage', () => {
    const L = hwListsFromData(FILES, idex());
    const [t0, t1] = L.heads;
    expect(ids(t0!.xEndstop)).toEqual(['endstop-toolboard', 'endstop', 'sensorless']);
    expect(t0!.xEndstop[0]!.badge).toEqual([{ color: 'sky', children: 'Tool Q T0' }]);
    expect(t0!.xEndstop[1]!.badge).toEqual([{ color: 'purple', children: 'Main Q' }]);
    expect(ids(t0!.partFan)).toEqual(['2pin', '4pin', '2pin-toolboard', '4pin-toolboard', '4pin-dedicated-toolboard', 'fan:CPAP-BLOWER']);
    // a toolboard 4-pin port: part fan yes (> 0), hotend fan no (> 1)
    expect(ids(t0!.hotendFan)).toEqual(['2pin', '4pin', '2pin-toolboard', '4pin-toolboard']);
    expect(ids(t1!.xEndstop)).toEqual([]);
    // C17 (Q426): a library blower with its own driver on a pin the user names: offered for every toolhead
    expect(ids(t1!.partFan)).toEqual(['fan:CPAP-BLOWER']);
    expect(ids(t1!.yEndstop)).toEqual(['endstop', 'sensorless']);
  });

  it('CPAP BLOWER (Q619): the pins follow the fans picked now, on a real Octopus', () => {
    const L = hwListsFromData(LIBRARY, { controlboard: 'btt-octopus-pro-h723-11', toolheads: [{ axis: 'x', toolNumber: 0, hotendFan: '2pin' }, { axis: 'dual_carriage', toolNumber: 1 }] });
    const ports = optionsFrom(L.heads[0]!.partFan).find((o) => o.id === 'fan:CPAP-BLOWER')!.ports;
    const heads = (t0Hotend: string) => [{ partFan: 'fan:CPAP-BLOWER', hotendFan: t0Hotend }, { partFan: 'fan:CPAP-BLOWER', hotendFan: '2pin-toolboard' }];
    expect([0, 1].map((i) => cpapPinFrom(ports, heads('2pin-toolboard'), i))).toEqual(['PA8', 'PE5']);
    expect([0, 1].map((i) => cpapPinFrom(ports, heads('2pin'), i))).toEqual(['PA8', null]);
  });

  it('filament sensors: on each board with the pins; never T1 on the main board', () => {
    const L = hwListsFromData(FILES, idex());
    expect(ids(L.heads[0]!.filamentSensor)).toEqual(['orbiter-sensor@controlboard', 'generic@controlboard', 'generic@toolboard']);
    expect(L.heads[0]!.filamentSensor[2]!.badge).toEqual([{ color: 'sky', children: 'Tool Q T0' }]);
    expect(ids(L.heads[1]!.filamentSensor)).toEqual([]);
    // and the app still lists the rest as unwired
    expect(withAllSensors(optionsFrom(L.heads[1]!.filamentSensor)).every((o) => o.unwired)).toBe(true);
  });

  it('fresh setup (run 3, 2026-12-12): defaults → lists → fit never guesses a board or a part', () => {
    const files = { ...FILES };
    const def = JSON.parse(files['configuration/printers/idex-q/printer-definition.json']!);
    def.defaults.toolheads[0].filamentSensor = { id: 'generic' }; // RatOS-style: no board in the default
    files['configuration/printers/idex-q/printer-definition.json'] = JSON.stringify(def);
    const raw = fromPrinterDefaults(hwDefaultsFromData(files, 'idex-q'), ['T0', 'T1']);
    const q = hwListsFromData(files, idex());
    const conv = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, optionsFrom(v)]));
    const L = {
      hotends: optionsFrom(partList(files, 'hotends')),
      extruders: [],
      probes: [],
      thermistors: [],
      heads: q.heads.map((h) => conv(h as Record<string, unknown>)),
      controllerFan: optionsFrom(q.controllerFan),
      chamberLighting: optionsFrom(q.chamberLighting),
      chamberAirFilter: optionsFrom(q.chamberAirFilter),
      toolheadAlignmentSystem: optionsFrom(q.toolheadAlignmentSystem),
    } as unknown as HwLists;
    const s = fitToLists(raw, L);
    // T0's sensor fits the main board and Tool Q: the user picks, it's never the main board by itself
    expect(s.heads[0]!.filamentSensor).toEqual({ id: 'generic', connectedTo: '' });
    expect(needsBoard(s.heads[0]!.filamentSensor)).toBe(true);
    // no endstop / fans in the defaults: empty, not the list's first option
    expect(s.heads[0]!.xEndstop).toBeUndefined();
    expect(s.heads[0]!.partFan).toBeUndefined();
  });

  it('accelerometers: board ports and Beacon with a Beacon probe', () => {
    const L = hwListsFromData(FILES, idex([{ probe: 'beacon' }, {}]));
    expect(ids(L.heads[0]!.xAccelerometer)).toEqual(['none', 'sbc', 'controlboard', 'toolboard', 'beacon']);
    expect(ids(L.heads[1]!.yAccelerometer)).toEqual(['none', 'sbc', 'controlboard']);
  });

  it('printer parts: only where the main board has every pin (a "null" pin is no pin)', () => {
    const L = hwListsFromData(FILES, idex());
    expect(ids(L.chamberLighting)).toEqual(['dayspring@controlboard']);
    expect(ids(L.chamberAirFilter)).toEqual([]);
    expect(ids(L.toolheadAlignmentSystem)).toEqual([]);
    expect(ids(L.controllerFan)).toEqual(['2pin', '4pin', 'none']);
    expect(L.thermistors).toContain('PT1000');
  });

  it('two 4-pin ports on the main board are shared by the controller fan and the hotend fan', () => {
    const q = (hotendFan?: string, controllerFan?: string) => hwListsFromData(FILES, { controlboard: 'main-four', toolheads: [{ axis: 'x', toolNumber: 0, toolboard: null, hotendFan }], ...(controllerFan ? { controllerFan } : {}) });
    expect(ids(q().controllerFan)).toContain('4pin-dedicated');
    expect(ids(q('4pin-dedicated').controllerFan)).not.toContain('4pin-dedicated');
    expect(ids(q(undefined, '4pin-dedicated').heads[0]!.hotendFan)).not.toContain('4pin-dedicated');
    expect(ids(q().heads[0]!.partFan)).toContain('4pin-dedicated');
  });

  it('an unknown board: main-board options with the plain name, no pins', () => {
    const L = hwListsFromData(FILES, { controlboard: 'not-there', toolheads: [{ axis: 'x', toolNumber: 0, toolboard: null }] });
    expect(L.heads[0]!.xEndstop[0]!.badge).toEqual([{ color: 'purple', children: 'Control Board' }]);
    expect(L.heads[0]!.filamentSensor).toEqual([]);
  });

  it('defaults: the definition with the hotend thermistor and a 0.4 regular nozzle filled in', () => {
    const d = hwDefaultsFromData(FILES, 'idex-q');
    const th = d.toolheads as Record<string, unknown>[];
    expect(th[0]).toMatchObject({ hotend: 'beta', thermistor: 'Generic 3950', nozzle: { type: 'Regular', diameter: 0.4 } });
    expect(th[1]).toMatchObject({ thermistor: 'Generic 3950', nozzle: { type: 'CHT', diameter: 0.6 } });
    expect(d.rails).toEqual([{ axis: 'x' }]);
    expect(d.toolheadAlignmentSystem).toEqual({ id: 'rat-rig-vaoc', connectedTo: 'controlboard' });
    expect(hwDefaultsFromData(FILES, 'nope')).toEqual({});
  });
});
