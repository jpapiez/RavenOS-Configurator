// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 step 7 (docs/design-t6-config-writer.md "Step 7"): the step-9 save writes our own files.
 *
 * - `RavenOS.cfg` next to printer.cfg (Q99 = 1): `[include RavenOS/ravenos.cfg]`, then the boards,
 *   the frame & motors and the hardware, each under its own heading. Rewritten on every save unless "Make editable"
 *   is on (user 2026-12-08); then Changed on disk → Keep mine · Merge · Take theirs.
 * - `printer.cfg` (config-top.ts): our head + the user's lines kept byte for byte; a heater with no `control` there
 *   gets starting values and a PID reminder below them, a probe its starting z_offset (heater-start.ts, Q212, Q240).
 *
 * This file is pure: the app's choices → the files, and the files → the review rows. Moonraker I/O is the caller's.
 */
import { boardPins, type BoardLink, type BoardsInput, type WrittenFile, writeBoardsCfg } from './config-writer.js';
import { writePrinterCfg, zSwitchDefaults, type EndstopChoice, type PrinterMotor, type ZSwitch } from './config-printer.js';
import { writeHardwareCfg } from './config-hardware.js';
import { cpapDefaultPin, cpapPort, libraryFanOfChoice, libraryFanOptions } from './fan-profiles.js';
import { autosaveBlock, writeTopPrinterCfg } from './config-top.js';
import { BRUSH_HEAD_OLD, CHAMBER_HEAD_OLD, brushTemplate, freshLayout, chamberTemplate, cpapBase, cpapLive, cpapTemplate, hasCpapPins, updateCpap, blockRegion, type CpapPin, dropSensorPins, ledTemplate, mergeBase, mergeBlock, printChoices, pullBlockLines, type BlockNote, type BlockSection } from './printer-block.js';
import { dropGoneParts, SAVE_CONFIG_MARK } from './gone-parts.js';
import { parseCfg } from './klipper-cfg.js';
import { withZDrive, zDriveOf } from './z-drive.js';
import { lastIncludes, planOwnFiles, withOwnIncludes, type OwnPlan } from './own-files.js';
import { probeAddon, type AddonState } from './addons.js';
import { buildChecks, type BuildCheck } from './build-check.js';
import { printerFrame } from './printer-frames.js';
import { BEACON_REMINDER, HEATER, heatersWithControl, isOldPidReminder, pidHint, startOptions, withReminders } from './heater-start.js';
import { zSwitchAt, type HwState } from './hardware.js';
import { boardGuide, guideFanPins, guidePinsOn, type MotorMap } from './wiring.js';
import { isDockProbe } from './hw-lists.js';
import { applyPerformance, splitSlot, stepperOf, type Motor } from './motion.js';
import { libraryDriverOf } from './driver-profiles.js';
import { autotuneMotor, motorTuning, parseMotorDb, type AutotuneDb } from './autotune.js';
import { unifiedDiff } from './merge.js';
import type { ConfigFile } from './summary.js';
import type { MoonrakerClient } from './moonraker.js';

export const RAVENOS_CFG = 'RavenOS.cfg';

export interface RavenConfigInput {
  /** Our library's files (library-data). */
  files: Record<string, string>;
  printer: { id: string; size: string };
  hw: HwState;
  motors: Motor[];
  /** The main board: its id, and its CAN UUID when it sits on CAN. */
  main: { id: string; uuid?: string };
  /** Per toolhead: its toolboard (id, USB path or CAN UUID), null = wired to the main board. */
  toolboards: ({ id: string; bus: 'USB' | 'CAN'; path?: string; uuid?: string } | null)[];
  /** A4: extra main boards (main board 2, 3 …), e.g. the Ouroboros; a motor's slot "1:MOTOR0" sits on extras[0]. */
  extras?: { id: string; uuid?: string }[];
  /** Every USB serial device on the Pi now (Moonraker's by-id paths). */
  serials: string[];
  canInterface?: string;
  /** "Make editable" is on: the heading says the file keeps your edits. */
  editable: boolean;
  /** TMC Autotune's motor list from the Pi (Q152 = 1); null = not readable, every motor on Klipper's defaults. */
  autotune: AutotuneDb | null;
  /** Toolheads whose CPAP blower has no pin in printer.cfg (Q619): ravenFiles fills it in. */
  noCpapPin?: number[];
  /** Where the motor sockets came from: on the build guide's map the config also takes the guide's pins (wiring.ts boardGuide). */
  motorMap?: MotorMap;
  /** The guide's pins are kept after a socket edit by hand (wiring.ts guidePinsOn). */
  guidePins?: boolean;
}

/** The Klipper firmware's USB name ends in the board id (usb-Klipper_<chip>_<id>-if00). */
const byIdName = (p: string) => /\/usb-Klipper_[^_]+_(.+?)-if\d+$/.exec(p)?.[1];
export const beaconSerial = (serials: string[]) => serials.find((p) => /\/usb-Beacon_/.test(p));
/** A USB Cartographer's by-id path (usb-cartographer_cartographer_…, Micron's carto.cfg; Cartographer3D's docs). */
export const cartographerSerial = (serials: string[]) => serials.find((p) => /\/usb-[Cc]artographer_/.test(p));

/**
 * How Klipper reaches each board, from the scan. Missing boards are listed in `missing` (the save is blocked with
 * them): a by-id path only exists once the board runs Klipper and is plugged in.
 */
