// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { starterPrinterCfg, userLines, writeTopPrinterCfg } from '../src/config-top.js';
import { heatersWithControl, withReminders } from '../src/heater-start.js';
import { parseCfg } from '../src/klipper-cfg.js';
import { FILES } from './library.js';

const RAVENOS = '[heater_bed]\nheater_pin: PA1\n\n[extruder]\nheater_pin: PA2\n';
const SAVED = (heaters: string[]) =>
  ['#*# <---------------------- SAVE_CONFIG ---------------------->', '#*# DO NOT EDIT THIS BLOCK OR BELOW. The contents are auto-generated.', '#*#', ...heaters.flatMap((h) => [`#*# [${h}]`, '#*# control = pid', '#*# pid_kp = 20.1']), ''].join('\n');
const opts = (text: string, name: string) => parseCfg(text.split('#*#')[0]!).find((s) => s.name === name)?.options;

describe('starting heater values (Q212)', () => {
  it('a new printer.cfg (none, or the install’s starter) gets the model’s values, below YOUR OWN LINES', () => {
    for (const disk of [null, starterPrinterCfg()]) {
      const t = withReminders(writeTopPrinterCfg(disk).text, RAVENOS, 'v-core-4', FILES);
      expect(opts(t, 'heater_bed')).toEqual({ control: 'pid', pid_kp: '22.2', pid_ki: '1.08', pid_kd: '114' });
      expect(opts(t, 'extruder')).toEqual({ control: 'pid', pid_kp: '28.413', pid_ki: '1.334', pid_kd: '151.3' });
      expect(heatersWithControl(userLines(t)!)).toEqual(['heater_bed', 'extruder']);
      expect(t).toContain('HEATER=heater_bed TARGET=XX');
      // the next save changes nothing
      expect(withReminders(writeTopPrinterCfg(t).text, RAVENOS, 'v-core-4', FILES)).toBe(t);
    }
  });
  it('a model without its own values gets the ones of Klipper’s examples', () => {
    const t = withReminders(writeTopPrinterCfg(null).text, RAVENOS, 'someones-own-printer', FILES);
    expect(opts(t, 'heater_bed')).toEqual({ control: 'watermark' });
    expect(opts(t, 'extruder')).toEqual({ control: 'pid', pid_kp: '22.2', pid_ki: '1.08', pid_kd: '114' });
  });
  it('tuned values are left alone; only a heater without any is added, above the SAVE_CONFIG block', () => {
    const tuned = `${writeTopPrinterCfg(null).text}\n${SAVED(['heater_bed', 'extruder'])}`;
    expect(withReminders(tuned, RAVENOS, 'v-core-4', FILES)).toBe(tuned);
    const t = withReminders(tuned, `${RAVENOS}\n[extruder1]\nheater_pin: PA3\n`, 'v-core-4-idex', FILES);
    expect(opts(t, 'heater_bed')).toBeUndefined();
    expect(opts(t, 'extruder1')?.control).toBe('pid');
    expect(t.endsWith(SAVED(['heater_bed', 'extruder']))).toBe(true);
    expect(t.match(/PID_CALIBRATE/g)).toHaveLength(1);
  });
  it('the 500’s real printer.cfg keeps its own values', () => {
    const real = writeTopPrinterCfg(readFileSync(new URL('./fixtures/ratos-printer-500-idex.cfg', import.meta.url), 'utf8')).text;
    expect(withReminders(real, `${RAVENOS}\n[extruder1]\nheater_pin: PA3\n`, 'v-core-4-idex', FILES)).toBe(real);
  });
  it('a Beacon without a saved model gets its reminder once, above SAVE_CONFIG', () => {
    const B = `${RAVENOS}\n[beacon]\nserial: x\n`;
    const t = withReminders(`${writeTopPrinterCfg(null).text}\n${SAVED(['heater_bed', 'extruder'])}`, B, 'v-core-4', FILES);
    expect(t.indexOf('CALIBRATE YOUR BEACON')).toBeLessThan(t.indexOf('SAVE_CONFIG --'));
    expect(t).toContain('BEACON_RAVENOS_CALIBRATE');
    expect(withReminders(t, B, 'v-core-4', FILES)).toBe(t);
    const done = `${writeTopPrinterCfg(null).text}\n${SAVED(['heater_bed', 'extruder', 'beacon model default'])}`;
    expect(withReminders(done, B, 'v-core-4', FILES)).toBe(done);
  });
  it('a probe without a z_offset gets 0 and the reminder, once; a calibrated one is left alone (Q240)', () => {
    for (const probe of ['probe', 'bltouch']) {
      const R = `${RAVENOS}\n[${probe}]\nx_offset: 1\n`;
      const t = withReminders(writeTopPrinterCfg(null).text, R, 'v-core-4', FILES);
      expect(opts(t, probe)).toEqual({ z_offset: '0' });
      expect(t).toContain('PROBE_CALIBRATE');
      expect(withReminders(writeTopPrinterCfg(t).text, R, 'v-core-4', FILES)).toBe(t);
      const done = `${writeTopPrinterCfg(null).text}\n${SAVED(['heater_bed', 'extruder'])}#*#\n#*# [${probe}]\n#*# z_offset = 2.15\n`;
      expect(withReminders(done, R, 'v-core-4', FILES)).toBe(done);
    }
    expect(withReminders(writeTopPrinterCfg(null).text, `${RAVENOS}\n[beacon]\nserial: x\n`, 'v-core-4', FILES)).not.toContain('z_offset');
  });
  it('a probe with a dock gets the four empty entries once; entered ones stay (Q238, Q242)', () => {
    const R = `${RAVENOS}\n[probe]\nx_offset: 1\n\n[raven_dock_probe]\n`;
    const t = withReminders(writeTopPrinterCfg(null).text, R, 'v-core-4', FILES);
    const v = opts(t, 'gcode_macro RavenOS')!;
    expect(['preflight', 'side', 'dock', 'exit'].map((s) => v[`variable_stowable_probe_position_${s}`])).toEqual(['[]', '[]', '[]', '[]']);
    const mine = t.replace('position_dock: []', 'position_dock: [13, 6.5]');
    expect(withReminders(writeTopPrinterCfg(mine).text, R, 'v-core-4', FILES)).toBe(mine);
  });
});
