// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7 · inner step 5 · Motion → Advanced: "Motors & drivers" (DESIGN §2 step 7 "Inner step 5", mock-up `#config?addon6`).
 * One line per motor from the printer definition (defaults.rails), with slot, driver, motor model,
 * voltage and current. Lists from our library (library/drivers/standard, library/steppers); slots from the boards' `motorSlots`; the default slot per
 * motor from the board's pin names (config-writer.ts). Checks: a slot used twice and a current over the driver's
 * maximum are errors, over the motor's rating (peak ÷ 1.41) is a warning.
 *
 * More than one main board (DESIGN, user 2026-12-05): extra boards exist only for more motor ports. Their slots are offered
 * too, named "Octopus 1 / Octopus 2" (a number only when the same board appears twice).
 */
import type { DriverTuning, TuningGoal } from './autotune.js';
import { LIBRARY_STANDARD_DRIVERS } from './library-standard-drivers.js';
import { LIBRARY_STEPPERS } from './library-steppers.js';
import { driverMotorLink, libraryDriverOf } from './driver-profiles.js';

export interface MotorDriver {
  id: string;
  title: string;
  type: string;
  voltages: number[];
  maxCurrent: number;
  senseResistor?: number;
  external?: boolean;
}
export interface MotorStepper {
  /** Picture next to it in our library folder. */
  photo?: string;
  id: string;
  title: string;
  maxPeakCurrent: number;
  /** Our library's motors (Raven Profiler A3): the maker's data sheet values, so TMC Autotune can tune it even when the
   * Pi's own motor list lacks it (written as `[motor_constants <id>]`). Ohm, henry, newton-metre, ampere, full steps. */
  constants?: { resistance: number; inductance: number; holdingTorque: number; maxCurrent: number; steps: 200 | 400 };
  /** Full steps per turn when there is no data sheet (no `constants`): 0.9° motors need it in the config. */
  steps?: 200 | 400;
  /** Suggested running currents per driver and voltage (Q164), RMS amperes. */
  presets?: MotorPreset[];
  /** Closed-loop motors (e.g. on a TMC4671): the encoder's lines per turn as the data sheet writes it (1000 PPR). */
  encoder?: { ppr: number };
  /** Where the values came from (data sheet link) and the profile's credit. */
  raven?: { library: true; source?: string; credit?: string; profiled?: string };
}
export interface MotorPreset {
  driver: string;
  voltage: number;
  current: number;
  /** "Quiet", "Normal", "Strong" or the maker's own name. */
  label: string;
  /** Performance mode (design-performance-mode §4.5): the fixed driver values for exactly this motor, driver, voltage and
   * current, written as driver_TBL / driver_TOFF / driver_HEND / driver_HSTRT. Absent = Klipper's defaults. */
  registers?: DriverRegisters;
  /** Where the values come from (Q493): the motor maker's data, or RatOS's measured presets (credited in THIRD-PARTY.md).
   * Absent = maker (our Profiler's own rows). RatOS rows only carry driver values; they never pick a default current. */
  source?: 'maker' | 'ratos';
}
export interface DriverRegisters {
  tbl: number;
  toff: number;
  hend: number;
  hstrt: number;
}
/** Our library's motors. */
const STEPPERS: MotorStepper[] = LIBRARY_STEPPERS;
/** Our library's standard drivers. */
const asDriver = (l: (typeof LIBRARY_STANDARD_DRIVERS)[number]): MotorDriver => ({
  id: l.id,
  title: l.title,
  type: l.type,
  voltages: l.voltages,
  maxCurrent: l.maxCurrent,
  ...(l.senseResistor !== undefined ? { senseResistor: l.senseResistor } : {}),
  ...(l.external ? { external: true } : {}),
});
const DRIVERS: MotorDriver[] = LIBRARY_STANDARD_DRIVERS.map(asDriver);
export { DRIVERS, STEPPERS };

/** Drivers that only exist built into a board (Prusa boards, the Nitehawk): never offered as a free pick. */
export const INTEGRATED_ONLY = new Set(['PRUSA-EINSY-RAMBO-TMC2130', 'PRUSA-BUDDY-TMC2209', 'LDO-NITEHAWK-TMC2209']);
export const freeDrivers = () => DRIVERS.filter((d) => !INTEGRATED_ONLY.has(d.id));
export const driverOf = (id: string) => DRIVERS.find((d) => d.id === id);
export const stepperOf = (id: string) => STEPPERS.find((s) => s.id === id);
/** RatOS's motor rating: peak ÷ 1.41 = RMS. Shown rounded down to 0.01 A; the check uses the exact value (as RatOS). */
export const ratedRms = (s: MotorStepper) => Math.floor((s.maxPeakCurrent * 100) / 1.41) / 100;
export const overRating = (s: MotorStepper, current: number) => s.maxPeakCurrent / 1.41 < current;

