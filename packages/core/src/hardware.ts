// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Step 7 · inner step 5 · Hardware & add-ons (DESIGN §2 step 7 "Inner step 5", mock-up `#config?addon`).
 * The fields, order and options follow RatOS's hardware selection exactly (decision: "follow the RatOS configuration").
 * Every list is worked out on the PC from our library (hw-lists.ts, T9 §3b) and a partial printer configuration
 * (printer, main board, toolheads with their toolboards), so a board tag ("Octopus Pro", "EBB36 v1.2") comes with each option.
 */
import type { Head } from './toolboards.js';

export interface HwBadge {
  text: string;
  /** Colour: "purple" = main board, "sky" = toolboard. */
  color: string;
}
export interface HwOption {
  /** Unique in its list: the part's id, plus "@<connectedTo>" when the same part can sit on two boards (filament sensors). */
  key: string;
  id: string;
  title: string;
  badge?: HwBadge;
  connectedTo?: string;
  /** Hotends: the thermistor they come with. */
  thermistor?: string;
  /** CPAP BLOWER (Q619): the main board's fan ports for it, by toolhead (cpapPinFrom). */
  ports?: (string | null)[];
  /** Listed although no board here has the pins for it in its board data (filament sensors). */
  unwired?: boolean;
  /** Probes: the nozzle is the probe (Voron Tap), so Z homes on it. */
  homesZ?: boolean;
  /** Shown but can't be picked: the short reason in the list ("no 4-pin port"); the full one is `whyLong`. */
  why?: string;
  whyLong?: string;
}

export type HwBoard = 'controlboard' | 'toolboard';
/** Which board an option's pins are on; null = no board (the Pi's own pins, "None", sensorless …). */
export function boardOf(o: HwOption): HwBoard | null {
  if (o.connectedTo === 'controlboard' || o.connectedTo === 'toolboard') return o.connectedTo;
  if (o.unwired || !o.badge) return null;
  return o.badge.color === 'sky' ? 'toolboard' : 'controlboard';
}

/** One part as you pick it: same title = same part; its variants are the boards it can sit on. */
export interface HwPart {
  title: string;
  variants: HwOption[];
}
export function partsOf(options: HwOption[]): HwPart[] {
  const out: HwPart[] = [];
  for (const o of options) {
    const p = out.find((x) => x.title === o.title);
    if (p) p.variants.push(o);
    else out.push({ title: o.title, variants: [o] });
  }
  return out;
}

/**
 * The filament sensors with what each needs from a board. hw-lists.ts offers those your boards have the pins for;
 * the screen lists them all, like the hotends.
 */
export const FILAMENT_SENSORS: { id: string; title: string; needs: string }[] = [
  { id: 'orbiter-smart-sensor', title: 'Orbiter Smart Filament Sensor', needs: 'two inputs: runout and the lever (unload button + tangle detection)' },
  { id: 'orbiter-sensor', title: 'Orbiter Filament Sensor', needs: 'two inputs: runout and the unload button' },
  { id: 'generic-inverted', title: 'Generic Filament Sensor (inverted)', needs: 'one runout input' },
  { id: 'generic', title: 'Generic Filament Sensor', needs: 'one runout input' },
];
/** Orbiter sensors sit on the Orbiter extruder, so with a toolboard they're wired to it: Toolhead Tn is picked at once (user, 2026-12-16). */
export const ORBITER_ON_TOOLHEAD = ['orbiter-smart-sensor', 'orbiter-sensor'];
/** The offered sensors plus every sensor left out (no board here has the pins): those come as unwired. */
export function withAllSensors(live: HwOption[]): HwOption[] {
  const extra = FILAMENT_SENSORS.filter((c) => !live.some((o) => o.id === c.id)).map((c) => ({ key: `${c.id}@none`, id: c.id, title: c.title, unwired: true }));
  return [...live, ...extra];
}
/** Is this sensor choice wired to a board that has the pins? */
export function sensorWired(r: HwRef | null, list: HwOption[]): boolean {
  return !r || needsBoard(r) || list.some((o) => !o.unwired && o.id === r.id && o.connectedTo === r.connectedTo);
}
/** The user still has to pick the board this part is plugged into (nothing is guessed; step 9 can't be saved until then). */
export function needsBoard(r: HwRef | null): boolean {
  return !!r && r.connectedTo !== 'controlboard' && r.connectedTo !== 'toolboard';
}
/** A part that can sit on the main board or the toolboard: both are kept. */
export interface HwRef {
  id: string;
  connectedTo: string;
}

