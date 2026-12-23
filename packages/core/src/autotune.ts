// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Driver tuning (docs/design-performance-mode.md §4, Q494/Q496): each motor picks *Fixed values* (default) or *TMC Autotune*.
 * Fixed values = the library's driver values for exactly that motor, driver, voltage and current (they follow performance
 * mode's current); none → Klipper's defaults. TMC Autotune (opt-in) tunes through `[autotune_tmc <stepper>]` when its list
 * knows the motor (docs/design-motor-tuning.md, Q152–Q155).
 *
 * Autotune is on every printer (Q605). Its motor list is the printer's own
 * `~/klipper_tmc_autotune/motor_database.cfg` (Q152 = 1), or the same file from its GitHub: `[motor_constants <name>]`
 * and `[motor_alias <name>]` (motor: <target>). It's only used to answer "does Autotune know this motor, and by which name?".
 * Matching is by exact part number, ignoring case and the brand prefix: we never guess that two part numbers are one motor.
 */
import { formatSection, parseCfg } from './klipper-cfg.js';
import { driverOf, fixedRegisters, stepperOf, type DriverRegisters, type Motor, type MotorStepper } from './motion.js';

/** One motor in Autotune's list: the name as the list spells it, and its full steps (200 or 400). */
export interface AutotuneMotor {
  name: string;
  steps: number;
  /** Holding torque in N·m (Autotune's "auto" only picks Silent for motors over 0.3 N·m); undefined when the list lacks it. */
  torque?: number;
  /** Not in the Pi's list: our library's values, written into the config as `[motor_constants <name>]`. */
  own?: NonNullable<MotorStepper['constants']>;
}
/** Autotune's list as the app keeps it: lower-case name → motor (aliases point at their target's steps). */
export type AutotuneDb = Map<string, AutotuneMotor>;

/** Drivers Autotune supports (autotune_tmc.py). */
export const AUTOTUNE_DRIVERS = new Set(['TMC2130', 'TMC2208', 'TMC2209', 'TMC2240', 'TMC2660', 'TMC5160']);

export type TuningGoal = 'performance' | 'silent';
export const TUNING_GOALS: TuningGoal[] = ['performance', 'silent'];
/**
 * The goal a motor is tuned for. Always written: Autotune's own "auto" goes by the motor's name (X/Y Performance, Z Silent),
 * and the same motor on the same driver must be tuned the same on every axis (Q605). Nothing picked, or "auto" in an older
 * saved setup = Performance.
 */
export const tuningGoal = (goal: string | undefined): TuningGoal => (goal === 'silent' ? 'silent' : 'performance');

/** motor_database.cfg → the list. Sections it can't read are skipped. */
export function parseMotorDb(text: string): AutotuneDb {
  const db: AutotuneDb = new Map();
  const aliases: [string, string][] = [];
  for (const s of parseCfg(text)) {
    const c = /^motor_constants\s+(\S+)$/.exec(s.name);
    if (c) {
      const steps = Number(s.options.steps_per_revolution);
      const torque = Number(s.options.holding_torque);
      db.set(c[1]!.toLowerCase(), { name: c[1]!, steps: steps === 400 ? 400 : 200, ...(Number.isFinite(torque) && torque > 0 ? { torque } : {}) });
      continue;
    }
    const a = /^motor_alias\s+(\S+)$/.exec(s.name);
    if (a && s.options.motor) aliases.push([a[1]!, s.options.motor.trim()]);
  }
  for (const [name, to] of aliases) {
    const t = db.get(to.toLowerCase());
    if (t && !db.has(name.toLowerCase())) db.set(name.toLowerCase(), { ...t, name });
  }
  return db;
}

/** Our library id → Autotune's entry: "LDO-42STH48-2504AC" ↔ "ldo-42sth48-2504ac", or the part number alone. */
export function autotuneMotor(stepperId: string, db: AutotuneDb | null): AutotuneMotor | undefined {
  if (!db || !stepperId || stepperId === 'generic') return undefined;
  const id = stepperId.toLowerCase();
  const exact = db.get(id);
  if (exact) return exact;
  // Brand prefix left out on one side ("42sth48-2504ac"), or written without the dash.
  const part = id.slice(id.indexOf('-') + 1);
  for (const [k, v] of db) if (k === part || k.slice(k.indexOf('-') + 1) === part) return v;
  // Not in the Pi's list, but our library has the maker's values: the config brings its own [motor_constants] (A3).
  const c = stepperOf(stepperId)?.constants;
  if (c) return { name: id, steps: c.steps, torque: c.holdingTorque, own: c };
  return undefined;
}

