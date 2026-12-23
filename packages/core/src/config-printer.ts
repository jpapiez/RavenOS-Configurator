// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 step 2 (docs/design-t6-config-writer.md): RavenOS/printer/printer.cfg = the frame and its motors.
 *
 * - Steppers + TMC drivers from the Motors screen (slot, driver, motor, voltage, current; microsteps, rotation distance and
 *   homing speed from the printer definition's rails).
 * - Kinematics, speed limits from printer-definition.json (speedLimits basic / performance).
 * - Limits, bed heater, bed mesh, Z tilt / QGL / screws from library/printers (rendered as <id>.cfg + <size>.cfg).
 * - Driver tuning (design-performance-mode §4, Q494/Q496): Fixed values (default) write the library's driver_TBL / TOFF /
 *   HEND / HSTRT for the motor's exact driver, voltage and current; TMC Autotune (opt-in) writes `[autotune_tmc <stepper>]`
 *   (motor, voltage, goal); otherwise Klipper's defaults.
 * - Speed limits (Q498 = 1, RatOS's behaviour): square_corner_velocity from the mode's block; stealthchop beats performance
 *   mode and caps them (max_velocity 135, max_accel halved, minimum_cruise_ratio 0.25, max_z_velocity 10, travel 135 / 1000).
 *
 * Every pin is a name from boards.cfg (Q77); a name the board doesn't have stops the writer with a clear message.
 */
import { frameLimits, printerFrame, vaocCameraSpot, type PrinterFrame } from './printer-frames.js';
import { type BoardPins, header, pinPrefix, toolboardMcu, type WrittenFile } from './config-writer.js';
import { type CfgSection, formatSection, parseCfg } from './klipper-cfg.js';
import { motorConstantsSection, type AutotuneMotor, type TuningGoal } from './autotune.js';
import { driverOf, splitSlot, stepperOf, type DriverRegisters } from './motion.js';
import { SENSORLESS_SPEED, SENSORLESS_TUNE, sensorlessCurrent, sensorlessWhy, stallOf } from './sensorless.js';
import { driverBoardProfile, driverMotorLink, libraryDriverOf } from './driver-profiles.js';
import { boardDef, boardFolder } from './config-writer.js';
import { guidePinName, type BoardGuide } from './wiring.js';

/** One motor as the Motors screen keeps it (motion.ts Motor, only what the writer needs). */
export interface PrinterMotor {
  axis: string;
  /** Main-board slot key, "<board>:<key>" on an extra main board ("1:MOTOR0"), "toolboard" for an extruder on its toolboard's driver. */
  slot: string | null;
  driver: string;
  stepper: string;
  voltage: number;
  current: number;
  /** The rest of the printer definition's rail: rotationDistance, microstepping, homingSpeed … */
  base: Record<string, unknown>;
  /** Tuned by TMC Autotune: the name as the Pi's motor list spells it and the goal. Missing = Klipper's defaults. */
  autotune?: { motor: string; goal: TuningGoal; constants?: NonNullable<AutotuneMotor['own']> };
  /** Fixed values: the library's driver values for this motor at its current (none = Klipper's defaults). */
  registers?: DriverRegisters;
  /** Full steps per turn from Autotune's list (400 = a 0.9° motor), whatever tunes it. Missing = Klipper's 200. */
  fullSteps?: number;
  /** A motor still on the printer's default whose maker gives two sets: both, for the Mainsail switch (design §4b). */
  modes?: Record<PerfMode, MotorModeValues>;
}

export type PerfMode = 'normal' | 'performance';
/** One mode's values for a motor: its current and fixed driver values (none = Klipper's defaults or TMC Autotune). */
export interface MotorModeValues {
  current: number;
  registers?: DriverRegisters;
}

/** How an axis homes: the toolhead's choice in the printer definition / hardware step. */
export type EndstopChoice = 'endstop' | 'endstop-toolboard' | 'sensorless';

/** A Z switch's homing values (printer-definition defaults.zSwitch) and the nozzle's X,Y over it. */
export interface ZSwitch {
  position_endstop: number;
  homing_speed: number;
  second_homing_speed: number;
  homing_retract_dist: number;
  /** Missing while you haven't entered it: the build check refuses the save. */
  x?: number;
  y?: number;
}

/** The Z switch values in a printer's defaults, or null when it has none (or they aren't numbers). */
export function zSwitchDefaults(defaults: unknown): Omit<ZSwitch, 'x' | 'y'> | null {
  const z = (defaults as { zSwitch?: Record<string, unknown> } | null | undefined)?.zSwitch;
  const keys = ['position_endstop', 'homing_speed', 'second_homing_speed', 'homing_retract_dist'] as const;
  if (!z || keys.some((k) => typeof z[k] !== 'number')) return null;
  return Object.fromEntries(keys.map((k) => [k, z[k]])) as Omit<ZSwitch, 'x' | 'y'>;
}

export interface PrinterInput {
  files: Record<string, string>;
  /** Printer id (its library folder) and size key ("500"). */
  printer: { id: string; size: string };
  performanceMode: boolean;
  /** Stealthchop on the motion motors (Motion row). */
  stealthchop: boolean;
  motors: PrinterMotor[];
  /** X per toolhead (index = toolhead; T1 = dual_carriage on IDEX) and Y. */
  endstops: { x: EndstopChoice[]; y: EndstopChoice };
  /** Z homes on the probe (probe:z_virtual_endstop) or a Z endstop. */
  zProbe: boolean;
  /**
   * Z homes on a Z switch even with a probe (Voron V2.4: the probe only levels the gantry). The switch's homing values
   * from the printer definition, and where the nozzle sits over it for RavenOS's homing (safe_home_x/y).
   */
  zSwitch?: ZSwitch;
  /** The probe comes from a dock and hangs below the nozzle: levelling travels at DOCK_PROBE_TRAVEL_Z (Q243). */
  dockProbe?: boolean;
  /** A VAOC camera is fitted (hardware step, IDEX): its spot goes into the macro settings. */
  vaoc?: boolean;
  /** On the build guide's socket map: the guide's pins for this board (bed SSR output, Z endstop). */
  guide?: BoardGuide;
  pins: BoardPins;
}

/**
 * The kinematics module RavenOS uses for RatOS's hybrid frames. Mainline Klipper's hybrid_corexy has no "inverted",
 * which the V-Core 4 Hybrid / IDEX need (Q86).
 */
export const HYBRID_KINEMATICS = 'raven_hybrid_corexy';

/** Q243: travel height in mm for levelling and mesh with a probe that hangs below the nozzle; the user changes it in printer.cfg. */
export const DOCK_PROBE_TRAVEL_Z = 20;

/** Q498 = 1 (RatOS's behaviour): the limits stealthchop caps the printer to. max_accel is halved. */
export const STEALTH = { velocity: 135, z_velocity: 10, cruiseRatio: 0.25, travel: 135, travelAccel: 1000 } as const;

/** Mainline Klipper's lowest bed_mesh split_delta_z. */
const MIN_SPLIT_DELTA_Z = 0.01;

/** Klipper section of a motor's stepper: x → stepper_x, dual_carriage, extruder1 … */
export function stepperSection(axis: string): string {
  return axis === 'dual_carriage' || axis.startsWith('extruder') ? axis : `stepper_${axis}`;
}

/** The frame sections we take; anything else in the frame files is left out. */
const FRAME_SECTIONS = /^(printer|heater_bed|bed_mesh|z_tilt|quad_gantry_level|screws_tilt_adjust|ratos_hybrid_corexy|dual_carriage|stepper_[a-z0-9]+)$/;
/** Options of stepper sections that belong to the frame (limits, homing direction); pins and motor values come from us. */
const FRAME_STEPPER_KEYS = new Set(['position_min', 'position_max', 'position_endstop', 'homing_positive_dir', 'homing_retract_dist', 'second_homing_speed', 'safe_distance', 'axis']);

/** The printer's sizes from its printer-definition.json ([] when it can't be read). */
function definedSizes(files: Record<string, string>, dir: string): string[] {
  try {
    const sizes = (JSON.parse(files[`${dir}printer-definition.json`] ?? '') as { sizes?: Record<string, unknown> }).sizes;
    return sizes && typeof sizes === 'object' ? Object.keys(sizes) : [];
  } catch {
    return [];
  }
}

/**
 * The frame files for one printer and size, merged (later wins): <id>.cfg, files it includes from its own folder, <size>.cfg.
 * A printer made in one size only (Prusa MINI, V-Minion, Voron 0.1 …) may keep everything in <id>.cfg with no <size>.cfg,
 * as Klipper's own files do; a printer with several sizes must have a file for each.
 */
export function frameCfg(files: Record<string, string>, id: string, size: string): CfgSection[] {
  const dir = `configuration/printers/${id}/`;
  const main = files[`${dir}${id}.cfg`];
  if (main === undefined) throw new Error(`Our library has no frame file for printer "${id}"`);
  const sizes = definedSizes(files, dir);
  const oneSizeOnly = sizes.length === 1 && sizes[0] === size;
  const sizeText = files[`${dir}${size}.cfg`];
  if (sizeText === undefined && !oneSizeOnly) throw new Error(`Our library has no ${size} size file for printer "${id}"`);
  const order: string[] = [];
  const visit = (name: string, text: string) => {
    if (order.includes(name)) return;
    for (const s of parseCfg(text)) {
      const inc = /^include ([a-z0-9._-]+\.cfg)$/i.exec(s.name)?.[1];
      // Only files next to it (speed limits, steppers…).
      if (inc && files[dir + inc] !== undefined) visit(inc, files[dir + inc]!);
    }
    order.push(name);
  };
  visit(`${id}.cfg`, main);
  if (sizeText !== undefined) order.push(`${size}.cfg`);
  const merged = new Map<string, CfgSection>();
  for (const f of order) {
    for (const s of parseCfg(files[dir + f]!)) {
      if (!FRAME_SECTIONS.test(s.name)) continue;
      const cur = merged.get(s.name);
      merged.set(s.name, { name: s.name, options: { ...cur?.options, ...s.options } });
    }
  }
  return [...merged.values()];
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

type SpeedKey = 'max_velocity' | 'max_accel' | 'max_z_velocity' | 'max_z_accel' | 'square_corner_velocity' | 'travel_speed' | 'travel_accel';
type SpeedBlock = Partial<Record<SpeedKey, number | string>>;
type SpeedDef = { speedLimits?: Record<string, Record<string, number>> };

/**
 * One mode's speed values as written to [printer] and the macros. Missing in the printer definition = the frame file's
 * value (or nothing). Q498 = 1 (RatOS's behaviour): stealthchop beats performance mode and caps the normal block.
 */
export function speedBlock(def: SpeedDef, fp: Record<string, string>, mode: PerfMode, stealth: boolean): SpeedBlock {
  const basic = def.speedLimits?.basic;
  const lim = (mode === 'performance' ? def.speedLimits?.performance : undefined) ?? basic ?? {};
  const plim = stealth ? (basic ?? lim) : lim;
  const halve = (v: number | string | undefined) => (v === undefined || !Number.isFinite(+v) ? undefined : +v / 2);
  const b: SpeedBlock = {
    max_velocity: stealth ? STEALTH.velocity : (plim.velocity ?? fp.max_velocity),
    max_accel: stealth ? halve(plim.accel ?? fp.max_accel) : (plim.accel ?? fp.max_accel),
    max_z_velocity: stealth ? STEALTH.z_velocity : (plim.z_velocity ?? fp.max_z_velocity),
    max_z_accel: plim.z_accel ?? fp.max_z_accel,
    // Only when the printer definition gives one; Klipper's own default (5) otherwise (app-never-guesses).
    square_corner_velocity: plim.square_corner_velocity ?? fp.square_corner_velocity,
    // The macros' travel (RatOS's behaviour: the printer's travel limits, 135 mm/s and 1000 mm/s² with stealthchop).
    travel_speed: stealth ? STEALTH.travel : lim.travel_velocity,
    travel_accel: stealth ? STEALTH.travelAccel : lim.travel_accel,
  };
  for (const k of Object.keys(b) as SpeedKey[]) if (b[k] === undefined) delete b[k];
  return b;
}

/**
 * Design §4b (Q500-Q502): the performance switch in Mainsail. Only when the maker gives two sets (Q499): both speed blocks
 * and every motor still on the printer's default. `mode:` is the app's choice; RavenOS's raven_performance.py switches.
 */
export function performanceSwitch(def: SpeedDef, mode: PerfMode, speeds: Record<PerfMode, SpeedBlock>, motors: PrinterMotor[]): string[] | null {
  const switching = motors.filter((m) => m.modes);
  if (!def.speedLimits?.performance && !switching.length) return null;
  const o: [string, string | number][] = [['mode', mode]];
  for (const md of ['normal', 'performance'] as const) {
    for (const k of Object.keys(speeds[md]) as SpeedKey[]) {
      // A value the other block lacks wouldn't switch back; both or neither.
      const other = speeds[md === 'normal' ? 'performance' : 'normal'][k];
      if (other !== undefined) o.push([`${md}_${k}`, speeds[md][k]!]);
    }
    for (const m of switching) {
      const v = m.modes![md];
      const r = v.registers;
      o.push([`${md}_${stepperSection(m.axis)}`, r ? `${v.current}, ${r.tbl}, ${r.toff}, ${r.hend}, ${r.hstrt}` : v.current]);
    }
  }
  return [
    '# Performance mode switch (Mainsail: Miscellaneous). Both sets of values; motors: current, TBL, TOFF, HEND, HSTRT\n' +
      "# (only the current = Klipper's defaults). RavenOS/klippy/extras/raven_performance.py\n" +
      formatSection('raven_performance', o),
    // The comment keeps the section: empty ones are dropped from RavenOS.cfg (pullBlockLines).
    '[output_pin performance_mode]\n# The switch itself; no real pin behind it.',
  ];
}

/** RavenOS/printer/printer.cfg. Throws with a clear message when a pin name, frame file or driver is missing. */
export function writePrinterCfg(x: PrinterInput): WrittenFile {
  const defText = x.files[`configuration/printers/${x.printer.id}/printer-definition.json`];
  if (defText === undefined) throw new Error(`Printer "${x.printer.id}" isn't in our library`);
  const def = JSON.parse(defText) as {
    speedLimits?: Record<string, Record<string, number>>;
    sizes?: Record<string, { x: number; y: number; z: number }>;
    bedMargin?: { x?: [number, number]; y?: [number, number] };
  };
  // Q109: directions, limits and safe distance (the library's facts, printer-frames.ts)
  const pf = printerFrame(x.files, x.printer.id);
  const size = def.sizes?.[x.printer.size];
  const frame = new Map(frameCfg(x.files, x.printer.id, x.printer.size).map((s) => [s.name, s.options]));

  const mainNames = new Set(x.pins.main.map(([n]) => n));
  const tbNames = x.pins.toolboards.map((p) => (p ? new Set(p.map(([n]) => n)) : null));
  const exNames = (x.pins.extras ?? []).map((e) => new Set(e.pins.map(([n]) => n)));
  const missing: string[] = [];
  const namesAt = (at: At) => (at === null ? mainNames : typeof at === 'number' ? tbNames[at] : exNames[at.extra]);
  /** A pin name on the main board, on toolhead `head`'s toolboard, or on extra main board `{ extra: i }`, written as Klipper wants it. */
  const pin = (name: string, at: At, mods = '') => {
    const mcu = at === null ? '' : typeof at === 'number' ? toolboardMcu(at) : (x.pins.extras?.[at.extra]?.mcu ?? `board${at.extra + 2}`);
    if (!namesAt(at)?.has(name)) missing.push(mcu ? `${mcu}:${name}` : name);
    return `${mods}${mcu ? `${mcu}:` : ''}${name}`;
  };

  /** The board pin a name stands for ("x_uart_pin" → "PD5"), to find drivers that share one UART pin. */
  const pinValue = (name: string, at: At) =>
    (at === null ? x.pins.main : typeof at === 'number' ? (x.pins.toolboards[at] ?? []) : (x.pins.extras?.[at.extra]?.pins ?? [])).find(([n]) => n === name)?.[1];
  /**
   * A driver line shared by several motors: every motor uses the first one's pin name. Klipper refuses two names for one
   * pin ("pin y_uart_pin is an alias for x_uart_pin").
   */
  const firstName = new Map<string, string>();
  const sharedPin = (name: string, at: At) => {
    const v = namesAt(at)?.has(name) ? pinValue(name, at) : undefined;
    if (!v) return pin(name, at);
    const key = `${JSON.stringify(at)} ${name.replace(/^[^_]+/, '')} ${v}`;
    if (!firstName.has(key)) firstName.set(key, name);
    return pin(firstName.get(key)!, at);
  };
  const uartAddressAt = (pre: string, at: At) => (at === null ? x.pins.uartAddress?.[pre] : typeof at === 'number' ? undefined : x.pins.extras?.[at.extra]?.uartAddress?.[pre]);
  /** Board + UART pin → the motors on it with their addresses: several drivers on one pin need distinct addresses. */
  const uartShare = new Map<string, { axis: string; address?: string }[]>();

  const idex = x.motors.some((m) => m.axis === 'dual_carriage');
  for (const a of ['x', 'y'] as const) {
    // Greyed in the app; a saved setup from before can still ask for it.
    const why = (a === 'x' ? x.endstops.x.includes('sensorless') : x.endstops.y === 'sensorless') ? sensorlessWhy(a, idex, x.motors, []) : undefined;
    if (why) throw new Error(`${a.toUpperCase()} Endstop, Sensorless Homing: ${why.long}`);
  }

  const parts: string[] = [header('Printer: kinematics, steppers, drivers, limits, bed')];

  // Kinematics and speed limits.
  const fp = frame.get('printer') ?? {};
  let kin = fp.kinematics;
  if (!kin) throw new Error(`The library's frame file for "${x.printer.id}" has no kinematics`);
  if (kin === 'ratos_hybrid_corexy') kin = HYBRID_KINEMATICS;
  const printer: [string, string | number][] = [['kinematics', kin]];
  const mode: PerfMode = x.performanceMode ? 'performance' : 'normal';
  const speeds = { normal: speedBlock(def, fp, 'normal', x.stealthchop), performance: speedBlock(def, fp, 'performance', x.stealthchop) };
  const sp0 = speeds[mode];
  for (const k of ['max_velocity', 'max_accel', 'max_z_velocity', 'max_z_accel'] as const) if (sp0[k] !== undefined) printer.push([k, sp0[k]!]);
  if (x.stealthchop) printer.push(['minimum_cruise_ratio', STEALTH.cruiseRatio]);
  else if (fp.minimum_cruise_ratio) printer.push(['minimum_cruise_ratio', fp.minimum_cruise_ratio]);
  if (sp0.square_corner_velocity !== undefined) printer.push(['square_corner_velocity', sp0.square_corner_velocity]);
  parts.push(formatSection('printer', printer));
  const hy = frame.get('ratos_hybrid_corexy');
  if (hy && Object.keys(hy).length) parts.push(formatSection(HYBRID_KINEMATICS, Object.entries(hy)));
  // Q342/Q353: inverted belts (from the library frame) are checked at every start-up; a failure is a console error,
  // Klipper stays up so the config can be fixed (RavenOS/macros/commands.cfg VERIFY_HYBRID_INVERTED).
  if (String(hy?.inverted ?? '').toLowerCase() === 'true') {
    parts.push(formatSection('delayed_gcode _RAVEN_VERIFY_HYBRID', [['initial_duration', 1], ['gcode', 'VERIFY_HYBRID_INVERTED']]));
  }

  // Steppers and their drivers.
  const ownMotors = new Set<string>();
  for (const m of x.motors) {
    const isExt = m.axis.startsWith('extruder');
    const head = isExt ? (m.axis === 'extruder' ? 0 : 1) : null;
    const onTb = m.slot === 'toolboard' && head !== null;
    const sp = splitSlot(m.slot);
    const at: At = onTb ? head : sp && sp.board > 0 ? { extra: sp.board - 1 } : null;
    // A toolboard names its own extruder e_ … (T1's too); on the main board extruder1 is e1_.
    const pre = onTb ? 'e' : pinPrefix(m.axis);
    if (!m.slot) throw new Error(`Motor ${m.axis} has no slot`);
    const sec = stepperSection(m.axis);
    // A4: a driver from our library (e.g. the TMC4671 built into the Ouroboros) writes its own short section.
    const ld = libraryDriverOf(m.driver);
    if (ld) {
      parts.push(...libraryDriverParts(m, ld, sec, at, pin, x, frame, pf, size, def.bedMargin));
      continue;
    }
    const d = driverOf(m.driver);
    if (!d) throw new Error(`Motor ${m.axis}: driver "${m.driver}" isn't in our driver list`);
    const tune = m.autotune;

    const st: [string, string | number][] = [
      ['step_pin', pin(`${pre}_step_pin`, at)],
      ['dir_pin', pin(`${pre}_dir_pin`, at, pf?.axes[m.axis]?.inverted ? '!' : '')],
      ['enable_pin', pin(`${pre}_enable_pin`, at, '!')],
    ];
    // RatOS's rail defaults when the printer definition leaves them out: 64 microsteps, homing at 10 mm/s.
    const microsteps = num(m.base.microstepping) || 64;
    st.push(['microsteps', microsteps]);
    // A 0.9° motor (400 steps) from Autotune's list; Klipper's default is 200.
    if (m.fullSteps === 400) st.push(['full_steps_per_rotation', 400]);
    // An extruder's rotation distance comes with the extruder (hardware.cfg); the printer definition has 0 there.
    const rd = num(m.base.rotationDistance);
    if (rd) st.push(['rotation_distance', rd]);
    // Only an axis's first motor homes and has limits; Klipper refuses those options on y1, z1, z2 ….
    const stall = endstopChoice(m.axis, x) === 'sensorless' ? stallOf(d.type) : undefined;
    if (!isExt && !/\d$/.test(m.axis)) {
      st.push(['homing_speed', stall ? SENSORLESS_SPEED : m.axis === 'z' && x.zSwitch ? x.zSwitch.homing_speed : num(m.base.homingSpeed) || 10]);
      const es = endstop(m, x, pin, d.type, at);
      if (es) st.push(['endstop_pin', es]);
      const fr = new Map<string, string | number>(Object.entries(frame.get(sec) ?? {}).filter(([k]) => FRAME_STEPPER_KEYS.has(k)));
      fr.delete('safe_distance'); // written once below, with the rest of the frame
      if (m.axis === 'z' && x.zProbe && !x.zSwitch) dropZEndstop(fr);
      for (const [k, v] of (size && frameLimits(pf, m.axis, size, def.bedMargin)) || []) fr.set(k, v);
      if (m.axis === 'z') zSwitchValues(fr, x.zSwitch);
      if (stall) {
        // One run: a second, slow one doesn't work without an endstop.
        fr.delete('second_homing_speed');
        fr.set('homing_retract_dist', 0);
        parts.push(`# ${m.axis.toUpperCase()} homes sensorless. ${SENSORLESS_TUNE}`);
      }
      st.push(...fr);
    }
    parts.push(formatSection(sec, st));

    const tmc: [string, string | number][] = [];
    const hasUart = namesAt(at)?.has(`${pre}_uart_pin`);
    if (d.type === 'TMC2209' || (d.type === 'TMC2240' && hasUart)) {
      tmc.push(['uart_pin', sharedPin(`${pre}_uart_pin`, at)]);
      // Boards whose drivers share one UART line (Prusa Buddy, SKR Mini E3 3.0): the slot's address, and its TX pin
      // where the board has separate RX/TX lines. Klipper's own board files write the same.
      if (namesAt(at)?.has(`${pre}_tx_pin`)) tmc.push(['tx_pin', sharedPin(`${pre}_tx_pin`, at)]);
      const address = uartAddressAt(pre, at);
      if (address !== undefined) tmc.push(['uart_address', address]);
      const uartPin = pinValue(`${pre}_uart_pin`, at);
      if (uartPin) {
        const key = `${at === null ? 'main' : typeof at === 'number' ? `t${at}` : `b${at.extra}`}:${uartPin}`;
        uartShare.set(key, [...(uartShare.get(key) ?? []), { axis: m.axis, ...(address !== undefined ? { address } : {}) }]);
      }
    } else {
      tmc.push(['cs_pin', pin(`${pre}_cs_pin`, at)]);
      if (namesAt(at)?.has('stepper_spi_mosi_pin'))
        for (const w of ['mosi', 'miso', 'sclk']) tmc.push([`spi_software_${w}_pin`, pin(`stepper_spi_${w}_pin`, at)]);
    }
    tmc.push(['run_current', m.current]);
    if (d.senseResistor !== undefined && d.type !== 'TMC2240') tmc.push(['sense_resistor', d.senseResistor]);
    tmc.push(['stealthchop_threshold', x.stealthchop && !isExt ? 999999 : 0]);
    // Q333-2 (RatOS's behaviour): the driver smooths steps only below 64 microsteps or with stealthchop; at 64+ it's off.
    tmc.push(['interpolate', microsteps < 64 || x.stealthchop ? 'True' : 'False']);
    if (stall) {
      tmc.push([stall.diag, pin(`${pre}_diag_pin`, at, stall.mods)]);
      if (!tune) tmc.push([stall.driver, stall.value]);
    }
    // Fixed values (Q494): the library's driver values for this motor at this current; Autotune sets its own.
    if (!tune && m.registers) {
      const r = m.registers;
      tmc.push(['driver_TBL', r.tbl], ['driver_TOFF', r.toff], ['driver_HEND', r.hend], ['driver_HSTRT', r.hstrt]);
    }
    parts.push(formatSection(`${d.type.toLowerCase()} ${sec}`, tmc));
    if (tune) {
      // A library motor the Pi's Autotune list lacks brings the maker's values along, once per motor name.
      if (tune.constants && !ownMotors.has(tune.motor)) {
        ownMotors.add(tune.motor);
        parts.push(motorConstantsSection(tune.motor, tune.constants));
      }
      // Autotune's own default voltage is 24 V: always written, so a 48 V driver isn't tuned for 24 V.
      // The goal too: Autotune's own default goes by the motor's name (tuningGoal).
      const a: [string, string | number][] = [['motor', tune.motor], ['voltage', m.voltage], ['tuning_goal', tune.goal]];
      // Autotune overwrites the driver section's sensitivity with its own, so it goes here.
      if (stall) a.push([stall.autotune, stall.value]);
      parts.push(formatSection(`autotune_tmc ${sec}`, a));
    }
  }

  // The rest of the frame: dual carriage spacing, bed heater, mesh, levelling.
  const dc = frame.get('dual_carriage');
  const safe = pf?.safeDistance ?? dc?.safe_distance;
  if (safe && x.motors.some((m) => m.axis === 'dual_carriage')) parts.push(formatSection('dual_carriage', [['safe_distance', safe]]));
  const bed = frame.get('heater_bed');
  if (bed) {
    // On the guide's map the bed heats on the guide's SSR output (Voron: HE1, not BED_OUT).
    const ssr = x.guide?.bedHeater;
    const b = ssr ? { ...bed, heater_pin: guidePinName(ssr.pin, [bed.heater_pin ?? ''].filter((n) => /_pin$/.test(n)), x.pins.main) } : bed;
    for (const k of ['heater_pin', 'sensor_pin']) if (b[k] && /_pin$/.test(b[k]!)) pin(b[k]!.replace(/^[!^~]+/, ''), null);
    parts.push(formatSection('heater_bed', Object.entries(b)));
  }
  // The macros' travel speed and accel (RatOS's behaviour: the printer's travel limits, 135 mm/s and 1000 mm/s² with
  // stealthchop). Bed mesh and Z tilt travel at it too (Klipper's own default is a slow 50 mm/s).
  const travel = sp0.travel_speed;
  const travelAccel = sp0.travel_accel;
  for (const n of ['bed_mesh', 'z_tilt', 'quad_gantry_level', 'screws_tilt_adjust']) {
    const s = { ...frame.get(n) };
    if ((n === 'bed_mesh' || n === 'z_tilt') && travel !== undefined && Object.keys(s).length && s.speed === undefined) s.speed = String(travel);
    // Mainline Klipper's minimum (RatOS's own Klipper allowed 0.001).
    if (n === 'bed_mesh' && s.split_delta_z !== undefined && +s.split_delta_z < MIN_SPLIT_DELTA_Z) s.split_delta_z = String(MIN_SPLIT_DELTA_Z);
    // With a probe the hardware part works the mesh area out from the probe's reach (it wins); the frame's own is left out.
    if (n === 'bed_mesh' && x.zProbe) {
      delete s.mesh_min;
      delete s.mesh_max;
    }
    if (x.dockProbe && Object.keys(s).length) s.horizontal_move_z = String(DOCK_PROBE_TRAVEL_Z);
    if (Object.keys(s).length) parts.push(formatSection(n, Object.entries(s)));
  }
  const vars: [string, string | number][] = [];
  // Q251 = 1: the homing order RatOS gives this printer (macros/homing.cfg)
  if (pf?.homeYFirst) vars.push(['variable_home_y_first', 'True']);
  // Q680 (user 2026-12-23): the printer's standard Y max, as written in [stepper_y] above. Room added on top of it (by
  // hand or INCREASE_Y_MAX, VAOC only) comes off the parks (RavenOS/macros/park.cfg).
  const yMax = (size && frameLimits(pf, 'y', size, def.bedMargin)?.find(([k]) => k === 'position_max')?.[1]) ?? num(frame.get('stepper_y')?.position_max);
  if (yMax) vars.push(['variable_standard_y_max', yMax]);
  if (travel !== undefined) vars.push(['variable_macro_travel_speed', travel]);
  if (travelAccel !== undefined) vars.push(['variable_macro_travel_accel', travelAccel]);
  // Z on a switch: RavenOS's homing (macros/homing.cfg) moves the nozzle over it before G28 Z. Never [safe_z_home]:
  // RavenOS has a [homing_override] and Klipper refuses both.
  if (x.zSwitch?.x !== undefined && x.zSwitch.y !== undefined) vars.push(['variable_safe_home_x', x.zSwitch.x], ['variable_safe_home_y', x.zSwitch.y]);
  for (const a of ['x', 'y'] as const) {
    const m = x.motors.find((v) => v.axis === a);
    if (m && endstopChoice(a, x) === 'sensorless') vars.push([`variable_sensorless_${a}_current`, sensorlessCurrent(a, m.stepper, m.current)]);
  }
  if (x.motors.some((m) => m.axis === 'dual_carriage')) {
    if (travel !== undefined) vars.push(['variable_toolchange_travel_speed', travel]);
    if (travelAccel !== undefined) vars.push(['variable_toolchange_travel_accel', travelAccel]);
    // VAOC (design-t8 §3.5): the camera spot for this printer and size; RavenOS/macros/idex/vaoc.cfg reads it.
    const cam = x.vaoc ? vaocCameraSpot(pf, size) : null;
    if (x.vaoc && !cam) throw new Error(`RavenOS doesn't know where the VAOC camera sits on the ${x.printer.id} yet`);
    if (cam) vars.push(['variable_vaoc_camera_x', cam.x], ['variable_vaoc_camera_y', cam.y], ['variable_vaoc_camera_z', cam.z]);
  }
  if (vars.length) parts.push(formatSection('gcode_macro RavenOS', vars));
  const sw = performanceSwitch(def, mode, speeds, x.motors);
  if (sw) parts.push(...sw);

  if (missing.length) throw new Error(`These pins aren't on the chosen boards: ${[...new Set(missing)].join(', ')}`);
  // Several drivers on one UART pin only work with a distinct address each; Klipper would refuse the file otherwise.
  for (const [key, list] of uartShare) {
    if (list.length < 2) continue;
    const addrs = list.map((l) => l.address);
    if (addrs.some((a) => a === undefined) || new Set(addrs).size !== addrs.length) {
      const names = list.map((l) => `${l.axis.toUpperCase()}${l.address !== undefined ? ` (address ${l.address})` : ' (no address)'}`).join(', ');
      throw new Error(`${names} share the driver UART pin ${key.split(':')[1]}: each needs its own UART address in the board's library entry.`);
    }
  }
  return { path: 'RavenOS/printer/printer.cfg', text: parts.join('\n\n') + '\n' };
}

/** Z on a probe: the frame's values for a Z switch go (Voron V0.1); Klipper refuses position_endstop with a probe. */
function dropZEndstop(fr: Map<string, string | number>): void {
  if (!fr.has('position_endstop')) return;
  for (const k of ['position_endstop', 'second_homing_speed', 'homing_retract_dist']) fr.delete(k);
}

/** Z on a switch: its position_endstop (a starting value; Z_ENDSTOP_CALIBRATE sets it) and its slow second touch. */
function zSwitchValues(fr: Map<string, string | number>, z: ZSwitch | undefined): void {
  if (!z) return;
  fr.set('position_endstop', z.position_endstop);
  fr.set('second_homing_speed', z.second_homing_speed);
  fr.set('homing_retract_dist', z.homing_retract_dist);
}

/** The endstop choice for a motor's axis: X per toolhead (dual_carriage = T1), Y, Z (probe or endstop); null for the rest. */
function endstopChoice(axis: string, x: PrinterInput): EndstopChoice | 'probe' | null {
  if (axis === 'x') return x.endstops.x[0] ?? 'endstop';
  if (axis === 'dual_carriage') return x.endstops.x[1] ?? 'endstop';
  if (axis === 'y') return x.endstops.y;
  if (axis === 'z') return x.zProbe && !x.zSwitch ? 'probe' : 'endstop';
  return null;
}

/** Where a pin is: main board (null), toolhead N's toolboard (N), or extra main board { extra: i } (board i + 2). */
type At = number | null | { extra: number };
type PinFn = (n: string, at: At, mods?: string) => string;

/**
 * A4 (design §3.5a): a motor on a library driver. [stepper_…] with the driver's full steps and microsteps (no current,
 * no Autotune), then [<section> stepper_…] in the short form: chip select from the slot, SPI bus from the board,
 * board_profile / motor_profile as the add-on names them, and the maker's tuning switches. The SAVE_CONFIG block the
 * add-on writes after tuning stays in printer.cfg (config-top keeps it).
 */
function libraryDriverParts(
  m: PrinterMotor,
  d: NonNullable<ReturnType<typeof libraryDriverOf>>,
  sec: string,
  at: At,
  pin: PinFn,
  x: PrinterInput,
  frame: Map<string, Record<string, string>>,
  pf: PrinterFrame | undefined,
  size: { x: number; y: number; z: number } | undefined,
  bedMargin: { x?: [number, number]; y?: [number, number] } | undefined,
): string[] {
  const boardId = at !== null && typeof at === 'object' ? x.pins.extras?.[at.extra]?.id : undefined;
  const folder = boardId ? boardFolder(x.files, boardId) : undefined;
  const bdef = folder ? (boardDef(x.files, folder) as { stepperSPI?: { hardware?: { bus?: string } } }) : {};
  const profile = boardId ? driverBoardProfile(d, boardId) : undefined;
  if (!profile) throw new Error(`Motor ${m.axis}: the ${d.id} driver isn’t set up for this board in our library.`);
  const link = driverMotorLink(d, m.stepper);
  if (!link) throw new Error(`Motor ${m.axis}: ${stepperOf(m.stepper)?.title ?? m.stepper} has no ${d.id} motor profile. Pick one of the motors the driver profile links.`);
  const pre = pinPrefix(m.axis);
  const st: [string, string | number][] = [
    ['step_pin', pin(`${pre}_step_pin`, at)],
    ['dir_pin', pin(`${pre}_dir_pin`, at, pf?.axes[m.axis]?.inverted ? '!' : '')],
    // The maker's example writes the enable pin as it is (no "!").
    ['enable_pin', pin(`${pre}_enable_pin`, at)],
    ['full_steps_per_rotation', d.stepper.fullSteps],
    ['microsteps', d.stepper.microsteps],
  ];
  const rd = num(m.base.rotationDistance);
  if (rd) st.push(['rotation_distance', rd]);
  if (!m.axis.startsWith('extruder') && !/\d$/.test(m.axis)) {
    st.push(['homing_speed', m.axis === 'z' && x.zSwitch ? x.zSwitch.homing_speed : num(m.base.homingSpeed) || 10]);
    // Sensorless homing on a library driver is refused above (sensorlessWhy), so an endstop plug or the probe.
    const es = endstop(m, x, pin, d.id, at);
    if (es) st.push(['endstop_pin', es]);
    const fr = new Map<string, string | number>(Object.entries(frame.get(sec) ?? {}).filter(([k]) => FRAME_STEPPER_KEYS.has(k)));
    fr.delete('safe_distance');
    if (m.axis === 'z' && x.zProbe && !x.zSwitch) dropZEndstop(fr);
    for (const [k, v] of (size && frameLimits(pf, m.axis, size, bedMargin)) || []) fr.set(k, v);
    if (m.axis === 'z') zSwitchValues(fr, x.zSwitch);
    st.push(...fr);
  }
  const drv: [string, string | number][] = [['cs_pin', pin(`${pre}_cs_pin`, at)]];
  if (d.bus === 'spi') {
    if (bdef.stepperSPI?.hardware?.bus) drv.push(['spi_bus', bdef.stepperSPI.hardware.bus]);
    if (d.spiSpeed) drv.push(['spi_speed', d.spiSpeed]);
  }
  drv.push(['board_profile', profile], ['motor_profile', link.profile], ['tune_current_pid', d.tuning.tuneCurrentPid ? 'True' : 'False'], ['tune_motion_pid', d.tuning.tuneMotionPid ? 'True' : 'False']);
  return [formatSection(sec, st), formatSection(`${d.section} ${sec}`, drv)];
}

function endstop(m: PrinterMotor, x: PrinterInput, pin: PinFn, type: string, at: At = null): string | null {
  const c = endstopChoice(m.axis, x);
  if (!c) return null;
  if (c === 'probe') return 'probe:z_virtual_endstop';
  if (c === 'sensorless') return `${type.toLowerCase()}_${stepperSection(m.axis)}:virtual_endstop`;
  // Endstop on the toolhead's own board: RatOS's toolboards name it x_endstop_pin (T1's too).
  if (c === 'endstop-toolboard') return pin('x_endstop_pin', m.axis === 'dual_carriage' ? 1 : 0);
  // On an extra main board: the slot's own endstop plug, pulled up as the maker writes it (^ouroboros:PD7).
  if (at !== null && typeof at === 'object') return pin(`${pinPrefix(m.axis)}_endstop_pin`, at, '^');
  // Z: the board's own z_endstop_pin (the slot names are z0_ …); a Z switch on a board without one: the Z socket's plug.
  // On the build guide's map: the guide's Z endstop pin, under the board's name for it when it has one.
  const zOwn = x.pins.main.some(([k]) => k === 'z_endstop_pin');
  if (m.axis === 'z' && x.guide?.zEndstop) {
    const g = guidePinName(x.guide.zEndstop, ['z_endstop_pin', 'z0_endstop_pin'], x.pins.main);
    const named = /^([!^~]*)([a-z0-9_]+_pin)$/.exec(g);
    return named ? pin(named[2]!, null, named[1]) : g;
  }
  if (m.axis === 'z' && x.zSwitch && !zOwn) return pin('z0_endstop_pin', null);
  return pin(m.axis === 'z' ? 'z_endstop_pin' : `${pinPrefix(m.axis)}_endstop_pin`, null);
}
