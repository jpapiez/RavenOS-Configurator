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

/** A printer's build-guide wiring: the source (repo@commit) and per board id the socket per axis. */
export interface GuideWiring {
  source: string;
  boards: Record<string, Record<string, string>>;
  /** Per board id: the guide's bed SSR output (its pin and the board's name for that port). */
  bedHeater?: Record<string, { pin: string; port: string }>;
}

/** The build-guide wiring in a printer's defaults, or null when it has none. */
export function guideOf(defaults: unknown): GuideWiring | null {
  const g = (defaults as { guideWiring?: unknown } | null | undefined)?.guideWiring as Partial<GuideWiring> | undefined;
  if (!g || typeof g.source !== 'string' || !g.boards || typeof g.boards !== 'object') return null;
  return { source: g.source, boards: g.boards, ...(g.bedHeater && typeof g.bedHeater === 'object' ? { bedHeater: g.bedHeater } : {}) };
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