/** `[motor_constants <name>]` for a library motor the Pi's Autotune list doesn't have (Autotune reads it from the config). */
export function motorConstantsSection(name: string, c: NonNullable<AutotuneMotor['own']>): string {
  return formatSection(`motor_constants ${name}`, [
    ['resistance', c.resistance],
    ['inductance', c.inductance],
    ['holding_torque', c.holdingTorque],
    ['max_current', c.maxCurrent],
    ['steps_per_revolution', c.steps],
  ]);
}

/** The motor card's "Driver tuning" choice (Q494); a saved setup without it = fixed (Q496 = 2). */
export type DriverTuning = 'fixed' | 'autotune';

export type MotorTuning =
  /** Fixed values: the library's driver values for this motor, driver, voltage and current. */
  | { kind: 'fixed'; registers: DriverRegisters; source: 'maker' | 'ratos' }
  /** Fixed values picked, but the library has none for this exact motor, driver, voltage and current (Q495). */
  | { kind: 'nofixed' }
  /** Autotune tunes it: its name, full steps and the goal it runs with. */
  | { kind: 'autotune'; motor: AutotuneMotor; goal: TuningGoal }
  /** Autotune doesn't support this driver type. */
  | { kind: 'driver'; type: string }
  /** Autotune's list doesn't have the motor. */
  | { kind: 'unknown' }
  /** The printer's list hasn't been read yet (no Pi, no copy on the PC). */
  | { kind: 'nolist' };

/** Fixed values whenever the library has them for this motor; without them TMC Autotune when picked, else Klipper's defaults (Q605). */
export function motorTuning(m: Pick<Motor, 'axis' | 'driver' | 'stepper' | 'goal' | 'tuning' | 'voltage' | 'current'>, db: AutotuneDb | null): MotorTuning {
  const f = fixedRegisters(m.stepper, m.driver, m.voltage, m.current);
  if (f) return { kind: 'fixed', ...f };
  return m.tuning === 'autotune' ? autotuneTuning(m, db) : { kind: 'nofixed' };
}

/** What TMC Autotune would do with this motor (its list, its driver), whatever the motor's choice. */
export function autotuneTuning(m: Pick<Motor, 'axis' | 'driver' | 'stepper' | 'goal'>, db: AutotuneDb | null): Exclude<MotorTuning, { kind: 'fixed' | 'nofixed' }> {
  const d = driverOf(m.driver);
  if (d && !AUTOTUNE_DRIVERS.has(d.type)) return { kind: 'driver', type: d.type };
  if (!db) return { kind: 'nolist' };
  const motor = autotuneMotor(m.stepper, db);
  if (!motor) return { kind: 'unknown' };
  return { kind: 'autotune', motor, goal: tuningGoal(m.goal) };
}

/** "Driver tuning: 4 Fixed values · 1 TMC Autotune · 1 Klipper default" (foot line and Summary). */
export function tuningCounts(motors: Motor[], db: AutotuneDb | null): { fixed: number; autotune: number; defaults: number } {
  const kinds = motors.map((m) => motorTuning(m, db).kind);
  const fixed = kinds.filter((k) => k === 'fixed').length;
  const autotune = kinds.filter((k) => k === 'autotune').length;
  return { fixed, autotune, defaults: motors.length - fixed - autotune };
}
export const tuningLine = (c: { fixed: number; autotune: number; defaults: number }) =>
  `Driver tuning: ${c.fixed} Fixed values · ${c.autotune} TMC Autotune · ${c.defaults} Klipper default${c.defaults === 1 ? '' : 's'}`;

/** Q495: the motor card's box when Fixed values has none for this motor at its current. */
export const noFixedText = (current: number) =>
  `No fixed values for this motor at ${current} A. Klipper’s defaults are used. Add them in the Hardware profiler.`;

/** The library motor's title in Autotune's spelling for messages: "LDO 42STH48-2504AC". */
export const motorName = (stepperId: string) => (stepperOf(stepperId)?.title ?? stepperId).replace(/^LDO-/, 'LDO ');
