// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** Build checks (2026-12-23): read from the config as the save leaves it; the save needs a confirmation of exactly them. */
import { describe, expect, it } from 'vitest';
import { buildChecks, checksKey, unconfirmed } from '../src/build-check.js';
import { effectiveConfig, filesAfter } from '../src/config-save.js';
import type { ConfigFile } from '../src/summary.js';
import { FILES } from './library.js';

const RAVENOS = [
  '[board_pins btt-octopus-11]',
  'aliases:',
  '\tz0_step_pin=PC13,',
  '\te_heater_pin=PA2,',
  '\theater_bed_heating_pin=PA1,',
  '\tprobe_pin=PB7,',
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
  hw: { heads: [{ hotend: 'dragon-high-flow', thermistor: 'ATC Semitec 104GT-2' }], picked: ['T0.hotend'] },
};
/** printer.cfg with RavenOS.cfg in place, as Klipper reads it. */
const EFF = effectiveConfig(TOP, (p) => (p === 'RavenOS.cfg' ? RAVENOS : null)).text;

describe('build checks', () => {
  const C = buildChecks(FILES, ST, EFF);
  const lines = (id: string) => C.find((c) => c.id === id)!.lines;

  it('show each motor’s socket by the board’s name for it, with the step pin it resolves to', () => {
    expect(C.map((c) => c.id)).toEqual(['sockets', 'zdrive', 'probe', 'heaters']);
    expect(lines('sockets')).toEqual([
      'Z left: MOTOR 2 on Octopus V1.1 F446 · step_pin z0_step_pin = PC13 on Octopus V1.1 F446',
      'Z rear: no socket picked · step_pin z1_step_pin (no pin with this name on Octopus V1.1 F446: check it)',
      'Extruder T0: the toolboard’s own driver · step_pin e_step_pin (no pin with this name on Octopus V1.1 F446: check it)',
    ]);
  });
  it('show the Z drive, with printer.cfg’s value winning over RavenOS.cfg’s', () => {
    expect(lines('zdrive')).toEqual(['[stepper_z] rotation_distance 8', '[stepper_z1] rotation_distance 8']);
  });
  it('show how Z homes and the probe’s pin and offsets', () => {
    expect(lines('probe')).toEqual(['Z homes on the probe (probe:z_virtual_endstop)', '[probe] pin ~!probe_pin = PB7 on Octopus V1.1 F446 · x_offset 0 · y_offset 25.0 · z_offset 0']);
    const sw = buildChecks(FILES, ST, '[board_pins b]\naliases: z_endstop_pin=PG10\n[stepper_z]\nendstop_pin: ^z_endstop_pin\n');
    expect(sw.find((c) => c.id === 'probe')!.lines).toEqual(['Z homes on a switch: endstop_pin ^z_endstop_pin = PG10 on Octopus V1.1 F446']);
  });
  it('show the hotend picked (or that none is) and each heater', () => {
    expect(lines('heaters')).toEqual([
      'T0 hotend: dragon-high-flow · thermistor ATC Semitec 104GT-2',
      '[extruder] heater_pin e_heater_pin = PA2 on Octopus V1.1 F446 · sensor_type ATC Semitec 104GT-2',
      '[heater_bed] heater_pin heater_bed_heating_pin = PA1 on Octopus V1.1 F446',
    ]);
    expect(buildChecks(FILES, { ...ST, hw: { heads: [{}] } }, RAVENOS).find((c) => c.id === 'heaters')!.lines[0]).toBe('T0 hotend: not picked');
  });

  it('the save refuses without a confirmation, and with one of other checks (a socket changed since)', () => {
    expect(unconfirmed(C, undefined)).toMatch(/confirm the build checks/);
    expect(unconfirmed(C, checksKey(C))).toBeNull();
    const moved = buildChecks(FILES, { ...ST, motors: ST.motors.map((m) => (m.axis === 'z' ? { ...m, slot: 'MOTOR5' } : m)) }, EFF);
    expect(unconfirmed(moved, checksKey(C))).toMatch(/changed since you confirmed/);
  });
  it('the save refuses while a hotend is still the printer’s default, not one you picked or confirmed', () => {
    expect(unconfirmed(C, checksKey(C), { heads: ST.hw.heads, picked: [] })).toMatch(/pick the hotend for T0/);
    expect(unconfirmed(C, checksKey(C), ST.hw)).toBeNull();
  });

  it('a bare pin name is the main board’s; a toolboard’s pins keep their MCU and board', () => {
    const st = { ...ST, toolboards: [{ id: 'ldo-nitehawk-36' }] };
    const text = ['[board_pins main]', 'aliases: e_heater_pin=PA2', '[board_pins tb]', 'mcu: toolboard_t0', 'aliases: e_heater_pin=gpio23', '[extruder]', 'heater_pin: toolboard_t0:e_heater_pin', '[heater_bed]', 'heater_pin: e_heater_pin'].join('\n');
    const h = buildChecks(FILES, st, text).find((c) => c.id === 'heaters')!.lines;
    expect(h[1]).toMatch(/^\[extruder\] heater_pin toolboard_t0:e_heater_pin = gpio23 on .+ \(toolboard_t0\)/);
    expect(h[2]).toMatch(/^\[heater_bed\] heater_pin e_heater_pin = PA2 on /);
    expect(h[2]).not.toMatch(/toolboard/);
    const missing = buildChecks(FILES, st, '[board_pins tb]\nmcu: toolboard_t0\naliases: x=gpio1\n[heater_bed]\nheater_pin: e_heater_pin\n').find((c) => c.id === 'heaters')!.lines;
    expect(missing[1]).toMatch(/no pin with this name on .+: check it/);
  });

  it('say which included files weren’t read', () => {
    const eff = effectiveConfig('[include mine/*.cfg]\n[include gone.cfg]\n' + TOP, (p) => (p === 'RavenOS.cfg' ? RAVENOS : null));
    expect(eff.unresolved).toEqual(['mine/*.cfg', 'gone.cfg']);
    const c = buildChecks(FILES, ST, eff.text, eff.unresolved);
    expect(c.every((x) => x.lines.at(-1)!.startsWith('Not read: mine/*.cfg, gone.cfg'))).toBe(true);
  });
});

