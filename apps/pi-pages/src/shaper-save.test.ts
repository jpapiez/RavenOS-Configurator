// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { loadsAnalysis, idexModes, idexShaperGcode } from './shaper-save';

const base = '[include macros/*.cfg]\n[include ../Analysis/*.cfg]\n';
describe('"Use this" saves only when Klipper loads the file (Q607)', () => {
  it('through RavenOS.cfg, as the app writes it', () => {
    expect(loadsAnalysis('[include RavenOS.cfg]\n[printer]\n', '# base\n[include RavenOS/ravenos.cfg]\n', base)).toBe(true);
  });
  it('straight from printer.cfg', () => {
    expect(loadsAnalysis('[include RavenOS/ravenos.cfg]\n', '', base)).toBe(true);
  });
  it('not when an include is missing or commented out', () => {
    expect(loadsAnalysis('[printer]\n', '[include RavenOS/ravenos.cfg]\n', base)).toBe(false);
    expect(loadsAnalysis('#[include RavenOS.cfg]\n', '[include RavenOS/ravenos.cfg]\n', base)).toBe(false);
    expect(loadsAnalysis('[include RavenOS.cfg]\n', '', base)).toBe(false);
    expect(loadsAnalysis('[include RavenOS.cfg]\n', '[include RavenOS/ravenos.cfg]\n', '')).toBe(false);
  });
});

describe('IDEX "Use this" saves per tool mode (Q642 = 1)', () => {
  it('T0 sweep: X for T0, Y for T0 and T1', () => {
    expect(idexModes('x', 0)).toEqual([0]);
    expect(idexModes('y', 0)).toEqual([0, 1]);
  });
  it('T1 sweep: T1 only; copy and mirror never', () => {
    expect(idexModes('x', 1)).toEqual([1]);
    expect(idexModes('y', 1)).toEqual([1]);
  });
  it('saves with SAVE_VARIABLE, then applies the mode in use', () => {
    expect(idexShaperGcode('y', 0, 'MZV', 47.96).split('\n')).toEqual([
      `SAVE_VARIABLE VARIABLE=shaper_y_type_0 VALUE='"mzv"'`,
      'SAVE_VARIABLE VARIABLE=shaper_y_freq_0 VALUE=48.0',
      `SAVE_VARIABLE VARIABLE=shaper_y_type_1 VALUE='"mzv"'`,
      'SAVE_VARIABLE VARIABLE=shaper_y_freq_1 VALUE=48.0',
      '_RAVEN_IDEX_SHAPER',
    ]);
  });
});