export type HeadField =
  | 'hotend'
  | 'thermistor'
  | 'nozzleType'
  | 'nozzle'
  | 'extruder'
  | 'probe'
  | 'filamentSensor'
  | 'xEndstop'
  | 'yEndstop'
  | 'partFan'
  | 'hotendFan'
  | 'xAccelerometer'
  | 'yAccelerometer';
export type PrinterField = 'zDrive' | 'zHome' | 'zSwitchXY' | 'controllerFan' | 'chamberLighting' | 'chamberAirFilter' | 'toolheadAlignmentSystem' | 'performanceMode' | 'stealthchop' | 'standstillStealth';

export interface HwHead {
  hotend?: string;
  thermistor?: string;
  nozzleType: 'Regular' | 'CHT';
  nozzle: number;
  extruder?: string;
  /** null = None (only T1 may have none, as in RatOS). */
  probe: string | null;
  filamentSensor: HwRef | null;
  xEndstop?: string;
  yEndstop?: string;
  partFan?: string;
  hotendFan?: string;
  xAccelerometer: string | null;
  yAccelerometer: string | null;
}
export interface HwState {
  heads: HwHead[];
  /** The printer's Z-drive option (printer-definition zDrives); missing = the printer's stock one. */
  zDrive?: string;
  /**
   * How Z homes on printers with a Z switch option (printer-definition zSwitch): missing = on the probe. A new setup
   * starts at the printer definition's defaults.zHome (Trident: the switch).
   */
  zHome?: 'probe' | 'switch';
  /** Where the nozzle sits over the Z switch, "x,y" in mm (zHome "switch"). */
  zSwitchXY?: string;
  controllerFan?: string;
  chamberLighting: HwRef | null;
  chamberAirFilter: HwRef | null;
  toolheadAlignmentSystem: HwRef | null;
  performanceMode: boolean;
  stealthchop: boolean;
  standstillStealth: boolean;
  /** Fields you changed ("T0.hotend", "controllerFan"): badge "Picked by you". */
  picked: string[];
  /** Fields that didn't fit the boards and were moved to the first option that does (shown, never silent). */
  moved: string[];
  /**
   * What a moved part was before the move ("T0.filamentSensor" → Orbiter sensor on the toolboard). Lists can arrive
   * before a toolboard is known; once the wanted choice fits again it comes back (500 IDEX, 2026-12-06: T0's sensor
   * stayed on the Octopus and Klipper shut down on the unplugged pins).
   */
  wanted?: Record<string, HwRef>;
}

export interface HwHeadLists {
  xEndstop: HwOption[];
  yEndstop: HwOption[];
  partFan: HwOption[];
  hotendFan: HwOption[];
  xAccelerometer: HwOption[];
  yAccelerometer: HwOption[];
  filamentSensor: HwOption[];
}
export interface HwLists {
  hotends: HwOption[];
  extruders: HwOption[];
  probes: HwOption[];
  thermistors: HwOption[];
  heads: HwHeadLists[];
  controllerFan: HwOption[];
  chamberLighting: HwOption[];
  chamberAirFilter: HwOption[];
  toolheadAlignmentSystem: HwOption[];
}

/** What the app knows from inner steps 1–3. */
export interface HwContext {
  printer: string;
  size?: string;
  controlboard: string;
  /** Toolboard id per toolhead (null = wired to the main board). */
  toolboards: (string | null)[];
  /** Whether the config follows the build guide's pins (wiring.ts guidePinsOn): a CPAP blower's default port is then the guide's. */
  guidePins?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : undefined);

