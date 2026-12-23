// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Q334 (docs/design-printer-cfg-layout.md): printer.cfg's "YOUR PRINTER" block, laid out like RatOS's printer.cfg.
 * The lines a builder changes (motor directions, rotation distances, limits, homing speeds, safe distance, speed limits,
 * extruder rotation distance + pressure advance, print choices, PID, the Beacon note) are written here, live, and
 * RavenOS.cfg no longer has them, so nobody needs to touch RavenOS.cfg.
 *
 * Later saves, per line (Q345 = 1, Q344 = 1), with the file on the printer, what the app wrote last time and the new value:
 *   still what the app wrote  → the new value
 *   changed by the user        → theirs is kept, the Summary lists it ("Use Configurator's" puts ours back)
 *   deleted by the user        → stays deleted: written commented out (#key: value) so the next save still knows;
 *                                the Summary mentions it once, on the save after the delete
 *   lines the user added       → kept in their section
 * Printers saved before this layout: the same lines elsewhere in printer.cfg move into the block (their value wins).
 * An existing block is edited in place: comments, blank lines, macros and sections of yours stay as they are.
 */
export const BLOCK_MARKER = '### YOUR PRINTER';
const RULE = '#'.repeat(109);
export const BLOCK_HEAD = [
  RULE,
  BLOCK_MARKER,
  '### Written by the Configurator from your choices. Change any line here: the Configurator keeps your change on',
  '### the next save (its Summary lists it). A line you delete stays deleted. Pins and drivers are in RavenOS.cfg.',
  RULE,
];

/** gap = a blank line above it (groups in [gcode_macro RavenOS], as the user's printer.cfg). */
/** off: written commented, a placeholder for the user (Q461); once there (live or commented) it's never touched again. */
export interface BlockLine { key: string; value: string; note?: string; gap?: boolean; off?: boolean }
export interface BlockSection { name: string; lines: BlockLine[]; pre?: string[] }
/** 'gone': the part isn't on the printer any more (gone-parts.ts); key '' = its calibration in Klipper's SAVE_CONFIG block. */
export interface BlockNote { kind: 'kept' | 'deleted' | 'moved' | 'gone'; section: string; key: string; yours?: string; ours: string }
export const noteId = (n: Pick<BlockNote, 'section' | 'key'>) => `${n.section}/${n.key}`;

/** Lines only the app writes in the block (any other line there is the user's and is never removed). */
const CHOICE_KEYS = new Set(
  [true, false].flatMap((on) => printChoicesKeys(on)),
);
function printChoicesKeys(on: boolean): string[] {
  return printChoices({ idex: on, chamberFilter: on, beacon: on }).lines.map((l) => l.key);
}
const PID_KEYS = ['control', 'pid_kp', 'pid_ki', 'pid_kd'];
export const appKey = (sec: string, key: string) =>
  movesKey(sec, key) || (/^(extruder\d*|heater_bed)$/.test(sec) && PID_KEYS.includes(key)) || (sec === 'gcode_macro RavenOS' && CHOICE_KEYS.has(key));

/** Which lines of which RavenOS.cfg section move into the block (Q334, Q346). */
const MOVE: [RegExp, string[]][] = [
  [/^printer$/, ['max_velocity', 'max_accel', 'max_z_velocity', 'max_z_accel']],
  [/^stepper_[xy]$/, ['dir_pin', 'rotation_distance', 'homing_speed', 'position_min', 'position_max', 'position_endstop']],
  [/^dual_carriage$/, ['dir_pin', 'rotation_distance', 'homing_speed', 'position_min', 'position_max', 'position_endstop', 'safe_distance']],
  [/^stepper_z$/, ['dir_pin', 'rotation_distance', 'homing_speed', 'position_min', 'position_max', 'position_endstop']],
  [/^stepper_([xy]\d|z\d)$/, ['dir_pin', 'rotation_distance']],
  [/^extruder\d*$/, ['dir_pin', 'rotation_distance', 'pressure_advance']],
];
const movesKey = (section: string, key: string) => MOVE.some(([re, keys]) => re.test(section) && keys.includes(key));

function note(section: string, key: string, value: string): string | undefined {
  if (key === 'dir_pin') return value.replace(/^\^/, '').startsWith('!') ? 'remove ! to reverse this motor' : 'add ! in front of the pin to reverse this motor';
  if (key === 'rotation_distance') {
    if (/^extruder/.test(section)) return 'mm of filament per motor turn: calibrate for your extruder';
    if (/^stepper_z/.test(section)) return 'mm per motor turn: 4 = TR8x4 lead screw, 8 = TR8x8';
    return 'mm per motor turn: 40 = 20-tooth GT2 pulley, 32 = 16-tooth';
  }
  if (key === 'pressure_advance') return 'tune it: klipper3d.org/Pressure_Advance.html';
  if (key === 'safe_distance') return 'closest the two toolheads may get (mm)';
  return undefined;
}

const stripInline = (v: string) => v.replace(/\s+[#;].*$/, '').trim();
const KV = /^([A-Za-z_][A-Za-z0-9_]*)\s*[:=]\s*(.*)$/;
const HEAD = /^\[([^\]]+)\]/;

/**
 * Takes the block's lines out of RavenOS.cfg (later lines win, as in Klipper). A section left with no options goes too.
 * Returns RavenOS.cfg without them and the block's sections in RavenOS.cfg's order.
 */
export function pullBlockLines(ravenos: string): { ravenos: string; sections: BlockSection[] } {
  const found = new Map<string, Map<string, string>>();
  const out: string[] = [];
  let sec = '';
  for (const raw of ravenos.split('\n')) {
    const h = HEAD.exec(raw);
    if (h) sec = h[1]!.trim().replace(/\s+/g, ' ');
    const kv = !h && !/^\s/.test(raw) ? KV.exec(raw) : null;
    if (kv && movesKey(sec, kv[1]!.toLowerCase())) {
      if (!found.has(sec)) found.set(sec, new Map());
      found.get(sec)!.set(kv[1]!.toLowerCase(), stripInline(kv[2]!));
      continue;
    }
    out.push(raw);
  }
  // sections left empty by the move (only a header, then blank lines up to the next section/banner/end); a section
  // that was empty to begin with ([raven_dock_probe]) is a module switched on by its header and stays
  const kept: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const h = HEAD.exec(out[i]!);
    if (h && !/^\[include\s/.test(out[i]!) && found.has(h[1]!.trim().replace(/\s+/g, ' '))) {
      let j = i + 1;
      while (j < out.length && out[j]!.trim() === '') j++;
      if (j >= out.length || HEAD.test(out[j]!) || /^#{3,}/.test(out[j]!)) {
        i = j - 1;
        continue;
      }
    }
    kept.push(out[i]!);
  }
  // in MOVE's order (RatOS's: direction, rotation distance, homing speed, min, max, endstop)
  const rank = (name: string, key: string) => MOVE.find(([re]) => re.test(name))?.[1].indexOf(key) ?? 0;
  const sections = [...found].map(([name, m]) => ({
    name,
    lines: [...m].sort(([a], [b]) => rank(name, a) - rank(name, b)).map(([key, value]) => ({ key, value, note: note(name, key, value) })),
  }));
  return { ravenos: kept.join('\n').replace(/\n{3,}/g, '\n\n'), sections };
}

/**
 * Q343: print choices as RatOS's printer templates write them, but parking always at the back (user 2026-12-12).
 * RatOS's IDEX templates use relative extrusion; a chamber filter and a Beacon add their lines.
 */
export function printChoices(o: { idex: boolean; chamberFilter: boolean; beacon: boolean }): BlockSection {
  const l = (key: string, value: string, n?: string, gap?: boolean): BlockLine => ({ key: `variable_${key}`, value, ...(n ? { note: n } : {}), ...(gap ? { gap } : {}) });
  const lines = [
    l('relative_extrusion', o.idex ? 'True' : 'False', 'True = the slicer sends relative E (M83)'),
    l('preheat_extruder', 'True', 'warm the nozzle while the bed heats'),
    l('calibrate_bed_mesh', 'True', 'False = load the saved "ravenos" mesh'),
    l('nozzle_priming', '"primeblob"', 'primeblob | primeline | False'),
    l('start_print_park_in', '"back"', 'back | front | center'),
    l('start_print_park_z_height', '50'),
    l('end_print_park_in', '"back"', 'back | front | center'),
    l('pause_print_park_in', '"back"', 'back | front | center'),
  ];
  if (o.chamberFilter) {
    lines.push(
      l('chamber_filter_enable', 'True', 'the print start/end switch the filter', true),
      l('chamber_filter_speed', '1.0'),
      l('chamber_filter_disable_speed', '1.0', 'speed after the print'),
      l('chamber_filter_enable_at', '"after_print_start"', 'before_print_start | after_print_start | print_end'),
      l('chamber_filter_disable_period', '300', 'seconds after the print ends'),
      l('chamber_filter_disable_bed_temp', '0', 'wait for this bed temperature first (0 = no wait)'),
    );
  }
  if (o.beacon) lines.push(l('beacon_scan_compensation_enable', 'False', 'True = use the scan compensation mesh', true));
  lines.push(l('nozzle_wipe_enable', 'False', 'True = nozzle brush; uncomment and fill in the brush block below first', true));
  // Q461 (user 2026-12-16): a placeholder; RavenOS loads the profile at print start (macros/print.cfg _RAVEN_SKEW)
  lines.push({ ...l('skew_profile', '"my_skew"', 'un-comment with the name of your saved skew profile (SKEW_PROFILE SAVE=...)', true), off: true });
  return { name: 'gcode_macro RavenOS', lines };
}

/** First line of the commented nozzle brush block (macros/brush.cfg, docs/design-nozzle-brush.md). */
export const BRUSH_HEAD = '# NOZZLE BRUSH (optional): un-comment the section and its lines, replace every "?" with your value, then';
/** Earlier first lines of the brush block (2026-12-14, None placeholders): a block with one of them is already there. */
export const BRUSH_HEAD_OLD = ['# NOZZLE BRUSH (optional): un-comment the section and its lines, replace every None with your value, then'];

/**
 * The nozzle brush block, commented out (user 2026-12-14): the user un-comments it to use it. Every position is "?"
 * (Q405, user 2026-12-14: a placeholder, never a real number someone might use as it is): with the switch on and a value left "?", START_PRINT stops before anything moves.
 */
export function brushTemplate(idex: boolean, pad = 32): string[] {
  const v = (key: string, value: string, n?: string) => (n ? `${`#variable_${key}: ${value}`.padEnd(pad)}# ${n}` : `#variable_${key}: ${value}`);
  return [
    BRUSH_HEAD,
    '# set variable_nozzle_wipe_enable: True above. Positions are the printer\'s own coordinates (no tool offset). With a',
    '# value left "?", START_PRINT stops before anything moves. NOZZLE_WIPE wipes by hand.',
    '#[gcode_macro _RAVEN_WIPE_CONFIG]',
    v('scrub_pattern', '\"?\"', '"x", "y" or "zigzag"'),
    v('t0_x_start', '\"?\"', 'T0: X where the wipe starts'),
    v('t0_x_end', '\"?\"', 'T0: X where the wipe ends'),
    v('t0_y_start', '\"?\"', 'T0: Y where the wipe starts'),
    v('t0_y_end', '\"?\"', 'T0: Y where the wipe ends (same as y_start for "x")'),
    ...(idex
      ? [v('t1_x_start', '\"?\"', 'T1: the same for the right tool'), v('t1_x_end', '\"?\"'), v('t1_y_start', '\"?\"'), v('t1_y_end', '\"?\"')]
      : []),
    v('z_safe_height', '\"?\"', 'Z to and from the brush'),
    v('z_scrub_height', '\"?\"', 'Z while wiping'),
    v('scrub_speed', '\"?\"', 'mm/min, used as entered'),
    v('scrub_temp', '150', '°C nozzle temperature for the wipe'),
    v('scrub_count', '10', 'passes over the brush'),
  ];
}

/** First line of the commented chamber heater block (macros/chamber-heater.cfg, docs/design-chamber-heater.md). */
export const CHAMBER_HEAD = '# CHAMBER HEATER (optional): un-comment these lines to heat the chamber when the slicer sends CHAMBER_TEMP.';
/** Earlier first line (2026-12-14, with the hardware sections): a block that still starts with it is already there. */
export const CHAMBER_HEAD_OLD = ['# CHAMBER HEATER (optional): un-comment the sections your heater needs and replace every "?" with your value.'];

/**
 * The chamber heater block, commented out (Q411–Q416, user 2026-12-14), above the brush block (user 2026-12-14:
 * everything above it is RavenOS). Only the choices (user 2026-12-14: "in RatOS I only had these variables, the rest
 * was handled by RatOS"): RatOS's names and defaults with the switch on, so un-commenting switches it on. The heater's
 * own sections are the user's, as in RatOS. The warning sits with them (Q415).
 */
export function chamberTemplate(): string[] {
  const c = (line: string, n?: string) => (n ? `${`#${line}`.padEnd(58)}# ${n}` : `#${line}`);
  return [
    CHAMBER_HEAD,
    '# WARNING: a chamber heater can start a fire. Its wiring, fusing, thermal protection and safety are your own job:',
    '# RavenOS adds no checks of its own. Never leave a heating chamber unattended.',
    '#[gcode_macro RavenOS]',
    c('variable_chamber_heater_enable: True', 'Enable/disable chamber heater control'),
    c('variable_chamber_heater_bed_temp: 115', 'Bed temperature during chamber preheating (°C)'),
    c('variable_chamber_heater_preheating_temp: 150', 'Generic heater temperature for chamber preheating (°C)'),
    c('variable_chamber_heater_heating_temp_offset: 25', 'Temperature offset for generic heater while printing (°C)'),
    c('variable_chamber_heater_control_external_heater: False', 'Enable automatic control for external heater devices'),
    c('variable_chamber_heater_air_circulation_enable: True', 'Use part cooling for air circulation during preheating'),
    c('variable_chamber_heater_air_circulation_fan_speed: 0.35', 'Part cooling fan speed for air circulation (0.0-1.0)'),
    c('variable_chamber_heater_air_circulation_y_pos: 0', 'Toolhead Y-position for air circulation'),
    c('variable_chamber_heater_air_circulation_z_pos: 100', 'Toolhead Z-position for air circulation'),
    c('variable_chamber_heater_extra_fan_speed: 1.0', 'Extra chamber heater fan speed (0.0-1.0)'),
    c('variable_chamber_heater_filter_fan_speed: 1.0', 'Filter fan speed for air circulation (0.0-1.0)'),
  ];
}

/** First line of the commented printer LED block (Q456–Q460, docs/design-toolhead-led.md). */
export const LED_HEAD = '# PRINTER LED (optional): un-comment the section to light an LED strip in RavenOS\'s status colours (macros/led.cfg).';

/** RavenOS's status colours (RavenOS macros/settings.cfg, Q459 standby orange). */
const LED_COLOURS: [string, string, string][] = [
  ['action', '0.0,1.0,1.0', 'print start, pause, loading, calibrating'],
  ['success', '0.0,1.0,0.0', 'filament loaded or unloaded'],
  ['error', '1.0,0.0,1.0', 'runout, tangle, print stopped by an error'],
  ['on', '1.0,1.0,1.0', 'printing, homing'],
  ['off', '0.0,0.0,1.0', 'tool not used (any more) in this print'],
  ['standby', '1.0,0.5,0.0', 'idle, motors off, tool waiting at standby temperature'],
  ['heating', '1.0,0.0,0.0', 'for your own steps (_RAVEN_LED STATUS=heating)'],
  ['cooling', '0.0,0.0,1.0', 'for your own steps (_RAVEN_LED STATUS=cooling)'],
];

/**
 * The printer LED block, commented out (Q456 = 2, user 2026-12-16): one strip for the whole printer, [neopixel
 * PRINTER_LED] (Q460). Not IDEX: on the main board's RGB header (`rgbHeader`, RatOS's ratrig_vaoc_led_pin, e.g. PB0 on
 * the Octopus); IDEX, or a board without that header: "?", the VAOC light uses the header (Q457). Strip length, colour
 * order and start colour: the user's (2026-12-16).
 */
export function ledTemplate(rgbHeader: string | null): string[] {
  const c = (line: string, n?: string) => (n ? `${`#${line}`.padEnd(32)}# ${n}` : `#${line}`);
  return [
    LED_HEAD,
    '#[neopixel PRINTER_LED]',
    rgbHeader
      ? c(`pin: ${rgbHeader}`, 'the main board\'s RGB header')
      : c('pin: ?', 'a free pin, e.g. Octopus: EXP2 connector, GND - 5V - PE15'),
    c('chain_count: 20', 'number of LEDs on the strip'),
    c('color_order: GRB'),
    c('initial_red: 0.0235'),
    c('initial_green: 0.749'),
    c('initial_blue: 0'),
    '# Status colours (red, green, blue, 0 to 1; Q458): un-comment to change them.',
    '#[gcode_macro RavenOS]',
    ...LED_COLOURS.map(([k, v, n]) => `${`#variable_led_status_${k}: ${v}`.padEnd(45)}# ${n}`),
  ];
}

/** First line of the CPAP pin block (C17, docs/design-cpap-part-fan.md). */
export const CPAP_HEAD = '# CPAP BLOWER: the main board pin each blower\'s driver gets its speed signal from. RavenOS filled in your board\'s';
const CPAP_NOTE = [CPAP_HEAD, '# fan ports: check them against your wiring and change the pin here if yours is wired to another one.'];
/** A toolhead's blower: its default pin (null = no free port), its port even when taken; the fan's section name and Klipper options. */
export interface CpapPin { head: number; pin: string | null; port: string | null; section: string; options: [string, string | number][]; /** The default pin a save with the fans on the other ports wrote (the guide's fan swap on or off). */ was?: string }

/** One toolhead's lines: live with its default pin, else commented out with the whole fan, so Klipper still starts (Q619). */
function cpapLines(c: CpapPin): string[] {
  const name = `cpap_pin_t${c.head}`;
  const pins = [`[board_pins cpap_t${c.head}]`, `aliases: ${name}=${c.pin ?? '?'}`];
  if (c.pin) return pins;
  return [
    `# T${c.head}: no free fan port on your board. Uncomment these lines and put in the pin the blower is wired to.`,
    ...[...pins, `[${c.section}]`, `pin: ${name}`, ...c.options.map(([k, v]) => `${k}: ${v}`)].map((l) => `#${l}`),
  ];
}

/**
 * C17 (Q426) + Q619 (user 2026-12-20): RavenOS.cfg's part fan says `pin: cpap_pin_tN`, these Klipper pin names say which
 * pin that is: the board's own fan ports by default, the user changes them here.
 */
export function cpapTemplate(pins: CpapPin[]): string[] {
  return [...CPAP_NOTE, ...pins.flatMap((c, i) => [...(i ? [''] : []), ...cpapLines(c)])];
}

const CPAP_ALIAS = /^(#?)\s*aliases\s*[:=].*\bcpap_pin_t(?:\d)/;
/** A CPAP pin line is there already (live or commented), whatever the comment above it says now. */
export const hasCpapPins = (text: string): boolean => text.split('\n').some((l) => CPAP_ALIAS.test(l));
/** The toolheads with a live cpap_pin_tN=<pin> in a printer.cfg. */
export function cpapLive(top: string): number[] {
  return top.split('\n').filter((l) => CPAP_ALIAS.test(l) && !l.startsWith('#')).flatMap((l) => [...l.split(/\s#/)[0]!.matchAll(/\bcpap_pin_t(\d)\s*=\s*[^\s,?]/g)].map((m) => Number(m[1])));
}

/**
 * Brings the CPAP lines the app wrote itself up to date, before the block is merged: a "?" nobody filled in gets the
 * default pin, a default pin another fan now sits on is commented out again, a newly picked blower is added. A default
 * pin the app wrote with the fans on the other ports (`was`, the guide's fan swap; unchanged since `lastTop`) moves to
 * today's default. Pins the user filled in, changed or commented out stay. Nothing there yet = untouched (the block is
 * then added as a whole).
 */
export function updateCpap(region: string, pins: CpapPin[], lastTop: string | null = null): string {
  if (!pins.length) return region;
  const L = region.split('\n');
  const at = (want: string[], lines = L) => lines.findIndex((_, i) => want.every((w, j) => lines[i + j] === w));
  const last = lastTop?.split('\n') ?? [];
  // the first version's block (until 2026-12-20): both names on one commented line, all "?"
  const old = L.findIndex((l, i) => l === '#[board_pins cpap]' && /^#aliases: cpap_pin_t\d=\?(, cpap_pin_t\d=\?)*$/.test(L[i + 1] ?? ''));
  if (old >= 0) {
    const note = L.findIndex((l) => /^# CPAP BLOWER: un-?comment the two lines below/.test(l));
    L.splice(old, 2, ...pins.flatMap((c, i) => [...(i ? [''] : []), ...cpapLines(c)]));
    if (note >= 0 && note < old && /^# \(see your board's pinout/.test(L[note + 1] ?? '')) L.splice(note, 2, ...CPAP_NOTE);
  }
  for (const c of pins) {
    const now = cpapLines(c);
    if (at(now) >= 0) continue;
    const was = cpapLines({ ...c, pin: c.pin ? null : c.port });
    const i = at(was);
    if (i >= 0) {
      L.splice(i, was.length, ...now);
      continue;
    }
    if (!c.pin || !c.was || c.was === c.pin) continue;
    const before = cpapLines({ ...c, pin: c.was });
    const j = at(before);
    if (j >= 0 && at(before, last) >= 0) L.splice(j, before.length, ...now);
  }
  const named = (h: number) => L.some((l) => CPAP_ALIAS.test(l) && l.includes(`cpap_pin_t${h}`));
  const lastAlias = L.reduce((n, l, i) => (CPAP_ALIAS.test(l) ? i : n), -1);
  const add = pins.filter((c) => !named(c.head));
  if (lastAlias >= 0 && add.length) {
    let end = lastAlias + 1;
    while (end < L.length && L[end]!.trim() && !HEAD.test(L[end]!)) end++;
    L.splice(end, 0, ...add.flatMap((c) => ['', ...cpapLines(c)]));
  }
  return L.join('\n');
}

/**
 * The merge base keeps the app's own default CPAP pin where yours stays (as it keeps the Configurator's value for any
 * line you changed), so the next save knows the pin as yours: updateCpap only moves a pin the app wrote.
 */
export function cpapBase(base: string, pins: CpapPin[]): string {
  return pins.reduce((t, c) => (c.pin ? t.replace(new RegExp(`^(\\[board_pins cpap_t${c.head}\\]\\naliases: cpap_pin_t${c.head}=).*$`, 'm'), `$1${c.pin}`) : t), base);
}

/**
 * A group banner (docs/design-printer-cfg-sections.md, the user's reference printer.cfg 2026-12-16): three lines, the title
 * placed as in the reference; a title the reference doesn't have is centred the same way.
 */
const BANNER_PAD: Record<string, number> = {
  'RAVENOS CHAMBER FILTER': 37, 'CHAMBER HEATER': 43, 'PRINTER LED': 45, 'RAVENOS BEACON': 41, 'RAVENOS SKEW CALIBRATION': 35,
  'NOZZLE BRUSH': 42, 'PRINTER SETTINGS': 40, 'STEPPER MOTORS X, Y, Z': 37, EXTRUDERS: 47, 'HEATER BED': 46,
  'NEOPIXEL (RGB) LED': 45,
};
export const banner = (title: string): string[] => [RULE, `#${' '.repeat(BANNER_PAD[title] ?? Math.max(1, 48 - Math.floor(title.length / 2)))}${title}`, RULE];

const CHAMBER_NOTE = [
  '# CHAMBER HEATER (optional): uncomment these lines to heat the chamber when the slicer sends CHAMBER_TEMP.',
  '# WARNING: a chamber heater can start a fire. Its wiring, fusing, thermal protection and safety are your own job:',
  '# RavenOS adds no checks of its own. Never leave a heating chamber unattended.',
];
const LED_NOTE = [
  '# PRINTER LED (optional): uncomment the section to light an LED strip in RavenOS\'s status colours (macros/led.cfg).',
  '# Status colours (red, green, blue, 0 to 1; Q458): uncomment to change them.',
];
const BRUSH_NOTE = [
  '# NOZZLE BRUSH (optional): uncomment the section and its lines, replace every "?" with your value, then',
  '# set variable_nozzle_wipe_enable below to True. Positions are the printer\'s own coordinates (no tool offset).',
];
/** Which banner a section of the block goes under, in the file's order (sections not listed get a banner of their own). */
const GROUPS: [string, RegExp][] = [
  ['PRINTER SETTINGS', /^printer$/],
  ['STEPPER MOTORS X, Y, Z', /^(stepper_\w+|dual_carriage)$/],
  ['EXTRUDERS', /^extruder\d*$/],
  ['HEATER BED', /^heater_bed$/],
];

export interface LayoutOpts { idex: boolean; rgbHeader: string | null; cpap: CpapPin[]; tail: string[] }

/**
 * A new printer's YOUR PRINTER block, laid out as the user's reference printer.cfg (2026-12-16, Q464–Q467): all RavenOS
 * variables first in one [gcode_macro RavenOS] section, every group under a banner saying what it is, a NOTE where one
 * is needed, the Beacon note last. Files already on a printer are not re-laid (Q466): mergeBlock edits them in place.
 */
export function freshLayout(sections: BlockSection[], o: LayoutOpts): string {
  const out: string[] = [];
  const group = (title: string, note: [string, string[]] | null, body: string[]) =>
    out.push('', ...banner(title), ...(note ? [note[0], ...note[1]] : []), '', ...body);
  const line = (l: BlockLine) => renderLine(l, !!l.off);
  const rv = sections.find((s) => s.name === 'gcode_macro RavenOS')?.lines ?? [];
  const pick = (re: RegExp) => rv.filter((l) => re.test(l.key)).map(line);
  const own = /^variable_(chamber_filter_|beacon_|skew_profile|nozzle_wipe_enable)/;
  out.push('[gcode_macro RavenOS]', ...rv.filter((l) => !own.test(l.key)).map(line));
  const filter = pick(/^variable_chamber_filter_/);
  if (filter.length) group('RAVENOS CHAMBER FILTER', null, filter);
  group('CHAMBER HEATER', ['# NOTES!', CHAMBER_NOTE], chamberTemplate().filter((l) => l.startsWith('#variable_')));
  const led = ledTemplate(o.idex ? null : o.rgbHeader);
  group('PRINTER LED', ['# NOTE!', LED_NOTE], led.filter((l) => l.startsWith('#variable_')));
  const beacon = pick(/^variable_beacon_/);
  if (beacon.length) group('RAVENOS BEACON', null, beacon);
  const skew = pick(/^variable_skew_profile$/);
  if (skew.length) group('RAVENOS SKEW CALIBRATION', null, skew);
  group('NOZZLE BRUSH', ['# NOTE!', BRUSH_NOTE], [...pick(/^variable_nozzle_wipe_enable$/), '', ...brushTemplate(o.idex, 33).slice(3)]);
  const rest = sections.filter((s) => s.name !== 'gcode_macro RavenOS');
  const sec = (s: BlockSection) => [...(s.pre ?? []), `[${s.name}]`, ...s.lines.map(line)];
  const join = (ss: BlockSection[]) => ss.flatMap((s, i) => [...(i ? [''] : []), ...sec(s)]);
  for (const [title, re] of GROUPS) {
    const ss = rest.filter((s) => re.test(s.name));
    if (ss.length) group(title, null, join(ss));
  }
  for (const s of rest.filter((s) => !GROUPS.some(([, re]) => re.test(s.name)))) group(s.name.toUpperCase(), null, sec(s));
  if (o.cpap.length) {
    const c = cpapTemplate(o.cpap);
    group('CPAP BLOWER', ['# NOTE!', c.slice(0, CPAP_NOTE.length)], c.slice(CPAP_NOTE.length));
  }
  group('NEOPIXEL (RGB) LED', null, led.slice(1, led.findIndex((l) => l.startsWith('#initial_blue')) + 1));
  if (o.tail.length) out.push('', ...o.tail);
  return out.join('\n');
}

/** A commented block is recognised by its name, the first line up to ":" (wording changes, "?"/None, banners don't matter). */
const headKey = (line: string) => line.split(':')[0]!.trim();

/** The old layout's marker (before 2026-12-12): read when found, never written again. */
export const OLD_USER_MARKER = '### YOUR OWN LINES';
const AUTOSAVE_LINE = /^#\*# <-+ SAVE_CONFIG -+>/;

/**
 * The block region of a printer.cfg: the lines after the YOUR PRINTER heading, up to an old layout's YOUR OWN LINES
 * heading, Klipper's SAVE_CONFIG block or the end. null = no block.
 */
export function blockRegion(top: string): string | null {
  const lines = top.split('\n');
  const b = lines.findIndex((l) => l.trim() === BLOCK_MARKER);
  if (b < 0) return null;
  let start = b + 1;
  while (lines[start]?.startsWith('### ')) start++;
  if (/^#{3,}$/.test(lines[start]?.trim() ?? '')) start++;
  let end = lines.findIndex((l, i) => i > b && (l.trim() === OLD_USER_MARKER || AUTOSAVE_LINE.test(l)));
  if (end < 0) end = lines.length;
  else if (lines[end]!.trim() === OLD_USER_MARKER && /^#{3,}$/.test(lines[end - 1]?.trim() ?? '')) end--;
  return lines.slice(start, end).join('\n');
}

/**
 * The merge base to remember after a save: the written printer.cfg with the Configurator's own value on every line the
 * user kept ("kept" / "moved" notes). Remembering the written text itself made a kept value look like the app's on the
 * next save, so the save after that put the app's value back (2026-12-21, the 500's position_max 543.65 → 533.65).
 */
export function mergeBase(top: string, notes: BlockNote[]): string {
  const region = blockRegion(top);
  const keep = notes.filter((n) => (n.kind === 'kept' || n.kind === 'moved') && n.yours !== undefined && n.yours !== n.ours);
  if (region === null || !keep.length) return top;
  const at = top.indexOf(region, top.indexOf(BLOCK_MARKER));
  if (at < 0) return top;
  const L = region.split('\n');
  for (const n of keep) {
    const i = findLine(L, n.section, keyRe(n.key));
    if (i >= 0) L[i] = L[i]!.replace(/^([A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*)(.*?)(\s+[#;].*)?$/, (_m, a: string, _v: string, c?: string) => `${a}${n.ours}${c ?? ''}`);
  }
  return top.slice(0, at) + L.join('\n') + top.slice(at + region.length);
}

const SENSOR_PIN: [RegExp, string][] = [
  [/^filament_switch_sensor toolhead_filament_sensor_t\d+$/, 'switch_pin'],
  [/^gcode_button filament_sensor_button_t\d+$/, 'pin'],
];
/**
 * The filament sensor pins are in RavenOS.cfg with the rest of the sensor (user 2026-12-19, Q465 undone). From 2026-12-16
 * until then the app wrote them in the block: those lines leave it, with their section and banner when nothing else is
 * left there. A pin you changed stays (the Summary lists it; "Use Configurator's" takes it out).
 */
export function dropSensorPins(region: string, ravenos: string, last: string | null, useOurs: string[] = []): { region: string; notes: BlockNote[] } {
  const notes: BlockNote[] = [];
  const now = parseBlock(ravenos);
  const lastRegion = last === null ? null : blockRegion(last);
  const wrote = lastRegion === null ? null : parseBlock(lastRegion);
  const L = region.split('\n');
  const S = sectionsOf(L);
  const gone = new Set<number>();
  const touched = new Set<string>();
  L.forEach((raw, i) => {
    const key = SENSOR_PIN.find(([re]) => re.test(S[i]!))?.[1];
    const kv = key && !HEAD.test(raw) ? KV.exec(raw) : null;
    if (!kv || kv[1]!.toLowerCase() !== key) return;
    const sec = S[i]!;
    const v = stripInline(kv[2]!);
    const ours = now.live.get(sec)?.get(key);
    if (v === ours || v === wrote?.live.get(sec)?.get(key) || (ours !== undefined && useOurs.includes(noteId({ section: sec, key })))) {
      gone.add(i);
      touched.add(sec);
    } else if (ours !== undefined) notes.push({ kind: 'kept', section: sec, key, yours: v, ours });
  });
  if (!gone.size) return { region, notes };
  const blank = (i: number) => gone.has(i) || !L[i]!.trim();
  // from line i on: only blank lines up to the next section, banner or the end
  const emptyFrom = (i: number) => {
    while (i < L.length && blank(i)) i++;
    return i >= L.length || HEAD.test(L[i]!) || L[i] === RULE ? i : -1;
  };
  for (let i = 0; i < L.length; i++) {
    if (!HEAD.test(L[i]!) || !touched.has(S[i]!)) continue;
    const end = emptyFrom(i + 1);
    if (end >= 0) for (let j = i; j < end; j++) gone.add(j);
  }
  const b = L.findIndex((l, i) => /^#\s+FILAMENT SENSOR$/.test(l) && L[i - 1] === RULE && L[i + 1] === RULE);
  if (b >= 0) {
    const end = emptyFrom(b + 2);
    if (end >= 0 && (end >= L.length || L[end] === RULE)) for (let j = b - 1; j < end; j++) gone.add(j);
  }
  return { region: L.filter((_, i) => !gone.has(i)).join('\n'), notes };
}

interface Parsed { order: string[]; live: Map<string, Map<string, string>>; commented: Map<string, Set<string>> }
function parseBlock(text: string): Parsed {
  const p: Parsed = { order: [], live: new Map(), commented: new Map() };
  let sec = '';
  for (const raw of text.split('\n')) {
    const h = HEAD.exec(raw);
    if (h) {
      sec = h[1]!.trim().replace(/\s+/g, ' ');
      if (!p.order.includes(sec)) p.order.push(sec);
      continue;
    }
    if (!sec || /^\s/.test(raw)) continue;
    const c = /^[#;]\s*([A-Za-z_][A-Za-z0-9_]*)\s*[:=]/.exec(raw);
    if (c) {
      if (!p.commented.has(sec)) p.commented.set(sec, new Set());
      p.commented.get(sec)!.add(c[1]!.toLowerCase());
      continue;
    }
    const kv = KV.exec(raw);
    if (!kv) continue;
    if (!p.live.has(sec)) p.live.set(sec, new Map());
    p.live.get(sec)!.set(kv[1]!.toLowerCase(), stripInline(kv[2]!));
  }
  return p;
}

/** Live lines of the given (section, key) pairs taken out of the user's part; their values returned. */
function takeFromUserPart(user: string, wanted: (s: string, k: string) => boolean): { user: string; taken: Map<string, string> } {
  const taken = new Map<string, string>();
  const out: string[] = [];
  let sec = '';
  for (const raw of user.split('\n')) {
    const h = HEAD.exec(raw);
    if (h) sec = h[1]!.trim().replace(/\s+/g, ' ');
    const kv = !h && sec && !/^\s/.test(raw) ? KV.exec(raw) : null;
    if (kv && wanted(sec, kv[1]!.toLowerCase())) {
      taken.set(`${sec}/${kv[1]!.toLowerCase()}`, stripInline(kv[2]!));
      continue;
    }
    out.push(raw);
  }
  if (!taken.size) return { user, taken };
  // a section header left with nothing but blank lines, and the comment lines right above it, go too
  const res: string[] = [];
  for (let i = 0; i < out.length; i++) {
    if (HEAD.test(out[i]!) && !/^\[include\s/.test(out[i]!)) {
      let j = i + 1;
      while (j < out.length && out[j]!.trim() === '') j++;
      if (j >= out.length || HEAD.test(out[j]!) || out[j]!.startsWith('#')) {
        while (res.length && res[res.length - 1]!.startsWith('#') && !/^#\*#/.test(res[res.length - 1]!)) res.pop();
        continue;
      }
    }
    res.push(out[i]!);
  }
  return { user: res.join('\n').replace(/\n{3,}/g, '\n\n'), taken };
}

const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s.padEnd(n));
const renderLine = (l: BlockLine, off = false) => {
  const line = `${off ? '#' : ''}${l.key}: ${l.value}`;
  return l.note && (!off || l.off) ? `${pad(line, 40)}# ${l.note}` : line;
};
function render(sections: BlockSection[], commentedOut: Set<string>): string {
  const parts = sections.map((s) => [...(s.pre ?? []), `[${s.name}]`, ...s.lines.flatMap((l) => [...(l.gap ? [''] : []), renderLine(l, !!l.off || commentedOut.has(`${s.name}/${l.key}`))])].join('\n'));
  return parts.join('\n\n');
}

/** The section each line sits in ('' before the first header). */
function sectionsOf(L: string[]): string[] {
  let sec = '';
  return L.map((raw) => {
    const h = HEAD.exec(raw);
    if (h) sec = h[1]!.trim().replace(/\s+/g, ' ');
    return sec;
  });
}
const keyRe = (key: string) => new RegExp(`^${key}\\s*[:=]`, 'i');
const offRe = (key: string) => new RegExp(`^[#;]\\s*${key}\\s*[:=]`, 'i');
/** Last line index of (section, key) matching `re`, or -1. */
function findLine(L: string[], sec: string, re: RegExp): number {
  const S = sectionsOf(L);
  for (let i = L.length - 1; i >= 0; i--) if (S[i] === sec && !HEAD.test(L[i]!) && re.test(L[i]!)) return i;
  return -1;
}
/** Where a new line of `sec` goes: after the last non-blank line of its last header's section; -1 = no such section. */
function insertPoint(L: string[], sec: string): number {
  const S = sectionsOf(L);
  let h = -1;
  for (let i = 0; i < L.length; i++) if (HEAD.test(L[i]!) && S[i] === sec) h = i;
  if (h < 0) return -1;
  let j = h + 1;
  while (j < L.length && !HEAD.test(L[j]!)) j++;
  while (j - 1 > h && L[j - 1]!.trim() === '') j--;
  return j;
}

export interface BlockInput {
  /** The block as the app wants it now (gen). */
  sections: BlockSection[];
  /** Free comment lines after the sections (e.g. the Beacon note). */
  tail?: string[];
  /** Every tail line the app may write (taken out again when the tail isn't wanted any more). */
  tailKnown?: string[];
  /**
   * Commented blocks after the tail (the nozzle brush): added once, recognised by their first line only, so a block the
   * user un-commented or filled in is never added again; a block the user deleted stays deleted.
   */
  extras?: string[][];
  /** Earlier first lines of each extras block (same order): a block that still starts with one counts as there. */
  extrasOld?: string[][];
  /** The block region on the printer now (blockRegion), null = no block yet. */
  region: string | null;
  /** The printer.cfg the app wrote last time (null = unknown). */
  last: string | null;
  /** The rest of the user's file outside the block (an old layout's YOUR OWN LINES, carried RatOS lines). */
  userPart: string;
  /** "Use Configurator's" was pressed for these lines (noteId). */
  useOurs?: string[];
  /** A new block's layout (freshLayout); without it the sections, tail and extras are written one after the other. */
  layout?: (sections: BlockSection[]) => string;
  /** Lines earlier versions of the app wrote and no longer do (old PID reminders): dropped. */
  drop?: (line: string) => boolean;
}

/**
 * The block text (head included), the user's part after moving lines out of it, and the Summary's notes.
 * An existing block is edited in place (2026-12-12, the user's own printer.cfg as the model): only the app's own lines
 * change, everything else in it (comments, blank lines, macros, sections, line order) stays exactly as the user left it.
 */
export function mergeBlock(x: BlockInput): { text: string; userPart: string; notes: BlockNote[] } {
  const notes: BlockNote[] = [];
  const ours = new Set(x.useOurs ?? []);
  const lastRegion = x.last === null ? null : blockRegion(x.last);
  const last = lastRegion === null ? null : parseBlock(lastRegion);
  if (x.region === null) {
    // no block yet: written fresh; the same lines in the user's part move in (their value wins)
    const want = new Set(x.sections.flatMap((s) => s.lines.map((l) => `${s.name}/${l.key}`)));
    const r = takeFromUserPart(x.userPart, (s, k) => want.has(`${s}/${k}`));
    const sections = x.sections.map((s) => ({
      ...s,
      lines: s.lines.map((l) => {
        const id = `${s.name}/${l.key}`;
        const v = r.taken.get(id);
        if (v === undefined || ours.has(id)) return l;
        if (v !== l.value && !l.off) notes.push({ kind: 'moved', section: s.name, key: l.key, yours: v, ours: l.value });
        return { ...l, value: v, off: false };
      }),
    }));
    const extras = (x.extras ?? []).filter((g) => g.length).flatMap((g) => ['', ...g]);
    // the tail (Beacon note) is always the last thing in the file, nothing below it (user 2026-12-16)
    const body = x.layout ? [x.layout(sections)] : [render(sections, new Set()), ...extras, ...(x.tail?.length ? ['', ...x.tail] : [])];
    const text = [...BLOCK_HEAD, '', ...body, ''].join('\n');
    return { text, userPart: r.user, notes };
  }
  let L = x.region.split('\n').filter((l) => !x.drop?.(l));
  const disk = parseBlock(L.join('\n'));
  const tailKeys = [x.tail?.[0], ...(x.extras ?? []).map((g) => g[0]), ...(x.extrasOld ?? []).flat()].filter((t): t is string => !!t).map(headKey);
  const firstTail = () => L.findIndex((l) => l.startsWith('#') && tailKeys.includes(headKey(l)));
  const header = (sec: string) => {
    const S = sectionsOf(L);
    for (let i = L.length - 1; i >= 0; i--) if (HEAD.test(L[i]!) && S[i] === sec) return i;
    return -1;
  };
  /** The last live (not blank, not comment) line of the section whose header is at `h`; `h` when it has none. */
  const lastLive = (h: number) => {
    let end = h;
    for (let j = h + 1; j < L.length && !HEAD.test(L[j]!); j++) if (L[j]!.trim() && !/^[#;]/.test(L[j]!)) end = j;
    return end;
  };
  /**
   * Puts a new line of the Configurator's into the file, where it belongs in the Configurator's order (user 2026-12-16:
   * each line stays in its banner group): right after the nearest earlier line of its section (live or commented),
   * else right after the section's header; a new section after the nearest earlier section; never below the Beacon note.
   */
  const put = (si: number, li: number, line: string) => {
    const s = x.sections[si]!;
    for (let k = li - 1; k >= 0; k--) {
      const key = s.lines[k]!.key;
      const i = Math.max(findLine(L, s.name, keyRe(key)), findLine(L, s.name, offRe(key)));
      if (i >= 0) return void L.splice(i + 1, 0, line);
    }
    const h = header(s.name);
    if (h >= 0) return void L.splice(h + 1, 0, line);
    for (let k = si - 1; k >= 0; k--) {
      const hh = header(x.sections[k]!.name);
      if (hh >= 0) return void L.splice(lastLive(hh) + 1, 0, '', `[${s.name}]`, line);
    }
    let end = firstTail() >= 0 ? firstTail() : L.length;
    while (end > 0 && L[end - 1]!.trim() === '') end--;
    L.splice(end, 0, ...(end > 0 ? [''] : []), `[${s.name}]`, line, ...(end < L.length ? [''] : []));
  };
  for (const [si, s] of x.sections.entries()) {
    for (const [li, l] of s.lines.entries()) {
      const id = `${s.name}/${l.key}`;
      if (l.off) {
        // a placeholder (Q461): added once, commented; the user's line (live or still commented) is theirs
        if (findLine(L, s.name, keyRe(l.key)) < 0 && findLine(L, s.name, offRe(l.key)) < 0) put(si, li, renderLine(l, true));
        continue;
      }
      const d = disk.live.get(s.name)?.get(l.key);
      const lv = last?.live.get(s.name)?.get(l.key);
      const live = findLine(L, s.name, keyRe(l.key));
      if (d !== undefined && live >= 0) {
        const changed = lv !== undefined ? d !== lv : d !== l.value;
        if (d === l.value) continue;
        if (changed && !ours.has(id)) {
          notes.push({ kind: 'kept', section: s.name, key: l.key, yours: d, ours: l.value });
          continue;
        }
        // the app's line: its own text gets the new value and note; a line with the user's own comment keeps the comment
        const raw = L[live]!;
        const oldNote = l.key === 'dir_pin' ? note(s.name, l.key, d) : l.note;
        L[live] = raw === renderLine({ ...l, value: d, ...(oldNote ? { note: oldNote } : {}) })
          ? renderLine(l)
          : raw.replace(/^([A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*)(.*?)(\s+[#;].*)?$/, (_m, a: string, _v: string, c?: string) => `${a}${l.value}${c ?? ''}`);
        continue;
      }
      const off = findLine(L, s.name, offRe(l.key));
      if (ours.has(id)) {
        if (off >= 0) L[off] = renderLine(l);
        else put(si, li, renderLine(l));
        continue;
      }
      const wasDeleted = off >= 0 || lv !== undefined;
      if (!wasDeleted) {
        put(si, li, renderLine(l)); // a new line from the Configurator
        continue;
      }
      if (lv !== undefined) notes.push({ kind: 'deleted', section: s.name, key: l.key, ours: l.value });
      // deleted stays deleted: a commented copy tells the next save
      if (off < 0) put(si, li, renderLine(l, true));
    }
  }
  // lines the app wrote last time and doesn't any more (a PID tuned since): gone when still the app's value
  const want = new Set(x.sections.flatMap((s) => s.lines.map((l) => `${s.name}/${l.key}`)));
  for (const [sec, m] of last?.live ?? []) {
    for (const [key, v] of m) {
      if (want.has(`${sec}/${key}`) || !appKey(sec, key)) continue;
      const i = findLine(L, sec, keyRe(key));
      if (i >= 0 && stripInline(L[i]!.replace(KV, '$2')) === v) L.splice(i, 1);
    }
    // its header too when nothing is left under it (blank lines only)
    if (!x.sections.some((s) => s.name === sec) && [...m.keys()].some((k) => appKey(sec, k))) {
      const S = sectionsOf(L);
      const h = L.findIndex((l, i) => HEAD.test(l) && S[i] === sec);
      if (h >= 0) {
        let j = h + 1;
        while (j < L.length && L[j]!.trim() === '' ) j++;
        if (j >= L.length || HEAD.test(L[j]!)) L.splice(h, j - h);
      }
    }
  }
  // the tail (Beacon note): added once; a tail you deleted stays deleted; gone when the app doesn't want it any more
  if (x.tail?.length) {
    const had = lastRegion?.split('\n').includes(x.tail[0]!) ?? false;
    if (!x.tail.every((t) => L.includes(t)) && !had) {
      while (L.length && L[L.length - 1]!.trim() === '') L.pop();
      L.push('', ...x.tail);
    }
  } else if (x.tailKnown?.length) L = L.filter((l) => !x.tailKnown!.includes(l));
  const lastLines = lastRegion?.split('\n') ?? [];
  const headsOf = (gi: number) => [x.extras?.[gi]?.[0], ...(x.extrasOld?.[gi] ?? [])].filter((h): h is string => !!h).map(headKey);
  const at = (keys: string[], lines: string[]) => lines.findIndex((l) => l.startsWith('#') && keys.includes(headKey(l)));
  for (const [gi, g] of (x.extras ?? []).entries()) {
    if (!g.length || at(headsOf(gi), L) >= 0 || at(headsOf(gi), lastLines) >= 0) continue;
    // a later block already there (the brush block): this one goes right above it, in the extras' order (user 2026-12-14)
    const next = (x.extras ?? []).slice(gi + 1).map((_, j) => at(headsOf(gi + 1 + j), L)).filter((i) => i >= 0);
    if (next.length) {
      L.splice(Math.min(...next), 0, ...g, '');
      continue;
    }
    while (L.length && L[L.length - 1]!.trim() === '') L.pop();
    L.push('', ...g);
  }
  // the tail (Beacon note) is always the last thing in the file, nothing below it (user 2026-12-16): moved there when
  // it still reads as the app wrote it; a tail you changed stays where it is
  const tailAt = x.tail?.length ? L.indexOf(x.tail[0]!) : -1;
  if (tailAt >= 0 && x.tail!.every((t, i) => L[tailAt + i] === t)) {
    L.splice(tailAt, x.tail!.length);
    if (tailAt > 0 && L[tailAt - 1]!.trim() === '' && (L[tailAt] ?? '').trim() === '') L.splice(tailAt, 1);
    while (L.length && L[L.length - 1]!.trim() === '') L.pop();
    L.push('', ...x.tail!);
  }
  const text = [...BLOCK_HEAD, ...L].join('\n').replace(/\n{3,}$/, '\n').replace(/\s*$/, '\n');
  return { text, userPart: x.userPart, notes };
}

/** One-line Summary text per note. */
export function blockNoteText(n: BlockNote): string {
  if (n.kind === 'kept') return `[${n.section}] ${n.key}: yours ${n.yours} kept (Configurator: ${n.ours})`;
  if (n.kind === 'gone')
    return n.key
      ? `[${n.section}] ${n.key}: your ${n.yours} is commented out, this part isn’t on the printer any more`
      : `[${n.section}]: its saved calibration is removed, this part isn’t on the printer any more (the old printer.cfg is in the backup)`;
  if (n.kind === 'moved') return `[${n.section}] ${n.key}: your ${n.yours} moved into YOUR PRINTER (Configurator: ${n.ours})`;
  return `[${n.section}] ${n.key}: you removed it, it stays off (Configurator: ${n.ours})`;
}

