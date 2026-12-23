// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 step 3 (docs/design-t6-config-writer.md "Step 3"): RavenOS/printer/hardware.cfg = what sits on the toolheads.
 *
 * - Hotend + extruder per toolhead from our library (library/hotends, /extruders),
 *   with the thermistor and nozzle you picked and the toolboard's own heater/thermistor values (board-definition.json).
 * - Probe from library/probes: only sections mainline Klipper and Beacon's own module know (Q87 = 1). Mesh area worked out from the bed, the travel past it and the probe offset.
 * - Fans, accelerometers, MCU temperatures, board extras: our own code from Klipper's docs and the board's data,
 *   section names as Q88, per-toolhead part fans on IDEX (Q89).
 *
 * PID values stay in Klipper's SAVE_CONFIG block. Every pin name is checked against the chosen boards.
 */
import { boardDef, boardFolder, type BoardPins, header, toolboardMcu, type WrittenFile } from './config-writer.js';
import { DOCK_PROBE_TRAVEL_Z } from './config-printer.js';
import type { HwHead, HwRef } from './hardware.js';
import { isDockProbe, partMeta } from './hw-lists.js';
import { cpapPinName, libraryFanOfChoice, libraryFanOptions } from './fan-profiles.js';
import { type CfgSection, formatSection, parseCfg } from './klipper-cfg.js';
import { accessoryOwn } from './library-render.js';
import { guidePinName, type BoardGuide } from './wiring.js';

export interface HardwareInput {
  files: Record<string, string>;
  printer: { id: string; size: string };
  /** Board ids: main board and the toolboard per toolhead (null = wired to the main board). */
  boards: { main: string; toolboards: (string | null)[] };
  /** Hardware step choices per toolhead (T0, T1) and for the printer. */
  hw: { heads: HwHead[]; controllerFan?: string; chamberLighting?: HwRef | null; chamberAirFilter?: HwRef | null; toolheadAlignmentSystem?: HwRef | null };
  /** The Beacon's serial (by-id path) when the probe is a Beacon. */
  probeSerial?: string;
  pins: BoardPins;
  /** Toolheads whose CPAP blower has no pin in printer.cfg yet (Q619). */
  noCpapPin?: number[];
  /** Z homes on a Z switch (the probe only levels): the switch keeps its own homing retract. */
  zOnSwitch?: boolean;
  /** On the build guide's socket map: the guide's pins for the main board (its probe's pin, the fans). */
  guide?: BoardGuide;
}

/** Klipper section of a toolhead's extruder. */
const extruderOf = (head: number) => (head === 0 ? 'extruder' : `extruder${head}`);
/** Distance kept from the bed edge for the mesh (mm). */
export const MESH_EDGE = 20;
/** Fan PWM for 4-pin fans (25 kHz, Intel's 4-pin fan spec). */
const FOUR_PIN_CYCLE = 0.00004;

type FanMode = '2pin' | '4pin' | '4pin-dedicated';
/** A fan option id from the hardware step ("4pin-dedicated-toolboard") → how it's wired and on which board. */
export function fanChoice(id: string | undefined): { mode: FanMode; toolboard: boolean } | null {
  if (!id || id === 'none' || libraryFanOfChoice(id)) return null;
  const toolboard = id.endsWith('-toolboard');
  const mode = (toolboard ? id.slice(0, -'-toolboard'.length) : id) as FanMode;
  if (!['2pin', '4pin', '4pin-dedicated'].includes(mode)) throw new Error(`Unknown fan wiring "${id}"`);
  return { mode, toolboard };
}

/**
 * Where the probe may measure: the nozzle reaches the bed plus the travel past it (bedMargin), the probe sits `offset`
 * from the nozzle, and MESH_EDGE stays free at every bed edge.
 */
export function meshArea(size: { x: number; y: number }, travel: { x: [number, number]; y: [number, number] }, offset: { x: number; y: number }): { min: [number, number]; max: [number, number] } {
  const r = (v: number) => Math.round(v * 100) / 100;
  const axis = (len: number, t: [number, number], off: number): [number, number] => [r(Math.max(MESH_EDGE, -t[0] + off)), r(Math.min(len - MESH_EDGE, len + t[1] + off))];
  const [x0, x1] = axis(size.x, travel.x, offset.x);
  const [y0, y1] = axis(size.y, travel.y, offset.y);
  return { min: [x0, y0], max: [x1, y1] };
}

/**
 * Filament sensors from the hardware step (ids as in hardware.ts): the runout pin's modifiers and
 * what the second input is. The Orbiter sensors' button sits on the board's `filament_sensor_motion_pin`; on the
 * Smart sensor it's also the tangle lever, which pauses a print (memory: tangle detection = Orbiter lever).
 */
