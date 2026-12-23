// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** Build checks (2026-12-23): read from the config as the save leaves it; the save needs a confirmation of exactly them. */
import { describe, expect, it } from 'vitest';
import { buildChecks, checksKey, provisionable, unconfirmed } from '../src/build-check.js';
import { checksAfter, effectiveConfig, filesAfter } from '../src/config-save.js';
import { emptyAddons } from '../src/addons.js';
import { OWN_SAVED_DB_KEY, ownPrint, planOwnFiles, writeOwnFiles } from '../src/own-files.js';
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
    { axis: 'z', title: 'Z left', slot: 'MOTOR5' },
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
      'Z left: MOTOR 5 on Octopus V1.1 F446 · step_pin z0_step_pin = PC13 on Octopus V1.1 F446',
      'Z rear: no motor socket of Octopus V1.1 F446 has this step pin (none picked) · step_pin z1_step_pin (no pin with this name on Octopus V1.1 F446: check it)',
      // The toolboard's driver, but a bare pin name is the main board's: called out.
      'Extruder T0: no motor socket of Octopus V1.1 F446 has this step pin (you picked the toolboard’s own driver) · step_pin e_step_pin (no pin with this name on Octopus V1.1 F446: check it)',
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
    const moved = buildChecks(FILES, { ...ST, motors: ST.motors.map((m) => (m.axis === 'z' ? { ...m, slot: 'MOTOR2' } : m)) }, EFF);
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

describe('build checks bind what Klipper will actually do', () => {
  const zLine = (c: ReturnType<typeof buildChecks>) => c.find((x) => x.id === 'zdrive')!.lines[0];

  it('a globbed include is read file by file (sorted), and a later file’s value wins', () => {
    const files: Record<string, string> = { 'printer.cfg': '[include RavenOS.cfg]\n[include mine/*.cfg]\n', 'RavenOS.cfg': RAVENOS, 'mine/a.cfg': '[stepper_z]\nrotation_distance: 4', 'mine/b.cfg': '[stepper_z]\nrotation_distance: 2', 'other/c.cfg': '[stepper_z]\nrotation_distance: 9' };
    const eff = effectiveConfig(files['printer.cfg']!, (p) => files[p] ?? null, Object.keys(files));
    expect(eff.unresolved).toEqual([]);
    expect(zLine(buildChecks(FILES, ST, eff.text))).toBe('[stepper_z] rotation_distance 2');
    expect(effectiveConfig(files['printer.cfg']!, (p) => files[p] ?? null).unresolved).toEqual(['mine/*.cfg']);
  });

  it('an include that can’t be read, or climbs out of config/, blocks the save', () => {
    const eff = effectiveConfig('[include ../outside.cfg]\n[include gone.cfg]\n' + TOP, (p) => (p === 'RavenOS.cfg' ? RAVENOS : null));
    expect(eff.unresolved).toEqual(['../outside.cfg', 'gone.cfg']);
    const c = buildChecks(FILES, ST, eff.text, eff.unresolved);
    expect(unconfirmed(c, checksKey(c), ST.hw)).toMatch(/\.\.\/outside\.cfg, gone\.cfg couldn’t be read/);
  });

  it('your own files are checked as their writer leaves them (it runs right after the config)', async () => {
    // printer.cfg without its own Z value: the add-on folder's include (put after RavenOS.cfg's) decides it.
    const top = '[include RavenOS.cfg]\n';
    const pi: Record<string, string> = { 'printer.cfg': top, 'RavenOS.cfg': RAVENOS, 'mine/z.cfg': '[stepper_z]\nrotation_distance: 4' };
    const mr = {
      downloadText: async (_r: string, p: string) => {
        if (!(p in pi)) throw Object.assign(new Error('404'), { status: 404 });
        return pi[p]!;
      },
      listFiles: async () => Object.keys(pi).map((path) => ({ path, modified: 0, size: 0 })),
      dbGet: async (_ns: string, k: string) => (k === OWN_SAVED_DB_KEY ? { 'mine/z.cfg': ownPrint(pi['mine/z.cfg']!) } : null),
    };
    const rows: ConfigFile[] = [{ fileName: 'printer.cfg', state: 'unchanged', diff: null, newContent: top }, { fileName: 'RavenOS.cfg', state: 'unchanged', diff: null, newContent: RAVENOS }];
    const none = { overwriteFiles: [], skipFiles: [], mergedFiles: [] };
    const addons = { ...emptyAddons(), macros: [{ name: 'mine', dir: 'mine', files: [{ name: 'z.cfg', text: '[stepper_z]\nrotation_distance: 2\n' }] }] };
    const st = { ...ST, printer: { id: 'x' } } as never;
    const plan = await planOwnFiles(mr as never, addons, []);
    expect(zLine(await checksAfter(mr as never, FILES, st, rows, none, { addons, useOurs: [], plan }))).toBe('[stepper_z] rotation_distance 2');
    // Without your files' writer the folder isn't included: no Z value at all.
    expect(zLine(await checksAfter(mr as never, FILES, st, rows, none))).toBe('[stepper_z] no rotation_distance');
  });

  it('the socket is the one the config’s step pin is on; a different pick is called out', () => {
    const moved = { ...ST, motors: ST.motors.map((m) => (m.axis === 'z' ? { ...m, slot: 'MOTOR2' } : m)) };
    const line = buildChecks(FILES, moved, EFF).find((c) => c.id === 'sockets')!.lines[0];
    expect(line).toMatch(/^Z left: MOTOR 5 on Octopus V1\.1 F446 \(you picked MOTOR 2 on Octopus V1\.1 F446; the config on the printer says MOTOR 5 on Octopus V1\.1 F446\)/);
  });

  it('a homing override is shown as written, so editing it needs a new confirmation', () => {
    const a = buildChecks(FILES, ST, EFF + '\n[homing_override]\naxes: z\ngcode:\n  G28 Z\n');
    expect(a.find((c) => c.id === 'probe')!.lines).toContain('[homing_override] runs instead of G28 (not checked by the app: read it) · axes: z · gcode: G28 Z');
    const b = buildChecks(FILES, ST, EFF + '\n[homing_override]\naxes: z\ngcode:\n  G0 Z-50\n  G28 Z\n');
    expect(unconfirmed(b, checksKey(a), ST.hw)).toMatch(/changed since you confirmed/);
  });
});

