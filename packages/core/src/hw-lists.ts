// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T9 §3b (docs/design-t9-no-ratos.md): step 9's printer defaults and option lists, worked out on the PC from our
 * library (library-data.ts). Our own code; the rules follow what RatOS's configurator offers (behaviour only):
 *
 * - Hotends / extruders / probes: every part file that has a "Configurator Metadata" block.
 * - Endstops / fans: the toolboard's when the toolhead has one; the main board's only for the X carriage (T0). A 4-pin
 *   port is offered as many times as the board has them (controller fan and hotend fan share two).
 * - Accelerometers: None, the Pi, the main board / toolboard when it has an accelerometer port or chip, Beacon.
 * - Filament sensors, chamber light, air filter, toolhead alignment: the library's accessories, offered on each board
 *   whose pin names have every pin the part needs. T1's never go on the main board (as RatOS: one input per sensor).
 *
 * hardware.ts optionsFrom turns the answer into the screens' lists.
 */
import { boardDef, boardFolder } from './config-writer.js';
import { THERMISTORS } from './hardware.js';
import { probeAddon } from './addons.js';
import { parseAliases, parseCfg } from './klipper-cfg.js';
import { ACCESSORY_FOLDERS } from './library-data.js';
import { accessoryOwn } from './library-render.js';
import { cpapPorts, libraryFanChoice, libraryFans } from './fan-profiles.js';
import { boardGuide, guideFanPins } from './wiring.js';

type Badge = { children: string; color: 'purple' | 'sky' };
export interface RawOption {
  id: string;
  title: string;
  badge?: Badge[];
  connectedTo?: 'controlboard' | 'toolboard';
  thermistor?: string;
  /** CPAP BLOWER (Q619): the main board's fan ports for it, by toolhead (cpapPinFrom). */
  ports?: (string | null)[];
  /** Probes: the nozzle is the probe, Z homes on it (homesZ in its file). */
  homesZ?: boolean;
}

/** A part file's "# Configurator Metadata" JSON block (comment lines), or null. */
export function partMeta(text: string): Record<string, unknown> | null {
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^#\s*Configurator Metadata\s*$/.test(l));
  if (at < 0) return null;
  const body: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('#')) break;
    body.push(l.slice(1));
  }
  try {
    const o = JSON.parse(body.join('\n')) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);

/** A probe file without a title block that does set up a probe is listed under its file name ("micro-x" → "Micro x"). */
const untitledProbe = (id: string, text: string) => (/^\[(probe|bltouch|beacon)\]/m.test(text) ? id.charAt(0).toUpperCase() + id.slice(1).replace(/[-_]/g, ' ') : undefined);

/** A probe the toolhead fetches from a dock (Klicky, Euclid …), by the type in its file. */
export const isDockProbe = (files: Record<string, string>, id: string | null | undefined): boolean =>
  !!id && partMeta(files[`configuration/z-probe/${id}.cfg`] ?? '')?.type === 'stowable-probe';

/** The connector a probe plugs into on this main board as its file names it ("M4-STOP"), or undefined. */
export function probePort(files: Record<string, string>, probe: string | null | undefined, board: unknown): string | undefined {
  if (!probe) return undefined;
  const ports = partMeta(files[`configuration/z-probe/${probe}.cfg`] ?? '')?.ports;
  if (!ports || typeof ports !== 'object') return undefined;
  const p = ports as Record<string, unknown>;
  return str(typeof board === 'string' ? p[board] : undefined) ?? str(p.default);
}

/**
 * The main-board pin of that connector, from the library alone (the board's override in the probe file, else the probe
 * file's pin name in the board's own [board_pins]): "PF1", or undefined.
 */