export interface MotorSlot {
  key: string;
  title: string;
  /** Has a DIAG pin: sensorless homing works there. */
  diag: boolean;
  /** Q575: the slot's name before our library named it ("MOTOR1" for our MOTOR0), for setups saved with the old names. */
  was?: string;
}
/** A board that has motor slots: [0] is the main board, the rest are extra main boards. */
export interface MotionBoard {
  name: string;
  voltages: number[];
  slots: MotorSlot[];
  /** Built-in drivers per slot key or axis (e.g. the Kraken's MOTOR1–4, a toolboard's "extruder"). */
  integrated?: Record<string, string>;
}

/** A board's `motorSlots` record → our slots, in the board's order. */
export function slotsOf(raw: unknown): MotorSlot[] {
  if (!raw || typeof raw !== 'object') return [];
  return Object.entries(raw as Record<string, Record<string, unknown>>).map(([key, s]) => ({
    key,
    // Q577: the maker's own number behind ours where it counts differently: "MOTOR 0 (BTT-1)".
    title: (typeof s?.title === 'string' ? s.title : key) + (typeof s?.label === 'string' && s.label ? ` (${s.label})` : ''),
    diag: typeof s?.diag_pin === 'string' && s.diag_pin !== '' && s.diag_pin.toLowerCase() !== 'null',
    ...(typeof s?.was === 'string' && s.was ? { was: s.was } : {}),
  }));
}

/** Board names for people: the name alone, with a number only when the same board appears twice ("Octopus 1 / Octopus 2"). */
export function boardLabels(names: string[]): string[] {
  const short = names.map((n) => n.replace(/^BTT /, '').split(' ')[0]!);
  return short.map((s, i) => (short.filter((x) => x === s).length > 1 ? `${s} ${short.slice(0, i + 1).filter((x) => x === s).length}` : s));
}

/** Slot ids: a main-board slot is its key ("MOTOR3"); an extra board's is "<board index>:<key>" ("1:MOTOR3"). */
export const TOOLBOARD = 'toolboard';
export function splitSlot(slot: string | null): { board: number; key: string } | null {
  if (!slot || slot === TOOLBOARD) return null;
  const m = /^(\d+):(.+)$/.exec(slot);
  return m ? { board: +m[1]!, key: m[2]! } : { board: 0, key: slot };
}
export const slotId = (board: number, key: string) => (board ? `${board}:${key}` : key);

/** Progress.slotNames: the saved motor slots use our library's names (Q575). Missing = saved before that. */
export const SLOT_NAMES = 2;
export interface SlotMove {
  motors: Motor[];
  /** Slots shown under another name now; the connector is the same. */
  renamed: { motor: string; from: string; to: string }[];
  /** Motors whose old slot can't be told for sure: their slot is empty now and has to be picked. */
  cleared: string[];
}
/**
 * Q575 (docs/design-q575-saved-motor-ports.md): a setup saved before our library named the slots → our names, by the old
 * name each library slot carries (`was`, matched by step pin). `boards` in the setup's order ([0] = main board): the copy
 * of the slots the setup was saved with, and today's. Never guessed: a slot that can't be told is cleared. On a board
 * where an old name is also one of ours (MOTOR1 on a Manta M8P), the saved copy has to show the old names.
 */
export function moveSlotNames(motors: Motor[], boards: { saved?: MotorSlot[]; now?: MotorSlot[] }[]): SlotMove {
  const out: SlotMove = { motors: [], renamed: [], cleared: [] };
  for (const m of motors) {
    const at = splitSlot(m.slot);
    if (!at) {
      out.motors.push(m);
      continue;
    }
    const { saved = [], now = [] } = boards[at.board] ?? {};
    const isOurs = (k: string) => now.some((s) => s.key === k);
    const overlap = now.some((s) => s.was && isOurs(s.was));
    const savedOld = saved.length > 0 && saved.some((s) => !isOurs(s.key));
    const to = !overlap || savedOld ? (now.find((s) => s.was === at.key) ?? (overlap ? undefined : now.find((s) => s.key === at.key))) : undefined;
    if (!to) {
      out.motors.push({ ...m, slot: null });
      out.cleared.push(m.title);
      continue;
    }
    const from = saved.find((s) => s.key === at.key)?.title ?? (to.key === at.key ? to.title : at.key);
    if (from !== to.title) out.renamed.push({ motor: m.title, from, to: to.title });
    out.motors.push(to.key === at.key ? m : { ...m, slot: slotId(at.board, to.key) });
  }
  return out;
}