describe('the save writes what was checked', () => {
  const top = '[include RavenOS.cfg]\n';
  const fake = (pi: Record<string, string>) => ({
    pi,
    up: [] as string[],
    downloadText: async (_r: string, p: string) => {
      if (!(p in pi)) throw Object.assign(new Error('404'), { status: 404 });
      return pi[p]!;
    },
    listFiles: async () => Object.keys(pi).map((path) => ({ path, modified: 0, size: 0 })),
    dbGet: async (_ns: string, k: string) => (k === OWN_SAVED_DB_KEY ? { 'mine/z.cfg': ownPrint('[stepper_z]\nrotation_distance: 4') } : null),
    dbSet: async () => {},
    deleteFile: async () => {},
    async uploadFile(_r: string, p: string, t: string) {
      this.up.push(p);
      pi[p] = t;
    },
  });
  const rows: ConfigFile[] = [{ fileName: 'printer.cfg', state: 'unchanged', diff: null, newContent: top }, { fileName: 'RavenOS.cfg', state: 'unchanged', diff: null, newContent: RAVENOS }];
  const none = { overwriteFiles: [], skipFiles: [], mergedFiles: [] };
  const addons = { ...emptyAddons(), macros: [{ name: 'mine', dir: 'mine', files: [{ name: 'z.cfg', text: '[stepper_z]\nrotation_distance: 2\n' }] }] };
  const st = { ...ST, printer: { id: 'x' } } as never;
  const checks = async (mr: ReturnType<typeof fake>) => {
    const plan = await planOwnFiles(mr as never, addons, []);
    return { plan, c: await checksAfter(mr as never, FILES, st, rows, none, { addons, useOurs: [], plan }) };
  };

  it('a file of yours edited on the printer after you confirmed: the save’s fresh plan differs, so it refuses', async () => {
    const mr = fake({ 'printer.cfg': top, 'RavenOS.cfg': RAVENOS, 'mine/z.cfg': '[stepper_z]\nrotation_distance: 4' });
    const before = await checks(mr);
    mr.pi['mine/z.cfg'] = '[stepper_z]\nrotation_distance: 5'; // edited in Mainsail: kept by the writer, not replaced
    const now = await checks(mr);
    expect(now.c.find((c) => c.id === 'zdrive')!.lines[0]).toMatch(/^\[stepper_z\] rotation_distance 5/);
    expect(unconfirmed(now.c, checksKey(before.c), ST.hw)).toMatch(/changed since you confirmed/);
  });

  it('the writer writes the checked plan, not a new read of the printer', async () => {
    const mr = fake({ 'printer.cfg': top, 'RavenOS.cfg': RAVENOS, 'mine/z.cfg': '[stepper_z]\nrotation_distance: 4' });
    const { plan } = await checks(mr);
    mr.pi['mine/z.cfg'] = 'changed after the check';
    await writeOwnFiles(mr as never, addons, [], plan);
    expect(mr.pi['mine/z.cfg']).toBe('[stepper_z]\nrotation_distance: 2\n');
  });

  it('first install: an add-on’s config isn’t on the Pi yet, so the save refuses until the add-on is installed (it goes first)', () => {
    const cfg = '[include RavenOS.cfg]\n[include bigtreetech-mms/mms/mms.cfg]\n';
    const pi: Record<string, string> = { 'printer.cfg': cfg, 'RavenOS.cfg': RAVENOS };
    expect(effectiveConfig(cfg, (p) => pi[p] ?? null, Object.keys(pi)).unresolved).toEqual(['bigtreetech-mms/mms/mms.cfg']);
    pi['bigtreetech-mms/mms/mms.cfg'] = '[mcu mms]\n'; // the installer copied the maker's config folder
    expect(effectiveConfig(cfg, (p) => pi[p] ?? null, Object.keys(pi)).unresolved).toEqual([]);
  });

  it('an absolute include into the config folder and a bracket glob are read like Klipper does', () => {
    const pi: Record<string, string> = { 'extra.cfg': '[stepper_z]\nrotation_distance: 3', 'timelapse.cfg': '[stepper_z]\nrotation_distance: 6', 'RavenOS.cfg': RAVENOS };
    const one = effectiveConfig('[include RavenOS.cfg]\n[include /home/pi/printer_data/config/extra.cfg]\n', (p) => pi[p] ?? null, Object.keys(pi));
    expect(one.unresolved).toEqual([]);
    expect(zLine(buildChecks(FILES, ST, one.text))).toMatch(/^\[stepper_z\] rotation_distance 3/);
    const two = effectiveConfig('[include RavenOS.cfg]\n[include ~/printer_data/config/timelapse.cf[g]]\n', (p) => pi[p] ?? null, Object.keys(pi));
    expect(two.unresolved).toEqual([]);
    expect(zLine(buildChecks(FILES, ST, two.text))).toMatch(/^\[stepper_z\] rotation_distance 6/);
    expect(effectiveConfig('[include /etc/elsewhere.cfg]\n', () => null, []).unresolved).toEqual(['/etc/elsewhere.cfg']);
  });
});
const zLine = (c: ReturnType<typeof buildChecks>) => c.find((x) => x.id === 'zdrive')!.lines[0];

