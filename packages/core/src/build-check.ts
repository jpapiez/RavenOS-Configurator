// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Build checks (2026-12-23): before the save writes anything that can move or heat the printer, you confirm what the
 * generated files say about your build: which board socket each motor is on, the Z drive (lead screw), how Z homes and
 * the probe, and the heaters. The checks are read from the generated text itself, so what you confirm is what gets
 * written; the save refuses when your confirmation doesn't match the checks of the files it is about to write.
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
  motors: { axis: string; title: string; slot: string | null }[];
  hw: { heads: { hotend?: string; thermistor?: string }[] };
}

const PROBES = /^(probe|bltouch|beacon|cartographer|scanner|smart_effector|dockable_probe|raven_dock_probe|probe_eddy_current\b.*)$/;
const PROBE_KEYS = ['pin', 'sensor_pin', 'control_pin', 'serial', 'canbus_uuid', 'x_offset', 'y_offset', 'z_offset'];
const HEATER_KEYS = ['heater_pin', 'sensor_type', 'sensor_pin', 'pullup_resistor', 'max_temp'];

const sectionOf = (axis: string) => (axis === 'extruder' || /^extruder\d+$/.test(axis) || axis === 'dual_carriage' ? axis : `stepper_${axis}`);

function slotTitle(files: Record<string, string>, st: BuildCheckState, slot: string | null): string {
  if (!slot) return 'no socket picked';
  if (slot === TOOLBOARD) return 'the toolboard’s own driver';
  const s = splitSlot(slot)!;
  const boardId = s.board ? st.extras?.[s.board - 1]?.id : st.main.id;
  let title = s.key;
  try {
    const def = JSON.parse(files[`configuration/boards/${boardId}/board-definition.json`] ?? '{}') as { name?: string; motorSlots?: Record<string, { title?: string }> };
    title = def.motorSlots?.[s.key]?.title ?? s.key;
    return s.board ? `${title} on ${def.name ?? boardId}` : title;
  } catch {
    return title;
  }
}

/**
 * The checks for the files about to be written. `texts` in the order Klipper reads them (RavenOS.cfg, then printer.cfg:
 * a later value wins). Pins written as a board alias show the alias with the pin it stands for where the files say it.
 */
export function buildChecks(files: Record<string, string>, st: BuildCheckState, texts: (string | null | undefined)[]): BuildCheck[] {
  const secs = parseCfg(texts.filter((t): t is string => typeof t === 'string').join('\n'));
  const by = new Map<string, CfgSection>(secs.map((s) => [s.name, s]));
  const alias = new Map<string, string>();
  for (const s of secs) if (s.name.startsWith('board_pins') && s.options.aliases) for (const [k, v] of parseAliases(s.options.aliases)) alias.set(k, v);
  const pin = (v: string) => {
    const bare = v.replace(/^[\^~!]+/, '');
    const real = alias.get(bare);
    return real ? `${v} (${real})` : v;
  };
  const opts = (s: CfgSection, keys: string[]) =>
    keys.filter((k) => s.options[k] !== undefined).map((k) => `${k} ${/pin$/.test(k) ? pin(s.options[k]!) : s.options[k]!.replace(/\n/g, ' · ')}`);

  const sockets = st.motors.map((m) => {
    const s = by.get(sectionOf(m.axis));
    const step = s?.options.step_pin;
    return `${m.title}: ${slotTitle(files, st, m.slot)}${step ? ` · step_pin ${pin(step)}` : ''}`;
  });

  const zdrive = secs
    .filter((s) => /^stepper_z\d*$/.test(s.name))
    .map((s) => `[${s.name}] ${opts(s, ['rotation_distance', 'gear_ratio', 'full_steps_per_rotation', 'microsteps']).join(' · ') || 'no rotation_distance'}`);

  const probe: string[] = [];
  const zEnd = by.get('stepper_z')?.options.endstop_pin;
  if (zEnd) probe.push(/z_virtual_endstop$/.test(zEnd) ? `Z homes on the probe (${zEnd})` : `Z homes on a switch: endstop_pin ${pin(zEnd)}`);
  const home = by.get('safe_z_home')?.options.home_xy_position;
  if (home) probe.push(`[safe_z_home] home_xy_position ${home}`);
  for (const s of secs.filter((s) => PROBES.test(s.name))) probe.push(`[${s.name}] ${opts(s, PROBE_KEYS).join(' · ')}`);
  if (!probe.length) probe.push('No probe and no Z endstop in the files');

  const heaters: string[] = st.hw.heads.map((h, i) => `T${i} hotend: ${h.hotend ?? 'not picked'}${h.thermistor ? ` · thermistor ${h.thermistor}` : ''}`);
  for (const s of secs.filter((s) => /^extruder\d*$/.test(s.name) || s.name === 'heater_bed' || s.name.startsWith('heater_generic '))) {
    const o = opts(s, HEATER_KEYS);
    if (o.length) heaters.push(`[${s.name}] ${o.join(' · ')}`);
  }

  return [
    { id: 'sockets', title: 'Motor sockets', ask: 'Each motor’s cable is in this socket on the board.', lines: sockets },
    { id: 'zdrive', title: 'Z drive', ask: 'These rotation distances match your lead screws or Z belts (e.g. 4 for TR8x4, 8 for TR8x8).', lines: zdrive.length ? zdrive : ['No Z stepper in the files'] },
    { id: 'probe', title: 'Probe and Z homing', ask: 'Z homes the way shown, on this probe, with these pins and offsets. A wrong probe pin can drive the nozzle into the bed.', lines: probe },
    { id: 'heaters', title: 'Hotend and heaters', ask: 'This is your hotend, and each heater and thermistor is on these pins with this sensor type.', lines: heaters },
  ];
}

/** What the save compares your confirmation with: the checks as shown. */
export const checksKey = (checks: BuildCheck[]): string => JSON.stringify(checks.map((c) => [c.id, c.lines]));

/** Why the save may not write yet, or null: every check confirmed for these exact files. */
export function unconfirmed(checks: BuildCheck[], confirmed: string | undefined): string | null {
  if (confirmed === checksKey(checks)) return null;
  return confirmed
    ? 'Not saved: the build checks changed since you confirmed them. Check them again in the Summary.'
    : 'Not saved: confirm the build checks (motor sockets, Z drive, probe, heaters) in the Summary first.';
}