export function boardLinks(x: Pick<RavenConfigInput, 'main' | 'toolboards' | 'serials' | 'canInterface' | 'hw' | 'extras'>): {
  main?: BoardLink;
  toolboards: (BoardLink | null)[];
  extras: (BoardLink | null)[];
  /** The Beacon's or Cartographer's by-id path, when one is the probe. */
  probeSerial?: string;
  missing: string[];
} {
  const missing: string[] = [];
  const can = (uuid: string): BoardLink => ({ canbusUuid: uuid, ...(x.canInterface ? { canbusInterface: x.canInterface } : {}) });
  let main: BoardLink | undefined;
  if (x.main.uuid) main = can(x.main.uuid);
  else {
    const p = x.serials.find((s) => byIdName(s) === x.main.id);
    if (p) main = { serial: p };
    else missing.push('the main board isn’t on the Pi’s USB (plug it in, check it runs Klipper, then scan again)');
  }
  const toolboards = x.toolboards.map((t, i): BoardLink | null => {
    if (!t) return null;
    if (t.bus === 'CAN') {
      if (t.uuid) return can(t.uuid);
      missing.push(`T${i}’s toolboard has no CAN UUID yet (flash it in Board preparation)`);
      return null;
    }
    const p = (t.path && x.serials.includes(t.path) ? t.path : undefined) ?? x.serials.find((s) => byIdName(s) === `${t.id}-t${i}`);
    if (p) return { serial: p };
    missing.push(`T${i}’s toolboard isn’t on the Pi’s USB (plug it in, then scan again)`);
    return null;
  });
  // Extra main boards: flashed by our flasher with the USB name <id>-b2, -b3 … (flasher.ts serialFor).
  const extras = (x.extras ?? []).map((e, i): BoardLink | null => {
    if (e.uuid) return can(e.uuid);
    const p = x.serials.find((s) => byIdName(s) === `${e.id}-b${i + 2}`);
    if (p) return { serial: p };
    missing.push(`main board ${i + 2} (${e.id}) isn’t on the Pi’s USB (flash it in Board preparation, plug it in, then scan again)`);
    return null;
  });
  // The probe the config is written for: T0's (writeHardwareCfg writes one probe), so its own serial and no other head's.
  const want = probeAddon(x.hw.heads[0]?.probe);
  const beacon = want === 'beacon' ? beaconSerial(x.serials) : undefined;
  if (want === 'beacon' && !beacon) missing.push('the Beacon isn’t on the Pi’s USB (plug it in, then scan again)');
  const cartographer = want === 'cartographer' ? cartographerSerial(x.serials) : undefined;
  if (want === 'cartographer' && !cartographer) missing.push('the Cartographer isn’t on the Pi’s USB (plug it in, then scan again; a CAN Cartographer isn’t supported yet)');
  return { main, toolboards, extras, probeSerial: beacon ?? cartographer, missing };
}

const endstopOf = (v: string | undefined): EndstopChoice => (v === 'endstop-toolboard' || v === 'sensorless' ? v : 'endstop');

