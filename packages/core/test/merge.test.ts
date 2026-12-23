// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { merge3, mergedText } from '../src/index.js';

const base = ['[include a.cfg]', '[printer]', 'max_velocity: 300', 'max_accel: 3000', '', '[stepper_x]', 'run_current: 1.0', ''].join('\n');

describe('merge3', () => {
  it('takes changes from one side only without asking', () => {
    const mine = base.replace('[include a.cfg]', '[include a.cfg]\n[mcu second]\nserial: /dev/x'); // your second MCU
    const theirs = base.replace('run_current: 1.0', 'run_current: 1.2'); // configurator change
    const r = merge3(base, mine, theirs);
    expect(r.clashes).toBe(0);
    expect(r.fromMine).toBe(1);
    expect(r.fromTheirs).toBe(1);
    const out = mergedText(r, {});
    expect(out).toContain('[mcu second]');
    expect(out).toContain('run_current: 1.2');
  });

  it('reports a clash where both changed the same line, and resolves it by pick', () => {
    const mine = base.replace('max_velocity: 300', 'max_velocity: 250');
    const theirs = base.replace('max_velocity: 300', 'max_velocity: 400').replace('run_current: 1.0', 'run_current: 1.2');
    const r = merge3(base, mine, theirs);
    expect(r.clashes).toBe(1);
    expect(mergedText(r, { 0: 'mine' })).toContain('max_velocity: 250');
    expect(mergedText(r, { 0: 'theirs' })).toContain('max_velocity: 400');
    expect(mergedText(r, { 0: 'mine' })).toContain('run_current: 1.2');
  });

  it('the same change on both sides is no clash; nothing changed gives the base back', () => {
    const both = base.replace('max_accel: 3000', 'max_accel: 5000');
    expect(merge3(base, both, both).clashes).toBe(0);
    expect(mergedText(merge3(base, both, both), {})).toBe(both);
    expect(mergedText(merge3(base, base, base), {})).toBe(base);
  });
});
