// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  applyPerformance,
  defaultCurrent,
  fixedRegisters,
  boardLabels,
  DRIVERS,
  motionIssues,
  motorsFromDefaults,
  motorStatus,
  setAllMotion,
  setMotor,
  slotClashes,
  slotsOf,
  moveSlotNames,
  renameMotors,
  type Motor,
  STEPPERS,
  supportedVoltages,
  type MotionBoard,
  type MotorContext,
} from '../src/motion.js';
import { motorModes } from '../src/config-save.js';
import { slotLookup } from '../src/config-writer.js';
import { hwDefaultsFromData } from '../src/hw-lists.js';
import { BOARDS, FILES } from './library.js';

const octo: MotionBoard = { name: 'Octopus Pro H723 V1.1', voltages: [24, 36, 48, 56], slots: BOARDS.find((b) => b.id === 'btt-octopus-pro-h723-11')!.slots! };
const slots = Object.fromEntries(
  Object.entries(slotLookup(FILES, 'btt-octopus-pro-h723-11', ['x', 'dual_carriage', 'y', 'y1', 'z', 'z1', 'z2', 'extruder', 'extruder1'], false)).map(([k, v]) => [k, v ?? undefined]),
);
const rails = (id: string) => hwDefaultsFromData(FILES, id).rails;
const idexCtx: MotorContext = { toolboards: ['btt-ebb36-12', 'btt-ebb36-12'], toolboardDrivers: ['BTT-TMC2209-13', 'BTT-TMC2209-13'], slots, idex: true, performanceMode: false };
const idex = () => motorsFromDefaults(rails('v-core-4-1-idex'), idexCtx);

describe('motion data', () => {
  it('has RatOS’s 20 drivers and 13 motors, plus our library’s motors on top (A3)', () => {
    expect(DRIVERS).toHaveLength(20);
    // 13 fork motors (7 of them now in our library with RatOS's driver values, Q493) + our 3 profiled ones.
    expect(STEPPERS).toHaveLength(16);
    expect(STEPPERS.filter((s) => !s.constants)).toHaveLength(13);
    expect(STEPPERS.find((s) => s.id === 'LDO-42STH60-3004AC')?.constants?.steps).toBe(200);
  });
});

describe('motorsFromDefaults', () => {
  it('makes one line per motor of the IDEX, extruders on their toolboard', () => {
    const m = idex();
    expect(m.map((x) => x.title)).toEqual(['X left', 'X right', 'Y left', 'Y right', 'Z left', 'Z rear', 'Z right', 'Extruder T0', 'Extruder T1']);
    // A setup saved with the older names gets today's.
    expect(renameMotors(m.map((x) => (x.axis === 'x' ? { ...x, title: 'X · left toolhead' } : x)))).toEqual(m);
    expect(m.map((x) => x.slot)).toEqual(['MOTOR0', 'MOTOR4', 'MOTOR1', 'MOTOR3', 'MOTOR5', 'MOTOR6', 'MOTOR7', 'toolboard', 'toolboard']);
    expect(m.map((x) => x.where)).toEqual(m.map((x) => x.base.axisDescription));
    expect(m[0]).toMatchObject({ driver: 'BTT-TMC2209-13', stepper: 'LDO-42STH48-2504AC', voltage: 24, current: 1.1 });
  });
  it('drops the second extruder on a single toolhead and puts an extruder without toolboard on a main-board slot', () => {
    const m = motorsFromDefaults(rails('v-core-4-1'), { ...idexCtx, toolboards: [null], toolboardDrivers: [undefined], idex: false });
    expect(m.map((x) => x.title)).toEqual(['X', 'Y', 'Z left', 'Z rear', 'Z right', 'Extruder T0']);
    expect(m.at(-1)!.slot).toBe('MOTOR2');
  });
  it('starts in performance mode with the performance current', () => {
    expect(motorsFromDefaults(rails('v-core-4-1-idex'), { ...idexCtx, performanceMode: true })[0]!.current).toBe(1.6);
  });
});

