// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { CAL_INCLUDE, HEADER, endstopInPrinterCfg, endstopPlan, focusFile, withInclude, withOptions, withoutSection, type EndstopPlan } from './t1-endstop';

describe('endstopPlan', () => {
  it('moves the 500\'s T1 X offset into its endstop (as the old RatOS hand fix, 552.637)', () => {
    const p = endstopPlan(559.6, 559.6, -6.6233, 500) as EndstopPlan;
    expect(p.newEndstop).toBeCloseTo(552.977, 3);
    expect(p.newMax).toBeCloseTo(552.977, 3);
    expect(Math.abs(p.shift - -6.6233)).toBeLessThan(0.0005);
    expect(endstopInPrinterCfg('[dual_carriage]\nposition_endstop: 559.6\nposition_max: 559.6\n', p)).toContain('position_endstop: 552.977\nposition_max: 552.977');
  });
  it('a small offset stays an offset, a huge one or one that cuts T1\'s reach is refused', () => {
    expect(endstopPlan(559.6, 559.6, 0.4, 500)).toHaveProperty('error');
    expect(endstopPlan(559.6, 559.6, -12, 500)).toHaveProperty('error');
    expect((endstopPlan(505, 505, -6, 500) as { error: string }).error).toMatch(/couldn't reach/);
  });
});

const PRINTER = `### header
[include RavenOS.cfg]

[gcode_macro RavenOS]
variable_x: 1

[dual_carriage]
position_min: 0
position_max: 559.6
position_endstop: 559.6   # the maker's value

[stepper_y]
position_max: 543.65                  # user: +10 mm

#*# <---------------------- SAVE_CONFIG ---------------------->
#*# [dual_carriage]
#*# [extruder]
#*# pid_kp = 31
`;

describe('withInclude (Q641: at the top, with the other includes)', () => {
  it('right under [include RavenOS.cfg], once', () => {
    const out = withInclude(PRINTER);
    expect(out).toContain(`[include RavenOS.cfg]\n${CAL_INCLUDE}\n`);
    expect(withInclude(out)).toBe(out);
    expect(out).not.toMatch(/last/);
  });
  it('the 500\'s printer.cfg, with the user\'s own comment on the line, stays as it is', () => {
    const cfg = PRINTER.replace('[include RavenOS.cfg]\n', `[include RavenOS.cfg]\n${CAL_INCLUDE}  # moved up by the user\n`);
    expect(withInclude(cfg)).toBe(cfg);
  });
  it('under the last include, or above the first section', () => {
    expect(withInclude('[include a.cfg]\n[include b.cfg]\n[printer]\n')).toBe(`[include a.cfg]\n[include b.cfg]\n${CAL_INCLUDE}\n[printer]\n`);
    expect(withInclude('# hi\n[printer]\n')).toBe(`# hi\n${CAL_INCLUDE}\n\n[printer]\n`);
    expect(withInclude('')).toBe(`${CAL_INCLUDE}\n`);
  });
});

describe('withOptions (Q641: printer.cfg\'s own lines)', () => {
  const p = endstopPlan(559.6, 559.6, -6.6233, 500) as EndstopPlan;
  it('changes only the values, keeps comments, order and the SAVE_CONFIG block', () => {
    const out = endstopInPrinterCfg(PRINTER, p);
    expect(out).toContain('position_max: 552.977\nposition_endstop: 552.977   # the maker\'s value\n');
    expect(out.replace('552.977', '559.6').replace('552.977', '559.6')).toBe(PRINTER);
    expect(out).toContain('#*# [dual_carriage]\n#*# [extruder]');
  });
  it('a missing option goes into the section, a missing section above SAVE_CONFIG', () => {
    const a = withOptions('[dual_carriage]\nposition_min: 0\n\n[stepper_y]\n', 'dual_carriage', { position_endstop: '1.000' });
    expect(a).toBe('[dual_carriage]\nposition_min: 0\nposition_endstop: 1.000\n\n[stepper_y]\n');
    const b = withOptions('[printer]\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# x\n', 'dual_carriage', { position_max: '2.000' });
    expect(b).toBe('[printer]\n\n[dual_carriage]\nposition_max: 2.000\n\n#*# <---------------------- SAVE_CONFIG ---------------------->\n#*# x\n');
  });
  it('a commented-out option is left alone', () => {
    expect(withOptions('[dual_carriage]\n#position_max: 5\n', 'dual_carriage', { position_max: '6.000' })).toBe('[dual_carriage]\n#position_max: 5\nposition_max: 6.000\n');
  });
});

describe('calibration file (Q142, Q641)', () => {
  it('focus heights: one section, other values stay', () => {
    const b = focusFile(null, 0, -3.87);
    expect(b.startsWith(HEADER)).toBe(true);
    const c = focusFile(b, 1, -3.85);
    expect(c).toContain('[gcode_macro _RAVEN_VAOC_FOCUS]\nvariable_t0_z: -3.8700\nvariable_t1_z: -3.8500');
    const d = focusFile(c, 0, -3.9);
    expect(d).toContain('variable_t0_z: -3.9000\nvariable_t1_z: -3.8500');
    expect(d.match(/_RAVEN_VAOC_FOCUS/g)).toHaveLength(1);
    for (const l of d.split('\n')) if (!l.startsWith('#')) expect(l).not.toContain('#');
  });
  const OLD = '# RavenOS calibration, written by the VAOC page. printer.cfg includes it last, so these values win.\n\n# T1\'s X gap to T0 is in its endstop here.\n[dual_carriage]\nposition_endstop: 552.349\nposition_max: 552.349\n\n# Each tool\'s sharp height.\n[gcode_macro _RAVEN_VAOC_FOCUS]\nvariable_t0_z: -3.8000\n';
  it('an older file: the [dual_carriage] section and its comment go, the focus and its comment stay', () => {
    const out = withoutSection(OLD, 'dual_carriage');
    expect(out).not.toContain('dual_carriage');
    expect(out).not.toContain('X gap');
    expect(out).toContain('# Each tool\'s sharp height.\n[gcode_macro _RAVEN_VAOC_FOCUS]\nvariable_t0_z: -3.8000\n');
    expect(withoutSection(out, 'dual_carriage')).toBe(out);
  });
  it('the old header gets the new one', () => {
    expect(focusFile(OLD, 1, -3.85).startsWith(HEADER)).toBe(true);
  });
});
