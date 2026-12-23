// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { dropGoneParts } from '../src/gone-parts.js';
import { starterPrinterCfg, writeTopPrinterCfg } from '../src/config-top.js';

const RAVEN = '[stepper_z]\nstep_pin: PA1\n[extruder]\nstep_pin: PA2\n[beacon]\nserial: /dev/x\n';
const BANNER = `${'#'.repeat(20)}\n#   EXTRUDERS\n${'#'.repeat(20)}`;
const last = `[stepper_z]\ndir_pin: a\n\n[stepper_z3]\ndir_pin: z3\nrotation_distance: 4\n\n${BANNER}\n\n[extruder]\ndir_pin: e\n\n[extruder1]\ndir_pin: e1\npressure_advance: 0.03  # tune it\n`;

describe('parts that are not on the printer any more', () => {
  it('the app’s own lines go, headings and other sections stay', () => {
    const r = dropGoneParts(last, RAVEN, last);
    expect(r.text).toBe(`[stepper_z]\ndir_pin: a\n\n${BANNER}\n\n[extruder]\ndir_pin: e\n`);
    expect(r.notes).toEqual([]);
  });
  it('your changed and added lines stay, commented out, and are listed', () => {
    const disk = last.replace('dir_pin: e1', 'dir_pin: !e1').replace('pressure_advance: 0.03  # tune it', 'pressure_advance: 0.03  # tune it\nmax_extrude_only_distance: 200');
    const r = dropGoneParts(disk, RAVEN, last);
    expect(r.text).toContain('#~ dir_pin: !e1\n#~ max_extrude_only_distance: 200');
    expect(r.text).not.toMatch(/^\[extruder1\]/m);
    expect(r.notes.map((n) => [n.kind, n.section, n.key, n.yours])).toEqual([['gone', 'extruder1', 'dir_pin', '!e1'], ['gone', 'extruder1', 'max_extrude_only_distance', '200']]);
    // the next save leaves it alone
    expect(dropGoneParts(r.text, RAVEN, r.text)).toEqual({ text: r.text, notes: [] });
  });
  it('the old probe goes with its note and its saved calibration; other saved values stay', () => {
    const top = `[extruder]\ndir_pin: e\n\n# REMEMBER TO CALIBRATE YOUR PROBE! Printing is blocked until it is done.\n# Run G28, then PROBE_CALIBRATE (paper test), ACCEPT, then SAVE_CONFIG. 0 = not calibrated yet.\n[probe]\n#z_offset: 0\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.\n#*#\n#*# [probe]\n#*# z_offset = 1.2\n#*#\n#*# [extruder]\n#*# pid_kp = 20\n`;
    const r = dropGoneParts(top, RAVEN, null);
    expect(r.text).not.toMatch(/probe|z_offset/i);
    expect(r.text).toContain('#*# [extruder]\n#*# pid_kp = 20');
    expect(r.notes).toEqual([{ kind: 'gone', section: 'probe', key: '', ours: '' }]);
  });
  it('a Beacon’s saved model goes when the Beacon is gone, and only then', () => {
    const top = '[extruder]\ndir_pin: e\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*#\n#*# [beacon model default]\n#*# model_temp = 20\n';
    expect(dropGoneParts(top, RAVEN, null).text).toBe(top);
    expect(dropGoneParts(top, RAVEN.replace('[beacon]\nserial: /dev/x\n', '[probe]\npin: PA3\n'), null).text).not.toContain('#*#');
  });
  it('a Cartographer’s saved models go when the Cartographer is gone, and only then (Klipper refuses the sections without the plugin)', () => {
    const top = '[extruder]\ndir_pin: e\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*#\n#*# [cartographer scan_model default]\n#*# coefficients = 1\n#*#\n#*# [cartographer touch_model default]\n#*# threshold = 2\n';
    const carto = RAVEN.replace('[beacon]\nserial: /dev/x\n', '[mcu cartographer]\nserial: /dev/c\n\n[cartographer]\nmcu: cartographer\n');
    expect(dropGoneParts(top, carto, null).text).toBe(top);
    const r = dropGoneParts(top, RAVEN.replace('[beacon]\nserial: /dev/x\n', '[probe]\npin: PA3\n'), null);
    expect(r.text).not.toContain('#*#');
    expect(r.notes.map((n) => n.section)).toEqual(['cartographer scan_model default', 'cartographer touch_model default']);
  });
  it('a complete section of your own stays as it is', () => {
    const top = '[probe]\npin: PB1\nz_offset: 2\n\n[extruder1]\nstep_pin: PB2\ndir_pin: PB3\n\n[gcode_macro MINE]\ngcode: G28\n';
    expect(dropGoneParts(top, RAVEN, top)).toEqual({ text: top, notes: [] });
  });
});

describe('the commented starter of a new install', () => {
  const block = ({ region, userPart }: { region: string | null; userPart: string }) => ({ text: region ?? 'BLOCK', userPart });
  it('goes on the first save, also in its wording from before 2026-12-18', () => {
    const now = starterPrinterCfg();
    const old = now.replace('Coming from an older setup? Copy\n# your variable_… lines', 'Coming from RatOS? Copy your\n# [gcode_macro RatOS] variable_… lines');
    expect(old).not.toBe(now);
    for (const t of [now, old]) expect(writeTopPrinterCfg(t, [], false, block).text).not.toContain('How RavenOS prints');
  });
});
