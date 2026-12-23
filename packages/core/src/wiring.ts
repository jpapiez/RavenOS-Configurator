// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Which socket each motor plugs into. Three sources: the printer maker's build guide (printer.json
 * defaults.guideWiring, pinned to a commit), the board's default map (RatOS's pin names, slotLookup) and the printer's
 * running Klipper config (what's wired now). An existing printer never silently gets the guide's map.
 */
import { boardDef } from './config-writer.js';
import { parseAliases } from './klipper-cfg.js';
import { setMotor, TOOLBOARD, type MotionBoard, type Motor } from './motion.js';

/**
 * Where the motor sockets came from: the build guide, the board's default map (RatOS), the printer's running config,
 * or the user's own edits.
 */
export type MotorMap = 'guide' | 'board' | 'printer' | 'own';
export const MOTOR_MAPS: readonly MotorMap[] = ['guide', 'board', 'printer', 'own'];

/** Which build check a point the guide leaves open belongs to. */
export type GuideCheck = 'sockets' | 'zdrive' | 'probe' | 'heaters';

/**
 * A printer's build-guide wiring: the source (repo@commit) and per board id the socket per axis, and the pins the guide
 * sets. Only a config on the guide's socket map gets the pins (an existing printer keeps its own wiring).
 */
export interface GuideWiring {
  source: string;
  boards: Record<string, Record<string, string>>;
  /** Per board id: the guide's bed SSR output (its pin and the board's name for that port). */
  bedHeater?: Record<string, { pin: string; port: string }>;
  /** Per board id: the guide's [stepper_z] endstop_pin as it writes it (modifiers too). */
  zEndstop?: Record<string, string>;
  /** The library probe the guide's [probe] is (its inductive probe), and per board id that probe's pin as the guide writes it. */
  probePart?: string;
  probe?: Record<string, string>;
  /** Per board id: the guide's part fan ([fan]) and hotend fan pins. */
  fans?: Record<string, { part: string; hotend: string }>;
  /** Per board id: what the guide leaves open. The build check says so; RavenOS doesn't pick for you. */
  open?: Record<string, { check: GuideCheck; text: string }[]>;
}

const OPTIONAL = ['bedHeater', 'zEndstop', 'probe', 'fans', 'open'] as const;

/** The build-guide wiring in a printer's defaults, or null when it has none. */
export function guideOf(defaults: unknown): GuideWiring | null {
  const g = (defaults as { guideWiring?: unknown } | null | undefined)?.guideWiring as Partial<GuideWiring> | undefined;
  if (!g || typeof g.source !== 'string' || !g.boards || typeof g.boards !== 'object') return null;
  const out: GuideWiring = { source: g.source, boards: g.boards };
  for (const k of OPTIONAL) if (g[k] && typeof g[k] === 'object') (out as unknown as Record<string, unknown>)[k] = g[k];
  if (typeof g.probePart === 'string') out.probePart = g.probePart;
  return out;
}

/** The guide's pins for one board, for a config on the guide's socket map. */
export interface BoardGuide {
  source: string;
  bedHeater?: { pin: string; port: string };
  zEndstop?: string;
  /** The guide's probe pin, for the probe parts it stands for: the guide's own and the printer's default probe. */
  probe?: { parts: string[]; pin: string };
  fans?: { part: string; hotend: string };
  open: { check: GuideCheck; text: string }[];
}

/**
 * Whether the config takes the guide's pins (bed SSR output, Z endstop, probe, fans): set when the sockets came from
 * the guide and kept when you then move a motor by hand (your own map), so one socket edit doesn't move the bed heater;
 * a save from before this was kept: on the guide's map.
 */
export const guidePinsOn = (st: { motorMap?: MotorMap; guidePins?: boolean }) => st.guidePins === true || (st.guidePins === undefined && st.motorMap === 'guide');

/**
 * A socket moved by hand: the map becomes your own and whether the guide's pins stay is made explicit first, so a save
 * from before the flag was kept (on the guide's map, no flag) keeps them too.
 */
export const handEdited = (st: { motorMap?: MotorMap; guidePins?: boolean }): { motorMap: MotorMap; guidePins: boolean } => ({ motorMap: 'own', guidePins: guidePinsOn(st) });

/**
 * The guide's pins for this board when the config follows the guide (guidePinsOn; Voron printers: the config matches
 * Voron's build guide); null otherwise (RatOS's map, the printer's own) or on a board the guide doesn't cover.
 */
export function boardGuide(defaults: unknown, on: boolean, boardId: string): BoardGuide | null {
  const g = guideOf(defaults);
  if (!on || !g?.boards[boardId]) return null;
  const pin = g.probe?.[boardId];
  const dflt = (defaults as { toolheads?: { probe?: unknown }[] } | null | undefined)?.toolheads?.[0]?.probe;
  const parts = [...new Set([g.probePart, typeof dflt === 'string' ? dflt : undefined].filter((p): p is string => !!p))];
  return {
    source: g.source,
    ...(g.bedHeater?.[boardId] ? { bedHeater: g.bedHeater[boardId] } : {}),
    ...(g.zEndstop?.[boardId] ? { zEndstop: g.zEndstop[boardId] } : {}),
    ...(pin && g.probePart ? { probe: { parts, pin } } : {}),
    ...(g.fans?.[boardId] ? { fans: g.fans[boardId] } : {}),
    open: g.open?.[boardId] ?? [],
  };
}

const PART_FAN = 'fan_part_cooling_pin';
const HOTEND_FAN = 'fan_toolhead_cooling_pin';
/**
 * The main board's fan pin names as the config uses them: where the board names its part and hotend fan ports the other
 * way round from the guide's (Spider 2.2, SKR 3 EZ), the part fan goes on the guide's part fan port, so the two names
 * swap. Everything that places a fan on a port (the fans, a CPAP blower's default pin) looks pins up through this.
 */
export function guideFanPins(bg: BoardGuide | null, mainPin: (name: string) => string | undefined): { swapped: boolean; pinOf: (name: string) => string | undefined } {
  const f = bg?.fans;
  const up = (n: string) => mainPin(n)?.trim().toUpperCase();
  const swapped = !!f && f.part.toUpperCase() !== f.hotend.toUpperCase() && up(PART_FAN) === f.hotend.toUpperCase() && up(HOTEND_FAN) === f.part.toUpperCase();
  return { swapped, pinOf: swapped ? (n) => mainPin(n === PART_FAN ? HOTEND_FAN : n === HOTEND_FAN ? PART_FAN : n) : mainPin };
}

/**
 * A guide's pin ("^PF5") as the config writes it: one of `names` when that board pin name is the same pin (its
 * modifiers from the guide), else the guide's own pin. Klipper refuses two names for one pin, so a name the config
 * already uses for that pin is kept.
 */
export function guidePinName(guidePin: string, names: string[], pins: [string, string][]): string {
  const m = /^([!^~]*)(.+)$/.exec(guidePin.trim())!;
  const want = m[2]!.toUpperCase();
  const name = names.find((n) => pins.some(([k, v]) => k === n && v.trim().toUpperCase() === want));
  return `${m[1]}${name ?? m[2]}`;
}

/** The guide's socket per axis for one board; null when the guide doesn't cover this board or any of the axes. */
export function guideSlots(defaults: unknown, boardId: string, axes: string[]): Record<string, string> | null {
  const b = guideOf(defaults)?.boards[boardId];
  if (!b) return null;
  const out: Record<string, string> = {};
  for (const a of axes) {
    if (typeof b[a] !== 'string') return null;
    out[a] = b[a];
  }
  return out;
}

/** "VoronDesign/Voron-2@7b32e405…" → "VoronDesign/Voron-2@7b32e40". */
export const shortSource = (source: string) => source.replace(/@([0-9a-f]{7})[0-9a-f]+/i, '@$1');

/** Klipper's section for a motor axis: x → stepper_x, extruder → extruder, dual_carriage → dual_carriage. */
const sectionOf = (axis: string) => (axis.startsWith('extruder') || axis === 'dual_carriage' ? axis : `stepper_${axis}`);

/** Klipper's running config (Moonraker configfile.config): section → option → raw value. */
export type KlipperConfig = Record<string, Record<string, unknown>>;

/** Main-MCU pin aliases from the config's [board_pins] sections (the ones for "mcu" or with no mcu option). */
function mainAliases(config: KlipperConfig): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, opts] of Object.entries(config)) {
    if (!/^board_pins(\s|$)/.test(name) || typeof opts?.aliases !== 'string') continue;
    const mcus = typeof opts.mcu === 'string' ? opts.mcu.split(',').map((m) => m.trim()) : ['mcu'];
    if (!mcus.includes('mcu')) continue;
    for (const [k, v] of parseAliases(opts.aliases)) out.set(k, v);
  }
  return out;
}

