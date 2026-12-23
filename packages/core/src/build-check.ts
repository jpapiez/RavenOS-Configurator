// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Build checks (2026-12-23): before the save writes anything that can move or heat the printer, you confirm what the
 * printer's config will say about your build after the save: which board socket each motor is on, the Z drive (lead
 * screw), how Z homes and the probe, and the hotend and heaters. The checks are read from the config as Klipper will
 * read it (the files as the Summary's choices leave them, printer.cfg's includes, SAVE_CONFIG last), so what you
 * confirm is what the printer gets; the save refuses when your confirmation doesn't match.
 */
import { parseCfg, parseAliases, type CfgSection } from './klipper-cfg.js';
import { splitSlot, TOOLBOARD } from './motion.js';

export type BuildCheckId = 'sockets' | 'zdrive' | 'probe' | 'heaters';
export interface BuildCheck {
  id: BuildCheckId;
  title: string;
  /** What to check against the printer in front of you. */
  ask: string;
  lines: string[];
}

/** The parts of the save state the checks read (RavenSaveState has them). */
export interface BuildCheckState {
  main: { id: string };
  extras?: { id: string }[];
  toolboards?: ({ id: string } | null)[];
  motors: { axis: string; title: string; slot: string | null }[];
  hw: { heads: { hotend?: string; thermistor?: string }[]; picked?: string[] };
}

const PROBES = /^(probe|bltouch|beacon|cartographer|scanner|smart_effector|dockable_probe|raven_dock_probe|probe_eddy_current\b.*)$/;
const PROBE_PINS = ['pin', 'sensor_pin', 'control_pin'];
const PROBE_OPTS = ['serial', 'canbus_uuid', 'x_offset', 'y_offset', 'z_offset'];
const HEATER_PINS = ['heater_pin', 'sensor_pin'];
const HEATER_OPTS = ['sensor_type', 'pullup_resistor', 'max_temp'];

const sectionOf = (axis: string) => (axis === 'extruder' || /^extruder\d+$/.test(axis) || axis === 'dual_carriage' ? axis : `stepper_${axis}`);

function boardDef(files: Record<string, string>, id: string | undefined): { name?: string; motorSlots?: Record<string, { title?: string }> } {
  try {
    return id ? JSON.parse(files[`configuration/boards/${id}/board-definition.json`] ?? '{}') : {};
  } catch {
    return {};
  }
}

function slotTitle(files: Record<string, string>, st: BuildCheckState, slot: string | null): string {
  if (!slot) return 'no socket picked';
  if (slot === TOOLBOARD) return 'the toolboard’s own driver';
  const s = splitSlot(slot)!;
  const id = s.board ? st.extras?.[s.board - 1]?.id : st.main.id;
  const def = boardDef(files, id);
  const title = def.motorSlots?.[s.key]?.title ?? s.key;
  return `${title} on ${def.name ?? id ?? 'main board'}`;
}

/**
 * The checks of the config Klipper will read (`text`: printer.cfg with its includes in place, SAVE_CONFIG last).
 * `unresolved`: included files that couldn't be read; their values could change what's shown, and the checks say so.
 */
