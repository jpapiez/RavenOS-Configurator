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
import { extraMcuNames } from './config-writer.js';
import { zDriveLine, zDriveOf } from './z-drive.js';
import { probeSteps } from './config-hardware.js';
import { SAVE_CONFIG_MARK, savedOrphans } from './gone-parts.js';

/** Raw "#*# " lines as config text (checks given printer.cfg as written, without effectiveConfig's mark). */
const saveConfigLines = (text: string) => text.split(/\r?\n/).filter((l) => l.startsWith('#*#')).map((l) => l.replace(/^#\*#\s?/, '')).join('\n');
import type { ZDrive } from './library-parts.js';
import { mmuKind, type AddonState } from './addons.js';
import { boardGuide, guideName, guidePinsOn, guideOf, motorMapLabel, type BoardGuide, type MotorMap } from './wiring.js';
import { zSwitchAt } from './hardware.js';
import { partMeta, probePort, probePortPin } from './hw-lists.js';

export type BuildCheckId = 'sockets' | 'zdrive' | 'probe' | 'heaters';
export interface BuildCheck {
  id: BuildCheckId;
  title: string;
  /** What to check against the printer in front of you. */
  ask: string;
  lines: string[];
  /** Included files that couldn't be read: the save refuses (a value there could change these lines). */
  unread?: string[];
  /** Values that contradict a choice you made (e.g. a Z stepper whose distance isn't the picked Z drive's): the save refuses. */
  wrong?: string[];
}

/** The parts of the save state the checks read (RavenSaveState has them). */
export interface BuildCheckState {
  /** The printer and build, for its Z-drive option (missing: no Z-drive line). */
  printer?: { id: string; size: string };
  main: { id: string };
  extras?: { id: string }[];
  toolboards?: ({ id: string } | null)[];
  motors: { axis: string; title: string; slot: string | null }[];
  hw: { heads: { hotend?: string; thermistor?: string; probe?: string | null }[]; picked?: string[]; zDrive?: string; zHome?: 'probe' | 'switch'; zSwitchXY?: string };
  /** Where the motor sockets came from (missing: saved before maps were kept, i.e. the board’s default map). */
  motorMap?: MotorMap;
  /** The config keeps the build guide's pins after a socket edit by hand (wiring.ts guidePinsOn). */
  guidePins?: boolean;
}

const PROBES = /^(probe|bltouch|beacon|cartographer|mcu cartographer|scanner|smart_effector|dockable_probe|raven_dock_probe|probe_eddy_current\b.*)$/;
const PROBE_PINS = ['pin', 'sensor_pin', 'control_pin'];
const PROBE_OPTS = ['serial', 'canbus_uuid', 'mcu', 'x_offset', 'y_offset', 'z_offset', 'activate_gcode', 'deactivate_gcode'];
const HEATER_PINS = ['heater_pin', 'sensor_pin'];
const HEATER_OPTS = ['sensor_type', 'pullup_resistor', 'max_temp'];

/** rotation_distance over the gear_ratio stages ("64:16", "57:11, 2:1", "9e0:1" as Klipper's float parser reads them), or null when either can't be read. */
function effectiveDistance(rd: string | undefined, gear: string | undefined): number | null {
  const num = (v: string | undefined) => (v !== undefined && v.trim() !== '' ? Number(v.trim()) : NaN);
  const d = num(rd);
  if (!Number.isFinite(d) || d <= 0) return null;
  let ratio = 1;
  for (const stage of (gear ?? '').split(',').map((g) => g.trim()).filter(Boolean)) {
    const parts = stage.split(':');
    const [a, b] = parts.map(num);
    if (parts.length !== 2 || !Number.isFinite(a) || !Number.isFinite(b) || a! <= 0 || b! <= 0) return null;
    ratio *= a! / b!;
  }
  const eff = d / ratio;
  return Number.isFinite(eff) && eff > 0 ? eff : null;
}

const sectionOf = (axis: string) => (axis === 'extruder' || /^extruder\d+$/.test(axis) || axis === 'dual_carriage' ? axis : `stepper_${axis}`);

function boardDef(files: Record<string, string>, id: string | undefined): { name?: string; motorSlots?: Record<string, { title?: string; step_pin?: string }> } {
  try {
    return id ? JSON.parse(files[`configuration/boards/${id}/board-definition.json`] ?? '{}') : {};
  } catch {
    return {};
  }
}

function printerDefaults(files: Record<string, string>, st: BuildCheckState): Record<string, unknown> | undefined {
  try {
    return st.printer ? (JSON.parse(files[`configuration/printers/${st.printer.id}/printer-definition.json`] ?? '{}') as { defaults?: Record<string, unknown> }).defaults : undefined;
  } catch {
    return undefined;
  }
}

/**
 * "Socket map: …" when the printer has a build guide for this board or the map isn't the board's default, and where
 * your sockets differ from the guide's (for your information: either map works when the cables follow it).
 */
function socketMapLines(files: Record<string, string>, st: BuildCheckState): string[] {
  const g = guideOf(printerDefaults(files, st));
  const guide = g?.boards[st.main.id];
  if (!guide && (st.motorMap === undefined || st.motorMap === 'board')) return [];
  const out = [`Socket map: ${motorMapLabel(st.motorMap, g?.source)}`];
  const name = (axis: string) => (axis === 'extruder' ? 'the extruder' : axis.toUpperCase());
  const diff = guide ? st.motors.filter((m) => guide[m.axis] && m.slot !== TOOLBOARD && m.slot !== guide[m.axis]) : [];
  if (diff.length) out.push(`${guideName(g!.source, true)} puts ${diff.map((m) => `${name(m.axis)} on ${guide![m.axis]} (you have ${m.slot ?? 'none'})`).join(', ')}`);
  // sockets moved by hand after the guide's map: its pins stay (the bed's SSR output, Z endstop, probe, fans)
  if (guide && st.motorMap !== 'guide' && guidePinsOn(st)) out.push(`The other pins stay ${guideName(g!.source, true).replace(/^The/, 'the')}’s (the bed’s SSR output, the Z endstop, the probe and the fans)`);
  return out;
}

/** The points the build guide leaves open for this board, for one check: said, not picked for you. */
const openPoints = (bg: BoardGuide, check: BuildCheckId) => bg.open.filter((o) => o.check === check).map((o) => `Open in ${guideName(bg.source, true)}: ${o.text}`);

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
  // Voron printers on Voron's socket map: the config follows the guide's pins; what the guide leaves open is said.
  const bg = boardGuide(printerDefaults(files, st), guidePinsOn(st), st.main.id);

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
  const unread = unresolved.length ? { unread: [...unresolved] } : {};

  // The socket is the one the config's step_pin is on (the config wins over the wizard's pick, which is only checked
  // against it): a kept or merged file can point a motor elsewhere.
  const boardIdOf = new Map<string, string>([['mcu', st.main.id]]);
  st.toolboards?.forEach((t, i) => t && boardIdOf.set(`toolboard_t${i}`, t.id));
  const extraNames = extraMcuNames((st.extras ?? []).map((e) => String(boardDef(files, e.id).name ?? e.id)));
  (st.extras ?? []).forEach((e, i) => boardIdOf.set(extraNames[i]!, e.id));
  const bare = (p: string) => p.replace(/^[\^~!]+/, '').trim().toUpperCase();
  const socketOf = (step: string): { boardId?: string; key?: string } => {
    const m = /^([\^~!]*)(?:([\w-]+):)?(.+)$/.exec(step.trim())!;
    const mcu = m[2] ?? 'mcu';
    const real = aliases.get(mcu)?.get(m[3]!) ?? m[3]!;
    const boardId = boardIdOf.get(mcu);
    const key = Object.entries(boardDef(files, boardId).motorSlots ?? {}).find(([, v]) => v.step_pin && bare(v.step_pin) === bare(real))?.[0];
    return { boardId, key };
  };
  const sockets = st.motors.map((m) => {
    const step = by.get(sectionOf(m.axis))?.options.step_pin;
    const picked = slotTitle(files, st, m.slot);
    if (!step) return `${m.title}: ${picked} · no step_pin in the config`;
    const { boardId, key } = socketOf(step);
    const def = boardDef(files, boardId);
    const board = def.name ?? boardId;
    if (!key) {
      const own = m.slot === TOOLBOARD && boardId && boardId !== st.main.id;
      return `${m.title}: ${own ? `the toolboard’s own driver on ${board}` : `no motor socket${board ? ` of ${board}` : ''} has this step pin (${m.slot ? `you picked ${picked}` : 'none picked'})`} · step_pin ${pin(step)}`;
    }
    const here = `${def.motorSlots![key]!.title ?? key} on ${board}`;
    return `${m.title}: ${here}${here === picked ? '' : ` (you picked ${picked}; the config on the printer says ${here})`} · step_pin ${pin(step)}`;
  });

  const zdrive = secs
    .filter((s) => /^stepper_z\d*$/.test(s.name))
    .map((s) => `[${s.name}] ${opts(s, [], ['rotation_distance', 'gear_ratio', 'full_steps_per_rotation', 'microsteps']).join(' · ') || 'no rotation_distance'}`);
  // Which of the printer's Z drives this is, with its maker's own way of writing it (e.g. 40 with gear_ratio 9:1).
  let drive: ZDrive | null = null;
  try {
    drive = st.printer ? zDriveOf(files, st.printer, st.hw.zDrive) : null;
  } catch {
    drive = null; // a pick this build doesn't have: the generator already refused it
  }
  // Each Z motor's distance per motor turn as Klipper reads it (rotation_distance over its gear_ratio stages) must be
  // the drive's: a kept gear_ratio next to the drive's effective rotation_distance applies the reduction twice.
  const wrongZ: string[] = [];
  if (drive) {
    zdrive.unshift(zDriveLine(drive));
    for (const s of secs.filter((s) => /^stepper_z\d*$/.test(s.name))) {
      const eff = effectiveDistance(s.options.rotation_distance, s.options.gear_ratio);
      if (eff !== null && Math.abs(eff - drive.rotationDistance) <= drive.rotationDistance * 0.005) continue;
      const line =
        eff === null
          ? `[${s.name}] rotation_distance/gear_ratio can’t be read as a distance per motor turn; the ${drive.title} Z drive moves ${+drive.rotationDistance.toFixed(4)} mm. Fix them in your config, or pick the Z drive you have in Hardware.`
          : `[${s.name}] moves ${+eff.toFixed(4)} mm per motor turn; the ${drive.title} Z drive moves ${+drive.rotationDistance.toFixed(4)} mm. Fix rotation_distance/gear_ratio in your config (a kept gear_ratio with this drive's rotation_distance counts the gearing twice), or pick the Z drive you have in Hardware.`;
      zdrive.push(`Wrong: ${line}`);
      wrongZ.push(line);
    }
  }

  const probe: string[] = [];
  const zEnd = by.get('stepper_z')?.options.endstop_pin;
  if (zEnd) probe.push(/z_virtual_endstop$/.test(zEnd) ? `Z homes on the probe (${zEnd})` : `Z homes on a switch: endstop_pin ${pin(zEnd)}`);
  const sz = by.get('safe_z_home');
  if (sz) probe.push(`[safe_z_home] ${opts(sz, [], ['home_xy_position', 'speed', 'z_hop', 'z_hop_speed', 'move_to_previous']).join(' · ')}`);
  // A homing override replaces G28: the app can't tell what it does, so it's shown as written (and the confirmation is of it).
  const ho = by.get('homing_override');
  if (ho)
    probe.push(
      `[homing_override] runs instead of G28 (not checked by the app: read it) · ${Object.entries(ho.options)
        .map(([k, v]) => `${k}: ${v.split('\n').map((l) => l.trim()).filter(Boolean).join(' · ')}`)
        .join(' · ')}`,
    );
  for (const s of secs.filter((s) => PROBES.test(s.name))) probe.push(`[${s.name}] ${opts(s, PROBE_PINS, PROBE_OPTS).join(' · ') || '(no options)'}`);
  // a probe whose maker names the board's connector for it (Voron's M4-STOP on an M8P): say which one, as an
  // instruction only when the config's probe pin is that connector's pin on the main board (a kept or merged config
  // may read the probe elsewhere: then it's the guide's wiring, next to the pin the config reads)
  const realPin = (v: string) => {
    const m = /^[\^~!]*(?:([\w-]+):)?(.+)$/.exec(v.trim())!;
    const mcu = m[1] ?? 'mcu';
    return { mcu, real: aliases.get(mcu)?.get(m[2]!) ?? (/^P[A-Z]\d+$/i.test(m[2]!) ? m[2]!.toUpperCase() : undefined) };
  };
  for (const id of new Set(st.hw.heads.map((h) => h.probe).filter((p): p is string => !!p))) {
    const port = probePort(files, id, st.main.id);
    if (!port) continue;
    const ptext = files[`configuration/z-probe/${id}.cfg`] ?? '';
    const meta = partMeta(ptext);
    const title = typeof meta?.title === 'string' ? meta.title : id;
    const ps = parseCfg(ptext).find((s) => PROBES.test(s.name) && s.options.pin !== undefined);
    // the connector's pin from the library (a kept config can rename an alias: it can't move the connector)
    const guide = probePortPin(files, id, st.main.id);
    const used = ps ? by.get(ps.name)?.options.pin : undefined;
    const now = used !== undefined ? realPin(used) : undefined;
    const board = boardOf.get('mcu');
    if (guide && now?.mcu === 'mcu' && now.real === guide) probe.push(`Plug the ${title} into the ${port} connector on ${board}`);
    else probe.push(`The guide wires the ${title} to the ${port} connector on ${board}${guide ? ` (${guide})` : ''}; this config reads it ${used !== undefined ? `on ${pin(used)}` : 'nowhere'}. Wire it to the pin the config reads, or change the config.`);
  }
  if (!probe.length) probe.push('No probe and no Z endstop in the config');
  // On the guide's map with no Z endstop pin from the guide, on a board with none of its own: the Z socket's plug.
  if (bg && !bg.zEndstop && zEnd && /^[\^~!]*(?:mcu:)?z0_endstop_pin$/.test(zEnd.trim()))
    probe.push(`Z endstop: ${guideName(bg.source, true)} gives no Z endstop pin for this board, and the board has no Z endstop pin of its own, so Z homes on the endstop plug of the Z motor’s socket (${pin(zEnd)}). Plug the Z switch in there.`);
  if (bg) probe.push(...openPoints(bg, 'probe'));
  // the guide's probe pin is for its own probe: another probe on the main board keeps its own pin (not picked for you)
  const p0 = st.hw.heads[0]?.probe;
  const p0Pin = by.get('probe')?.options.pin ?? by.get('bltouch')?.options.sensor_pin;
  if (bg?.probe && p0 && !bg.probe.parts.includes(p0) && p0Pin && realPin(p0Pin).mcu === 'mcu') {
    const t = partMeta(files[`configuration/z-probe/${p0}.cfg`] ?? '')?.title;
    probe.push(`Open in ${guideName(bg.source, true)}: it reads its own probe on ${bg.probe.pin}; the ${typeof t === 'string' ? t : p0} keeps its own pin (${pin(p0Pin)}). Check that it is the port your probe is plugged into, and that no other part of the config reads that pin.`);
  }
  // Z on a switch (Voron's guide): where RavenOS's homing puts the nozzle for G28 Z is [gcode_macro RavenOS]
  // variable_safe_home_x/y as the printer will read it (a kept or merged file can change it), inside the X/Y travel.
  const wrongProbe: string[] = [];
  const wrongP = (line: string) => {
    wrongProbe.push(line);
    probe.push(`Wrong: ${line}`);
  };
  const virtualZ = !!zEnd && /z_virtual_endstop$/.test(zEnd);
  const zSec = by.get('stepper_z');
  // Klipper takes Z from the probe then and refuses a position_endstop written in the config. One in the SAVE_CONFIG
  // block (a switch's Z_ENDSTOP_CALIBRATE) is exempt from that check and ignored (klippy/configfile.py check_unused).
  const mark = text.indexOf(SAVE_CONFIG_MARK);
  const defined = mark >= 0 ? text.slice(0, mark) : text.replace(/^#\*#.*$/gm, '');
  const pePlain = parseCfg(defined).find((s) => s.name === 'stepper_z')?.options.position_endstop;
  if (virtualZ && pePlain !== undefined)
    wrongP(`[stepper_z] position_endstop ${pePlain} is in the config but Z homes on the probe: Klipper won’t start. Take it out of printer.cfg.`);
  // a nozzle probe (Voron Tap) homes Z: Voron's Tap guide takes Z off the switch (probe:z_virtual_endstop)
  const t0Probe = st.hw.heads[0]?.probe;
  const nozzleProbe = t0Probe ? partMeta(files[`configuration/z-probe/${t0Probe}.cfg`] ?? '') : null;
  const tap = nozzleProbe?.homesZ === true ? (typeof nozzleProbe.title === 'string' ? nozzleProbe.title : t0Probe!) : null;
  if (tap) {
    // what Klipper will read, not the Hardware choice: a kept or merged config may still home Z on a switch, or move
    // RavenOS's Z homing away from the bed centre (homing.cfg _RAVEN_SAFE_Z_HOME: safe_home_x/y, else bed_size / 2)
    const tapZ = (zEnd ?? '').trim() === 'probe:z_virtual_endstop';
    if (!tapZ) wrongP(`With the ${tap} the nozzle is the probe, but [stepper_z] endstop_pin is ${zEnd ? pin(zEnd) : 'not set'}: Z must home on probe:z_virtual_endstop (Voron’s Tap guide). Take the other endstop_pin out of your config.`);
    const macro = by.get('gcode_macro RavenOS')?.options ?? {};
    // numbers as Klipper/Jinja read them (2.5e2 too); a list "[x, y]" whole, or nothing
    const FLOAT = /^\s*"?\s*([-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?)\s*"?\s*$/;
    const n = (v: string | undefined) => {
      const m = v === undefined ? null : FLOAT.exec(v);
      return m && Number.isFinite(Number(m[1])) ? Number(m[1]) : null;
    };
    const pair = /^\s*\[([^,\]]*),([^,\]]*)\]\s*$/.exec(macro.variable_bed_size ?? '');
    const bed: (number | null)[] = pair ? [n(pair[1]), n(pair[2])] : [null, null];
    // RavenOS indexes bed_size[0] and [1]: a set value that isn't two numbers fails G28 Z (no fallback then)
    const badBed = macro.variable_bed_size !== undefined && (bed[0] === null || bed[1] === null);
    if (badBed) wrongP(`With the ${tap} Z homes at the bed centre, but [gcode_macro RavenOS] variable_bed_size (${macro.variable_bed_size}) isn’t two numbers [X, Y]: RavenOS’s G28 Z can’t read it. Fix it or take it out of your config.`);
    const travel = (a: 'x' | 'y') => {
      const o = by.get(`stepper_${a}`)?.options ?? {};
      const lo = o.position_min === undefined ? 0 : n(o.position_min);
      const hi = n(o.position_max);
      return lo !== null && hi !== null ? { lo, hi } : null;
    };
    // homing.cfg _RAVEN_SAFE_Z_HOME: safe_home_x/y, else bed_size / 2 (> 0), else the middle of the travel; clamped to it
    const centre = (a: 'x' | 'y', i: 0 | 1) => {
      const b = bed[i] ?? null;
      const t = travel(a);
      return b !== null && b > 0 ? b / 2 : t ? (t.lo + t.hi) / 2 : null;
    };
    const cx = centre('x', 0);
    const cy = centre('y', 1);
    const sx = macro.variable_safe_home_x;
    const sy = macro.variable_safe_home_y;
    const tx = travel('x');
    const ty = travel('y');
    if (sx !== undefined || sy !== undefined) {
      // as homing.cfg's |float(centre): a value that isn't a number (settings.cfg's own "middle") is the centre
      if (cx === null || cy === null || (n(sx) ?? cx) !== cx || (n(sy) ?? cy) !== cy)
        wrongP(`With the ${tap} Z homes at the bed centre (Voron’s Tap guide), but [gcode_macro RavenOS] variable_safe_home_x/y (${sx ?? 'not set'}, ${sy ?? 'not set'}) send the nozzle elsewhere for G28 Z. Take them out of your config.`);
    }
    if (badBed) {
      // refused above
    } else if (cx === null || cy === null || !tx || !ty) wrongP(`With the ${tap} Z homes at the bed centre, but the config gives neither [gcode_macro RavenOS] variable_bed_size nor the X/Y travel (position_min/max) to find it.`);
    else if (cx < tx.lo || cx > tx.hi || cy < ty.lo || cy > ty.hi)
      wrongP(`With the ${tap} Z homes at the bed centre ${cx},${cy}, outside the X travel ${tx.lo}..${tx.hi} or Y travel ${ty.lo}..${ty.hi}: RavenOS would stop short of it. Fix variable_bed_size or position_min/max.`);
    else if (tapZ && !wrongProbe.length) probe.push(`Z homes on the ${tap} with the nozzle at the bed centre, ${cx},${cy}`);
  }
  if (st.hw.zHome === 'switch' && tap)
    wrongP(`With the ${tap} the nozzle is the probe: Z homes on it, not on the Z switch. Pick “The probe” for “Z homes on” in Hardware.`);
  else if (st.hw.zHome === 'switch') {
    const macro = by.get('gcode_macro RavenOS')?.options ?? {};
    const num = (v: string | undefined) => (v !== undefined && /^\s*"?\s*-?\d+(\.\d+)?\s*"?\s*$/.test(v) ? Number(v.replace(/"/g, '')) : null);
    const hx = num(macro.variable_safe_home_x);
    const hy = num(macro.variable_safe_home_y);
    const at = zSwitchAt(st.hw.zSwitchXY);
    const lim = (a: 'x' | 'y') => {
      const o = by.get(`stepper_${a}`)?.options ?? {};
      return { lo: Number(o.position_min ?? 0), hi: Number(o.position_max) };
    };
    if (!at) wrongP('Z homes on a switch: enter where the nozzle sits over it (X,Y) in Hardware.');
    else if (virtualZ || !zEnd) wrongP(`You picked a Z switch, but the config on the printer homes Z ${zEnd ? `on the probe (${zEnd})` : 'with no endstop_pin'}.`);
    else if (hx === null || hy === null)
      wrongP(`Z homes on a switch, but [gcode_macro RavenOS] variable_safe_home_x/y on the printer are ${macro.variable_safe_home_x ?? 'not set'}, ${macro.variable_safe_home_y ?? 'not set'}: the nozzle would home Z away from the switch.`);
    else if (hx !== at.x || hy !== at.y) wrongP(`Z homes on a switch: you entered ${at.x},${at.y}, but the config on the printer puts the nozzle at ${hx},${hy} (variable_safe_home_x/y).`);
    else {
      const out = (['x', 'y'] as const).filter((a) => {
        const { lo, hi } = lim(a);
        const v = a === 'x' ? hx : hy;
        return Number.isFinite(hi) && (v < lo || v > hi);
      });
      if (out.length) wrongP(`Z homes on a switch at ${hx},${hy}, outside the ${out.map((a) => `${a.toUpperCase()} travel ${lim(a).lo}..${lim(a).hi}`).join(' and ')}: RavenOS would stop short of the switch.`);
      else {
        const pe = zSec?.options.position_endstop;
        const start = (printerDefaults(files, st)?.zSwitch as { position_endstop?: unknown } | undefined)?.position_endstop;
        if (pe === undefined || !/^\s*[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?\s*$/.test(pe) || !Number.isFinite(Number(pe))) wrongP(`Z homes on a switch, but [stepper_z] has no position_endstop${pe === undefined ? '' : ` it can read (“${pe}”)`}: Klipper won’t start.`);
        else {
          probe.push(`Z homes on a switch with the nozzle at ${hx},${hy} ([gcode_macro RavenOS] variable_safe_home_x/y) · position_endstop ${Number(pe)}`);
          probe.push(
            typeof start === 'number' && Number(pe) === start
              ? `Before the first print: run Z_ENDSTOP_CALIBRATE (position_endstop ${start} is only the build guide’s starting value)`
              : 'After changing the switch or the nozzle: run Z_ENDSTOP_CALIBRATE again',
          );
        }
      }
    }
  }
  // Eddy-current probes: one per printer, and a saved model before Z can home on it.
  const savedModel = (re: RegExp) => secs.some((s) => re.test(s.name)) || new RegExp(`^#\\*# \\[${re.source.slice(1)}`, 'm').test(text);
  const eddy = ['beacon', 'cartographer', 'scanner'].filter((n) => by.has(n));
  if (eddy.length > 1)
    wrongP(`${eddy.map((n) => `[${n}]`).join(' and ')} are ${eddy.length > 2 ? 'all' : 'both'} in the config: one eddy probe per printer (an old Cartographer plugin’s [scanner] goes when you move to [cartographer]). Take the ones you don’t use out of your config.`);
  // A saved section without its part (a Beacon model without [beacon], a [bltouch] z_offset after a probe change):
  // Klipper won't start, so the save refuses. The text has the SAVE_CONFIG block after SAVE_CONFIG_MARK.
  const saved = mark >= 0 ? text.slice(mark) : saveConfigLines(text);
  for (const orphan of savedOrphans(defined, saved)) wrongP(`[${orphan}] is saved (SAVE_CONFIG) but its part isn’t in the config: Klipper won’t start. Keep that part in RavenOS.cfg, or take the saved [${orphan}] out of printer.cfg.`);
  // The MCU the Cartographer is on, as its [cartographer] names it.
  const cmcu = by.get('cartographer')?.options.mcu?.trim();
  if (cmcu && cmcu !== 'cartographer') {
    const m = by.get(`mcu ${cmcu}`);
    probe.push(m ? `[mcu ${cmcu}] ${opts(m, [], ['serial', 'canbus_uuid']).join(' · ') || '(no serial or canbus_uuid)'}` : `[mcu ${cmcu}] missing`);
  }
  if (by.has('cartographer') && !savedModel(/^cartographer scan_model /))
    probe.push('Before the first G28 Z: calibrate the Cartographer (G28 X Y, CARTOGRAPHER_SCAN_CALIBRATE, TESTZ to about 0.1 mm, ACCEPT, SAVE_CONFIG). No scan model is saved yet, so Z can’t home on it. Cartographer hasn’t been tried on a printer with RavenOS yet.');
  if (by.has('beacon') && !savedModel(/^beacon model /))
    probe.push('Before the first G28 Z: calibrate the Beacon (clean the nozzle, take the filament out, BEACON_RAVENOS_CALIBRATE). No Beacon model is saved yet.');
  // The picked probe's own steps (its cool-down, probing Z current, enable pin) must be what Klipper reads: a kept or
  // merged [probe] without them probes hot, or leaves the Z motors at the low current.
  const probeId = st.hw.heads[0]?.probe;
  if (probeId && files[`configuration/z-probe/${probeId}.cfg`] !== undefined) {
    const want = probeSteps(files, probeId);
    const p = by.get('probe');
    const lines = (v: string | undefined) => (v ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    if (want.enable) {
      const o = by.get(`output_pin ${want.enable}`);
      const start = o?.options.value?.trim() ?? '0';
      probe.push(o?.options.pin ? `[output_pin ${want.enable}] pin ${pin(o.options.pin)} · value ${start}` : `[output_pin ${want.enable}] missing`);
      if (!o?.options.pin) wrongP(`[output_pin ${want.enable}] (the probe’s enable pin) isn’t in the config Klipper will read.`);
      else if (Number(start) !== 0) wrongP(`[output_pin ${want.enable}] starts at value ${start}: the probe would come out when Klipper starts and hit the bed or a clip in travel. Set value: 0 (or take it out).`);
    }
    for (const [k, steps] of [['activate_gcode', want.act], ['deactivate_gcode', want.deact]] as const)
      if (steps.length && lines(p?.options[k]) !== steps.join('\n'))
        wrongP(`[probe] ${k} isn’t the one this probe needs (${k === 'activate_gcode' ? 'cooling the nozzle, lowering the Z current or switching the probe on' : 'switching the probe off or putting the Z current back'}): a kept or merged [probe] changed it. Take that ${k} out of your config so the configurator’s applies.`);
  }

  const heaters: string[] = st.hw.heads.map((h, i) => `T${i} hotend: ${h.hotend ?? 'not picked'}${h.thermistor ? ` · thermistor ${h.thermistor}` : ''}`);
  for (const s of secs.filter((s) => /^extruder\d*$/.test(s.name) || s.name === 'heater_bed' || s.name.startsWith('heater_generic '))) {
    const o = opts(s, HEATER_PINS, HEATER_OPTS);
    if (o.length) heaters.push(`[${s.name}] ${o.join(' · ')}`);
  }
  // The build guide's sockets are motors only: its bed SSR output may be another pin than this config heats.
  const gw = guideOf(printerDefaults(files, st));
  const ssr = gw?.bedHeater?.[st.main.id];
  const bedPin = by.get('heater_bed')?.options.heater_pin;
  if (ssr && bedPin) {
    const m = /^[\^~!]*(?:mcu:)?(.+)$/.exec(bedPin.trim())!;
    const real = aliases.get('mcu')?.get(m[1]!) ?? m[1]!;
    if (bare(real) !== bare(ssr.pin))
      heaters.push(`${guideName(gw!.source, true)} wires the bed’s SSR to ${ssr.pin} (${ssr.port}); this config heats the bed on ${real}. Plug the SSR into the output for ${real}, or change heater_pin.`);
    // on the guide's map: the output by name, and that it switches the SSR (not the bed itself)
    else if (bg) heaters.push(`Bed heater: ${ssr.pin} is the ${ssr.port} output on ${boardOf.get('mcu')}. It drives the bed’s SSR (${guideName(gw!.source, true)}): the SSR’s control wire goes there, the bed heater on the SSR.`);
  }
  if (bg) heaters.push(...openPoints(bg, 'heaters'));
  // A CPAP blower's pin (cpap_pin_tN, yours in printer.cfg) on a pin another fan uses: Klipper refuses one pin twice,
  // e.g. a pin kept from before the fans moved to the guide's ports.
  const wrongH: string[] = [];
  const FANS = /^(fan|fan_generic .+|heater_fan .+|controller_fan .+|temperature_fan .+)$/;
  const realOf = (v: string) => {
    const m = /^[\^~!]*(?:([\w-]+):)?(.+)$/.exec(v.trim())!;
    const mcu = m[1] ?? 'mcu';
    return `${mcu}:${bare(aliases.get(mcu)?.get(m[2]!) ?? m[2]!)}`;
  };
  const fans = secs.filter((s) => FANS.test(s.name) && s.options.pin);
  for (const s of fans) {
    const name = /^[\^~!]*(cpap_pin_t\d)$/.exec(s.options.pin!.trim())?.[1];
    const other = name && fans.find((o) => o !== s && realOf(o.options.pin!) === realOf(s.options.pin!));
    if (!name || !other) continue;
    const line = `The CPAP blower’s ${pin(s.options.pin!)} is the pin [${other.name}] uses too (${other.options.pin}): Klipper won’t start with one pin used twice. Change ${name} in printer.cfg to the port the blower is wired to.`;
    wrongH.push(line);
    heaters.push(`Wrong: ${line}`);
  }

  return [
    {
      id: 'sockets',
      ...unread,
      title: 'Motor sockets',
      ask: 'Each motor’s cable is plugged into this socket. A Z motor in the wrong socket moves the wrong corner and can rack the gantry.',
      lines: [...socketMapLines(files, st), ...sockets, ...(bg ? openPoints(bg, 'sockets') : []), ...caveat],
    },
    {
      id: 'zdrive',
      ...unread,
      ...(wrongZ.length ? { wrong: wrongZ } : {}),
      title: 'Z drive',
      ask: 'These match your lead screws or Z belts and gears (e.g. rotation_distance 8 for TR8x8, 4 for TR8x4; gear_ratio for a geared Z).',
      lines: [...(zdrive.length ? zdrive : ['No Z stepper in the config']), ...(bg ? openPoints(bg, 'zdrive') : []), ...caveat],
    },
    {
      id: 'probe',
      ...unread,
      ...(wrongProbe.length ? { wrong: wrongProbe } : {}),
      title: 'Probe and Z homing',
      ask: tap
        ? `Before the first Z home: QUERY_PROBE says “open” with the nozzle free and “TRIGGERED” while you gently lift the nozzle by hand. Don’t home Z if either reading is wrong (the ${tap}’s pin is ours, not Voron’s: change ^ / ! on the pin). The Tap triggers when the nozzle touches the bed: keep a hand on the power switch for the first G28 Z.`
        : 'Before the first Z home: QUERY_PROBE says “open” with nothing at the probe and “TRIGGERED” when you trigger it by hand, and the probe triggers before the nozzle reaches the bed. Keep a hand on the power switch for the first G28 Z.',
      lines: [...probe, ...caveat],
    },
    {
      id: 'heaters',
      ...unread,
      ...(wrongH.length ? { wrong: wrongH } : {}),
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
  const unread = [...new Set(checks.flatMap((c) => c.unread ?? []))];
  if (unread.length) return `Not saved: ${unread.join(', ')} couldn’t be read, and printer.cfg includes it. A setting there could change what the build checks show. Make it readable on the printer (or take the include out), then check again.`;
  const wrong = checks.flatMap((c) => c.wrong ?? []);
  if (wrong.length) return `Not saved: ${wrong.join(' ')}`;
  if (confirmed === checksKey(checks)) return null;
  return confirmed
    ? 'Not saved: the build checks changed since you confirmed them. Check them again in the Summary.'
    : 'Not saved: confirm the build checks (motor sockets, Z drive, probe, heaters) in the Summary first.';
}

/**
 * Unread includes a picked unit's add-on brings (its installer copies the maker's config folder to config/<to>): on a
 * first install they're not on the Pi until the add-on is installed. The Summary then offers "Install the add-ons
 * first" (files only, nothing switched on); the checks are read again after, and the save still needs all of them.
 * `others`: unread includes no add-on brings (they block the save until they're readable).
 */
export function provisionable(unread: string[], addons: Pick<AddonState, 'mmus'>): { byAddons: string[]; others: string[] } {
  const folders = addons.mmus.flatMap((u) => {
    const to = mmuKind(u.type)?.addon.configFolder?.to;
    return to ? [to.replace(/\/+$/, '') + '/'] : [];
  });
  const by = (p: string) => folders.some((d) => p.startsWith(d));
  return { byAddons: unread.filter(by), others: unread.filter((p) => !by(p)) };
}