describe('the config the checks read: the files as the save leaves them', () => {
  const row = (fileName: string, o: Partial<ConfigFile>): ConfigFile => ({ fileName, state: 'changed', diff: null, ...o });
  const rows = [row('printer.cfg', { newContent: TOP, diskContent: '[include RavenOS.cfg]\n[stepper_z]\nrotation_distance: 4', overwrite: false }), row('RavenOS.cfg', { newContent: RAVENOS, overwrite: true })];
  const zOf = (lists: Parameters<typeof filesAfter>[1]) => {
    const after = filesAfter(rows, lists);
    const eff = effectiveConfig(after['printer.cfg']!, (p) => after[p] ?? null);
    return buildChecks(FILES, ST, eff.text, eff.unresolved).find((c) => c.id === 'zdrive')!.lines[0];
  };
  const none = { overwriteFiles: [], skipFiles: [], mergedFiles: [] };

  it('a file you keep (not overwritten) is checked as it is on the printer', () => {
    expect(zOf(none)).toBe('[stepper_z] rotation_distance 4');
    expect(zOf({ ...none, skipFiles: ['printer.cfg'] })).toBe('[stepper_z] rotation_distance 4');
  });
  it('a file you overwrite or merge is checked as written', () => {
    expect(zOf({ ...none, overwriteFiles: ['printer.cfg'] })).toBe('[stepper_z] rotation_distance 8');
    expect(zOf({ ...none, mergedFiles: [{ fileName: 'printer.cfg', content: '[include RavenOS.cfg]\n[stepper_z]\nrotation_distance: 2' }] })).toBe('[stepper_z] rotation_distance 2');
  });
  it('SAVE_CONFIG’s values win, as Klipper applies them last', () => {
    const after = { 'printer.cfg': TOP + '\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# [stepper_z]\n#*# rotation_distance = 7.9\n', 'RavenOS.cfg': RAVENOS };
    const eff = effectiveConfig(after['printer.cfg'], (p) => (after as Record<string, string>)[p] ?? null);
    expect(buildChecks(FILES, ST, eff.text).find((c) => c.id === 'zdrive')!.lines[0]).toBe('[stepper_z] rotation_distance 7.9');
  });
});