describe('current checks', () => {
  it('RatOS’s own extruder default (0.707 A on a 1.0 A peak motor) is not over the rating', () => {
    expect(motorStatus(idex().at(-1)!).kind).toBe('ok');
  });
  it('warns over the motor’s rating and errors over the driver’s maximum', () => {
    const m = idex()[0]!;
    expect(motorStatus(m)).toEqual({ kind: 'ok' });
    expect(motorStatus({ ...m, current: 1.9 })).toEqual({ kind: 'warn', rms: 1.77 });
    expect(motorStatus({ ...m, current: 2.1 })).toEqual({ kind: 'bad', max: 2 });
  });
});

describe('voltages', () => {
  it('TMC2209 runs at 24 V only; an external TMC5160T Plus brings its own 24–60 V (RatOS)', () => {
    expect(supportedVoltages(octo.voltages, 'BTT-TMC2209-13')).toEqual([24]);
    expect(supportedVoltages(octo.voltages, 'BTT-TMC5160T-PLUS-10')).toEqual([24, 36, 48, 56, 60]);
    expect(supportedVoltages(octo.voltages, 'BTT-TMC5160-PRO-11')).toEqual([24, 36, 48, 56]);
  });
  it('drops an unsupported voltage when the driver changes', () => {
    let m = setMotor(idex(), 'x', 'driver', 'BTT-TMC5160T-PLUS-10', [octo]);
    m = setMotor(m, 'x', 'voltage', 48, [octo]);
    expect(m[0]!.voltage).toBe(48);
    m = setMotor(m, 'x', 'driver', 'BTT-TMC2209-13', [octo]);
    expect(m[0]!.voltage).toBe(24);
  });
});

describe('slots and checks', () => {
  it('finds two motors on one slot and blocks saving', () => {
    const m = setMotor(idex(), 'z2', 'slot', 'MOTOR6', [octo]);
    expect([...slotClashes(m)]).toEqual([['MOTOR6', ['Z rear', 'Z right']]]);
    expect(motionIssues(m, [octo]).filter((i) => i.level === 'error')).toHaveLength(1);
  });
  it('a slot with a built-in driver sets that driver (Kraken MOTOR1)', () => {
    const kraken: MotionBoard = { name: 'Kraken', voltages: [24, 48], slots: [{ key: 'MOTOR1', title: 'MOTOR 1', diag: true }], integrated: { MOTOR1: 'BTT-KRAKEN-2160-PLUS' } };
    expect(setMotor(idex(), 'x', 'slot', 'MOTOR1', [kraken])[0]!.driver).toBe('BTT-KRAKEN-2160-PLUS');
  });
  it('set all X / Y / Z leaves the extruders alone', () => {
    const m = setAllMotion(idex(), 'stepper', 'LDO-42STH48-2004AC', [octo]);
    expect(m.filter((x) => x.stepper === 'LDO-42STH48-2004AC')).toHaveLength(7);
    expect(m.at(-1)!.stepper).toBe('LDO-36STH20-1004AHG');
  });
});

describe('performance mode', () => {
  it('moves default motors between 1.1 and 1.6 A, leaves a changed current alone', () => {
    const m = setMotor(idex(), 'z', 'current', 1.3, [octo]);
    const on = applyPerformance(m, true);
    expect(on[0]!.current).toBe(1.6);
    expect(on[4]!.current).toBe(1.3);
    expect(applyPerformance(on, false)[0]!.current).toBe(1.1);
  });
  it('the Mainsail switch gets both sets for default motors; a changed motor and the extruder switch nothing (§4b)', () => {
    const m = setMotor(idex(), 'z', 'current', 1.3, [octo]);
    expect(motorModes(m[0]!, null).modes).toEqual({
      normal: { current: 1.1, registers: { tbl: 1, toff: 3, hend: 0, hstrt: 0 } },
      performance: { current: 1.6, registers: { tbl: 2, toff: 3, hend: 0, hstrt: 6 } },
    });
    expect(motorModes(applyPerformance(m, true)[0]!, null).modes!.performance.current).toBe(1.6);
    expect(motorModes(m[4]!, null).modes).toBeUndefined();
    expect(motorModes(m.at(-1)!, null).modes).toBeUndefined();
  });
});