/** An option list of hw-lists.ts (id, title, badge[{children,color}], connectedTo, thermistor) → ours. Also takes plain strings (thermistors). */
export function optionsFrom(raw: unknown): HwOption[] {
  if (!Array.isArray(raw)) return [];
  const out: HwOption[] = [];
  for (const x of raw) {
    if (typeof x === 'string') {
      out.push({ key: x, id: x, title: x });
      continue;
    }
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const id = str(o.id);
    if (!id) continue;
    const b = Array.isArray(o.badge) ? (o.badge[0] as Record<string, unknown> | undefined) : undefined;
    const connectedTo = str(o.connectedTo);
    out.push({
      key: connectedTo ? `${id}@${connectedTo}` : id,
      id,
      title: str(o.title) ?? id,
      badge: b && str(b.children) ? { text: str(b.children)!, color: str(b.color) ?? 'purple' } : undefined,
      connectedTo,
      thermistor: str(o.thermistor),
      ...(Array.isArray(o.ports) ? { ports: o.ports.map((p) => str(p) ?? null) } : {}),
      ...(o.homesZ === true ? { homesZ: true } : {}),
    });
  }
  return out;
}

/** The thermistors we offer (Klipper's names), used when the list isn't there yet. */
export const THERMISTORS = [
  'EPCOS 100K B57560G104F',
  'ATC Semitec 104GT-2',
  'ATC Semitec 104NT-4-R025H42G',
  'Generic 3950',
  'Honeywell 100K 135-104LAG-J01',
  'NTC 100K MGB18-104F39050L32',
  'SliceEngineering 450',
  'TDK NTCG104LH104JT1',
  'PT1000',
];

const freshHead = (): HwHead => ({ nozzleType: 'Regular', nozzle: 0.4, probe: null, filamentSensor: null, xAccelerometer: null, yAccelerometer: null });

/**
 * The printer's defaults (its definition's defaults: toolheads as ids or resolved objects, chamberLighting,
 * toolheadAlignmentSystem, chamberAirFilter, controllerFan, zDrive, zHome). T1 copies T0 where the printer has no own T1 defaults; T1's probe starts as None.
 */