export interface Motor {
  axis: string;
  title: string;
  /** The printer definition's description of where it sits (tooltip). */
  where: string;
  /** Slot id (see slotId), "toolboard" for an extruder on its toolboard's own driver, null = not set. */
  slot: string | null;
  driver: string;
  stepper: string;
  voltage: number;
  current: number;
  /** Driver tuning (Q494): Fixed values or TMC Autotune; missing = Fixed values (Q496 = 2). */
  tuning?: DriverTuning;
  /** TMC Autotune's tuning goal (Q153); missing = auto. Only used where Autotune tunes the motor. */
  goal?: TuningGoal;
  /** The printer's default for this motor (performance mode switches between current and perf). */
  def: { driver: string; stepper: string; voltage: number; current: number; perf?: { current: number; voltage: number } };
  /** The rest of the default rail (rotation distance, homing speed, microstepping …), used by the config writer. */
  base: Record<string, unknown>;
}

const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : '');
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** "X", "X left", "Y left", "Z rear", "Extruder T1" … from the axis and its description. */
export function motorTitle(axis: string, where: string, idex: boolean): string {
  const side = /\b(left|right|rear|front)\b/i.exec(where)?.[1]?.toLowerCase();
  if (axis === 'extruder' || axis === 'extruder1') return `Extruder T${axis === 'extruder' ? 0 : 1}`;
  if (axis === 'dual_carriage') return 'X right';
  if (axis === 'x' && idex) return 'X left';
  const letter = axis[0]!.toUpperCase();
  // One of several motors on the same axis (Z, Z1, Z2; the IDEX's Y and Y1): name it by its side.
  const several = /\d$/.test(axis) || axis === 'z' || (idex && axis === 'y');
  return several && side ? `${letter} ${side}` : several ? axis.toUpperCase() : letter;
}

/** A saved setup's motors with today's names: the save keeps the names it was made with. */
export function renameMotors(motors: Motor[]): Motor[] {
  const idex = motors.some((m) => m.axis === 'dual_carriage');
  return motors.map((m) => ({ ...m, title: motorTitle(m.axis, m.where ?? '', idex) }));
}

export interface MotorContext {
  /** Toolboard per toolhead (null = wired to the main board) and its built-in extruder driver. */
  toolboards: (string | null)[];
  toolboardDrivers: (string | undefined)[];
  /** The default slot per axis on the main board. */
  slots: Record<string, string | undefined>;
  idex: boolean;
  performanceMode: boolean;
}

/** The printer definition's rails → our motor lines, with slots and toolboard drivers filled in. */
export function motorsFromDefaults(rawRails: unknown, ctx: MotorContext): Motor[] {
  if (!Array.isArray(rawRails)) return [];
  const out: Motor[] = [];
  for (const r of rawRails as Record<string, unknown>[]) {
    if (!r || typeof r.axis !== 'string') continue;
    const axis = r.axis;
    const ext = axis === 'extruder' ? 0 : axis === 'extruder1' ? 1 : -1;
    if (ext >= 0 && ext >= ctx.toolboards.length) continue;
    const pm = r.performanceMode as Record<string, unknown> | undefined;
    const def = {
      driver: idOf(r.driver),
      stepper: idOf(r.stepper),
      voltage: num(r.voltage, 24),
      current: num(r.current, 1),
      ...(pm && typeof pm.current === 'number' ? { perf: { current: pm.current, voltage: num(pm.voltage, num(r.voltage, 24)) } } : {}),
    };
    const onTb = ext >= 0 && !!ctx.toolboards[ext];
    const where = typeof r.axisDescription === 'string' ? r.axisDescription : '';
    const { driver: _d, stepper: _s, current: _c, voltage: _v, performanceMode: _p, motorSlot: _m, ...base } = r;
    const usePerf = ctx.performanceMode && def.perf;
    out.push({
      axis,
      title: motorTitle(axis, where, ctx.idex),
      where,
      slot: onTb ? TOOLBOARD : (ctx.slots[axis] ?? null),
      driver: (onTb && ctx.toolboardDrivers[ext]) || def.driver,
      stepper: def.stepper,
      voltage: usePerf ? def.perf!.voltage : def.voltage,
      current: usePerf ? def.perf!.current : def.current,
      def,
      base,
    });
  }
  return out;
}

