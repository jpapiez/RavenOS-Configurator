// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 config writer (docs/design-t6-config-writer.md, DESIGN-OWN-ENGINE §3.2): the app writes the printer's config
 * itself into printer_data/config/RavenOS/printer/. Our own templates; pins and names come from our library.
 *
 * This part: RavenOS/printer/boards.cfg = per board its pin names ([board_pins]) and how Klipper reaches it ([mcu]).
 */
import { formatSection, parseAliases, parseCfg } from './klipper-cfg.js';

/** How Klipper reaches a board: USB serial (by-id path) or CAN UUID. */
export type BoardLink = { serial: string } | { canbusUuid: string; canbusInterface?: string };

export interface BoardsInput {
  /** Our library's files (path → text, library-data). */
  files: Record<string, string>;
  main: { id: string; link: BoardLink };
  /** Motors: axis ("x", "dual_carriage", "y1", "z", "extruder" …) and the main-board slot key ("MOTOR0"). */
  motors: { axis: string; slot: string | null }[];
  /** Toolboards per toolhead (index 0 = T0). null = that toolhead is wired to the main board. */
  toolboards: ({ id: string; link: BoardLink } | null)[];
  /** Extra main boards (A4, Q193): board 2, 3 … in order; a motor's slot "1:MOTOR0" is on extras[0]. */
  extras?: { id: string; link: BoardLink }[];
}

export interface WrittenFile {
  /** Path under printer_data/config/. */
  path: string;
  text: string;
}

/** The Pi's own MCU name (Q85 = 1): "rpi" as in RatOS, so pins in lines users bring over (rpi:gpio4) keep working. */
export const HOST_MCU = 'rpi';
export const toolboardMcu = (head: number) => `toolboard_t${head}`;

/**
 * Klipper MCU names for extra main boards (Q193 = 1): the board's own name, small letters ("Ouroboros" → ouroboros);
 * a second identical board gets _2. Never "mcu", "rpi" or a toolboard's name.
 */
export function extraMcuNames(names: string[]): string[] {
  const used = new Map<string, number>();
  return names.map((n) => {
    const base = n.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'board';
    const safe = base === 'mcu' || base === HOST_MCU || /^toolboard_t\d+$/.test(base) ? `${base}_board` : base;
    const k = (used.get(safe) ?? 0) + 1;
    used.set(safe, k);
    return k === 1 ? safe : `${safe}_${k}`;
  });
}

/** Axis → the pin-name prefix (z → z0, extruder → e, extruder1 → e1). */
export function pinPrefix(axis: string): string {
  if (axis === 'z') return 'z0';
  if (axis === 'extruder') return 'e';
  // A second extruder on the main board (no toolboard) needs its own names.
  if (axis === 'extruder1') return 'e1';
  return axis;
}

/** The pin fields a motor slot gives, in the order they're written. */
const SLOT_FIELDS = ['step_pin', 'dir_pin', 'enable_pin', 'uart_pin', 'tx_pin', 'cs_pin', 'diag_pin', 'endstop_pin'] as const;

/** A slot's TMC UART address (0–3) when several drivers share one UART pin (Prusa Buddy, SKR Mini E3 3.0), else undefined. */
const uartAddressOf = (s: Record<string, unknown>): string | undefined => {
  const a = s.uart_address;
  const t = typeof a === 'number' ? String(a) : typeof a === 'string' ? a.trim() : '';
  return /^[0-3]$/.test(t) ? t : undefined;
};

const isPin = (p: unknown): p is string => typeof p === 'string' && p !== '' && p.toLowerCase() !== 'null';

export function boardFolder(files: Record<string, string>, id: string): string | undefined {
  for (const f of Object.keys(files)) {
    const m = /^configuration\/boards\/([^/]+)\/board-definition\.json$/.exec(f);
    if (!m) continue;
    try {
      const d = JSON.parse(files[f]!) as { id?: unknown };
      if ((typeof d.id === 'string' ? d.id : m[1]) === id) return m[1];
    } catch {
      /* a broken file is reported by the library */
    }
  }
  return undefined;
}