export function probePortPin(files: Record<string, string>, probe: string, board: string): string | undefined {
  const text = files[`configuration/z-probe/${probe}.cfg`] ?? '';
  const own = (partMeta(text)?.boardPins as Record<string, Record<string, string>> | undefined)?.[board];
  const ps = parseCfg(text).find((s) => s.options.pin !== undefined);
  if (!ps) return undefined;
  const v = (own?.[`${ps.name}.pin`] ?? ps.options.pin!).replace(/^[\^~!]*/, '');
  if (/^P[A-Z]\d+$/i.test(v)) return v.toUpperCase();
  return boardOf(files, board, false)?.pinOf.get(v)?.toUpperCase();
}

/** The parts of one folder (hotends, extruders, z-probe), in order (file names, Z → A). */
export function partList(files: Record<string, string>, folder: 'hotends' | 'extruders' | 'z-probe'): RawOption[] {
  const re = new RegExp(`^configuration/${folder}/([a-z0-9][a-z0-9._-]*)\\.cfg$`, 'i');
  const out: RawOption[] = [];
  for (const f of Object.keys(files).sort().reverse()) {
    const m = re.exec(f);
    if (!m) continue;
    const meta = partMeta(files[f]!);
    const title = str(meta?.title) ?? (folder === 'z-probe' && !meta ? untitledProbe(m[1]!, files[f]!) : undefined);
    if (!title) continue;
    const thermistor = str(meta?.thermistor);
    out.push({ id: m[1]!, title, ...(thermistor ? { thermistor } : {}), ...(folder === 'z-probe' && meta?.homesZ === true ? { homesZ: true } : {}) });
  }
  return out;
}

type AccessoryFolder = (typeof ACCESSORY_FOLDERS)[number];

/** The accessories of one folder: id (= sub-folder), title and the pins it needs; Z → A as RatOS lists them. */
export function accessories(files: Record<string, string>, folder: AccessoryFolder): { id: string; title: string; pins: string[] }[] {
  const re = new RegExp(`^configuration/${folder}/([a-z0-9][a-z0-9-]*)/[a-z-]+-definition\\.json$`);
  const out: { id: string; title: string; pins: string[] }[] = [];
  for (const f of Object.keys(files)) {
    const m = re.exec(f);
    if (!m) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(files[f]!) as Record<string, unknown>;
    } catch {
      continue;
    }
    const title = str(d.title);
    const pins = accessoryOwn(files[f]).pins;
    if (title && pins) out.push({ id: m[1]!, title, pins });
  }
  // by part name, not path: "generic-inverted" before "generic"
  return out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

interface Board {
  name: string;
  /** Pin names that have a real pin. */
  pins: Set<string>;
  /** Pin name → the real pin. */
  pinOf: Map<string, string>;
  fourPin: number;
  accel: boolean;
}
/** A board by id: its name, pin names (config.cfg / toolboard-config.cfg) and ports. null = not in the data. */
function boardOf(files: Record<string, string>, id: unknown, toolboard: boolean): Board | null {
  if (typeof id !== 'string' || !id) return null;
  const folder = boardFolder(files, id);
  if (!folder) return null;
  const def = boardDef(files, folder);
  const text = files[`configuration/boards/${folder}/${toolboard ? 'toolboard-config.cfg' : 'config.cfg'}`];
  const sec = text === undefined ? undefined : parseCfg(text).find((s) => s.name.startsWith('board_pins'));
  const pinOf = new Map((sec?.options.aliases ? parseAliases(sec.options.aliases) : []).filter(([, p]) => p !== '' && p.toLowerCase() !== 'null'));
  const pins = new Set(pinOf.keys());
  return {
    name: str(def.name) ?? id,
    pins,
    pinOf,
    fourPin: typeof def.fourPinFanConnectorCount === 'number' ? def.fourPinFanConnectorCount : 0,
    accel: def.ADXL345SPI != null || def.LIS2DW != null,
  };
}

interface QueryHead {
  axis?: unknown;
  toolNumber?: unknown;
  toolboard?: unknown;
  hotendFan?: unknown;
  probe?: unknown;
}

/** The thermistors offered: Klipper's own names (plain strings). */
const thermistors = () => [...THERMISTORS];