const SENSOR_WIRING: Record<string, { runout: string; button: 'unload' | 'tangle' | null }> = {
  generic: { runout: '', button: null },
  'generic-inverted': { runout: '!', button: null },
  'orbiter-sensor': { runout: '^', button: 'unload' },
  'orbiter-smart-sensor': { runout: '^', button: 'tangle' },
};

/** The sections a probe's library entry may bring (Q87). */
const PROBE_SECTIONS = /^(probe|bltouch|beacon|cartographer|mcu cartographer|output_pin [A-Za-z0-9_]+)$/;

/**
 * A nozzle-contact probe's first step: the nozzle cooled to `max` °C (a lower target is kept; a hotter nozzle is waited
 * for, `max` + 5). As the Boop and Voron Tap configs write it.
 */
const nozzleCoolDown = (max: number) => [
  `{% set PROBE_TEMP = ${max} %}`,
  '{% set MAX_TEMP = PROBE_TEMP + 5 %}',
  '{% if printer.extruder.target > PROBE_TEMP %}',
  "{ action_respond_info('Extruder temperature target of %.1fC is too high, lowering to %.1fC' % (printer.extruder.target, PROBE_TEMP)) }",
  'M109 T0 S{ PROBE_TEMP }',
  '{% elif printer.extruder.temperature > MAX_TEMP %}',
  "{ action_respond_info('Extruder temperature %.1fC is still too high, waiting until below %.1fC' % (printer.extruder.temperature, MAX_TEMP)) }",
  'TEMPERATURE_WAIT SENSOR=extruder MAXIMUM={ MAX_TEMP }',
  '{% endif %}',
];

/**
 * SET_TMC_CURRENT for every Z motor with a TMC driver section, whatever the driver (the E3D PZ's own config names
 * tmc2209): `current` A while probing, never more than the driver's configured current; `restore`: back to that.
 */
const zMotorCurrent = (current: number | null) => [
  `{% for name, s in printer.configfile.settings.items() if name.startswith('tmc') and name.split(' ')[-1].startswith('stepper_z') %}`,
  `SET_TMC_CURRENT STEPPER={name.split(' ')[-1]} CURRENT=${current === null ? '{s.run_current}' : `{[${current}, s.run_current]|min}`}`,
  '{% endfor %}',
];

/**
 * A probe's activate/deactivate steps, ours (the library's G-code never goes in): its enable pin (MicroProbe), a
 * nozzle-contact probe's cool-down (Boop, Tap), a Z-motor-sensing probe's lower Z current (E3D PZ). The build check
 * holds the config Klipper will read to these.
 */
export function probeSteps(files: Record<string, string>, probeId: string): { act: string[]; deact: string[]; enable?: string } {
  const text = files[`configuration/z-probe/${probeId}.cfg`] ?? '';
  const enable = parseCfg(text).find((s) => /^output_pin [A-Za-z0-9_]+$/.test(s.name))?.name.slice('output_pin '.length);
  const meta = partMeta(text) ?? {};
  const maxTemp = typeof meta.nozzleMaxTemp === 'number' && meta.nozzleMaxTemp > 0 ? meta.nozzleMaxTemp : null;
  const zCurrent = typeof meta.probeZCurrent === 'number' && meta.probeZCurrent > 0 ? meta.probeZCurrent : null;
  return {
    act: [
      ...(maxTemp ? nozzleCoolDown(maxTemp) : []),
      ...(enable ? [`SET_PIN PIN=${enable} VALUE=1`, 'G4 P500'] : []),
      ...(zCurrent ? ['G4 P200', ...zMotorCurrent(zCurrent)] : []),
    ],
    deact: [...(enable ? [`SET_PIN PIN=${enable} VALUE=0`] : []), ...(zCurrent ? zMotorCurrent(null) : [])],
    ...(enable ? { enable } : {}),
  };
}