describe('more than one main board', () => {
  it('names boards by name, numbered only when the same board appears twice', () => {
    expect(boardLabels(['Octopus Pro H723 V1.1', 'Octopus Pro H723 V1.1'])).toEqual(['Octopus 1', 'Octopus 2']);
    expect(boardLabels(['SKRat v1.0', 'Ouroboros'])).toEqual(['SKRat', 'Ouroboros']);
  });
  it('only one main board allowed: a motor on the second board blocks saving', () => {
    const m = setMotor(idex(), 'z2', 'slot', '1:MOTOR0', [octo, octo]);
    expect(motionIssues(m, [octo, octo]).some((i) => i.level === 'error' && i.axis === 'z2')).toBe(true);
  });
  it('extra main boards allowed: a motor on board 2 is fine', () => {
    const m = setMotor(idex(), 'z2', 'slot', '1:MOTOR0', [octo, octo]);
    expect(motionIssues(m, [octo, octo], true).filter((i) => i.axis === 'z2')).toEqual([]);
  });
});

describe('default current (Q184)', () => {
  const K = 'LDO-42STH60-3004AC';
  it('picking a library motor fills its Normal preset for that driver and voltage', () => {
    let m = idex().map((x) => (x.axis === 'x' ? { ...x, driver: 'BTT-TMC5160-PRO-11', voltage: 48 } : x));
    m = setMotor(m, 'x', 'stepper', K, [octo]);
    expect(m.find((x) => x.axis === 'x')?.current).toBe(1.48);
  });
  it('without a preset for that driver it uses 70 % of the rating, capped at the driver', () => {
    expect(defaultCurrent(K, 'BTT-TMC2209-13', 24)).toEqual({ current: 1.48, exact: false });
    expect(defaultCurrent(K, 'BTT-EZ5160-PRO', 24)?.current).toBe(1.48);
  });
  it('a typed current stays, and over the rating is only a warning', () => {
    let m = idex().map((x) => (x.axis === 'x' ? { ...x, driver: 'BTT-TMC5160-PRO-11', voltage: 48 } : x));
    m = setMotor(m, 'x', 'stepper', K, [octo]);
    m = setMotor(m, 'x', 'current', 2.5, [octo]);
    m = setMotor(m, 'x', 'voltage', 24, [octo]);
    expect(m.find((x) => x.axis === 'x')?.current).toBe(2.5);
    const i = motionIssues(m, [octo]).filter((x) => x.axis === 'x');
    expect(i.some((x) => x.level === 'warning' && x.text.includes('rating'))).toBe(true);
  });
  it('motors without our library data keep the printer’s current', () => {
    expect(defaultCurrent('LDO-42STH48-2504AC', 'BTT-TMC2209-13', 24)).toBeNull();
    const m = setMotor(idex(), 'x', 'stepper', 'LDO-42STH48-2004AC', [octo]);
    expect(m.find((x) => x.axis === 'x')?.current).toBe(1.1);
  });
});