export type MotorStatus = { kind: 'bad'; max: number } | { kind: 'warn'; rms: number } | { kind: 'ok' };

/** The current check under a motor's name: over the driver's max, over the motor's rating, or fine. Tuning: autotune.ts. */
export function motorStatus(m: Motor): MotorStatus {
  const d = driverOf(m.driver);
  const s = stepperOf(m.stepper);
  if (d && m.current > d.maxCurrent) return { kind: 'bad', max: d.maxCurrent };
  if (s && overRating(s, m.current)) return { kind: 'warn', rms: ratedRms(s) };
  return { kind: 'ok' };
}

/** RatOS's getSupportedVoltages: an external driver brings its own; otherwise what both the board and the driver support. 24 V always. */
export function supportedVoltages(boardVoltages: number[], driverId: string): number[] {
  const d = driverOf(driverId);
  const all = [24, 36, 48, 56, 60];
  if (!d) return [24];
  return all.filter((v) => v === 24 || (d.voltages.includes(v) && (d.external || boardVoltages.includes(v))));
}

/** The board a motor's slot is on (null for a toolboard driver or no slot). */
export const boardOfMotor = (m: Motor, boards: MotionBoard[]) => {
  const s = splitSlot(m.slot);
  return s ? (boards[s.board] ?? null) : null;
};
/** Built-in driver for a slot (by slot key, or by axis on boards that name them so). */
export function integratedDriver(m: Motor, boards: MotionBoard[]): string | undefined {
  const s = splitSlot(m.slot);
  const b = s ? boards[s.board] : undefined;
  return b?.integrated?.[s!.key] ?? b?.integrated?.[m.axis];
}

/** Slots used by more than one motor (toolboard drivers never clash). */
export function slotClashes(motors: Motor[]): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const m of motors) if (m.slot && m.slot !== TOOLBOARD) used.set(m.slot, [...(used.get(m.slot) ?? []), m.title]);
  return new Map([...used].filter(([, v]) => v.length > 1));
}

export type MotorField = 'slot' | 'driver' | 'stepper' | 'voltage' | 'current' | 'goal' | 'tuning';

/** Change one motor. A slot with a built-in driver sets that driver; the voltage stays within what the board and driver support. */
export function setMotor(motors: Motor[], axis: string, field: MotorField, value: string | number, boards: MotionBoard[]): Motor[] {
  return motors.map((m) => {
    if (m.axis !== axis) return m;
    const n = { ...m, [field]: value } as Motor;
    if (field === 'slot') {
      const fixed = integratedDriver(n, boards);
      if (fixed) n.driver = fixed;
      // Off a board with a library driver built in (A4: the Ouroboros' TMC4671): back to the printer's own driver.
      else if (libraryDriverOf(n.driver)) n.driver = n.def.driver;
    }
    // A library driver runs only the motors its profile links (A4): keep the motor if linked, else its first one.
    const ld = libraryDriverOf(n.driver);
    if (ld && !driverMotorLink(ld, n.stepper) && ld.motors[0]) n.stepper = ld.motors[0].motor;
    const b = boardOfMotor(n, boards);
    const ok = supportedVoltages(b?.voltages ?? [24], n.driver);
    if (!ok.includes(n.voltage)) n.voltage = ok[ok.length - 1] ?? 24;
    // Q184 (2026-12-09): picking a motor (or its driver/voltage) fills the default current; the user can still type
    // any value, and over the motor's rating only warns (motorStatus / motionIssues).
    if (field === 'stepper' || field === 'driver' || field === 'voltage') {
      const c = defaultCurrent(n.stepper, n.driver, n.voltage);
      if (c !== null && (field === 'stepper' || c.exact)) n.current = c.current;
    }
    return n;
  });
}

/**
 * A motor's default running current for a driver and voltage: our library's "Normal" preset for exactly that driver and
 * voltage, else 70 % of the motor's RMS rating capped at the driver's maximum (the Profiler's Normal rule, Q164).
 * null for motors without our library data (those keep the printer's current).
 */