/** RavenOS/printer/hardware.cfg. Throws with a clear message when a part file, pin name or serial is missing. */
export function writeHardwareCfg(x: HardwareInput): WrittenFile {
  const mainNames = new Map(x.pins.main);
  const tbNames = x.pins.toolboards.map((p) => (p ? new Map(p) : null));
  const missing: string[] = [];
  /** A pin name on the main board (head null) or toolhead `head`'s toolboard, as Klipper wants it. */
  const pin = (name: string, head: number | null, mods = '') => {
    const names = head === null ? mainNames : tbNames[head];
    if (!names?.has(name)) missing.push(head === null ? name : `${toolboardMcu(head)}:${name}`);
    return `${mods}${head === null ? '' : `${toolboardMcu(head)}:`}${name}`;
  };
  const has = (name: string, head: number | null) => (head === null ? mainNames : tbNames[head])?.has(name) ?? false;
  const first = (names: string[], head: number | null) => names.find((n) => has(n, head)) ?? names[0]!;
  const raw = (name: string, head: number | null) => (head === null ? mainNames : tbNames[head])?.get(name);

  const def = (id: string) => {
    const folder = boardFolder(x.files, id);
    if (!folder) throw new Error(`Board "${id}" isn't in our library`);
    return { folder, d: boardDef(x.files, folder) as BoardDef };
  };
  const main = def(x.boards.main);
  const tbs = x.boards.toolboards.map((id) => (id ? def(id) : null));
  const part = (folder: string, id: string) => {
    const text = x.files[`configuration/${folder}/${id}.cfg`];
    if (text === undefined) throw new Error(`Our library has no ${folder} file "${id}"`);
    return parseCfg(text);
  };
  const idex = x.hw.heads.length > 1;
  const sfx = (head: number) => (idex ? `_t${head}` : '');

  const parts: string[] = [header('Hardware: hotends, extruders, probe, fans, accelerometers')];
  let retraction: Record<string, string> = {};

  // Hotend + extruder per toolhead.
  x.hw.heads.forEach((h, head) => {
    if (!h.hotend) throw new Error(`T${head} has no hotend`);
    if (!h.extruder) throw new Error(`T${head} has no extruder`);
    const at = tbs[head] ? head : null;
    const board = (tbs[head] ?? main).d;
    const hot = part('hotends', h.hotend);
    const ext = part('extruders', h.extruder);
    const opts: [string, string | number][] = [];
    const put = (k: string, v: string | number) => {
      const i = opts.findIndex(([n]) => n === k);
      if (i >= 0) opts[i] = [k, v];
      else opts.push([k, v]);
    };
    // A second hotend on the main board has its own names (dual_carriage_…).
    const pre = at === null && head > 0 ? ['e1_', 'dual_carriage_'] : ['e_'];
    for (const [k, v] of Object.entries(sec(ext, 'extruder'))) put(k, v);
    for (const [k, v] of Object.entries(sec(hot, 'extruder'))) {
      if (k === 'heater_pin' || k === 'sensor_pin') put(k, pin(first(pre.map((p) => `${p}${k}`), at), at));
      else put(k, v);
    }
    const thermistor = h.thermistor ?? sec(hot, 'extruder').sensor_type;
    if (thermistor) put('sensor_type', thermistor);
    const pullup = board.thermistorPullup ?? (thermistor === 'PT1000' ? board.alternativePT1000Resistor : undefined);
    if (pullup) put('pullup_resistor', pullup);
    put('nozzle_diameter', h.nozzle);
    if (board.hotendHeater?.maxPower) put('max_power', board.hotendHeater.maxPower.value);
    if (board.hotendHeater?.pwmCycleTime) put('pwm_cycle_time', board.hotendHeater.pwmCycleTime.value);
    parts.push(formatSection(extruderOf(head), opts));
    if (head === 0) retraction = { ...sec(hot, 'firmware_retraction'), ...sec(ext, 'firmware_retraction') };
  });
  if (Object.keys(retraction).length) parts.push(formatSection('firmware_retraction', Object.entries(retraction)));

  // Fans.
  // On the guide's map, a board whose part and hotend fan names are the other way round from the guide's (Spider 2.2,
  // SKR 3 EZ): the part fan goes on the guide's part fan port, with that port's own values.
  const gf = x.guide?.fans;
  const up = (n: string) => raw(n, null)?.trim().toUpperCase();
  const swapFans = !!gf && gf.part !== gf.hotend && up('fan_part_cooling_pin') === gf.hotend.toUpperCase() && up('fan_toolhead_cooling_pin') === gf.part.toUpperCase();
  const fan = (role: 'part' | 'hotend' | 'controller', id: string | undefined, head: number) => {
    const c = fanChoice(id);
    if (!c) return null;
    const at = role !== 'controller' && c.toolboard ? head : null;
    if (c.toolboard && !tbs[head]) throw new Error(`T${head}'s ${role} fan is on a toolboard, but T${head} has none`);
    const board = (at === null ? main : tbs[head]!).d;
    // tach2 / en2: the speed wire and enable of the 2-pin port, when the board has them (Orbitool O2S: shared with its
    // 4-pin port, library/boards/ldo-orbitool-o2s)
    const namesOf = (r: typeof role) =>
      r === 'part'
        ? { pwm: ['fan_part_cooling_pin'], p4: ['4p_fan_part_cooling_pin'], tach: ['4p_fan_part_cooling_tach_pin'], en: '4p_fan_part_cooling_enable_pin', tach2: ['fan_part_cooling_tach_pin'], en2: 'fan_part_cooling_enable_pin' }
        : r === 'hotend'
          ? { pwm: ['fan_toolhead_cooling_pin'], p4: ['4p_toolhead_cooling_pin', '4p_fan_toolhead_cooling_pin'], tach: ['4p_toolhead_cooling_tach_pin', '4p_fan_toolhead_cooling_tach_pin'], en: '', tach2: ['fan_toolhead_cooling_tach_pin'], en2: '' }
          : { pwm: ['fan_controller_board_pin'], p4: ['4p_controller_board_pin'], tach: ['4p_controller_board_tach_pin'], en: '', tach2: ['fan_controller_board_tach_pin'], en2: '' };
    const names = namesOf(role);
    // the 2-pin port this fan is on (the guide's, when the board names them the other way round)
    const port: typeof role = swapFans && at === null && role !== 'controller' ? (role === 'part' ? 'hotend' : 'part') : role;
    const two = namesOf(port);
    const o: [string, string | number][] = [];
    // RPM in Mainsail: 2 pulses per turn (every PC fan), polled fast enough for 30 000 RPM
    const speed = (tach: string, pull: string) => o.push(['tachometer_pin', pin(tach, at, pull)], ['tachometer_ppr', 2], ['tachometer_poll_interval', 0.0005]);
    if (c.mode === '4pin-dedicated') {
      o.push(['pin', pin(first(names.p4, at), at)], ['cycle_time', FOUR_PIN_CYCLE]);
      const tach = names.tach.find((n) => has(n, at));
      if (tach) speed(tach, '^');
      if (names.en && has(names.en, at)) o.push(['enable_pin', pin(names.en, at)]);
    } else {
      const n = first(two.pwm, at);
      // A 4-pin fan's PWM wire on a 2-pin (low-side) port is pulled low when the port is on: inverted. Boards whose
      // port logic is already inverted (invertPinLogic) cancel that out.
      const boardInverts = (board.invertPinLogic ?? []).includes(raw(n, at) ?? '');
      const inverted = (c.mode === '4pin') !== boardInverts;
      o.push(['pin', pin(n, at, inverted ? '!' : '')]);
      const cfg = port === 'part' ? board.partCoolingFan : port === 'hotend' ? board.toolheadCoolingFan : undefined;
      if (c.mode === '4pin') o.push(['cycle_time', FOUR_PIN_CYCLE]);
      else if (cfg?.inputVoltagePwmCycleTime) o.push(['cycle_time', cfg.inputVoltagePwmCycleTime.value]);
      if (cfg?.maxPower) o.push(['max_power', cfg.maxPower.value]);
      // a 3-wire fan's speed wire on the 2-pin port (as the maker's config: no pull-up, the board has its own)
      const tach = two.tach2.find((n) => has(n, at));
      if (tach) speed(tach, '');
      if (two.en2 && has(two.en2, at)) o.push(['enable_pin', pin(two.en2, at)]);
    }
    return o;
  };
  const hotendFanOf = (h: HwHead, head: number) => {
    const f = fan('hotend', h.hotendFan, head);
    if (f) parts.push(formatSection(`heater_fan toolhead_cooling_fan${sfx(head)}`, [['heater', extruderOf(head)], ...f]));
  };
  x.hw.heads.forEach((h, head) => {
    // C17 (Q426): a library part fan with its own driver (CPAP BLOWER): its pin is printer.cfg's name cpap_pin_tN
    // ([board_pins cpap…]), its values come from the library entry. Q619: left out while printer.cfg has no pin for it,
    // so Klipper always starts
    const lib = libraryFanOfChoice(h.partFan);
    if (lib && x.noCpapPin?.includes(head)) return hotendFanOf(h, head);
    const p = lib ? ([['pin', cpapPinName(head)], ...libraryFanOptions(lib)] as [string, string | number][]) : fan('part', h.partFan, head);
    // IDEX: one part fan per toolhead (Q89); M106 follows the active toolhead with T8's IDEX macros.
    if (p) parts.push(formatSection(idex ? `fan_generic part_fan_t${head}` : 'fan', p));
    hotendFanOf(h, head);
  });
  const cf = fan('controller', x.hw.controllerFan, 0);
  // Klipper's type stays controller_fan; the name is what Mainsail shows: "MCU Cooling Fan" (Q620)
  if (cf) parts.push(formatSection('controller_fan MCU_Cooling_Fan', cf));

  // Chamber light and air filter (design-t8 §4 "Q110"): main board only, as RatOS offers them.
  const onMain = (what: string, ref: HwRef | null | undefined, names: string[]) => {
    if (!ref) return false;
    if (ref.connectedTo !== 'controlboard') throw new Error(`The ${what} on "${ref.connectedTo}" isn't supported yet (main board only)`);
    const gone = names.filter((n) => !has(n, null));
    if (gone.length) throw new Error(`The main board has no ${gone.join(' / ')} for the ${what}`);
    return true;
  };
  if (onMain('chamber light', x.hw.chamberLighting, ['chamber_lighting_pin'])) {
    // Q111 = 3: a plain on/off switch in Mainsail (no dimming), on after every restart.
    parts.push(formatSection('output_pin chamber_light', [['pin', pin('chamber_lighting_pin', null)], ['value', 1]]));
  }
  if (onMain('chamber air filter', x.hw.chamberAirFilter, ['chamber_filter_4p_fan_pin'])) {
    // 4-pin fan PWM on a 2-pin (low-side) port: inverted, unless the board's port logic already is (as the fans above).
    const n = 'chamber_filter_4p_fan_pin';
    const inverted = !(main.d.invertPinLogic ?? []).includes(raw(n, null) ?? '');
    const o: [string, string | number][] = [['pin', pin(n, null, inverted ? '!' : '')]];
    if (has('chamber_filter_4p_fan_enable_pin', null)) o.push(['enable_pin', pin('chamber_filter_4p_fan_enable_pin', null)]);
    parts.push(formatSection('fan_generic filter', o));
  }
  // VAOC camera (step C, design-t8 §3.5), main board only as RatOS: its light (6 LEDs) and its own fan, on while the
  // bed is warm. Its nozzle switch (step C2, §3.9) goes to our own [raven_nozzle_probe] module (RavenOS
  // klippy/extras), with RatOS's switch position and probing values; a board without the pin gets no switch (the VAOC
  // page's Z and temperature buttons then say why).
  if (idex && onMain('VAOC', x.hw.toolheadAlignmentSystem, ['ratrig_vaoc_led_pin', 'ratrig_vaoc_fan_pin'])) {
    parts.push(formatSection('neopixel VAOC_LED', [['pin', pin('ratrig_vaoc_led_pin', null)], ['chain_count', 6], ['color_order', 'GRB']]));
    parts.push(formatSection('heater_fan VAOC_fan', [['pin', pin('ratrig_vaoc_fan_pin', null)], ['heater', 'heater_bed'], ['heater_temp', 50], ['fan_speed', 1]]));
    // the camera's own settings (RavenOS klippy/extras/raven_vaoc_camera.py, Q136/Q137): autofocus off, sharpness 4
    parts.push(formatSection('raven_vaoc_camera', [['device', '/dev/RavenOS/vaoc-camera'], ['sharpness', 4]]));
    if (has('ratrig_vaoc_probe_pin', null)) {
      parts.push(formatSection('raven_nozzle_probe', [
        ['pin', pin('ratrig_vaoc_probe_pin', null, '^')], ['x_offset', 37.5], ['y_offset', 0], ['z_offset', -7],
        ['speed', 3], ['lift_speed', 15], ['samples', 5], ['samples_drop', 1], ['sample_retract_dist', 3],
        ['samples_result', 'median'], ['samples_tolerance', 0.005], ['samples_tolerance_retries', 10],
      ]));
    }
  }

  // The bed thermistor sits on the main board, behind that board's pull-up (LDO Leviathan: 2200 Ω, Klipper assumes 4700);
  // without it the bed reads colder than it is and overheats.
  if (main.d.thermistorPullup) parts.push(formatSection('heater_bed', [['pullup_resistor', main.d.thermistorPullup]]));

  // Probe and mesh area.
  const probeId = x.hw.heads[0]?.probe;
  if (probeId) {
    const at = tbs[0] ? 0 : null;
    const all = part('z-probe', probeId);
    const secs = all.filter((s) => PROBE_SECTIONS.test(s.name));
    const dock = isDockProbe(x.files, probeId);
    if (!secs.length) throw new Error(`The library's probe file "${probeId}" has no probe section RavenOS can use`);
    // The maker's own port on this main board (e.g. Voron's on the Octopus Pro), when its pin names differ
    const own = (partMeta(x.files[`configuration/z-probe/${probeId}.cfg`] ?? '')?.boardPins as Record<string, Record<string, string>> | undefined)?.[x.boards.main];
    const { act, deact } = probeSteps(x.files, probeId);
    let off = { x: 0, y: 0 };
    for (const s of secs) {
      const o: [string, string][] = [];
      const done = new Set<string>();
      for (const [k, v] of Object.entries(s.options)) {
        if (/_gcode$/.test(k)) {
          // RatOS's macros stay out: our own lines, where the entry has its steps
          const g = k === 'activate_gcode' ? act : k === 'deactivate_gcode' ? deact : [];
          if (g.length && !done.has(k)) o.push([k, g.join('\n')]);
          done.add(k);
          continue;
        }
        if (k === 'serial' && (s.name === 'beacon' || s.name === 'mcu cartographer')) {
          const what = s.name === 'beacon' ? 'Beacon' : 'Cartographer';
          if (!x.probeSerial) throw new Error(`The ${what}'s serial isn't known yet (connect it and scan in the Toolheads step)`);
          o.push([k, x.probeSerial]);
          continue;
        }
        const pm = /^([!^~]*)([a-z0-9_]+_pin)$/.exec(v);
        if (pm) {
          // on the guide's map, the guide's probe takes the guide's pin (its modifiers too; the board's name for it
          // when it has one)
          if (at === null && s.name === 'probe' && k === 'pin' && x.guide?.probe?.part === probeId) {
            const g = guidePinName(x.guide.probe.pin, [pm[2]!], x.pins.main);
            const named = /^([!^~]*)([a-z0-9_]+_pin)$/.exec(g);
            o.push([k, named ? pin(named[2]!, null, named[1]) : g]);
            continue;
          }
          // only a pin name may be swapped for the maker's pin on this board (a main-board pin, its own modifiers)
          const mine = at === null ? own?.[`${s.name}.${k}`] : undefined;
          if (mine !== undefined && /^[!^~]*P[A-Z]\d{1,2}$/.test(mine)) {
            o.push([k, mine]);
            continue;
          }
          const where = at !== null && has(pm[2]!, at) ? at : null;
          o.push([k, pin(pm[2]!, where, pm[1])]);
          continue;
        }
        o.push([k, v]);
      }
      if (s.name === 'probe') {
        if (act.length && !done.has('activate_gcode')) o.push(['activate_gcode', act.join('\n')]);
        if (deact.length && !done.has('deactivate_gcode')) o.push(['deactivate_gcode', deact.join('\n')]);
      }
      if (['probe', 'bltouch', 'beacon', 'cartographer'].includes(s.name)) off = { x: +(s.options.x_offset ?? 0) || 0, y: +(s.options.y_offset ?? 0) || 0 };
      if (s.name === 'beacon') {
        const m = mesh(x, off);
        o.push(['contact_mesh_min', m.min.join(',')], ['contact_mesh_max', m.max.join(',')]);
      }
      parts.push(formatSection(s.name, o));
    }
    if (secs.some((s) => s.name === 'beacon')) {
      // levelling by nozzle touch checks its points against the bed (RavenOS klippy/extras/raven_probe.py)
      const b = bedSize(x);
      parts.push(formatSection('gcode_macro RavenOS', [['variable_bed_size', `[${b.x}, ${b.y}]`]]));
    }
    const m = mesh(x, off);
    const carto = secs.some((s) => s.name === 'cartographer');
    // Cartographer3D's Klipper setup: the scan model's zero reference at the middle of the bed, and Z homing with no
    // retract when Z homes on it (docs.cartographer3d.com, Klipper Setup). Z on a switch keeps the switch's retract
    // (Voron's guide: 3 mm, so the switch homes with two touches).
    const mid = carto ? bedSize(x) : null;
    parts.push(
      formatSection('bed_mesh', [
        ['mesh_min', m.min.join(',')],
        ['mesh_max', m.max.join(',')],
        ...(dock ? [['horizontal_move_z', DOCK_PROBE_TRAVEL_Z] as [string, number]] : []),
        ...(mid ? [['zero_reference_position', `${mid.x / 2},${mid.y / 2}`] as [string, string]] : []),
      ]),
    );
    if (carto && !x.zOnSwitch) parts.push(formatSection('stepper_z', [['homing_retract_dist', 0]]));
    if (dock) {
      // RavenOS klippy/extras/raven_dock_probe.py; the dock's position is the user's, in printer.cfg (Q238)
      parts.push('[raven_dock_probe]');
      // the lift: z_hop in a section, or in the entry's metadata
      const hop = all.find((s) => s.options.z_hop !== undefined)?.options.z_hop ?? partMeta(x.files[`configuration/z-probe/${probeId}.cfg`] ?? '')?.zHop;
      if (hop) parts.push(formatSection('gcode_macro RavenOS', [['variable_homing_z_hop', String(hop)]]));
    }
  }

  // Accelerometers: the toolboards' own (built in), the main board's / the Pi's when picked; resonance tester.
  const chips = new Set<string>();
  const accel = (choice: string | null, head: number): string | null => {
    if (!choice || choice === 'none') return null;
    if (choice === 'beacon') return 'beacon';
    if (choice === 'toolboard') return tbs[head] ? `${chipOf(tbs[head]!.d)} ${toolboardMcu(head)}` : null;
    if (choice === 'controlboard') return `${chipOf(main.d)} controlboard`;
    if (choice === 'sbc') return 'adxl345 rpi';
    throw new Error(`Unknown accelerometer choice "${choice}"`);
  };
  tbs.forEach((t, head) => {
    const s = t && spiSection(t.d, toolboardMcu(head));
    if (s) parts.push(s);
  });
  const h0 = x.hw.heads[0];
  const ax = h0 ? accel(h0.xAccelerometer, 0) : null;
  const ay = h0 ? accel(h0.yAccelerometer, 0) : null;
  for (const c of [ax, ay]) if (c) chips.add(c);
  if (chips.has(`${chipOf(main.d)} controlboard`)) parts.push(spiSection(main.d, 'controlboard', null)!);
  if (chips.has('adxl345 rpi')) parts.push(formatSection('adxl345 rpi', [['cs_pin', 'rpi:None']]));
  if (ax || ay) {
    const size = bedSize(x);
    const o: [string, string][] = [];
    if (ax && ax === ay) o.push(['accel_chip', ax]);
    else {
      if (ax) o.push(['accel_chip_x', ax]);
      if (ay) o.push(['accel_chip_y', ay]);
    }
    o.push(['probe_points', `${size.x / 2},${size.y / 2},20`]);
    parts.push(formatSection('resonance_tester', o));
  }

  // MCU temperatures and board extras (output pins, custom sensors such as the Orbitool's hotend power).
  const mainMcu = parseCfg(x.files[`configuration/boards/${main.folder}/config.cfg`] ?? '').some((s) => s.options.sensor_type === 'temperature_mcu');
  if (mainMcu) parts.push(formatSection(`temperature_sensor ${snake(main.d.name ?? x.boards.main)}`, [['sensor_type', 'temperature_mcu']]));
  parts.push(...extras(main.d, null, pin, has));
  const shared = new Set<string>();
  tbs.forEach((t, head) => {
    if (!t) return;
    const own = parseCfg(x.files[`configuration/boards/${t.folder}/toolboard-config.cfg`] ?? '').some((s) => s.options.sensor_type === 'temperature_mcu');
    if (t.d.hasMcuTempSensor || own)
      parts.push(formatSection(`temperature_sensor ${snake(t.d.name ?? t.folder)}_T${head}`, [['sensor_type', 'temperature_mcu'], ['sensor_mcu', toolboardMcu(head)]]));
    parts.push(...extras(t.d, head, pin, has, shared));
  });

  // Filament sensors (step 4): they call RavenOS/macros/filament.cfg.
  let mainSensor: number | null = null;
  x.hw.heads.forEach((h, head) => {
    const fs = h.filamentSensor;
    if (!fs) return;
    // A library entry carries its own wiring (Q523 L3).
    const own = accessoryOwn(x.files[`configuration/filament-sensors/${fs.id}/filament-sensor-definition.json`]).sensor;
    const kind = own ? { runout: own.runout, button: own.button ?? null } : SENSOR_WIRING[fs.id];
    if (!kind) throw new Error(`Unknown filament sensor "${fs.id}"`);
    // Only what the user picked: no board picked = nothing written (never a guessed main board).
    if (fs.connectedTo !== 'toolboard' && fs.connectedTo !== 'controlboard') throw new Error(`T${head}'s filament sensor: pick the board it is plugged into`);
    const onToolboard = fs.connectedTo === 'toolboard';
    if (onToolboard && !tbs[head]) throw new Error(`T${head}'s filament sensor is on a toolboard, but T${head} has none`);
    const at = onToolboard ? head : null;
    if (at === null) {
      if (mainSensor !== null) throw new Error(`The main board has one filament sensor input, used by T${mainSensor}; T${head}'s sensor needs its toolboard`);
      mainSensor = head;
    }
    parts.push(
      formatSection(`filament_switch_sensor toolhead_filament_sensor_t${head}`, [
        ['switch_pin', pin('filament_sensor_runout_pin', at, kind.runout)],
        ['pause_on_runout', 'False'],
        ['event_delay', '1.0'],
        ['runout_gcode', `_RAVEN_RUNOUT TOOLHEAD=${head}`],
        ['insert_gcode', `_RAVEN_INSERT TOOLHEAD=${head}`],
      ]),
    );
    if (kind.button !== null)
      parts.push(
        formatSection(`gcode_button filament_sensor_button_t${head}`, [
          ['pin', pin('filament_sensor_motion_pin', at, '^')],
          ['press_gcode', `_RAVEN_FILAMENT_BUTTON TOOLHEAD=${head}${kind.button === 'tangle' ? ' TANGLE=1' : ''}`],
        ]),
      );
  });

  if (missing.length) throw new Error(`These pins aren't on the chosen boards: ${[...new Set(missing)].join(', ')}`);
  return { path: 'RavenOS/printer/hardware.cfg', text: parts.join('\n\n') + '\n' };

  function mesh(i: HardwareInput, off: { x: number; y: number }) {
    const pdef = JSON.parse(i.files[`configuration/printers/${i.printer.id}/printer-definition.json`] ?? '{}') as { bedMargin?: { x?: [number, number]; y?: [number, number] } };
    const t = pdef.bedMargin ?? {};
    return meshArea(bedSize(i), { x: t.x ?? [0, 0], y: t.y ?? [0, 0] }, off);
  }
}