/** The banner each part gets inside RavenOS.cfg. */
const banner = (title: string) => `${'#'.repeat(109)}\n### ${title}\n${'#'.repeat(109)}`;
/** A part writer's own two heading lines (config-writer.ts header) are replaced by the banner. */
const body = (f: WrittenFile) => f.text.replace(/^# .*\n# Written by the RavenOS Configurator\..*\n\n?/, '');

const HEAD_FIXED = [
  '# RavenOS.cfg: this printer’s boards, frame, motors and hardware.',
  '# Written by the RavenOS Configurator on every save (backup first). To change it, use the app, or switch on',
  '# "Make editable" in the app’s Summary: then your edits here are kept and the app asks before changing them.',
  '# Your own sections can also go in printer.cfg (they override this file).',
];
const HEAD_EDITABLE = [
  '# RavenOS.cfg: this printer’s boards, frame, motors and hardware.',
  '# Editable ("Make editable" is on in the app): your edits here are kept. When the app has a new version, its',
  '# Summary shows "Changed on disk": Keep mine · Merge · Take theirs (backup first).',
];

/** IDEX printers (T8): RavenOS's IDEX macros and the offsets file (RatOS's variable names, own file). Parking and
 *  loading spots stay "auto": the macros work them out from the X and dual carriage limits. */
const IDEX_PART = [
  '[include RavenOS/macros/idex/*.cfg]',
  '',
  '[save_variables]',
  'filename: ~/printer_data/config/ravenos-variables.cfg',
  '',
].join('\n');

/** The IDEX part; oozeguards (printers that have them) after the include: its T0 / T1 hold the default, the later line wins. */
export const idexPart = (printer: string, files: Record<string, string>) =>
  IDEX_PART + (printerFrame(files, printer)?.oozeguard ? `\n${[0, 1].map((t) => `[gcode_macro T${t}]\nvariable_has_oozeguard: True\n`).join('\n')}` : '');

/**
 * Design §4b: both modes' values for a motor still on the printer's default (the Mainsail switch moves between them).
 * None for a motor the user changed, one without two sets, a library driver, or a voltage change (the supply can't switch).
 */
export function motorModes(m: Motor, db: AutotuneDb | null): { modes?: PrinterMotor['modes'] } {
  if (libraryDriverOf(m.driver)) return {};
  const [n] = applyPerformance([m], false);
  const [p] = applyPerformance([m], true);
  if (!m.def.perf || n!.voltage !== p!.voltage || n!.current === p!.current) return {};
  // Still on the default: in its present mode it must be one of the two.
  if (m.current !== n!.current && m.current !== p!.current) return {};
  const values = (v: Motor) => {
    const t = motorTuning(v, db);
    return { current: v.current, ...(t.kind === 'fixed' ? { registers: t.registers } : {}) };
  };
  return { modes: { normal: values(n!), performance: values(p!) } };
}

/**
 * Z on a switch (Hardware's "Z homes on" = switch, printers whose definition has zSwitch): its homing values and the
 * nozzle's X,Y over it. undefined = Z homes on the probe (or the printer has no Z switch option).
 */
function zSwitchOf(x: RavenConfigInput): ZSwitch | undefined {
  if (x.hw.zHome !== 'switch') return undefined;
  const z = zSwitchDefaults(defaultsOf(x));
  return z ? { ...z, ...(zSwitchAt(x.hw.zSwitchXY) ?? {}) } : undefined;
}

/** The printer definition's defaults (undefined when it can't be read). */
function defaultsOf(x: Pick<RavenConfigInput, 'files' | 'printer'>): unknown {
  try {
    return (JSON.parse(x.files[`configuration/printers/${x.printer.id}/printer-definition.json`] ?? '{}') as { defaults?: unknown }).defaults;
  } catch {
    return undefined;
  }
}

/** RavenOS.cfg as the app writes it now. Throws with a readable message when a part can't be written. */
export function writeRavenOsCfg(x: RavenConfigInput): WrittenFile & { missing: string[]; rgbHeader: string | null; mainPins: Map<string, string> } {
  const links = boardLinks(x);
  const nExtra = x.extras?.length ?? 0;
  for (const m of x.motors) {
    const b = splitSlot(m.slot)?.board ?? 0;
    if (b > nExtra) throw new Error(`Motor ${m.axis} sits on main board ${b + 1}, which isn’t picked in Board preparation.`);
  }
  // With a board missing the file is still built (for the review); the save is blocked by `missing`.
  const link = (l: BoardLink | null | undefined): BoardLink => l ?? { serial: '/dev/serial/by-id/NOT-FOUND' };
  // The printer's Z-drive option sets every Z motor's rotation distance (and microsteps, where its maker gives them).
  const zd = zDriveOf(x.files, x.printer, x.hw.zDrive);
  const motors: PrinterMotor[] = x.motors.map((m) => {
    // Checked against the Pi's own list right here: Klipper refuses a motor name its list doesn't have.
    const t = motorTuning(m, x.autotune);
    const steps = autotuneMotor(m.stepper, x.autotune)?.steps ?? stepperOf(m.stepper)?.steps;
    return {
      axis: m.axis,
      slot: m.slot,
      driver: m.driver,
      stepper: m.stepper,
      voltage: m.voltage,
      current: m.current,
      base: withZDrive(m.axis, m.base, zd),
      ...(t.kind === 'autotune' ? { autotune: { motor: t.motor.name, goal: t.goal, ...(t.motor.own ? { constants: t.motor.own } : {}) } } : {}),
      ...(t.kind === 'fixed' ? { registers: t.registers } : {}),
      ...(steps ? { fullSteps: steps } : {}),
      ...motorModes(m, x.autotune),
    };
  });
  const tbIds = x.toolboards.map((t) => t?.id ?? null);
  const bIn: BoardsInput = {
    files: x.files,
    main: { id: x.main.id, link: link(links.main) },
    motors: motors.map((m) => ({ axis: m.axis, slot: m.slot })),
    toolboards: x.toolboards.map((t, i) => (t ? { id: t.id, link: link(links.toolboards[i]) } : null)),
    ...(nExtra ? { extras: x.extras!.map((e, i) => ({ id: e.id, link: link(links.extras[i]) })) } : {}),
  };
  const pins = boardPins(bIn);
  const boards = writeBoardsCfg(bIn, pins);
  const zSwitch = zSwitchOf(x);
  // Voron printers on Voron's socket map: the config matches Voron's build guide (its bed SSR output, Z endstop,
  // probe and fan pins). Any other map keeps the board's own pin names.
  const guide = boardGuide(defaultsOf(x), guidePinsOn(x), x.main.id);
  const printer = writePrinterCfg({
    files: x.files,
    printer: x.printer,
    performanceMode: x.hw.performanceMode,
    stealthchop: x.hw.stealthchop,
    motors,
    endstops: { x: x.hw.heads.map((h) => endstopOf(h.xEndstop)), y: endstopOf(x.hw.heads[0]?.yEndstop) },
    zProbe: !!x.hw.heads[0]?.probe,
    ...(zSwitch ? { zSwitch } : {}),
    dockProbe: isDockProbe(x.files, x.hw.heads[0]?.probe),
    vaoc: x.hw.heads.length > 1 && !!x.hw.toolheadAlignmentSystem,
    ...(guide ? { guide } : {}),
    pins,
  });
  const hardware = writeHardwareCfg({
    files: x.files,
    printer: x.printer,
    boards: { main: x.main.id, toolboards: tbIds },
    hw: { heads: x.hw.heads, controllerFan: x.hw.controllerFan, chamberLighting: x.hw.chamberLighting, chamberAirFilter: x.hw.chamberAirFilter, toolheadAlignmentSystem: x.hw.toolheadAlignmentSystem },
    ...(x.noCpapPin?.length ? { noCpapPin: x.noCpapPin } : {}),
    ...(zSwitch ? { zOnSwitch: true } : {}),
    ...(guide ? { guide } : {}),
    probeSerial: links.probeSerial,
    pins,
  });
  const text = [
    (x.editable ? HEAD_EDITABLE : HEAD_FIXED).join('\n'),
    '',
    '# RavenOS: base settings and macros (updated through Mainsail’s update page).',
    '[include RavenOS/ravenos.cfg]',
    '',
    banner('BOARDS: pin names and connections'),
    body(boards),
    banner('FRAME & MOTORS: kinematics, steppers, drivers, limits'),
    body(printer),
    banner('HARDWARE: hotends, extruders, probe, fans, accelerometers, sensors'),
    body(hardware),
    ...(x.hw.heads.length > 1 ? [banner('IDEX: tool changes, copy/mirror, tool offsets'), idexPart(x.printer.id, x.files)] : []),
  ].join('\n');
  // Q457: the main board's RGB header (RatOS's ratrig_vaoc_led_pin) for the commented PRINTER_LED block in printer.cfg
  const rgbHeader = new Map(pins.main).get('ratrig_vaoc_led_pin') ?? null;
  return { path: RAVENOS_CFG, text: text.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n'), missing: links.missing, rgbHeader, mainPins: new Map(pins.main) };
}

/** What the app wrote last per file (merge base) and the "Make editable" switch, kept in Moonraker's database. */
export interface RavenSaveMemory {
  editable: boolean;
  lastSaved: Record<string, string>;
}
export const emptyMemory = (): RavenSaveMemory => ({ editable: false, lastSaved: {} });
export function memoryOk(v: unknown): RavenSaveMemory {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<RavenSaveMemory>;
  const L = o.lastSaved && typeof o.lastSaved === 'object' ? Object.fromEntries(Object.entries(o.lastSaved).filter(([, t]) => typeof t === 'string')) : {};
  return { editable: o.editable === true, lastSaved: L as Record<string, string> };
}

/**
 * The Summary's file rows (summary.ts fileRow). printer.cfg is always written (its user part is kept); RavenOS.cfg is overwritten
 * unless editable.
 */
export function reviewFiles(gen: { ravenos: string; top: string; topBase?: string }, disk: { ravenos: string | null; top: string | null }, mem: RavenSaveMemory): ConfigFile[] {
  const row = (fileName: string, next: string, onDisk: string | null, overwrite: boolean, order: number, base?: string): ConfigFile => {
    const last = mem.lastSaved[fileName] ?? null;
    const state = onDisk === null ? 'created' : onDisk === next ? 'unchanged' : 'changed';
    return {
      fileName,
      state,
      diff: onDisk !== null && onDisk !== next ? unifiedDiff(onDisk, next) : null,
      exists: onDisk !== null,
      overwrite,
      order,
      // edited since the app last wrote it (unknown base = treat a differing file as edited)
      changedOnDisk: onDisk !== null && (last === null ? onDisk !== next : onDisk !== last),
      diskContent: onDisk,
      newContent: next,
      lastSavedContent: last,
      ...(base !== undefined && base !== next ? { baseContent: base } : {}),
    };
  };
  return [row(RAVENOS_CFG, gen.ravenos, disk.ravenos, !mem.editable, 1), row('printer.cfg', gen.top, disk.top, true, 2, gen.topBase)];
}

/** Both files for a save: RavenOS.cfg and printer.cfg (top), from the app's choices and the Pi's printer.cfg. */
export function ravenFiles(
  x: RavenConfigInput,
  topOnDisk: string | null,
  ownIncludeLines: string[] = [],
  /** Q334: printer.cfg as the app wrote it last time (merge base of the YOUR PRINTER block), "Use Configurator's" lines. */
  /** keptRavenos: RavenOS.cfg on the Pi while "Make editable" is on (the Summary may keep it instead of ours). */
  opts: { lastTop?: string | null; useOurs?: string[]; keptRavenos?: string | null } = {},
) {
  const idexHw = x.hw.heads.length > 1;
  const first = writeRavenOsCfg(x);
  // C17 + Q619: toolheads whose part fan is a library fan with its own driver get their pin in printer.cfg. A blower
  // without a pin there is left out of RavenOS.cfg, so Klipper always starts.
  // a blower's default port is the guide's part fan port when the fans follow the guide (wiring.ts guideFanPins)
  const rawPin = (n: string) => first.mainPins.get(n);
  const fanPins = guideFanPins(boardGuide(defaultsOf(x), guidePinsOn(x), x.main.id), rawPin);
  const mainPin = fanPins.pinOf;
  // the ports with the guide's fan swap the other way (on or off): a blower pin the app wrote then moves (updateCpap)
  const altPins = guideFanPins(boardGuide(defaultsOf(x), true, x.main.id), rawPin);
  const altPin = fanPins.swapped ? rawPin : altPins.swapped ? altPins.pinOf : null;
  const cpap: CpapPin[] = x.hw.heads.flatMap((h, head) => {
    const lib = libraryFanOfChoice(h.partFan);
    const pin = cpapDefaultPin(mainPin, x.hw.heads, head);
    const was = altPin ? cpapDefaultPin(altPin, x.hw.heads, head) : null;
    return lib ? [{ head, pin, port: cpapPort(mainPin, head), section: idexHw ? `fan_generic part_fan_t${head}` : 'fan', options: libraryFanOptions(lib), ...(was && was !== pin ? { was } : {}) }] : [];
  });
  const block = topOnDisk === null ? null : blockRegion(topOnDisk);
  const hasCpap = (t: string | null | undefined) => /^# CPAP BLOWER:/m.test(t ?? '') || hasCpapPins(t ?? '');
  const willBe = [updateCpap(topOnDisk ?? '', cpap, opts.lastTop ?? null), ...(block !== null && (hasCpap(block) || hasCpap(opts.lastTop)) ? [] : cpapTemplate(cpap))].join('\n');
  const noCpapPin = cpap.map((c) => c.head).filter((h) => !cpapLive(willBe).includes(h));
  const full = noCpapPin.length ? writeRavenOsCfg({ ...x, noCpapPin }) : first;
  // Q334: the lines a builder changes leave RavenOS.cfg for printer.cfg's YOUR PRINTER block
  const pulled = pullBlockLines(full.text);
  const { rgbHeader, mainPins: _pins, ...rest } = full;
  const ravenos = { ...rest, text: pulled.ravenos };
  const idex = /^\[dual_carriage\]/m.test(full.text);
  const beacon = /^\[beacon\]/m.test(full.text);
  const saved = topOnDisk === null ? '' : autosaveBlock(topOnDisk);
  const tuned = new Set(heatersWithControl(saved));
  // PID starting values (Q212) for heaters RavenOS.cfg leaves without control and SAVE_CONFIG hasn't tuned yet
  // (2026-12-12, the user's printer.cfg): in the heater's own section, the PID hint on the control line
  const sections: BlockSection[] = [printChoices({ idex, chamberFilter: !!x.hw.chamberAirFilter, beacon }), ...pulled.sections.map((s) => ({ ...s, lines: [...s.lines] }))];
  for (const h of parseCfg(full.text).filter((s) => HEATER.test(s.name) && s.options.control === undefined && !tuned.has(s.name))) {
    const lines = startOptions(x.printer.id, h.name, x.files).map(([key, v]) => ({ key, value: String(v), ...(key === 'control' ? { note: pidHint(h.name) } : {}) }));
    const same = sections.find((s) => s.name === h.name);
    if (same) same.lines.push(...lines);
    else sections.push({ name: h.name, lines });
  }
  const tail = beacon && !/^#\*# \[beacon model /m.test(saved) ? BEACON_REMINDER : [];
  let notes: BlockNote[] = [];
  let mineCpap: CpapPin[] = [];
  const top = writeTopPrinterCfg(topOnDisk, ownIncludeLines, idex, ({ region, userPart }) => {
    const mine = cpap.filter((c) => !cpapLive(userPart).includes(c.head)); // a pin in your own lines is yours
    mineCpap = mine;
    const layout = (s: BlockSection[]) => freshLayout(s, { idex, rgbHeader, cpap: mine, tail });
    const pins = region === null ? null : dropSensorPins(updateCpap(region, mine, opts.lastTop ?? null), full.text, opts.lastTop ?? null, opts.useOurs);
    const r = mergeBlock({ sections, tail, tailKnown: BEACON_REMINDER, layout, extras: [chamberTemplate(), brushTemplate(idex), ledTemplate(idex ? null : rgbHeader), mine.length && !hasCpapPins(region ?? '') ? cpapTemplate(mine) : []], extrasOld: [CHAMBER_HEAD_OLD, BRUSH_HEAD_OLD, [], []], region: pins?.region ?? null, last: opts.lastTop ?? null, userPart: dropLines(userPart, BEACON_REMINDER), useOurs: opts.useOurs, drop: isOldPidReminder });
    notes = [...(pins?.notes ?? []), ...r.notes];
    return r;
  });
  // A part's calibration stays while either RavenOS.cfg the Summary may keep has it (the build check refuses one left without its part)
  const clean = dropGoneParts(top.text, opts.keptRavenos ? `${full.text}\n${opts.keptRavenos}` : full.text, opts.lastTop ?? null);
  const text = withReminders(clean.text, full.text, x.printer.id, x.files);
  const all = [...notes, ...clean.notes];
  // the merge base keeps the Configurator's value where the user's stays, so a kept line stays theirs next time
  return { ravenos, top: { ...top, text, base: cpapBase(mergeBase(text, all), mineCpap.filter((c) => c.was)) }, notes: all };
}

/** The given whole lines taken out of a text (an old reminder the block now writes itself). */
const dropLines = (text: string, lines: string[]) => text.split('\n').filter((l) => !lines.includes(l)).join('\n');

/** RatOS's backup name: `<name>-<YYYYMMDD_HHMMSS>.cfg` next to the file. */
export function backupName(file: string, d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const dot = file.lastIndexOf('.');
  return dot > 0 ? `${file.slice(0, dot)}-${stamp}${file.slice(dot)}` : `${file}-${stamp}`;
}
/** RatOS keeps the last 5 backups per file. */
export const BACKUPS_TO_KEEP = 5;
/** The backups of `file` among `names` (same folder), oldest first; the ones past BACKUPS_TO_KEEP are to delete. */
export function oldBackups(file: string, names: string[]): string[] {
  const dot = file.lastIndexOf('.');
  const base = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot) : '';
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^${esc(base)}-\\d{8}_\\d{6}${esc(ext)}$`);
  const mine = names.filter((n) => re.test(n)).sort();
  return mine.slice(0, Math.max(0, mine.length - BACKUPS_TO_KEEP));
}

// ---- Through Moonraker (the app has no shell on the Pi) ---------------------------------------------------------

type Mr = Pick<MoonrakerClient, 'downloadText' | 'uploadFile' | 'deleteFile' | 'listFiles' | 'dbGet' | 'dbSet' | 'get' | 'post'>;
/** Where the switch and the merge base live: Moonraker's database, so nothing extra sits in the config folder. */
export const MEMORY_NS = 'r3dtech';
export const MEMORY_KEY = 'ravenosSave';

export async function readMemory(mr: Pick<Mr, 'dbGet'>): Promise<RavenSaveMemory> {
  try {
    return memoryOk(await mr.dbGet(MEMORY_NS, MEMORY_KEY));
  } catch {
    return emptyMemory();
  }
}
export async function writeMemory(mr: Pick<Mr, 'dbSet'>, m: RavenSaveMemory): Promise<void> {
  await mr.dbSet(MEMORY_NS, MEMORY_KEY, m);
}

/** A config file's text, or null when it isn't there. */
export async function readConfigText(mr: Pick<Mr, 'downloadText'>, path: string): Promise<string | null> {
  try {
    return await mr.downloadText('config', path);
  } catch (e) {
    if ((e as { status?: number })?.status === 404) return null;
    throw e;
  }
}

export interface RavenWriteResult {
  fileName: string;
  action: 'created' | 'overwritten' | 'merged' | 'skipped' | 'unchanged';
  /** The backup made next to it on the Pi (RatOS's way, Q98 = 1). */
  backup?: string;
}

/** The Summary's choices per file (saveLists makes them). */
export interface SaveLists {
  overwriteFiles: string[];
  skipFiles: string[];
  mergedFiles: { fileName: string; content: string }[];
}

/**
 * What the save does with one reviewed file, and what the file then holds on the printer. The writer and the build
 * checks both use this, so the checks are of what the save leaves on the printer.
 */
export function fileTarget(f: ConfigFile, lists: SaveLists): { merged: boolean; write: boolean; target: string; after: string | null } {
  const m = lists.mergedFiles.find((x) => x.fileName === f.fileName);
  const target = m ? m.content : (f.newContent ?? '');
  const write = !lists.skipFiles.includes(f.fileName) && (!!m || f.state === 'created' || !!f.overwrite || lists.overwriteFiles.includes(f.fileName));
  const unchanged = f.state === 'unchanged' && !m;
  return { merged: !!m, write, target, after: unchanged || write ? target : (f.diskContent ?? null) };
}

/** Each reviewed file as it will be on the printer after the save (null = not there). */
export function filesAfter(rows: ConfigFile[], lists: SaveLists): Record<string, string | null> {
  return Object.fromEntries(rows.map((f) => [f.fileName, fileTarget(f, lists).after]));
}

/** Klipper's SAVE_CONFIG block (#*# lines) as config text; Klipper applies it last. */
export function saveConfigText(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((l) => l.startsWith('#*#'))
    .map((l) => l.replace(/^#\*#\s?/, ''))
    .join('\n');
}

const GLOB = /[*?[]/;
/** A Klipper include glob (Python glob: * and ? stay within one folder) as a RegExp over paths under config/. */
function globRe(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 2);
      if (end < 0) re += '\\[';
      else {
        const body = glob.slice(i + 1, end);
        re += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\\/]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
/** The files an include line names: a glob's matches in `list` (sorted, as Klipper does), else the one path. */
const includeTargets = (path: string, list: string[] | undefined): string[] | null =>
  GLOB.test(path) ? (list ? list.filter((p) => globRe(path).test(p)).sort() : null) : [path];
const INCLUDE_LINE = /^\[include\s+(\S(?:.*\S)?)\s*\]\s*$/;
/**
 * Where an include line points, as a path under config/: relative to the including file, or through the printer's config
 * folder when written absolute (/home/<user>/printer_data/config/…, ~/printer_data/config/…). A glob's brackets stay
 * whole ("timelapse.cf[g]"). undefined = not an include line; path null = outside config/ (raw: as written).
 */
function includePath(line: string, file: string): { path: string | null; raw: string } | undefined {
  const m = INCLUDE_LINE.exec(line.replace(/(^|\s)[#;].*$/, '').trim());
  if (!m || /^\s/.test(line)) return undefined;
  const raw = m[1]!;
  const root = /^(?:~|\/home\/[^/]+)\/printer_data\/config\/(.*)$/.exec(raw);
  if (!root && /^[/~]/.test(raw)) return { path: null, raw };
  const p = root ? root[1]! : (file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '') + raw;
  const parts: string[] = [];
  for (const x of p.split('/')) {
    if (!x || x === '.') continue;
    if (x === '..') {
      if (!parts.length) return { path: null, raw };
      parts.pop();
    } else parts.push(x);
  }
  return { path: parts.join('/'), raw };
}
/** The include paths (under config/) in one file's text. */
const includesIn = (text: string, file: string): string[] => text.split(/\r?\n/).flatMap((l) => (includePath(l, file)?.path ? [includePath(l, file)!.path!] : []));

/**
 * printer.cfg with its includes put in place (as Klipper reads it) and its SAVE_CONFIG block last. `read` gives an
 * included file's text by its path under config/ (null = not readable: listed in `unresolved`). An include is
 * relative to the file that has it (includePath). A glob is expanded over `list` (the paths under config/ after the
 * save); without a list it's unresolved. Loops and includes outside config/ are unresolved.
 */
export function effectiveConfig(top: string, read: (path: string) => string | null, list?: string[]): { text: string; unresolved: string[] } {
  const unresolved: string[] = [];
  const miss = (p: string) => void (unresolved.includes(p) || unresolved.push(p));
  const expand = (text: string, file: string, seen: string[]): string =>
    text
      .split(/\r?\n/)
      .map((l) => {
        const inc = includePath(l, file);
        if (!inc) return l;
        if (inc.path === null) return miss(inc.raw), '';
        const path = inc.path;
        const targets = includeTargets(path, list);
        if (!targets) return miss(path), '';
        return targets
          .map((t) => {
            const body = seen.includes(t) || seen.length > 32 ? null : read(t);
            if (body === null) return miss(t), '';
            return expand(body.replace(/^#\*#.*$/gm, ''), t, [...seen, t]);
          })
          .join('\n');
      })
      .join('\n');
  return { text: `${expand(top.replace(/^#\*#.*$/gm, ''), 'printer.cfg', [])}\n${SAVE_CONFIG_MARK}\n${saveConfigText(top)}`, unresolved };
}

/**
 * The files printer.cfg includes, by path under config/, read from the Pi, and the paths under config/ after the save
 * (for globs). `have` = files known already (the files as they'll be after the save; null = not there): not read, but
 * what they include is.
 */
export async function readIncludes(mr: Pick<Mr, 'downloadText' | 'listFiles'>, top: string, have: Record<string, string | null>): Promise<{ files: Record<string, string | null>; list: string[] }> {
  const out: Record<string, string | null> = { ...have };
  let list: string[] | undefined;
  const paths = async () =>
    (list ??= [...new Set([...(await mr.listFiles('config')).map((e) => e.path), ...Object.keys(have)])].filter((p) => have[p] !== null));
  const queue = [...includesIn(top, 'printer.cfg'), ...Object.entries(have).flatMap(([p, t]) => (t ? includesIn(t, p) : []))];
  for (let n = 0; queue.length && n < 60; n++) {
    const inc = queue.shift()!;
    for (const path of includeTargets(inc, GLOB.test(inc) ? await paths() : undefined) ?? []) {
      if (path in out) continue;
      out[path] = await readConfigText(mr, path);
      if (out[path]) queue.push(...includesIn(out[path]!, path));
    }
  }
  return { files: out, list: await paths() };
}

/**
 * Write the reviewed files (the Summary's overwrite / skip / merged lists, as saveLists makes them). Before a file
 * is replaced, its old text is copied next to it as `<name>-<date>.cfg` and only the last 5 such copies stay (RatOS).
 * The merge base (what the app generated) is remembered for each written file.
 */
export async function writeRavenFiles(
  mr: Mr,
  rows: ConfigFile[],
  lists: SaveLists,
  editable: boolean,
  now = new Date(),
  /** Q328 = 1: a new install (built and written by the app) keeps no backup copies; later saves do. */
  { backups = true }: { backups?: boolean } = {},
): Promise<RavenWriteResult[]> {
  const mem = await readMemory(mr);
  mem.editable = editable;
  const out: RavenWriteResult[] = [];
  let listing: string[] | null = null;
  for (const f of rows) {
    const { merged, target, write } = fileTarget(f, lists);
    if (f.state === 'unchanged' && !merged) {
      mem.lastSaved[f.fileName] = f.baseContent ?? target;
      out.push({ fileName: f.fileName, action: 'unchanged' });
      continue;
    }
    if (!write) {
      out.push({ fileName: f.fileName, action: 'skipped' });
      continue;
    }
    // The file on the Pi now (read again: it may have changed since the review).
    const onDisk = await readConfigText(mr, f.fileName);
    let backup: string | undefined;
    if (backups && onDisk !== null && onDisk !== target) {
      backup = backupName(f.fileName, now);
      await mr.uploadFile('config', backup, onDisk);
      listing ??= (await mr.listFiles('config')).map((e) => e.path);
      if (!listing.includes(backup)) listing.push(backup);
      for (const old of oldBackups(f.fileName, listing)) {
        await mr.deleteFile('config', old);
        listing = listing.filter((n) => n !== old);
      }
    }
    if (onDisk !== target) await mr.uploadFile('config', f.fileName, target);
    mem.lastSaved[f.fileName] = merged ? (f.newContent ?? target) : (f.baseContent ?? f.newContent ?? target);
    out.push({ fileName: f.fileName, action: merged ? 'merged' : onDisk === null ? 'created' : onDisk === target ? 'unchanged' : 'overwritten', ...(backup ? { backup } : {}) });
  }
  await writeMemory(mr, mem);
  return out;
}

/** Mainsail's sidebar entry for our VAOC page (the install script writes Configurator and Realtime Analysis). */
export const VAOC_NAV = {
  title: 'VAOC',
  href: '/r3dtech/vaoc/',
  target: '',
  position: 82,
  icon: 'M15,8V16H5V8H15M16,6H4A1,1 0 0,0 3,7V17A1,1 0 0,0 4,18H16A1,1 0 0,0 17,17V13.5L21,17.5V6.5L17,10.5V7A1,1 0 0,0 16,6Z',
};

/**
 * Hardware decides: on an IDEX with a VAOC, Mainsail's sidebar (.theme/navi.json) gets our VAOC page (it replaces the
 * RatOS one of the same title); otherwise a VAOC entry goes. Other entries stay as they are. Returns whether it wrote.
 */
export async function updateVaocNav(mr: Pick<Mr, 'downloadText' | 'uploadFile'>, vaoc: boolean): Promise<boolean> {
  const text = await readConfigText(mr, '.theme/navi.json');
  let items: { title?: string; position?: number }[] = [];
  try {
    const parsed: unknown = text ? JSON.parse(text) : [];
    if (Array.isArray(parsed)) items = parsed;
  } catch {
    // a broken file is rewritten with what we can keep (nothing)
  }
  const next = items.filter((i) => i?.title !== VAOC_NAV.title);
  if (!vaoc && next.length === items.length) return false; // nothing to take out: the file stays untouched
  if (vaoc) next.push(VAOC_NAV);
  next.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const out = JSON.stringify(next, null, 2) + '\n';
  if (out === text) return false;
  await mr.uploadFile('config', '.theme/navi.json', out);
  return true;
}

/** The VAOC camera's fixed name (RavenOS scripts/ravenos-system.sh, udev). */
export const VAOC_CAMERA_DEVICE = '/dev/RavenOS/vaoc-camera';

/**
 * Q329 = 1: crowsnest's [cam 1] (port 8080, /webcam/) is the VAOC camera on an IDEX. The install script does it when the
 * camera was plugged in; step 9 does it again here. Another camera found on [cam 1] moves to the first free [cam 2-4]
 * (its port with it). Q29: a Pi 5 has no H264 encoder → ustreamer, else camera-streamer.
 * Returns null when nothing changes (or there's no room to move the other camera).
 */
export function vaocCameraConf(text: string, pi5: boolean): { text: string; moved: { from: number; to: number } | null } | null {
  const parts = text.split(/^(?=\[cam \d+\])/m);
  const head = parts[0] ?? '';
  const cams = parts.slice(1).map((s) => ({ n: Number(/^\[cam (\d+)\]/.exec(s)![1]), body: s }));
  const dev = (s: string) => /^device:\s*(\S+)/m.exec(s)?.[1] ?? '';
  if (cams.some((c) => c.n === 1 && dev(c.body) === VAOC_CAMERA_DEVICE)) return null;
  let moved: { from: number; to: number } | null = null;
  const one = cams.find((c) => c.n === 1);
  if (one) {
    const to = [2, 3, 4].find((n) => !cams.some((c) => c.n === n));
    if (!to) return null;
    one.n = to;
    one.body = one.body.replace(/^\[cam 1\]/, `[cam ${to}]`).replace(/^port:\s*\d+/m, `port: ${8079 + to}`);
    moved = { from: 1, to };
  }
  const vaoc =
    `[cam 1]\n# VAOC camera (RavenOS IDEX nozzle alignment), keep it on port 8080\nmode: ${pi5 ? 'ustreamer' : 'camera-streamer'}\n` +
    `port: 8080\ndevice: ${VAOC_CAMERA_DEVICE}\nresolution: 1920x1080\nmax_fps: 30\n`;
  const rest = cams.sort((a, b) => a.n - b.n).map((c) => c.body.replace(/\n*$/, '\n'));
  return { text: head.replace(/\n*$/, '\n\n') + [vaoc, ...rest].join('\n'), moved };
}

/** Step 9 on an IDEX with a VAOC: crowsnest's [cam 1] = VAOC camera, a Mainsail webcam on the moved camera follows it. */
export async function updateVaocCamera(mr: Pick<Mr, 'downloadText' | 'uploadFile' | 'get' | 'post'>, vaoc: boolean): Promise<boolean> {
  if (!vaoc) return false;
  const text = await readConfigText(mr, 'crowsnest.conf');
  if (text === null) return false; // no camera installed
  const info = await mr.get<{ system_info?: { cpu_info?: { model?: string } } }>('/machine/system_info').catch(() => null);
  const next = vaocCameraConf(text, /Raspberry Pi 5|Compute Module 5/.test(info?.system_info?.cpu_info?.model ?? ''));
  if (!next) return false;
  await mr.uploadFile('config', 'crowsnest.conf', next.text);
  if (next.moved) {
    const list = await mr.get<{ webcams?: { uid?: string; name?: string; stream_url?: string; snapshot_url?: string }[] }>('/server/webcams/list').catch(() => null);
    const to = `/webcam${next.moved.to}/`;
    for (const w of list?.webcams ?? []) {
      if (!w.uid || !w.stream_url?.startsWith('/webcam/')) continue;
      await mr.post('/server/webcams/item', {
        uid: w.uid,
        name: w.name ?? '',
        stream_url: w.stream_url.replace('/webcam/', to),
        snapshot_url: (w.snapshot_url ?? '/webcam/?action=snapshot').replace('/webcam/', to),
      });
    }
  }
  await mr.post('/machine/services/restart', { service: 'crowsnest' }).catch(() => {});
  return true;
}

/** Klipper's print state (Moonraker's print_stats), '' when Klipper doesn't answer. */
export async function printState(mr: Pick<Mr, 'get'>): Promise<string> {
  try {
    const q = await mr.get<{ status?: { print_stats?: { state?: string } } }>('/printer/objects/query?print_stats=state');
    return q?.status?.print_stats?.state ?? '';
  } catch {
    return '';
  }
}
export const isPrinting = (state: string) => state === 'printing' || state === 'paused';

/**
 * Q31 (as RatOS): after a save Klipper restarts, never during a print. A service restart (not RESTART), so the
 * Klipper modules are linked again first (install script's ExecStartPre) and Python module changes load.
 */
export async function restartKlipperIfIdle(mr: Pick<Mr, 'get' | 'post'>): Promise<'restarted' | 'printing'> {
  if (isPrinting(await printState(mr))) return 'printing';
  // Q501: last one used wins. The app's save beats the performance switch's saved position (raven_performance.py);
  // best effort: Klipper may be stopped, or the printer has no switch.
  await mr.post('/printer/gcode/script', { script: 'RAVEN_PERFORMANCE_RESET' }).catch(() => undefined);
  await mr.post('/machine/services/restart', { service: 'klipper' });
  return 'restarted';
}

/** What the app sends for a save: the choices, without the library files (the desktop side has those) or the scan. */
export interface RavenSaveState {
  printer: { id: string; size: string };
  hw: HwState;
  motors: Motor[];
  main: { id: string; uuid?: string };
  toolboards: RavenConfigInput['toolboards'];
  /** A4: extra main boards (main board 2, 3 …). */
  extras?: RavenConfigInput['extras'];
  canInterface?: string;
  /** Include lines of your own files (ownIncludes), kept right under RavenOS.cfg's in printer.cfg. */
  ownIncludes: string[];
  /** Q345: YOUR PRINTER lines where "Use Configurator's" was pressed (section/key). */
  useOurs?: string[];
  /** Build checks confirmed in the Summary (checksKey of what was shown); the save refuses without a match. */
  confirmed?: string;
  /** Where the motor sockets came from (missing: saved before maps were kept, the board’s default map). */
  motorMap?: MotorMap;
  /** The config keeps the build guide's pins (bed SSR output, Z endstop, probe, fans) after a socket edit by hand. */
  guidePins?: boolean;
}

/** The USB devices on the Pi now (by-id paths), from Moonraker. */
export async function piSerials(mr: Pick<Mr, 'get'>): Promise<string[]> {
  try {
    const r = await mr.get<{ serial_devices?: { path_by_id?: unknown }[] }>('/machine/peripherals/serial');
    return (r?.serial_devices ?? []).map((d) => d?.path_by_id).filter((p): p is string => typeof p === 'string');
  } catch {
    return [];
  }
}

/**
 * The RavenOS.cfg that stays on the printer after the save while "Make editable" is on (null = ours replaces it, or
 * the switch is off): the merge when the Summary merges it, nothing when it overwrites it, else the one on the Pi.
 */
export function ravenosKept(editable: boolean, onDisk: string | null, lists: SaveLists): string | null {
  if (!editable) return null;
  const merged = lists.mergedFiles.find((m) => m.fileName === RAVENOS_CFG)?.content;
  if (merged !== undefined) return merged;
  return lists.overwriteFiles.includes(RAVENOS_CFG) ? null : onDisk;
}

/** The review: both files generated from the choices and compared with the Pi (a compare, nothing is written). */
export async function planRavenSave(
  mr: Mr,
  files: Record<string, string>,
  s: RavenSaveState,
  /** The Pi's motor_database.cfg as just read (or the PC's last copy); null = Klipper's defaults for every motor. */
  motorDb: string | null = null,
  /** The Summary's choices: the checks are of the files as these leave them. */
  lists: SaveLists = { overwriteFiles: [], skipFiles: [], mergedFiles: [] },
  /** Your own files as the save writes them next (the checks include them). */
  own?: OwnSave,
): Promise<{ rows: ConfigFile[]; missing: string[]; editable: boolean; blockNotes: BlockNote[]; checks: BuildCheck[]; ownPlan?: OwnPlan }> {
  const [serials, mem, ravenosOnDisk, topOnDisk] = await Promise.all([piSerials(mr), readMemory(mr), readConfigText(mr, RAVENOS_CFG), readConfigText(mr, 'printer.cfg')]);
  const autotune = motorDb ? parseMotorDb(motorDb) : null;
  // The RavenOS.cfg the printer keeps after the save: none when the Summary overwrites it, the merge when it merges.
  const keptRavenos = ravenosKept(mem.editable, ravenosOnDisk, lists);
  const gen = ravenFiles({ files, printer: s.printer, hw: s.hw, motors: s.motors, main: s.main, toolboards: s.toolboards, ...(s.extras?.length ? { extras: s.extras } : {}), serials, canInterface: s.canInterface, editable: mem.editable, autotune, ...(s.motorMap ? { motorMap: s.motorMap } : {}), ...(s.guidePins !== undefined ? { guidePins: s.guidePins } : {}) }, topOnDisk, s.ownIncludes, { lastTop: mem.lastSaved['printer.cfg'] ?? null, useOurs: s.useOurs ?? [], keptRavenos });
  const planned = reviewFiles({ ravenos: gen.ravenos.text, top: gen.top.text, topBase: gen.top.base }, { ravenos: ravenosOnDisk, top: topOnDisk }, mem);
  // Your own files' plan, made once: the checks are of it and the save writes it (writeOwnFiles(…, ownPlan)).
  const ownPlan = own ? await planOwnFiles(mr, own.addons, own.useOurs) : undefined;
  const checks = await checksAfter(mr, files, s, planned, lists, own && ownPlan ? { ...own, plan: ownPlan } : undefined);
  return { rows: planned, missing: gen.ravenos.missing, editable: mem.editable, blockNotes: gen.notes, checks, ...(ownPlan ? { ownPlan } : {}) };
}

/** Your own files (add-ons, macros) as the save then writes them: their writer runs right after the config's. */
export interface OwnSave {
  addons: AddonState;
  useOurs: string[];
}

/**
 * The build checks of what the printer will hold after the save: the reviewed files as the Summary's choices leave them
 * (written, merged or left as they are), your own files and their include lines as their writer leaves them,
 * printer.cfg's includes read from the Pi (globs expanded), SAVE_CONFIG last.
 */
export async function checksAfter(
  mr: Pick<Mr, 'downloadText' | 'listFiles' | 'dbGet'>,
  files: Record<string, string>,
  s: RavenSaveState,
  rows: ConfigFile[],
  lists: SaveLists,
  own?: OwnSave & { plan: OwnPlan },
): Promise<BuildCheck[]> {
  const after = filesAfter(rows, lists);
  if (own) {
    const plan = own.plan;
    for (const u of plan.uploads) after[u.path] = u.text;
    for (const p of plan.deletes) after[p] = null;
    const before = after['printer.cfg'];
    if (before != null) {
      after['printer.cfg'] = withOwnIncludes(before, own.addons, await lastIncludes(mr));
      // What the own files' writer writes: exactly this, and only onto this printer.cfg.
      plan.top = { before, after: after['printer.cfg']! };
    }
  }
  const top = after['printer.cfg'] ?? '';
  const { files: known, list } = await readIncludes(mr, top, after);
  const eff = effectiveConfig(top, (p) => known[p] ?? null, list);
  return buildChecks(files, s, eff.text, eff.unresolved);
}

/** "Make editable" for RavenOS.cfg: kept in the same memory as the merge base. */
export async function setRavenEditable(mr: Pick<Mr, 'dbGet' | 'dbSet'>, editable: boolean): Promise<boolean> {
  const m = await readMemory(mr);
  m.editable = editable;
  await writeMemory(mr, m);
  return editable;
}
