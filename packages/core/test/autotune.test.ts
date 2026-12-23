// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { autotuneMotor, motorTuning, noFixedText, parseMotorDb, tuningCounts, tuningGoal, tuningLine } from '../src/autotune.js';
import type { Motor } from '../src/motion.js';

// A made-up list in motor_database.cfg's shape (no copy of Autotune's data in our repo).
const DB = parseMotorDb(`# Motor database
[motor_constants ldo-42sth48-2504ac]
resistance: 1.2
inductance: 0.0015
holding_torque: 0.55
max_current: 2.5
steps_per_revolution: 200

[motor_alias ldo-42sth48-2504ah]
# same motor, high-temp
motor: ldo-42sth48-2504ac

[motor_constants ldo-42sth48-2504macf]
steps_per_revolution: 400

[motor_constants ldo-36sth20-1004ahg]
steps_per_revolution: 200

[motor_constants ldo-42sth25-1004cl200et]
steps_per_revolution: 200
`);

/** A motor with TMC Autotune picked (Q494: opt-in per motor). */
const m = (axis: string, driver: string, stepper: string, goal?: Motor['goal']): Motor =>
  ({ axis, title: axis, where: '', slot: 'M0', driver, stepper, voltage: 24, current: 1, tuning: 'autotune', goal, def: { driver, stepper, voltage: 24, current: 1 }, base: {} }) as Motor;
/** A motor on the default choice (no tuning saved = Fixed values, Q496 = 2). */
const f = (axis: string, stepper: string, current: number): Motor => ({ ...m(axis, 'BTT-TMC2209-13', stepper), tuning: undefined, current });

describe('TMC Autotune motor list', () => {
  it('reads constants and aliases, with full steps', () => {
    expect(DB.get('ldo-42sth48-2504ac')).toEqual({ name: 'ldo-42sth48-2504ac', steps: 200, torque: 0.55 });
    expect(DB.get('ldo-42sth48-2504ah')).toMatchObject({ name: 'ldo-42sth48-2504ah', steps: 200 });
    expect(DB.get('ldo-42sth48-2504macf')?.steps).toBe(400);
  });
  it('matches our library by exact part number, ignoring case; never guesses (CL200E ≠ CL200ET)', () => {
    expect(autotuneMotor('LDO-42STH48-2504AC', DB)?.name).toBe('ldo-42sth48-2504ac');
    expect(autotuneMotor('LDO-36STH20-1004AHG', DB)?.name).toBe('ldo-36sth20-1004ahg');
    expect(autotuneMotor('LDO-42STH25-1004CL200E', DB)).toBeUndefined();
    expect(autotuneMotor('generic', DB)).toBeUndefined();
    expect(autotuneMotor('LDO-42STH48-2504AC', null)).toBeUndefined();
  });
});

describe('TMC Autotune picked on a motor (Q494)', () => {
  it('Autotune tunes every motor it knows, for performance unless silent is picked', () => {
    expect(motorTuning(m('x', 'BTT-TMC5160-PRO-11', 'LDO-42STH48-2504AC'), DB)).toMatchObject({ kind: 'autotune', goal: 'performance' });
    expect(motorTuning(m('dual_carriage', 'BTT-TMC2209-13', 'LDO-42STH48-2504AC'), DB)).toMatchObject({ goal: 'performance' });
    expect(motorTuning(m('extruder', 'LDO-2240-UART', 'LDO-36STH20-1004AHG', 'performance'), DB)).toMatchObject({ goal: 'performance' });
  });
  it('the same motor on the same driver is tuned the same on every axis, Z too (Q605)', () => {
    const on = (axis: string, goal?: Motor['goal']) => motorTuning(m(axis, 'BTT-TMC2209-13', 'LDO-42STH48-2504AC', goal), DB);
    for (const a of ['y', 'x1', 'z', 'z1', 'z2', 'dual_carriage', 'extruder']) {
      expect(on(a)).toEqual(on('x'));
      expect(on(a, 'silent')).toEqual(on('x', 'silent'));
    }
    expect(on('z')).toMatchObject({ kind: 'autotune', goal: 'performance' });
    expect(tuningGoal('auto')).toBe('performance'); // an older saved setup
  });
  it('fixed values for the motor always win; Autotune only where there are none (Q605)', () => {
    for (const a of ['x', 'z']) {
      const picked = (current: number): Motor => ({ ...f(a, 'LDO-42STH48-2504AC', current), tuning: 'autotune' });
      expect(motorTuning(picked(1.1), DB)).toEqual(motorTuning(f(a, 'LDO-42STH48-2504AC', 1.1), DB));
      expect(motorTuning(picked(1.1), DB).kind).toBe('fixed');
      expect(motorTuning(picked(1.3), DB).kind).toBe('autotune'); // no values at this current
      expect(motorTuning(f(a, 'LDO-42STH48-2504AC', 1.3), DB).kind).toBe('nofixed'); // not picked: never by itself
    }
  });
  it('unknown motor, no list, or a driver Autotune can’t tune → Klipper’s defaults', () => {
    expect(motorTuning(m('x', 'BTT-TMC2209-13', 'generic'), DB).kind).toBe('unknown');
    expect(motorTuning(m('x', 'BTT-TMC2209-13', 'LDO-42STH48-2504AC'), null).kind).toBe('nolist');
  });
  it('counts for the foot line and the Summary', () => {
    const c = tuningCounts([m('x', 'BTT-TMC2209-13', 'LDO-42STH48-2504AC'), m('y', 'BTT-TMC2209-13', 'generic'), f('z', 'LDO-42STH48-2504AC', 1.6)], DB);
    expect(c).toEqual({ fixed: 1, autotune: 1, defaults: 1 });
    expect(tuningLine(c)).toBe('Driver tuning: 1 Fixed values · 1 TMC Autotune · 1 Klipper default');
  });
});

describe('Fixed values, the default (Q494–Q496)', () => {
  it('a saved setup without a choice gets the library’s values for its exact current, also without Autotune’s list', () => {
    expect(motorTuning(f('z', 'LDO-42STH48-2504AC', 1.6), null)).toEqual({ kind: 'fixed', registers: { tbl: 2, toff: 3, hend: 0, hstrt: 6 }, source: 'ratos' });
    expect(motorTuning(f('z', 'LDO-42STH48-2504AC', 1.1), DB)).toMatchObject({ registers: { tbl: 1, toff: 3, hend: 0, hstrt: 0 } });
  });
  it('no values at this current → Klipper’s defaults with the full sentence (Q495)', () => {
    expect(motorTuning(f('z', 'LDO-42STH48-2504AC', 1.3), DB)).toEqual({ kind: 'nofixed' });
    expect(noFixedText(1.3)).toBe('No fixed values for this motor at 1.3 A. Klipper’s defaults are used. Add them in the Hardware profiler.');
  });
});

describe('Holding torque', () => {
  it('reads holding torque from the Pi’s list, aliases get their target’s', async () => {
    const { parseMotorDb } = await import('../src/autotune.js');
    const db = parseMotorDb('[motor_constants ldo-36sth20-1004ahg]\nresistance: 2.1\nholding_torque: 0.1\nsteps_per_revolution: 200\n\n[motor_alias pancake]\nmotor: ldo-36sth20-1004ahg\n');
    expect(db.get('ldo-36sth20-1004ahg')?.torque).toBe(0.1);
    expect(db.get('pancake')).toMatchObject({ name: 'pancake', torque: 0.1 });
  });
});