/** The bed size from the printer definition's sizes (V-Core "500" → 500 × 500). */
function bedSize(x: HardwareInput): { x: number; y: number } {
  const d = JSON.parse(x.files[`configuration/printers/${x.printer.id}/printer-definition.json`] ?? '{}') as { sizes?: Record<string, { x: number; y: number }> };
  const s = d.sizes?.[x.printer.size];
  if (s) return { x: s.x, y: s.y };
  const n = Number(x.printer.size);
  if (Number.isFinite(n) && n > 0) return { x: n, y: n };
  throw new Error(`Printer "${x.printer.id}" has no bed size for "${x.printer.size}"`);
}

/** What we read from a board's board-definition.json (data only). */
interface BoardDef {
  name?: string;
  thermistorPullup?: number;
  alternativePT1000Resistor?: number;
  hasMcuTempSensor?: boolean;
  invertPinLogic?: string[];
  hotendHeater?: { maxPower?: { value: number }; pwmCycleTime?: { value: number } };
  partCoolingFan?: { maxPower?: { value: number }; inputVoltagePwmCycleTime?: { value: number } };
  toolheadCoolingFan?: { maxPower?: { value: number }; inputVoltagePwmCycleTime?: { value: number } };
  ADXL345SPI?: Spi;
  LIS2DW?: Spi;
  outputPins?: { name: string; pin: string; value: number }[];
  customSections?: Record<string, { name: string; isPerToolhead?: boolean; parameters: Record<string, string | number> }>;
}
interface Spi {
  cs_pin: string;
  hardware?: { bus: string };
  software?: { sclk: string; mosi: string; miso: string };
  axesMap?: string;
}