/** A step_pin value as a main-board pin ("!x_step_pin" → "PF13"); null for pins on another MCU. */
function mainPin(raw: unknown, aliases: Map<string, string>): string | null {
  if (typeof raw !== 'string') return null;
  let p = raw.trim().replace(/^[!^~\s]+/, '');
  if (p.includes(':')) {
    if (!p.startsWith('mcu:')) return null;
    p = p.slice(4);
  }
  return (aliases.get(p) ?? p).toUpperCase();
}

/**
 * The sockets the printer's running config uses, by matching each motor's step_pin to the board's motorSlots. Per
 * motor: a socket, null (on the main board but no socket has that pin: you pick it), or left out (on another MCU, e.g.
 * a toolboard). "none" = Klipper read a config with no [stepper_x] (a new install); null = nothing to go by (an empty
 * config, as Klipper reports one it couldn't read, or no main-board motor matched).
 */
export function printerSockets(files: Record<string, string>, folder: string, config: KlipperConfig, axes: string[]): { slots: Record<string, string | null> } | 'none' | null {
  if (!config.stepper_x) return config.printer && config.mcu ? 'none' : null;
  const def = boardDef(files, folder);
  const slots = def.motorSlots && typeof def.motorSlots === 'object' ? (def.motorSlots as Record<string, { step_pin?: unknown }>) : {};
  const aliases = mainAliases(config);
  const out: Record<string, string | null> = {};
  let found = false;
  for (const axis of axes) {
    const raw = config[sectionOf(axis)]?.step_pin;
    const pin = mainPin(raw, aliases);
    if (!pin) {
      if (raw === undefined) out[axis] = null;
      continue; // another MCU's pin: not a main-board socket
    }
    const hit = Object.entries(slots).find(([, s]) => typeof s?.step_pin === 'string' && s.step_pin.toUpperCase() === pin);
    out[axis] = hit ? hit[0] : null;
    if (hit) found = true;
  }
  return found ? { slots: out } : null;
}