/**
 * Every option list of step 9 for a partial configuration (hardware.ts listQueryConfig): printer, controlboard (board
 * id), toolheads (axis, toolNumber, toolboard id, hotendFan, probe) and controllerFan.
 */
export function hwListsFromData(files: Record<string, string>, config: Record<string, unknown>) {
  const main = boardOf(files, config.controlboard, false);
  const mainName = main?.name ?? 'Control Board';
  const mainBadge: Badge[] = [{ color: 'purple', children: mainName }];
  const heads = (Array.isArray(config.toolheads) ? config.toolheads : []) as QueryHead[];
  const controllerFan = typeof config.controllerFan === 'string' ? config.controllerFan : undefined;
  // a CPAP blower's default port: the guide's part fan port when the config follows the guide (wiring.ts guideFanPins)
  const fanPin = guideFanPins(config.guidePins === true && typeof config.printer === 'string' && typeof config.controlboard === 'string' ? boardGuide(hwDefaultsFromData(files, config.printer), true, config.controlboard) : null, (n) => main?.pinOf.get(n)).pinOf;

  const accessoryOptions = (folder: AccessoryFolder, tb: Board | null, tool: number | null): RawOption[] => {
    const out: RawOption[] = [];
    if (!main && !tb) return out;
    for (const a of accessories(files, folder)) {
      // T1's parts never on the main board (RatOS: two sensors can't share its one input)
      if (main && tool !== 1 && a.pins.every((p) => main.pins.has(p))) out.push({ id: a.id, title: a.title, badge: mainBadge, connectedTo: 'controlboard' });
      if (tb && a.pins.every((p) => tb.pins.has(p))) out.push({ id: a.id, title: a.title, badge: [{ color: 'sky', children: `${tb.name} T${tool ?? 0}` }], connectedTo: 'toolboard' });
    }
    return out;
  };

  const headLists = heads.map((h, i) => {
    const tool = typeof h.toolNumber === 'number' ? h.toolNumber : i;
    const tb = boardOf(files, h.toolboard, true);
    const tbBadge: Badge[] | null = tb ? [{ color: 'sky', children: `${tb.name} T${tool}` }] : null;
    const xCarriage = h.axis === 'x';
    const endstop = (id: string, title: string): RawOption => ({ id, title, badge: mainBadge });

    const xEndstop: RawOption[] = [];
    if (tbBadge) xEndstop.push({ id: 'endstop-toolboard', title: 'Physical Endstop', badge: tbBadge });
    if (xCarriage) xEndstop.push(endstop('endstop', 'Physical Endstop'), endstop('sensorless', 'Sensorless Homing'));
    const yEndstop = [endstop('endstop', 'Physical Endstop'), endstop('sensorless', 'Sensorless Homing')];

    const fans = (kind: 'part' | 'hotend'): RawOption[] => {
      const out: RawOption[] = [];
      if (xCarriage || (kind === 'part' && h.axis == null)) out.push({ id: '2pin', title: 'Input Voltage PWM', badge: mainBadge }, { id: '4pin', title: 'Digital PWM on 2-pin port', badge: mainBadge });
      // the hotend fan shares the main board's 4-pin ports with the controller fan
      const mainFour = kind === 'part' ? (main?.fourPin ?? 0) > 0 : (main?.fourPin ?? 0) > 2 || ((main?.fourPin ?? 0) > 1 && controllerFan !== '4pin-dedicated');
      if (mainFour) out.push({ id: '4pin-dedicated', title: 'Digital PWM on 4-pin port', badge: mainBadge });
      if (tb && tbBadge) {
        out.push({ id: '2pin-toolboard', title: 'Input Voltage PWM', badge: tbBadge }, { id: '4pin-toolboard', title: 'Digital PWM on 2-pin port', badge: tbBadge });
        if (tb.fourPin > (kind === 'part' ? 0 : 1)) out.push({ id: '4pin-dedicated-toolboard', title: 'Digital PWM on 4-pin port', badge: tbBadge });
      }
      // C17 (Q426): library part fans with their own driver (CPAP BLOWER) on every board: on the main board's
      // fan ports by default (Q619), the user can change the pin in printer.cfg (cpap_pin_tN)
      if (kind === 'part') for (const f of libraryFans().filter((x) => x.use === 'part')) out.push({ id: libraryFanChoice(f.id), title: f.title, badge: mainBadge, ports: cpapPorts(fanPin) });
      return out;
    };

    const accel = (): RawOption[] => {
      const out: RawOption[] = [
        { id: 'none', title: 'None' },
        { id: 'sbc', title: 'Wired to Host Computer' },
      ];
      if (main?.accel) out.push({ id: 'controlboard', title: 'Wired to Controlboard' });
      if (tb?.accel) out.push({ id: 'toolboard', title: 'Integrated on toolboard' });
      // RatOS asks the Pi for a Beacon with an accelerometer; we offer it with a Beacon picked as this head's probe
      if (probeAddon(h.probe as string | undefined) === 'beacon') out.push({ id: 'beacon', title: 'Beacon' });
      return out;
    };

    return {
      xEndstop,
      yEndstop,
      partFan: fans('part'),
      hotendFan: fans('hotend'),
      xAccelerometer: accel(),
      yAccelerometer: accel(),
      filamentSensor: accessoryOptions('filament-sensors', tb, tool),
    };
  });

  const four = main?.fourPin ?? 0;
  const controllerFanList: RawOption[] = [
    { id: '2pin', title: 'Input Voltage PWM', badge: mainBadge },
    { id: '4pin', title: 'Digital PWM on 2-pin port', badge: mainBadge },
  ];
  if (four > 2 || (four > 1 && !heads.some((h) => h.hotendFan === '4pin-dedicated'))) controllerFanList.push({ id: '4pin-dedicated', title: 'Digital PWM on 4-pin port', badge: mainBadge });
  controllerFanList.push({ id: 'none', title: 'No fan' });

  return {
    hotends: partList(files, 'hotends'),
    extruders: partList(files, 'extruders'),
    probes: partList(files, 'z-probe').map((o) => {
      // the connector is on the main board: a probe on T0's toolboard isn't plugged there
      const t0 = heads.find((h) => h.toolNumber === 0) ?? heads[0];
      const port = typeof t0?.toolboard === 'string' && t0.toolboard ? undefined : probePort(files, o.id, config.controlboard);
      return port ? { ...o, title: `${o.title} · ${port} port` } : o;
    }),
    thermistors: thermistors(),
    heads: headLists,
    controllerFan: controllerFanList,
    chamberLighting: accessoryOptions('chamber-lighting', null, null),
    chamberAirFilter: accessoryOptions('chamber-air-filters', null, null),
    toolheadAlignmentSystem: accessoryOptions('toolhead-alignment-systems', null, null),
  };
}

/**
 * The printer's defaults from its printer-definition.json (board, toolheads, rails, accessories), each toolhead with the
 * hotend's thermistor and a 0.4 mm regular nozzle when the definition leaves them out (as RatOS). {} = not in the data.
 */
export function hwDefaultsFromData(files: Record<string, string>, printerId: string): Record<string, unknown> {
  let def: Record<string, unknown>;
  try {
    def = JSON.parse(files[`configuration/printers/${printerId}/printer-definition.json`] ?? 'null') as Record<string, unknown>;
  } catch {
    return {};
  }
  const d = def && typeof def.defaults === 'object' && def.defaults ? (def.defaults as Record<string, unknown>) : null;
  if (!d) return {};
  const hotends = partList(files, 'hotends');
  const toolheads = (Array.isArray(d.toolheads) ? d.toolheads : []).map((t) => {
    const th = { ...(t as Record<string, unknown>) };
    if (th.thermistor == null) {
      const t2 = hotends.find((h) => h.id === th.hotend)?.thermistor;
      if (t2) th.thermistor = t2;
    }
    if (th.nozzle == null) th.nozzle = { type: 'Regular', diameter: 0.4 };
    return th;
  });
  return { ...d, toolheads };
}
