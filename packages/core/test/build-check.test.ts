// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** Build checks (2026-12-23): read from the files about to be written; the save needs a confirmation of exactly them. */
import { describe, expect, it } from 'vitest';
import { buildChecks, checksKey, unconfirmed } from '../src/build-check.js';
import { FILES } from './library.js';

const RAVENOS = [
  '[board_pins btt-octopus-11]',
  'aliases:',
  '\tz0_step_pin=PC13,',
  '\te_heater_pin=PA2,',
  '[stepper_z]',
  'step_pin: z0_step_pin',
  'endstop_pin: probe:z_virtual_endstop',
  '[stepper_z1]',
  'step_pin: z1_step_pin',
  '[extruder]',
  'step_pin: e_step_pin',
  'heater_pin: e_heater_pin',
  'sensor_type: ATC Semitec 104GT-2',
  '[heater_bed]',
  'heater_pin: heater_bed_heating_pin',
  '[probe]',
  'pin: ~!probe_pin',
  'x_offset: 0',
  'y_offset: 25.0',
].join('\n');
const TOP = ['[include RavenOS.cfg]', '[stepper_z]', 'rotation_distance: 8', '[stepper_z1]', 'rotation_distance: 8', '[probe]', 'z_offset: 0'].join('\n');
const ST = {
  main: { id: 'btt-octopus-11' },
  motors: [
    { axis: 'z', title: 'Z left', slot: 'MOTOR2' },
    { axis: 'z1', title: 'Z rear', slot: null },
    { axis: 'extruder', title: 'Extruder T0', slot: 'toolboard' },
  ],
  hw: { heads: [{ hotend: 'dragon-high-flow', thermistor: 'ATC Semitec 104GT-2' }] },
};

describe('build checks', () => {
  const C = buildChecks(FILES, ST, [RAVENOS, TOP]);
  const lines = (id: string) => C.find((c) => c.id === id)!.lines;

  it('show each motor’s socket by the board’s name for it, with the step pin it resolves to', () => {
    expect(C.map((c) => c.id)).toEqual(['sockets', 'zdrive', 'probe', 'heaters']);
    expect(lines('sockets')).toEqual([
      'Z left: MOTOR 2 · step_pin z0_step_pin (PC13)',
      'Z rear: no socket picked · step_pin z1_step_pin',
      'Extruder T0: the toolboard’s own driver · step_pin e_step_pin',
    ]);
  });
  it('show the Z drive, with printer.cfg’s value winning over RavenOS.cfg’s', () => {
    expect(lines('zdrive')).toEqual(['[stepper_z] rotation_distance 8', '[stepper_z1] rotation_distance 8']);
  });
  it('show how Z homes and the probe’s pin and offsets', () => {
    expect(lines('probe')).toEqual(['Z homes on the probe (probe:z_virtual_endstop)', '[probe] pin ~!probe_pin · x_offset 0 · y_offset 25.0 · z_offset 0']);
    const sw = buildChecks(FILES, ST, ['[board_pins b]\naliases: z_endstop_pin=PG10\n[stepper_z]\nendstop_pin: ^z_endstop_pin\n']);
    expect(sw.find((c) => c.id === 'probe')!.lines).toEqual(['Z homes on a switch: endstop_pin ^z_endstop_pin (PG10)']);
  });
  it('show the hotend picked (or that none is) and each heater', () => {
    expect(lines('heaters')).toEqual([
      'T0 hotend: dragon-high-flow · thermistor ATC Semitec 104GT-2',
      '[extruder] heater_pin e_heater_pin (PA2) · sensor_type ATC Semitec 104GT-2',
      '[heater_bed] heater_pin heater_bed_heating_pin',
    ]);
    expect(buildChecks(FILES, { ...ST, hw: { heads: [{}] } }, [RAVENOS]).find((c) => c.id === 'heaters')!.lines[0]).toBe('T0 hotend: not picked');
  });

  it('the save refuses without a confirmation, and with one of other checks (a socket changed since)', () => {
    expect(unconfirmed(C, undefined)).toMatch(/confirm the build checks/);
    expect(unconfirmed(C, checksKey(C))).toBeNull();
    const moved = buildChecks(FILES, { ...ST, motors: ST.motors.map((m) => (m.axis === 'z' ? { ...m, slot: 'MOTOR5' } : m)) }, [RAVENOS, TOP]);
    expect(unconfirmed(moved, checksKey(C))).toMatch(/changed since you confirmed/);
  });
});