export function boardDef(files: Record<string, string>, folder: string): Record<string, unknown> {
  try {
    return JSON.parse(files[`configuration/boards/${folder}/board-definition.json`] ?? '{}') as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** The board's own pin names from its library cfg ([board_pins] aliases), "null" pins left out. */
function boardAliases(files: Record<string, string>, folder: string, toolboard: boolean): [string, string][] {
  const text = files[`configuration/boards/${folder}/${toolboard ? 'toolboard-config.cfg' : 'config.cfg'}`];
  if (text === undefined) throw new Error(`Our library has no ${toolboard ? 'toolboard-config.cfg' : 'config.cfg'} for board "${folder}"`);
  const sec = parseCfg(text).find((s) => s.name.startsWith('board_pins'));
  if (!sec?.options.aliases) throw new Error(`The library's ${folder} config has no [board_pins] aliases`);
  return parseAliases(sec.options.aliases).filter(([, p]) => isPin(p));
}

/** The pin-name prefix per motor: z → z0, extruder → e, extruder1 → e1. */
const SLOT_ALIAS: Record<string, string> = { z: 'z0', extruder: 'e', extruder1: 'e1' };

/**
 * The board's default slot per motor, e.g. { x: "MOTOR0", z2: "MOTOR7" }: the first motor slot of board-definition.json
 * whose step and dir pins are the board cfg's `<alias>_step_pin` / `<alias>_dir_pin`. With `extruderless` and a board
 * that has an extruderless setup, its extruderlessConfig file gives the pins. No match (or no data) → null.
 */
export function slotLookup(files: Record<string, string>, folder: string, axes: string[], extruderless: boolean): Record<string, string | null> {
  const def = boardDef(files, folder);
  const xl = typeof def.extruderlessConfig === 'string' && /^[a-z0-9][a-z0-9._-]*\.cfg$/i.test(def.extruderlessConfig) ? def.extruderlessConfig : undefined;
  const text = (extruderless && xl ? files[`configuration/boards/${folder}/${xl}`] : undefined) ?? files[`configuration/boards/${folder}/config.cfg`];
  const sec = text === undefined ? undefined : parseCfg(text).find((s) => s.name.startsWith('board_pins'));
  const pins = new Map(sec?.options.aliases ? parseAliases(sec.options.aliases) : []);
  const slots = def.motorSlots && typeof def.motorSlots === 'object' ? (def.motorSlots as Record<string, { step_pin?: unknown; dir_pin?: unknown }>) : {};
  const out: Record<string, string | null> = {};
  for (const axis of axes) {
    const a = SLOT_ALIAS[axis] ?? axis;
    const step = pins.get(`${a}_step_pin`);
    const dir = pins.get(`${a}_dir_pin`);
    const hit = isPin(step) && isPin(dir) ? Object.entries(slots).find(([, s]) => s && s.step_pin === step && s.dir_pin === dir) : undefined;
    out[axis] = hit ? hit[0] : null;
  }
  return out;
}

export const header = (what: string) =>
  `# ${what}\n# Written by the RavenOS Configurator. Don't edit: change it in the app (it rewrites this file on every save).\n`;

function mcuSection(name: string, link: BoardLink): string {
  if ('serial' in link) return formatSection(name, [['serial', link.serial]]);
  return formatSection(name, [
    ['canbus_uuid', link.canbusUuid],
    ...(link.canbusInterface && link.canbusInterface !== 'can0' ? ([['canbus_interface', link.canbusInterface]] as [string, string][]) : []),
  ]);
}

/** Every board's pin names as boards.cfg writes them: the main board's and each toolboard's (null = no toolboard). */
export interface BoardPins {
  main: [string, string][];
  toolboards: ([string, string][] | null)[];
  /** Extra main boards, same order as BoardsInput.extras. */
  extras?: { id: string; mcu: string; pins: [string, string][]; uartAddress?: Record<string, string> }[];
  /**
   * Main board: the TMC UART address per motor pin prefix (x, y, z0, e …), from the slot the motor sits on, for boards
   * whose drivers share one UART pin. Taken from the slot, not the axis, so a motor moved to another slot keeps the
   * right address (RatOS's quirks.cfg ties it to the axis name).
   */
  uartAddress?: Record<string, string>;
}

/**
 * The pin names per board. Main board: the motor pins come from the slots the motors sit on (board-definition.json
 * motorSlots), named by axis (x_step_pin …); every other pin name comes from the board's own config.cfg. Toolboards:
 * their toolboard-config.cfg pin names.
 */
export function boardPins(x: BoardsInput): BoardPins {
  const mainFolder = boardFolder(x.files, x.main.id);
  if (!mainFolder) throw new Error(`Board "${x.main.id}" isn't in our library`);
  const slots = (boardDef(x.files, mainFolder).motorSlots ?? {}) as Record<string, Record<string, unknown>>;

  const extras = x.extras ?? [];
  const extraFolders = extras.map((e) => {
    const f = boardFolder(x.files, e.id);
    if (!f) throw new Error(`Board "${e.id}" (main board ${extras.indexOf(e) + 2}) isn't in our library or the downloaded data`);
    return f;
  });
  const extraNames = extraMcuNames(extraFolders.map((f, i) => String(boardDef(x.files, f).name ?? extras[i]!.id)));
  const extraMotorPins: [string, string][][] = extras.map(() => []);
  const extraUart: Record<string, string>[] = extras.map(() => ({}));
  const motorPins: [string, string][] = [];
  const uartAddress: Record<string, string> = {};
  for (const m of x.motors) {
    if (!m.slot || m.slot === 'toolboard') continue;
    const em = /^(\d+):(.+)$/.exec(m.slot);
    if (em) {
      const i = +em[1]! - 1;
      const folder = extraFolders[i];
      if (folder === undefined) throw new Error(`Motor ${m.axis} is on main board ${i + 2}, which isn't picked`);
      const es = (boardDef(x.files, folder).motorSlots ?? {}) as Record<string, Record<string, unknown>>;
      const s = es[em[2]!];
      if (!s) throw new Error(`Motor ${m.axis}: slot ${em[2]} isn't on ${extras[i]!.id}`);
      const pre = pinPrefix(m.axis);
      for (const f of SLOT_FIELDS) if (f !== 'endstop_pin' && isPin(s[f])) extraMotorPins[i]!.push([`${pre}_${f}`, s[f] as string]);
      const ea = uartAddressOf(s);
      if (ea !== undefined) extraUart[i]![pre] = ea;
      // The slot's own endstop plug (maker: DRIVER 0 → Endstop 0 …), else the slot's endstop pin.
      const own = boardAliases(x.files, folder, false).find(([n]) => n === `endstop_${/(\d+)$/.exec(em[2]!)?.[1]}_pin`)?.[1];
      const esPin = own ?? (isPin(s.endstop_pin) ? (s.endstop_pin as string) : undefined);
      if (esPin) extraMotorPins[i]!.push([`${pre}_endstop_pin`, esPin]);
      continue;
    }
    const s = slots[m.slot];
    if (!s) throw new Error(`Motor ${m.axis}: slot ${m.slot} isn't on ${x.main.id}`);
    const pre = pinPrefix(m.axis);
    for (const f of SLOT_FIELDS) if (isPin(s[f])) motorPins.push([`${pre}_${f}`, s[f] as string]);
    const ua = uartAddressOf(s);
    if (ua !== undefined) uartAddress[pre] = ua;
  }
  const taken = new Set(motorPins.map(([n]) => n));
  return {
    main: [...motorPins, ...boardAliases(x.files, mainFolder, false).filter(([n]) => !taken.has(n))],
    ...(Object.keys(uartAddress).length ? { uartAddress } : {}),
    toolboards: x.toolboards.map((t, head) => {
      if (!t) return null;
      const folder = boardFolder(x.files, t.id);
      if (!folder) throw new Error(`Toolboard "${t.id}" (T${head}) isn't in our library`);
      return boardAliases(x.files, folder, true);
    }),
    ...(extras.length
      ? {
          extras: extras.map((e, i) => {
            const taken2 = new Set(extraMotorPins[i]!.map(([n]) => n));
            return {
              id: e.id,
              mcu: extraNames[i]!,
              pins: [...extraMotorPins[i]!, ...boardAliases(x.files, extraFolders[i]!, false).filter(([n]) => !taken2.has(n))],
              ...(Object.keys(extraUart[i]!).length ? { uartAddress: extraUart[i]! } : {}),
            };
          }),
        }
      : {}),
  };
}

/**
 * An extra main board's own sensors (Q195, maker's firmware page): its MCU temperature, and each built-in driver's
 * MOSFET thermistor (board pin `driver_<n>_temp_pin`, Generic 3950 with the board's 4.7 kΩ pull-up, 0–100 °C).
 */
function extraSensors(files: Record<string, string>, e: { id: string; mcu: string; pins: [string, string][] }): string[] {
  const folder = boardFolder(files, e.id);
  const def = folder ? boardDef(files, folder) : {};
  const name = String(def.name ?? e.mcu).replace(/[^A-Za-z0-9]+/g, '_');
  const integrated = (def.integratedDrivers ?? {}) as Record<string, string>;
  const out = [formatSection(`temperature_sensor ${name}_MCU_Temp`, [['sensor_type', 'temperature_mcu'], ['sensor_mcu', e.mcu], ['min_temp', 0], ['max_temp', 80]])];
  for (const [n] of e.pins) {
    const k = /^driver_(\d+)_temp_pin$/.exec(n)?.[1];
    if (k === undefined) continue;
    const chip = integrated[`MOTOR${k}`];
    const label = chip ? `${name}_TMC${k}_MOS_Temp` : `${name}_Driver${k}_Temp`;
    out.push(formatSection(`temperature_sensor ${label}`, [['sensor_type', 'Generic 3950'], ['sensor_pin', `${e.mcu}:${n}`], ['pullup_resistor', 4700], ['min_temp', 0], ['max_temp', 100]]));
  }
  return out;
}

/**
 * The Pi as [mcu rpi] (Q85), written commented out (Q357): Klipper checks its clock at start-up and warns "configured
 * for 50Mhz but running at 49/51Mhz" while the Pi is still booting. Only needed for Pi pins; the Pi temperature is
 * temperature_host and doesn't use it. klipper_mcu stays installed, so uncommenting is all it takes.
 */
const hostMcuCommented = () =>
  [
    `# The Pi as a Klipper board. Only needed when something uses Pi pins (rpi:gpioN). Off by default: Klipper warns`,
    `# "MCU 'rpi' configured for 50Mhz but running at 49/51Mhz" after a cold boot, which is harmless. Remove the # to use it.`,
    ...formatSection(`mcu ${HOST_MCU}`, [['serial', '/tmp/klipper_host_mcu']]).split('\n').map((l) => `#${l}`),
  ].join('\n');

/** boards.cfg: the Pi as [mcu rpi] commented out (Q357), the main board as [mcu] + its pin names, each toolboard as [mcu toolboard_tN] + its pin names. */
export function writeBoardsCfg(x: BoardsInput, pins: BoardPins = boardPins(x)): WrittenFile {
  const parts = [
    header('Boards: pin names and connections'),
    hostMcuCommented(),
    mcuSection('mcu', x.main.link),
    formatSection(`board_pins ${x.main.id}`, [['aliases', aliasLines(pins.main)]]),
  ];
  x.toolboards.forEach((t, head) => {
    const p = pins.toolboards[head];
    if (!t || !p) return;
    const mcu = toolboardMcu(head);
    parts.push(mcuSection(`mcu ${mcu}`, t.link), formatSection(`board_pins ${mcu}`, [['mcu', mcu], ['aliases', aliasLines(p)]]));
  });
  (x.extras ?? []).forEach((e, i) => {
    const p = pins.extras?.[i];
    if (!p) return;
    parts.push(mcuSection(`mcu ${p.mcu}`, e.link), formatSection(`board_pins ${p.mcu}`, [['mcu', p.mcu], ['aliases', aliasLines(p.pins)]]), ...extraSensors(x.files, p));
  });
  return { path: 'RavenOS/printer/boards.cfg', text: parts.join('\n\n') + '\n' };
}

/** "a=PA1,\nb=PB2" (Klipper wants the commas between entries). */
const aliasLines = (pins: [string, string][]) => pins.map(([n, p], i) => `${n}=${p}${i < pins.length - 1 ? ',' : ''}`).join('\n');