/**
 * The sockets for fresh motors. The printer's running config wins when it matches (a motor it doesn't place is left
 * for you to pick); an existing printer we can't read keeps the board's default map; only a new install (no steppers
 * in its config) gets the build guide's map. `printer` undefined = Klipper's config wasn't available.
 */
export function defaultSockets(x: {
  guide: Record<string, string> | null;
  board: Record<string, string | null>;
  printer: { slots: Record<string, string | null> } | 'none' | null | undefined;
}): { slots: Record<string, string | null>; map: MotorMap } {
  if (x.printer && x.printer !== 'none') return { slots: { ...x.board, ...x.printer.slots }, map: 'printer' };
  if (x.printer === 'none' && x.guide) return { slots: x.guide, map: 'guide' };
  return { slots: x.board, map: 'board' };
}

/** "Voron’s guide" for VoronDesign sources, else "the build guide". */
export const guideName = (source: string | undefined, possessive = false) =>
  /^VoronDesign\//.test(source ?? '') ? (possessive ? 'Voron’s guide' : 'Voron build guide') : possessive ? 'The build guide' : 'the build guide';

/** How a socket map reads in the app and the build check. undefined = saved before maps were kept (RatOS's). */
export function motorMapLabel(map: MotorMap | undefined, source?: string): string {
  if (map === 'guide') return source ? `${guideName(source)} (${shortSource(source)})` : guideName(source);
  if (map === 'printer') return 'as your printer has them now';
  if (map === 'own') return 'your own';
  if (map === 'board') return 'the board’s default map (RatOS)';
  return 'saved with the board’s default map (RatOS)';
}

/** Motors moved to another socket map: only the main-board sockets change (drivers, currents and toolboards stay). */
export function withSockets(motors: Motor[], slots: Record<string, string | null>, boards: MotionBoard[]): Motor[] {
  let out = motors;
  for (const m of motors) {
    if (m.slot === TOOLBOARD || !(m.axis in slots)) continue;
    const s = slots[m.axis];
    out = s ? setMotor(out, m.axis, 'slot', s, boards) : out.map((x) => (x.axis === m.axis ? { ...x, slot: null } : x));
  }
  return out;
}