export function fromPrinterDefaults(raw: unknown, heads: Head[]): HwState {
  const d = (Array.isArray(raw) ? { toolheads: raw } : raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(d.toolheads) ? (d.toolheads as Record<string, unknown>[]) : [];
  const refOf = (v: unknown): HwRef | null => {
    const o = v as Record<string, unknown> | undefined;
    // 2026-12-12: no board in the printer's default = not chosen (''), never a guessed main board (run 3: T0's Orbiter
    // sensor got the Octopus's pins and Klipper shut down). fitToLists fills it only when one board can take it.
    return o && typeof o.id === 'string' ? { id: o.id, connectedTo: o.connectedTo === 'controlboard' || o.connectedTo === 'toolboard' ? o.connectedTo : '' } : null;
  };
  const one = (t: Record<string, unknown> | undefined, i: number): HwHead => {
    if (!t) return freshHead();
    const nz = (t.nozzle ?? {}) as Record<string, unknown>;
    return {
      hotend: idOf(t.hotend),
      thermistor: str(t.thermistor),
      nozzleType: nz.type === 'CHT' ? 'CHT' : 'Regular',
      nozzle: typeof nz.diameter === 'number' ? nz.diameter : 0.4,
      extruder: idOf(t.extruder),
      probe: i === 0 ? idOf(t.probe) ?? null : null,
      filamentSensor: refOf(t.filamentSensor),
      xEndstop: idOf(t.xEndstop),
      yEndstop: idOf(t.yEndstop),
      partFan: idOf(t.partFan),
      hotendFan: idOf(t.hotendFan),
      xAccelerometer: idOf(t.xAccelerometer) ?? null,
      yAccelerometer: idOf(t.yAccelerometer) ?? null,
    };
  };
  return {
    heads: heads.map((_, i) => one(list[i] ?? list[0], i)),
    ...(typeof d.zDrive === 'string' ? { zDrive: d.zDrive } : {}),
    // A new setup of a printer whose build guide homes Z on a switch (Trident) starts there; the X,Y is still yours.
    ...(d.zHome === 'switch' ? { zHome: 'switch' as const } : {}),
    controllerFan: idOf(d.controllerFan),
    performanceMode: false,
    stealthchop: false,
    standstillStealth: false,
    chamberLighting: refOf(d.chamberLighting),
    chamberAirFilter: refOf(d.chamberAirFilter),
    toolheadAlignmentSystem: heads.length > 1 ? refOf(d.toolheadAlignmentSystem) : null,
    picked: [],
    moved: [],
  };
}

const axisOf = (i: number) => (i === 0 ? 'x' : 'dual_carriage');

/**
 * What hw-lists.ts works the lists out from. The lists don't depend on the endstop and fan choices, so a value that always
 * fits is sent: the toolboard's when the head has one, otherwise the main board's.
 */
export function listQueryConfig(s: HwState, ctx: HwContext): Record<string, unknown> {
  return {
    printer: ctx.printer,
    ...(ctx.size ? { size: ctx.size } : {}),
    controlboard: ctx.controlboard,
    ...(ctx.guidePins ? { guidePins: true } : {}),
    toolheads: s.heads.map((h, i) => ({
      axis: axisOf(i),
      // The tool number, so badges and names follow the tool (T0 / T1), not the axis.
      toolNumber: i,
      toolboard: ctx.toolboards[i] ?? null,
      hotend: h.hotend,
      extruder: h.extruder,
      thermistor: h.thermistor,
      nozzle: { type: h.nozzleType, diameter: h.nozzle },
      xEndstop: ctx.toolboards[i] ? 'endstop-toolboard' : 'endstop',
      yEndstop: 'endstop',
      hotendFan: ctx.toolboards[i] ? '2pin-toolboard' : '2pin',
      partFan: ctx.toolboards[i] ? '2pin-toolboard' : '2pin',
      // T9 §3b: a Beacon as this head's probe offers the Beacon accelerometer
      ...(h.probe ? { probe: h.probe } : {}),
    })),
  };
}

/**
 * Fit every value to what the boards can do: a value that isn't in its list moves to the first one that is
 * (e.g. the V-Core 4.1's 4-pin part fan on a toolboard without a 4-pin port). Moved fields are listed in `moved`.
 */
export function fitToLists(s: HwState, L: HwLists): HwState {
  const moved = new Set(s.moved);
  const wanted: Record<string, HwRef> = { ...(s.wanted ?? {}) };
  const fit = (path: string, cur: string | undefined, list: HwOption[], allowNone = false): string | undefined => {
    if (!list.length) return allowNone ? undefined : cur;
    if (cur && list.some((o) => o.id === cur)) return cur;
    // 2026-12-12: nothing in the printer's default = the user picks; never the list's first option (summary: "pick it").
    if (!cur) return cur;
    moved.add(path);
    // Stay on the same board where possible (a toolboard fan stays on the toolboard).
    const tb = cur.endsWith('-toolboard');
    return (list.find((o) => o.id.endsWith('-toolboard') === tb) ?? list[0]!).id;
  };
  /** keep: a part no board here has the pins for stays picked (filament sensors; the step says what's missing). */
  const fitRef = (path: string, cur: HwRef | null, list: HwOption[], keep = false): HwRef | null => {
    const fits = (r: HwRef) => list.some((o) => !o.unwired && o.id === r.id && o.connectedTo === r.connectedTo);
    // Moved earlier because the lists came before the boards: back to what was wanted once it fits.
    const w = wanted[path];
    if (w && !s.picked.includes(path) && fits(w)) {
      delete wanted[path];
      moved.delete(path);
      return w;
    }
    if (!cur) return null;
    if (fits(cur)) return cur;
    const boards = list.filter((o) => !o.unwired && o.id === cur.id);
    if (!boards.length && keep) return cur;
    // Never chosen: only filled when exactly one board can take it (e.g. T1's sensor, only on its toolboard).
    if (!needsBoard(cur) || !boards.length) {
      moved.add(path);
      if (!wanted[path]) wanted[path] = cur;
    } else if (boards.length === 1) return { id: cur.id, connectedTo: boards[0]!.connectedTo ?? 'controlboard' };
    else if (ORBITER_ON_TOOLHEAD.includes(cur.id) && boards.some((o) => o.connectedTo === 'toolboard')) return { id: cur.id, connectedTo: 'toolboard' };
    else return cur;
    // The chosen board can't take it (any more): never moved to another board's pins, the user picks again (needsBoard).
    return boards.length ? { id: cur.id, connectedTo: '' } : null;
  };
  const heads = s.heads.map((h, i) => {
    const hl = L.heads[i];
    const T = `T${i}`;
    if (!hl) return h;
    const accel = (path: string, cur: string | null, list: HwOption[]) => (cur === null || cur === 'none' ? cur : (fit(path, cur, list) ?? null));
    return {
      ...h,
      hotend: fit(`${T}.hotend`, h.hotend, L.hotends),
      extruder: fit(`${T}.extruder`, h.extruder, L.extruders),
      thermistor: fit(`${T}.thermistor`, h.thermistor, L.thermistors),
      probe: h.probe === null ? null : (fit(`${T}.probe`, h.probe, L.probes) ?? null),
      xEndstop: fit(`${T}.xEndstop`, h.xEndstop, hl.xEndstop),
      yEndstop: fit(`${T}.yEndstop`, h.yEndstop, hl.yEndstop),
      partFan: fit(`${T}.partFan`, h.partFan, hl.partFan),
      hotendFan: fit(`${T}.hotendFan`, h.hotendFan, hl.hotendFan),
      xAccelerometer: accel(`${T}.xAccelerometer`, h.xAccelerometer, hl.xAccelerometer),
      yAccelerometer: accel(`${T}.yAccelerometer`, h.yAccelerometer, hl.yAccelerometer),
      filamentSensor: fitRef(`${T}.filamentSensor`, h.filamentSensor, hl.filamentSensor, true),
    };
  });
  const same = JSON.stringify(heads) === JSON.stringify(s.heads);
  const controllerFan = fit('controllerFan', s.controllerFan, L.controllerFan);
  const chamberLighting = fitRef('chamberLighting', s.chamberLighting, L.chamberLighting);
  const chamberAirFilter = fitRef('chamberAirFilter', s.chamberAirFilter, L.chamberAirFilter);
  const toolheadAlignmentSystem = fitRef('toolheadAlignmentSystem', s.toolheadAlignmentSystem, L.toolheadAlignmentSystem);
  return {
    ...s,
    heads: same ? s.heads : heads,
    controllerFan,
    chamberLighting,
    chamberAirFilter,
    toolheadAlignmentSystem,
    moved: [...moved],
    ...(Object.keys(wanted).length || s.wanted ? { wanted } : {}),
  };
}

/** Change one toolhead field. Picking a hotend sets its thermistor (RatOS does the same). */
export function setHeadField(s: HwState, head: number, field: HeadField, value: unknown, L?: HwLists): HwState {
  const heads = s.heads.map((h, i) => {
    if (i !== head) return h;
    const n = { ...h, [field]: value } as HwHead;
    if (field === 'hotend' && L) {
      const t = L.hotends.find((o) => o.id === value)?.thermistor;
      if (t) n.thermistor = t;
    }
    return n;
  });
  const path = `T${head}.${field}`;
  const extra = field === 'hotend' ? [`T${head}.thermistor`] : [];
  const next = { ...s, heads, picked: [...new Set([...s.picked, path, ...extra])], moved: s.moved.filter((m) => m !== path && !extra.includes(m)), wanted: dropWanted(s.wanted, path) };
  // a nozzle probe on T0 (Voron Tap): Z homes on it, so a Z-switch choice goes back to the probe
  if (head === 0 && field === 'probe' && s.zHome === 'switch' && L?.probes.find((o) => o.id === value)?.homesZ) return setPrinterField(next, 'zHome', 'probe');
  return next;
}

export function setPrinterField(s: HwState, field: PrinterField, value: unknown): HwState {
  return { ...s, [field]: value, picked: [...new Set([...s.picked, field])], moved: s.moved.filter((m) => m !== field), wanted: dropWanted(s.wanted, field) };
}

/** The Z switch position from "x,y" (mm, e.g. "233.5, 358"), or null when it isn't two numbers. */
export function zSwitchAt(xy: string | undefined): { x: number; y: number } | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(xy ?? '');
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

function dropWanted(w: Record<string, HwRef> | undefined, path: string): Record<string, HwRef> | undefined {
  if (!w || !(path in w)) return w;
  const { [path]: _, ...rest } = w;
  return rest;
}

/** RatOS's warning: a PT1000 on a toolboard needs the board's alternate pull-up (jumper), or Klipper shows ADC errors. */
export const pt1000Warning = (h: HwHead, hasToolboard: boolean) => hasToolboard && h.thermistor === 'PT1000';

/** Where a value comes from, for the row badge. */
export function sourceOf(s: HwState, path: string): 'you' | 'moved' | 'default' {
  return s.picked.includes(path) ? 'you' : s.moved.includes(path) ? 'moved' : 'default';
}

/* ---- Fans: which one to pick, and "Digital PWM on 4-pin port" when RatOS leaves it out ---- */

/** Plain help for the fan fields (user 2026-12-05: RatOS's two lines are hard to choose from). */
export const FAN_HELP_PLAIN = [
  'Count the wires on your fan:',
  '• 2 or 3 wires → 2- or 3-wire fan. Works with any fan; a 3rd wire (speed sensor) isn’t used. Klipper switches the fan’s power (Input Voltage PWM).',
  '• 4 wires and the board has a 4-pin fan port → 4-wire fan on 4-pin port. Smoother, quieter speed control (Digital PWM); the fan’s RPM is read when the board connects that wire.',
  '• 4 wires but only 2-pin ports → 2- or 3-wire fan still works (speed control is rougher).',
  '4-wire fan on 2-pin port is only for a 4-wire fan whose power comes from a fixed supply and whose speed wire goes to the 2-pin port. Pick it for any other fan and the fan runs when it should be off.',
].join('\n');
/** C17: added to the part fan help when a library blower (CPAP BLOWER) is offered. */
export const FAN_HELP_LIBRARY = [
  'CPAP BLOWER: a blower with its own driver and power supply. Klipper only sends its speed signal (PWM) from a main board pin.',
  'RavenOS uses the main board’s fan ports for it and shows the pins here when you pick it. Wired to another pin? Change it in printer.cfg under CPAP BLOWER after the save.',
  'Its speed limits (max power, kick start, off below) come from our library.',
].join('\n');
/** Q619: what the user is told as soon as CPAP BLOWER is picked for toolhead T<head> (cpapPinFrom). */
export function cpapNotice(head: number, pin: string | null | undefined): { title: string; text: string } {
  return pin
    ? { title: 'CPAP BLOWER: check your wiring', text: `RavenOS uses main board pin ${pin} for T${head}’s blower. If yours is wired to another pin, change it in printer.cfg under CPAP BLOWER after the save. A pin you already changed there stays.` }
    : { title: `CPAP BLOWER: T${head} needs a pin from you`, text: `Your main board has no free fan port for T${head}’s blower. After the save, open printer.cfg, uncomment T${head}’s lines under CPAP BLOWER and put in the pin it’s wired to. Until then Klipper starts without this blower, so T${head} has no part cooling.` };
}
/** The one-line version under the field. */
export const FAN_HINT = '2–3 wires: 2- or 3-wire fan · 4 wires + a 4-pin port: 4-wire fan on 4-pin port';

/**
 * Q332 = 1 (2026-12-12): the fan choices say what's plugged in. RatOS's own titles ("Input Voltage PWM", "Digital PWM on
 * 2-pin port") both read like "2-pin", and the 500's 2-wire hotend fans were saved as the 4-wire choice (fans ran when off).
 */
const FAN_TITLES: Record<string, string> = {
  '2pin': '2- or 3-wire fan · Input Voltage PWM',
  '4pin': '4-wire fan on 2-pin port · Digital PWM',
  '4pin-dedicated': '4-wire fan on 4-pin port · Digital PWM',
};
/** Our title for a fan choice (the id with or without "-toolboard"); other ids keep theirs. */
export const fanTitle = (id: string, title: string): string => FAN_TITLES[id.replace(/-toolboard$/, '')] ?? title;
export const FAN_4PIN_TITLE = FAN_TITLES['4pin-dedicated']!;
export type FanField = 'partFan' | 'hotendFan' | 'controllerFan';
const FAN_NAME: Record<FanField, string> = { partFan: 'part cooling fan', hotendFan: 'hotend fan', controllerFan: 'MCU cooling fan' };
/** A board's 4-pin fan ports (missing = 0). */
export interface FanPorts {
  main: { name: string; count: number };
  /** The toolhead's own board, null when it's wired to the main board (or for the controller fan). */
  toolboard: { name: string; count: number } | null;
}
/** What else is already on a 4-pin port (RatOS's rules depend on it). */
export interface FanUse {
  controllerFan?: string;
  hotendFans: (string | undefined)[];
}
const words = (n: number) => (['no', 'one', 'two', 'three'][n] ?? String(n));

/**
 * Why RatOS doesn't offer "Digital PWM on 4-pin port" for this fan (the rules below):
 * part fan: the board has ≥ 1 port; hotend fan: main board ≥ 3, or ≥ 2 when the controller fan isn't on one, toolboard ≥ 2;
 * controller fan: main board ≥ 3, or ≥ 2 when no hotend fan is on one. Undefined = it's offered.
 */
export function fourPinWhy(field: FanField, ports: FanPorts, use: FanUse): { short: string; long: string } | undefined {
  const fan = FAN_NAME[field];
  const reasons: { short: string; long: string }[] = [];
  const check = (b: { name: string; count: number }, need: number, other?: string) => {
    if (b.count >= need) return true;
    if (b.count === 0) reasons.push({ short: 'no 4-pin port', long: `The ${b.name} has no 4-pin fan port.` });
    else if (other && b.count >= need - 1)
      reasons.push({
        short: 'port in use',
        long: `The ${other} is on the ${b.name}’s 4-pin port; the ${fan} one is offered as well only on boards with ${words(need)} 4-pin fan ports.`,
      });
    else
      reasons.push({
        short: 'not offered here',
        long: `The ${b.name} has ${words(b.count)} 4-pin fan port${b.count === 1 ? '' : 's'}; it’s offered for the ${fan} only on boards with ${words(need)} or more.`,
      });
    return false;
  };
  if (field === 'partFan') {
    if (check(ports.main, 1)) return undefined;
    if (ports.toolboard && check(ports.toolboard, 1)) return undefined;
  } else if (field === 'hotendFan') {
    const ctrl = use.controllerFan === '4pin-dedicated';
    if (check(ports.main, ctrl ? 3 : 2, ctrl ? 'MCU cooling fan' : undefined)) return undefined;
    if (ports.toolboard && check(ports.toolboard, 2)) return undefined;
  } else {
    const hot = use.hotendFans.includes('4pin-dedicated');
    if (check(ports.main, hot ? 3 : 2, hot ? 'hotend fan' : undefined)) return undefined;
  }
  return { short: reasons[0]!.short, long: reasons.map((r) => r.long).join(' ') };
}

/** The fan list plus "Digital PWM on 4-pin port" greyed with the reason when it left it out (shown, never hidden). */
export function withFourPin(options: HwOption[], field: FanField, ports: FanPorts, use: FanUse): HwOption[] {
  options = options.map((o) => ({ ...o, title: fanTitle(o.id, o.title) }));
  if (options.some((o) => o.title === FAN_4PIN_TITLE)) return options;
  const why = fourPinWhy(field, ports, use) ?? { short: 'not offered here', long: 'It isn’t offered for your boards.' };
  return [...options.filter((o) => o.id !== 'none'), { key: '4pin-gap', id: '4pin-gap', title: FAN_4PIN_TITLE, why: why.short, whyLong: why.long }, ...options.filter((o) => o.id === 'none')];
}
