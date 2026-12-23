// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { RAVENOS_INCLUDE, STARTER_INCLUDE, USER_MARKER, autosaveBlock, carryRatosLines, starterPrinterCfg, userLines, writeTopPrinterCfg } from '../src/config-top.js';
import { parseCfg } from '../src/klipper-cfg.js';

const SAVE = [
  '#*# <---------------------- SAVE_CONFIG ---------------------->',
  '#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.',
  '#*#',
  '#*# [extruder]',
  '#*# pid_kp = 20.1',
  '',
].join('\n');

describe('top-level printer.cfg (Q81)', () => {
  it('a fresh file: include, commented RavenOS block, nothing active but the include, no YOUR OWN LINES (2026-12-12)', () => {
    const f = writeTopPrinterCfg(null);
    expect(f.path).toBe('printer.cfg');
    expect(f.foreign).toBe(false);
    expect(f.text).toContain(RAVENOS_INCLUDE);
    expect(f.text).not.toContain(USER_MARKER);
    expect(f.text).toContain('#[gcode_macro RavenOS]');
    // only the include is live config; the starter block is all comments
    expect(f.text.split('\n').filter((l) => l.trim() && !l.startsWith('#'))).toEqual([RAVENOS_INCLUDE]);
  });

  it("the Z offset RatOS saved for the Beacon's nozzle touch moves to our module", () => {
    const t = writeTopPrinterCfg(`[include RatOS.cfg]\n\n${SAVE.trimEnd()}\n#*#\n#*# [beacon_user_z_offset]\n#*# z_offset = -0.04000\n`).text;
    expect(t).toContain('#*# [raven_probe]\n#*# z_offset = -0.04000');
    expect(t).not.toContain('beacon_user_z_offset');
  });

  it('keeps everything after the head byte for byte, incl. ### lines and SAVE_CONFIG', () => {
    const first = writeTopPrinterCfg(null).text;
    const mine = '[stepper_x]\ndir_pin: !x_dir_pin\n### my own heading\n\n[gcode_macro RavenOS]\nvariable_nozzle_priming: "primeline"\n\n' + SAVE;
    const onPrinter = first.slice(0, first.indexOf('# How RavenOS prints')) + mine;
    const again = writeTopPrinterCfg(onPrinter);
    expect(again.foreign).toBe(false);
    expect(userLines(again.text)).toContain('### my own heading');
    expect(again.text).toBe(onPrinter);
    // Klipper's view: the user's override is there
    expect(parseCfg(again.text.split('#*#')[0] ?? '').find((s) => s.name === 'gcode_macro RavenOS')?.options.variable_nozzle_priming).toBe('"primeline"');
  });

  it('an older heading above the marker is replaced by ours', () => {
    const old = `# something old\n[include RavenOS/ravenos.cfg]\n[include old.cfg]\n${USER_MARKER}\n### text\n${'#'.repeat(20)}\n[fan]\npin: PA1\n`;
    const f = writeTopPrinterCfg(old);
    expect(f.text).not.toContain('old.cfg');
    expect(userLines(f.text)).toBe('[fan]\npin: PA1');
    expect(f.text).not.toContain(USER_MARKER);
  });

  it("a foreign file (RatOS's printer.cfg): its own lines carried below the marker (Q109), SAVE_CONFIG kept, flagged", () => {
    const ratos = `[include RatOS.cfg]\n[gcode_macro RatOS]\nvariable_x: 1\n\n${SAVE}`;
    const f = writeTopPrinterCfg(ratos);
    expect(f.foreign).toBe(true);
    expect(f.text).not.toContain('RatOS.cfg');
    expect(f.text.endsWith(SAVE)).toBe(true);
    expect(userLines(f.text)).toContain('[gcode_macro RavenOS]\nvariable_x: 1');
  });

  it("the 500's real RatOS printer.cfg: directions, limits, safe distance, sensor and choices kept; RatOS-only lines gone", () => {
    const real = readFileSync(new URL('./fixtures/ratos-printer-500-idex.cfg', import.meta.url), 'utf8');
    const f = writeTopPrinterCfg(real);
    const mine = userLines(f.text)!;
    for (const want of ['dir_pin: !y_dir_pin', 'dir_pin: !z0_dir_pin', 'dir_pin: !z1_dir_pin', 'dir_pin: !z2_dir_pin', 'safe_distance: 55', 'position_max: 533.65',
      '[temperature_sensor Heater_Bed_Perimeters]', 'sensor_pin: PF7', '[gcode_macro RavenOS]', 'variable_nozzle_priming: "primeblob"', '# Beacon poke test result:'])
      expect(mine).toContain(want);
    const names = parseCfg(mine).map((s) => s.name);
    expect(names.filter((n) => /^ratos|gcode_macro RatOS$|^include/i.test(n))).toEqual([]);
    expect(mine).not.toMatch(/ratos_generated|^###/m);
    expect(mine).not.toContain('allow_unsupported_slicer');
    expect(f.text.endsWith(autosaveBlock(real))).toBe(true);
    expect(f.text.match(/SAVE_CONFIG/g)).toHaveLength(1);
    // carried-over text parses as Klipper config
    expect(parseCfg(mine).some((s) => s.name === 'stepper_y')).toBe(true);
  });

  it('carryRatosLines: an include is one line, the lines after it stay', () => {
    expect(carryRatosLines('[include RatOS/x.cfg]\n# mine\n[fan]\npin: PA1\n')).toContain('# mine\n[fan]\npin: PA1');
    expect(carryRatosLines('[include RatOS.cfg]\n')).toBe('');
  });
  it('carryRatosLines: the user’s own macros use RavenOS’s settings', () => {
    const own = '[gcode_macro _USER_START_PRINT]\ngcode:\n  {% set s = printer["gcode_macro RatOS"] %}\n  SET_GCODE_VARIABLE MACRO=RatOS VARIABLE=adaptive_mesh VALUE=False\n  SET_GCODE_VARIABLE MACRO="RatOS" VARIABLE=mesh_margin VALUE=8\n  RESPOND MSG="RatOS"\n';
    const t = carryRatosLines(own);
    expect(t).toContain('printer["gcode_macro RavenOS"]');
    expect(t).toContain('MACRO=RavenOS VARIABLE=adaptive_mesh');
    expect(t).toContain('MACRO="RavenOS" VARIABLE=mesh_margin');
    expect(t).toContain('MSG="RatOS"');
  });
  it('carryRatosLines: settings under T0 move to RavenOS on a single-tool printer, stay on an IDEX', () => {
    const own = '[gcode_macro RatOS]\nvariable_x: 1\n\n[gcode_macro T0]\nvariable_purge_after_load: 30\n\n[fan]\npin: PA1\n';
    const one = parseCfg(carryRatosLines(own, false));
    expect(one.map((s) => s.name)).not.toContain('gcode_macro T0');
    expect(one.filter((s) => s.name === 'gcode_macro RavenOS').some((s) => s.options.variable_purge_after_load === '30')).toBe(true);
    expect(one.find((s) => s.name === 'fan')?.options.pin).toBe('PA1');
    expect(carryRatosLines(own, true)).toContain('[gcode_macro T0]\nvariable_purge_after_load: 30');
    // a macro of their own is theirs
    const full = '[gcode_macro T0]\nvariable_a: 1\ngcode:\n  M117 T0\n';
    expect(carryRatosLines(full, false)).toContain(full.trim());
  });
  it('carryRatosLines: _VAOC settings: only the measurement at print start counts', () => {
    const t = carryRatosLines('[gcode_macro _VAOC]\nvariable_auto_z_offset_calibration: False\nvariable_safe_z: 50\n');
    const s = parseCfg(t);
    expect(s.map((x) => x.name)).toEqual(['gcode_macro RavenOS']);
    expect(s[0]!.options).toEqual({ variable_auto_z_offset_calibration: 'False' });
    expect(t).toContain('# not used by RavenOS: variable_safe_z: 50');
  });
});

describe('starter printer.cfg (T9, design-t9 §2.1)', () => {
  it('loads RavenOS’s starter instead of RavenOS.cfg, in our layout', () => {
    const t = starterPrinterCfg();
    expect(t).toContain(STARTER_INCLUDE);
    expect(t).not.toContain(RAVENOS_INCLUDE);
    expect(t).not.toContain(USER_MARKER);
    expect(t).toContain('#[gcode_macro RavenOS]');
  });
  it('step 9’s save swaps the include and keeps the user part (never “foreign”, nothing carried)', () => {
    const start = starterPrinterCfg() + '\n[stepper_x]\ndir_pin: !PB1\n';
    const w = writeTopPrinterCfg(start);
    expect(w.foreign).toBe(false);
    expect(w.text).toContain(RAVENOS_INCLUDE);
    expect(w.text).not.toContain(STARTER_INCLUDE);
    expect(w.text).toContain('[stepper_x]\ndir_pin: !PB1');
    expect(w.text).not.toContain('Carried over');
  });
});