const sec = (secs: CfgSection[], name: string): Record<string, string> => secs.find((s) => s.name === name)?.options ?? {};
/** RatOS-style name from a board name: "Octopus Pro H723 V1.1" → "Octopus_Pro_H723_V1.1". */
const snake = (s: string) => s.trim().replace(/\s+/g, '_');
const chipOf = (d: BoardDef) => (d.ADXL345SPI ? 'adxl345' : d.LIS2DW ? 'lis2dw' : 'adxl345');

/** A board's built-in accelerometer as a section (raw pins from its board definition), or null when it has none. */
function spiSection(d: BoardDef, label: string, mcu: string | null = label): string | null {
  const spi = d.ADXL345SPI ?? d.LIS2DW;
  if (!spi) return null;
  const p = (v: string) => (mcu ? `${mcu}:${v}` : v);
  const o: [string, string][] = [];
  if (spi.axesMap) o.push(['axes_map', spi.axesMap]);
  o.push(['cs_pin', p(spi.cs_pin)]);
  if (spi.hardware) o.push(['spi_bus', spi.hardware.bus]);
  else if (spi.software) o.push(['spi_software_sclk_pin', p(spi.software.sclk)], ['spi_software_mosi_pin', p(spi.software.mosi)], ['spi_software_miso_pin', p(spi.software.miso)]);
  return formatSection(`${chipOf(d)} ${label}`, o);
}