export function buildChecks(files: Record<string, string>, st: BuildCheckState, text: string, unresolved: string[] = []): BuildCheck[] {
  const secs = parseCfg(text);
  const by = new Map<string, CfgSection>(secs.map((s) => [s.name, s]));

  // Pin names per MCU ([board_pins] with its mcu option; none = the main mcu), and which board each MCU is.
  const aliases = new Map<string, Map<string, string>>();
  const boardOf = new Map<string, string>([['mcu', boardDef(files, st.main.id).name ?? st.main.id]]);
  st.toolboards?.forEach((t, i) => t && boardOf.set(`toolboard_t${i}`, boardDef(files, t.id).name ?? t.id));
  for (const s of secs.filter((s) => s.name.startsWith('board_pins'))) {
    const mcus = (s.options.mcu ?? 'mcu').split(',').map((m) => m.trim());
    for (const m of mcus) {
      const map = aliases.get(m) ?? new Map<string, string>();
      for (const [k, v] of parseAliases(s.options.aliases ?? '')) map.set(k, v);
      aliases.set(m, map);
    }
  }
  /** "e_heater_pin" → "e_heater_pin = PA2 on Octopus V1.1 F446"; an MCU's pin keeps its MCU; unknown names say so. */
  const pin = (v: string) => {
    const m = /^([\^~!]*)(?:([\w-]+):)?(.+)$/.exec(v.trim())!;
    const mcu = m[2] ?? 'mcu';
    if (m[3] === 'z_virtual_endstop') return v;
    const real = aliases.get(mcu)?.get(m[3]!) ?? (/^P[A-Z]\d+$|^gpio\d+$/i.test(m[3]!) ? m[3]! : undefined);
    const where = boardOf.get(mcu) ? `${boardOf.get(mcu)}${mcu === 'mcu' ? '' : ` (${mcu})`}` : mcu;
    return real ? `${v} = ${real} on ${where}` : `${v} (no pin with this name on ${where}: check it)`;
  };
  const opts = (s: CfgSection, pins: string[], rest: string[]) => [
    ...pins.filter((k) => s.options[k] !== undefined).map((k) => `${k} ${pin(s.options[k]!)}`),
    ...rest.filter((k) => s.options[k] !== undefined).map((k) => `${k} ${s.options[k]!.replace(/\n/g, ' · ')}`),
  ];
  const caveat = unresolved.length ? [`Not read: ${unresolved.join(', ')} (included by your config; a value there can change what’s shown here)`] : [];

  const sockets = st.motors.map((m) => {
    const step = by.get(sectionOf(m.axis))?.options.step_pin;
    return `${m.title}: ${slotTitle(files, st, m.slot)}${step ? ` · step_pin ${pin(step)}` : ''}`;
  });

  const zdrive = secs
    .filter((s) => /^stepper_z\d*$/.test(s.name))
    .map((s) => `[${s.name}] ${opts(s, [], ['rotation_distance', 'gear_ratio', 'full_steps_per_rotation', 'microsteps']).join(' · ') || 'no rotation_distance'}`);

  const probe: string[] = [];
  const zEnd = by.get('stepper_z')?.options.endstop_pin;
  if (zEnd) probe.push(/z_virtual_endstop$/.test(zEnd) ? `Z homes on the probe (${zEnd})` : `Z homes on a switch: endstop_pin ${pin(zEnd)}`);
  const home = by.get('safe_z_home')?.options.home_xy_position;
  if (home) probe.push(`[safe_z_home] home_xy_position ${home}`);
  if (by.has('homing_override')) probe.push('[homing_override] your own homing macro runs instead of a plain G28');
  for (const s of secs.filter((s) => PROBES.test(s.name))) probe.push(`[${s.name}] ${opts(s, PROBE_PINS, PROBE_OPTS).join(' · ') || '(no options)'}`);
  if (!probe.length) probe.push('No probe and no Z endstop in the config');

  const heaters: string[] = st.hw.heads.map((h, i) => `T${i} hotend: ${h.hotend ?? 'not picked'}${h.thermistor ? ` · thermistor ${h.thermistor}` : ''}`);
  for (const s of secs.filter((s) => /^extruder\d*$/.test(s.name) || s.name === 'heater_bed' || s.name.startsWith('heater_generic '))) {
    const o = opts(s, HEATER_PINS, HEATER_OPTS);
    if (o.length) heaters.push(`[${s.name}] ${o.join(' · ')}`);
  }

  return [
    {
      id: 'sockets',
      title: 'Motor sockets',
      ask: 'Each motor’s cable is plugged into this socket. A Z motor in the wrong socket moves the wrong corner and can rack the gantry.',
      lines: [...sockets, ...caveat],
    },
    {
      id: 'zdrive',
      title: 'Z drive',
      ask: 'These match your lead screws or Z belts and gears (e.g. rotation_distance 8 for TR8x8, 4 for TR8x4; gear_ratio for a geared Z).',
      lines: [...(zdrive.length ? zdrive : ['No Z stepper in the config']), ...caveat],
    },
    {
      id: 'probe',
      title: 'Probe and Z homing',
      ask: 'Before the first Z home: QUERY_PROBE says “open” with nothing at the probe and “TRIGGERED” when you trigger it by hand, and the probe triggers before the nozzle reaches the bed. Keep a hand on the power switch for the first G28 Z.',
      lines: [...probe, ...caveat],
    },
    {
      id: 'heaters',
      title: 'Hotend and heaters',
      ask: 'This is the hotend you fitted, and each heater and thermistor is plugged in on these pins with this sensor type (a bed on an SSR: the SSR’s control wire is on the bed heater pin).',
      lines: [...heaters, ...caveat],
    },
  ];
}

/** What the save compares your confirmation with: the checks as shown. */
export const checksKey = (checks: BuildCheck[]): string => JSON.stringify(checks.map((c) => [c.id, c.lines]));

/** Toolheads whose hotend is the printer's default, not one you picked: the save needs your pick (or "use this one"). */
export const unpickedHotends = (hw: BuildCheckState['hw']): number[] =>
  hw.heads.flatMap((h, i) => (!h.hotend || !hw.picked?.includes(`T${i}.hotend`) ? [i] : []));

/** Why the save may not write yet, or null: every hotend picked and every check confirmed for this exact config. */
export function unconfirmed(checks: BuildCheck[], confirmed: string | undefined, hw?: BuildCheckState['hw']): string | null {
  const heads = hw ? unpickedHotends(hw) : [];
  if (heads.length) return `Not saved: pick the hotend for ${heads.map((i) => `T${i}`).join(' and ')} in Hardware (or confirm the default one in the Summary).`;
  if (confirmed === checksKey(checks)) return null;
  return confirmed
    ? 'Not saved: the build checks changed since you confirmed them. Check them again in the Summary.'
    : 'Not saved: confirm the build checks (motor sockets, Z drive, probe, heaters) in the Summary first.';
}
