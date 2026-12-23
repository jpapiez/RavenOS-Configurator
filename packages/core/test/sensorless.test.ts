// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { LIBRARY_DRIVERS } from '../src/library-drivers.js';
import { sensorlessCurrent, sensorlessWhy, slotsOf, withSensorless, type MotionBoard } from '../src/index.js';

const boards: MotionBoard[] = [{ name: 'Board Q', voltages: [24], slots: slotsOf({ M0: { title: 'MOTOR 0', diag_pin: 'PA1' }, M1: { title: 'MOTOR 1', endstop_pin: 'PA2' }, M2: { diag_pin: 'null' } }) }];
const m = (axis: string, slot: string | null, driver = 'BTT-TMC2209-13') => ({ axis, slot, driver });

describe('sensorless homing', () => {
  it('needs a DIAG pin on the slot; an endstop plug isn’t one', () => {
    expect(sensorlessWhy('x', false, [m('x', 'M0')], boards)).toBeUndefined();
    expect(sensorlessWhy('x', false, [m('x', 'M1')], boards)!.short).toBe('no DIAG pin on MOTOR 1');
    expect(sensorlessWhy('y', false, [m('y', 'M2')], boards)).toBeDefined();
    // nothing known yet: not greyed
    expect(sensorlessWhy('x', false, null, boards)).toBeUndefined();
    expect(sensorlessWhy('x', false, [m('x', null)], boards)).toBeUndefined();
  });
  it('not for X on an IDEX, not on a TMC4671', () => {
    expect(sensorlessWhy('x', true, [m('x', 'M0')], boards)!.short).toMatch(/IDEX/);
    expect(sensorlessWhy('y', true, [m('y', 'M0')], boards)).toBeUndefined();
    const lib = LIBRARY_DRIVERS.find((d) => d.id === 'TMC4671')!;
    expect(sensorlessWhy('y', false, [m('y', 'M0', lib.id)], boards)!.short).toBe('not with a TMC4671');
  });
  it('greys only the sensorless option', () => {
    const list = [{ key: 'endstop', id: 'endstop', title: 'Physical Endstop' }, { key: 'sensorless', id: 'sensorless', title: 'Sensorless Homing' }];
    const out = withSensorless(list, { short: 'no', long: 'No.' });
    expect(out.map((o) => o.why)).toEqual([undefined, 'no']);
    expect(withSensorless(list, undefined)).toBe(list);
  });
  it('homing current never above the running current', () => {
    expect(sensorlessCurrent('x', 'generic', 1.4)).toBe(0.696);
    expect(sensorlessCurrent('y', 'generic', 0.8)).toBe(0.8);
  });
});