describe('first install of a unit: provision, then confirm', () => {
  it('a unit’s config its add-on brings is offered for install first; other unread includes still block', () => {
    const addons = { mmus: [{ type: 'bigtreetech-vivid' }] } as never;
    expect(provisionable(['bigtreetech-mms/mms/mms.cfg', 'gone.cfg'], addons)).toEqual({ byAddons: ['bigtreetech-mms/mms/mms.cfg'], others: ['gone.cfg'] });
    expect(provisionable(['bigtreetech-mms/mms/mms.cfg'], { mmus: [] })).toEqual({ byAddons: [], others: ['bigtreetech-mms/mms/mms.cfg'] });
  });

  it('the own files’ writer writes the checked printer.cfg, and stops when printer.cfg changed during the save', async () => {
    const pi: Record<string, string> = { 'printer.cfg': '[include RavenOS.cfg]\n' };
    const mr = {
      downloadText: async (_r: string, p: string) => pi[p] ?? '',
      listFiles: async () => Object.keys(pi).map((path) => ({ path, modified: 0, size: 0 })),
      dbGet: async () => null,
      dbSet: async () => {},
      deleteFile: async () => {},
      uploadFile: async (_r: string, p: string, t: string) => void (pi[p] = t),
    };
    const addons = { ...emptyAddons(), configLines: '[stepper_z]\nrotation_distance: 2' };
    const plan = { ...(await planOwnFiles(mr as never, addons, [])), top: { before: '[include RavenOS.cfg]\n', after: 'CHECKED' } };
    await writeOwnFiles(mr as never, addons, [], plan);
    expect(pi['printer.cfg']).toBe('CHECKED');
    pi['printer.cfg'] = 'edited in Mainsail';
    const up = Object.keys(pi).length;
    await expect(writeOwnFiles(mr as never, addons, [], plan)).rejects.toThrow(/printer\.cfg changed on the printer during the save/);
    expect(pi['printer.cfg']).toBe('edited in Mainsail');
    expect(Object.keys(pi).length).toBe(up);
  });
});