export function defaultCurrent(stepperId: string, driverId: string, voltage: number): { current: number; exact: boolean } | null {
  const s = stepperOf(stepperId);
  // RatOS's measured rows only carry driver values (Q493); the default current stays as Q184 set it.
  const own = (s?.presets ?? []).filter((p) => p.source !== 'ratos');
  if (!s || (!own.length && !s.constants)) return null;
  const same = own.filter((p) => p.driver === driverId && p.voltage === voltage);
  const pick = same.find((p) => p.label.toLowerCase() === 'normal') ?? same[Math.floor(same.length / 2)];
  if (pick) return { current: pick.current, exact: true };
  const d = driverOf(driverId);
  const rms = s.maxPeakCurrent / 1.41;
  return { current: Math.floor(Math.min(rms * 0.7, d?.maxCurrent ?? Infinity) * 100) / 100, exact: false };
}

/**
 * Performance mode (design §4.2/§4.4): the fixed driver values for exactly this motor, driver, voltage and current, from our
 * library. The maker's row wins over RatOS's measured row (Q493). null = none → Klipper's defaults; never a neighbouring
 * current (app-never-guesses).
 */
export function fixedRegisters(stepperId: string, driverId: string, voltage: number, current: number): { registers: DriverRegisters; source: 'maker' | 'ratos' } | null {
  const rows = (stepperOf(stepperId)?.presets ?? []).filter(
    (p) => p.registers && p.driver === driverId && p.voltage === voltage && Math.abs(p.current - current) < 0.005,
  );
  const pick = rows.find((p) => p.source !== 'ratos') ?? rows[0];
  return pick?.registers ? { registers: pick.registers, source: pick.source ?? 'maker' } : null;
}

/** "Set all X / Y / Z motors": driver or motor model for every motion motor (extruders and built-in drivers stay). */
export function setAllMotion(motors: Motor[], field: 'driver' | 'stepper', value: string, boards: MotionBoard[]): Motor[] {
  let out = motors;
  for (const m of motors) {
    if (m.axis.startsWith('extruder') || (field === 'driver' && integratedDriver(m, boards))) continue;
    out = setMotor(out, m.axis, field, value, boards);
  }
  return out;
}

/** Performance mode: a motor still on the printer's default moves between its normal and performance current/voltage. */
export function applyPerformance(motors: Motor[], on: boolean): Motor[] {
  return motors.map((m) => {
    const p = m.def.perf;
    if (!p || m.driver !== m.def.driver || m.stepper !== m.def.stepper) return m;
    const from = on ? { current: m.def.current, voltage: m.def.voltage } : p;
    const to = on ? p : { current: m.def.current, voltage: m.def.voltage };
    return m.current === from.current && m.voltage === from.voltage ? { ...m, ...to } : m;
  });
}

export interface MotionIssue {
  level: 'error' | 'warning' | 'note';
  axis?: string;
  text: string;
}
/** What the Summary shows and what blocks saving (errors). */
export function motionIssues(motors: Motor[], boards: MotionBoard[], extraBoards = false): MotionIssue[] {
  const out: MotionIssue[] = [];
  for (const [slot, who] of slotClashes(motors)) {
    const s = splitSlot(slot)!;
    const t = boards[s.board]?.slots.find((x) => x.key === s.key)?.title ?? s.key;
    out.push({ level: 'error', text: `${who.join(' and ')} are both on ${t}. Every motor needs its own slot.` });
  }
  for (const m of motors) {
    const d = driverOf(m.driver);
    const s = stepperOf(m.stepper);
    if (!m.slot) out.push({ level: 'error', axis: m.axis, text: `${m.title} has no slot.` });
    // A4: a library driver (TMC4671) takes its current from the add-on's motor profile; only the motor link matters.
    const ld = libraryDriverOf(m.driver);
    if (ld) {
      if (!driverMotorLink(ld, m.stepper)) out.push({ level: 'error', axis: m.axis, text: `${m.title}: ${s?.title ?? m.stepper} has no ${ld.id} motor profile. Pick one of the motors the ${ld.id} lists.` });
      continue;
    }
    if (d && m.current > d.maxCurrent) out.push({ level: 'error', axis: m.axis, text: `${m.title}: ${m.current} A is over the ${d.title}'s maximum of ${d.maxCurrent} A.` });
    else if (s && overRating(s, m.current))
      out.push({ level: 'warning', axis: m.axis, text: `${m.title}: ${m.current} A is over the ${s.title}'s rating (${s.maxPeakCurrent} A peak = ${ratedRms(s)} A RMS). It will run hot.` });
    const sp = splitSlot(m.slot);
    if (sp && sp.board > 0 && !extraBoards)
      out.push({ level: 'error', axis: m.axis, text: `${m.title} is on main board ${sp.board + 1}. Only one main board can be used here. Move it to a slot on the main board.` });
  }
  return out;
}