describe('fixed driver values (performance mode, Q493)', () => {
  it('RatOS’s measured values for the V-Core 4 motor follow the current', () => {
    expect(fixedRegisters('LDO-42STH48-2504AC', 'BTT-TMC2209-13', 24, 1.1)).toEqual({ registers: { tbl: 1, toff: 3, hend: 0, hstrt: 0 }, source: 'ratos' });
    expect(fixedRegisters('LDO-42STH48-2504AC', 'BTT-TMC2209-13', 24, 1.6)).toEqual({ registers: { tbl: 2, toff: 3, hend: 0, hstrt: 6 }, source: 'ratos' });
  });
  it('one RatOS preset (type + sense resistor) reaches every driver of ours with that type and resistor', () => {
    for (const d of DRIVERS.filter((x) => x.type === 'TMC2209' && x.senseResistor === 0.11)) {
      expect(fixedRegisters('LDO-42STH48-2504AC', d.id, 24, 1.6)?.registers.hstrt).toBe(6);
    }
  });
  it('no exact current → null (Klipper’s defaults), never a neighbouring current', () => {
    expect(fixedRegisters('LDO-42STH48-2504AC', 'BTT-TMC2209-13', 24, 1.3)).toBeNull();
    expect(fixedRegisters('generic', 'BTT-TMC2209-13', 24, 1.1)).toBeNull();
  });
  it('RatOS rows never pick a default current', () => {
    expect(STEPPERS.find((s) => s.id === 'LDO-42STH48-2504AC')?.presets?.every((p) => p.source === 'ratos')).toBe(true);
    expect(defaultCurrent('LDO-42STH48-2504AC', 'BTT-TMC2209-13', 24)).toBeNull();
  });
});

describe('Q575 + Q577: slot names', () => {
  const old = slotsOf({ MOTOR1: { title: 'MOTOR 1' }, MOTOR2: { title: 'MOTOR 2' }, MOTOR3: { title: 'MOTOR 3' } });
  const now = slotsOf({ MOTOR0: { title: 'MOTOR 0', label: 'BTT-1', was: 'MOTOR1' }, MOTOR1: { title: 'MOTOR 1', label: 'BTT-2', was: 'MOTOR2' }, MOTOR2: { title: 'MOTOR 2', label: 'BTT-3', was: 'MOTOR3' } });
  const on = (...slots: (string | null)[]) => slots.map((slot, i) => ({ axis: `a${i}`, title: `M${i}`, slot }) as Motor);
  const slots = (r: { motors: Motor[] }) => r.motors.map((m) => m.slot);
  it('shows the maker’s number behind ours', () => expect(now[0]!.title).toBe('MOTOR 0 (BTT-1)'));
  it('counted from 1 → from 0, on the same connector, and says so', () => {
    const r = moveSlotNames(on('MOTOR1', 'MOTOR3', 'toolboard', null), [{ saved: old, now }]);
    expect(slots(r)).toEqual(['MOTOR0', 'MOTOR2', 'toolboard', null]);
    expect(r.renamed[0]).toEqual({ motor: 'M0', from: 'MOTOR 1', to: 'MOTOR 0 (BTT-1)' });
    expect(r.cleared).toEqual([]);
  });
  it('can’t tell old from new (the saved board already has our names, or none) → cleared, never guessed', () => {
    expect(moveSlotNames(on('MOTOR1'), [{ saved: now, now }])).toMatchObject({ motors: [{ slot: null }], cleared: ['M0'] });
    expect(moveSlotNames(on('MOTOR1'), [{ now }]).cleared).toEqual(['M0']);
  });
  it('names that can’t be mixed up: old ones are moved, ours are kept, unknown ones cleared', () => {
    const skr = slotsOf({ MOTOR0: { title: 'X', was: 'X' }, MOTOR1: { title: 'Y', was: 'Y' } });
    const r = moveSlotNames(on('X', 'MOTOR1', 'E7'), [{ saved: skr, now: skr }]);
    expect(slots(r)).toEqual(['MOTOR0', 'MOTOR1', null]);
    expect([r.renamed, r.cleared]).toEqual([[], ['M2']]); // still shown as X: nothing to tell
  });
  it('a board that kept its names stays as it is; a board that’s gone clears its motors', () => {
    const same = slotsOf({ MOTOR0: { title: 'MOTOR 0' }, MOTOR1: { title: 'MOTOR 1' } });
    const r = moveSlotNames(on('MOTOR1', '1:MOTOR1'), [{ saved: same, now: same }]);
    expect([slots(r), r.renamed, r.cleared]).toEqual([['MOTOR1', null], [], ['M1']]);
  });
});