/** A board's output pins and custom sections; on a toolboard, names get _tN and pin names its MCU. */
function extras(d: BoardDef, head: number | null, pin: (n: string, h: number | null, m?: string) => string, has: (n: string, h: number | null) => boolean, shared = new Set<string>()): string[] {
  const out: string[] = [];
  const sfx = head === null ? '' : `_t${head}`;
  const pv = (v: string | number) => {
    if (typeof v !== 'string') return v;
    if (has(v, head)) return pin(v, head);
    return head === null ? v : /^(P[A-Z]\d|gpio)/.test(v) ? `${toolboardMcu(head)}:${v}` : v;
  };
  for (const o of d.outputPins ?? []) out.push(formatSection(`output_pin ${o.name}${sfx}`, [['pin', pv(o.pin)], ['value', o.value]]));
  for (const [type, c] of Object.entries(d.customSections ?? {})) {
    // Sections not per toolhead (a sensor scale) are written once.
    const perHead = c.isPerToolhead !== false;
    const name = perHead ? `${c.name}${sfx}` : c.name;
    if (!perHead) {
      if (shared.has(`${type} ${name}`)) continue;
      shared.add(`${type} ${name}`);
    }
    out.push(formatSection(`${type} ${name}`, Object.entries(c.parameters).map(([k, v]) => [k, k.endsWith('_pin') ? pv(v) : v])));
  }
  return out;
}
