// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * The Summary ("Confirm your setup"): the checks per section, and one row per configuration file with what a save does to it.
 */
import { macroLabel, macroSets, mmuKind, OWN_LINES_FILE, rowTools, toolRange, type AddonState, type MmuRow } from './addons.js';
import { cpapNotice, needsBoard, pt1000Warning, sensorWired, FILAMENT_SENSORS, type HwLists, type HwState } from './hardware.js';
import { cpapPinFrom, FAN_CHOICE_PREFIX } from './fan-profiles.js';
import { sensorlessWhy, SENSORLESS_TUNE } from './sensorless.js';
import { motionIssues, type MotionBoard, type Motor } from './motion.js';
import { macroNameOk, motorClashText, motorConstantClashes, type OwnFileState } from './own-files.js';
import type { AutotuneDb } from './autotune.js';

export type IssueLevel = 'error' | 'warning' | 'note';
export interface Issue {
  level: IssueLevel;
  /** First line, bold. */
  title?: string;
  text: string;
  /** Asks where this toolhead's X endstop is plugged in: the toolboard, or the main board as picked. */
  xEndstopAsk?: number;
  /** Asks you to confirm the printer's default hotend for this toolhead ("use this one"), or pick another. */
  hotendAsk?: number;
  /** Where it's fixed: an inner step (1–6). */
  fixIn?: number;
  /** Shown in its own card beside the Summary, not inside the section (PT1000 jumper, user 2026-12-06). */
  side?: boolean;
}

export type SectionId = 'general' | `T${number}` | 'motion' | 'mmu' | 'addons';
export type Issues = Record<SectionId, Issue[]>;

export type SummaryToolboard = { name: string; detected: boolean; bus?: 'CAN' | 'USB'; uuid?: string } | null;

/** Summary → General "Connection": how each board talks to the Pi. */
export function connectionLine(toolboards: SummaryToolboard[], canInterface = 'can0', controlboardUuid?: string): string {
  const parts = [controlboardUuid ? `Controlboard: CAN (${canInterface}) · ${controlboardUuid}` : 'Controlboard: USB'];
  toolboards.forEach((t, i) => {
    if (t) parts.push(`T${i} toolboard: ${t.bus === 'CAN' ? `CAN (${canInterface})${t.uuid ? ` · ${t.uuid}` : ''}` : 'USB'}`);
  });
  return parts.join(' · ');
}

export interface SummaryInput {
  hw: HwState;
  lists: HwLists | null;
  /** The main board was found on the Pi (scan). */
  mainDetected: boolean;
  /** Per toolhead: its toolboard and whether the scan found it; null = wired to the main board. */
  toolboards: SummaryToolboard[];
  /** The save can write boards on CAN. */
  canSave?: boolean;
  /** The main board sits on the CAN bus with this UUID (inner step 2); missing = USB. */
  mainCanUuid?: string;
  /** The main board is set to CAN (comms mode CAN, or Mix + its switch), with or without a UUID yet. */
  mainOnCan?: boolean;
  /** Name of the main board, for messages. */
  mainName?: string;
  motors: Motor[] | null;
  motionBoards: MotionBoard[];
  /** Q575: the motor slots still have the names of an older save (moved once the boards were read): blocks the save. */
  oldSlotNames?: boolean;
  /** The save can write main boards 2–4. */
  extraBoards?: boolean;
  addons: AddonState;
  /** Add-on boards not flashed yet (names), e.g. ["BTT ViViD buffer"]. */
  addonNotFlashed: string[];
  /** "Toolhead X endstop: use the controlboard" answers, per toolhead index. */
  xEndstopKeep: number[];
  /** T6 step 7: boards (or the Beacon) the save can't find on the Pi; each blocks the save. */
  boardsMissing?: string[];
  /** TMC Autotune's motor list on the Pi (own files must not redefine its motors); null/missing = not read. */
  autotune?: AutotuneDb | null;
}

const NOT_CONNECTED = (what: string) =>
  `The Pi can’t see your ${what} at the moment. Check its cable and power. A board that doesn’t run Klipper yet is flashed in Board preparation.`;

export function summaryIssues(x: SummaryInput): Issues {
  const I: Issues = { general: [], motion: [], mmu: [], addons: [] };
  if (!x.mainDetected) I.general.push({ level: 'warning', text: NOT_CONNECTED('main board'), fixIn: 2 });
  // Q333-1: nothing cools the drivers and the main board; most printers have a fan there.
  if (!x.hw.controllerFan || x.hw.controllerFan === 'none')
    I.general.push({
      level: 'warning',
      title: 'No MCU cooling fan',
      text: 'Nothing is picked for the fan that cools the main board and its drivers. If your printer has one, pick it in Hardware so Klipper turns it on whenever the motors or heaters are on. If it really has none, you can save as it is.',
      fixIn: 5,
    });
  // Ours (T6 step 7): Klipper finds a USB board by its by-id path, which only exists while it's plugged in and runs Klipper.
  for (const m of x.boardsMissing ?? []) I.general.push({ level: 'error', title: 'Not found on the Pi', text: `${m[0]!.toUpperCase()}${m.slice(1)}.`, fixIn: 3 });
  // A main board on CAN is saved by its UUID.
  if (x.mainOnCan && !x.mainCanUuid)
    I.general.push({ level: 'error', title: `${x.mainName ?? 'Main board'}: no CAN UUID yet`, text: 'The main board is set to CAN, but it has no CAN UUID yet. Flash it in Board preparation: the app reads its UUID right after flashing and puts it under [mcu].', fixIn: 4 });
  if ((x.mainCanUuid || x.mainOnCan) && !x.canSave)
    I.general.push({ level: 'error', title: `${x.mainName ?? 'Main board'}: on CAN`, text: 'This Pi’s configurator can only write a main board on USB, so a main board on CAN can’t be saved yet. It comes with our configurator update; until then connect it by USB.', fixIn: 2 });
  x.hw.heads.forEach((h, i) => {
    const L: Issue[] = (I[`T${i}`] = []);
    const tb = x.toolboards[i];
    if (tb && !tb.detected) L.push({ level: 'warning', text: NOT_CONNECTED('toolboard'), fixIn: 3 });
    // A CAN toolboard is saved by its UUID.
    if (tb?.bus === 'CAN' && !x.canSave)
      L.push({ level: 'error', title: `${tb.name}: on CAN`, text: 'This Pi’s configurator can only write USB boards, so a CAN toolboard can’t be saved yet. It comes with our configurator update; until then connect it by USB.', fixIn: 3 });
    else if (tb?.bus === 'CAN' && !tb.uuid)
      L.push({ level: 'error', title: `${tb.name}: no CAN UUID yet`, text: 'Klipper finds a CAN board by its UUID, and this one hasn’t shown up on the bus yet. Flash it for CAN in Board preparation: it reads the UUID and puts it under its toolhead.', fixIn: 3 });
    if (pt1000Warning(h, !!tb))
      L.push({
        level: 'warning',
        side: true,
        title: 'PT1000 on a toolboard: check the jumper',
        text: 'Many toolboards read a PT1000 correctly only with a jumper set for it. Look up the PT1000 jumper in your board’s manual. Without it Klipper shows a wrong hotend temperature or stops with an ADC error.',
      });
    if (tb && h.xEndstop === 'endstop' && !x.xEndstopKeep.includes(i))
      L.push({
        level: 'warning',
        text: `T${i}’s X endstop is set to the main board, but this toolhead has a toolboard. Is the endstop plugged into the toolboard?`,
        xEndstopAsk: i,
      });
    for (const a of i === 0 ? (['x', 'y'] as const) : (['x'] as const)) {
      if ((a === 'x' ? h.xEndstop : h.yEndstop) !== 'sensorless') continue;
      const A = a.toUpperCase();
      const why = sensorlessWhy(a, x.hw.heads.length > 1, x.motors, x.motionBoards);
      L.push(why ? { level: 'error', title: `${A} can’t home sensorless`, text: why.long, fixIn: 5 } : { level: 'warning', title: `${A} homes sensorless: tune it first`, text: SENSORLESS_TUNE });
    }
    // 2026-12-12: nothing is guessed: a part the printer's default leaves out stays empty until it's picked.
    const hl = x.lists?.heads[i];
    if (x.lists && hl) {
      const need: [string | undefined, string, number][] = [
        [h.hotend, 'Hotend', x.lists.hotends.length],
        [h.thermistor, 'Hotend thermistor', x.lists.thermistors.length],
        [h.extruder, 'Extruder', x.lists.extruders.length],
        [h.xEndstop, 'X endstop', hl.xEndstop.length],
        [h.yEndstop, 'Y endstop', hl.yEndstop.length],
        [h.partFan, 'Part cooling fan', hl.partFan.length],
        [h.hotendFan, 'Hotend fan', hl.hotendFan.length],
      ];
      for (const [v, name, n] of need)
        if (!v && n) L.push({ level: 'error', title: `${name}: not picked`, text: `The printer’s defaults don’t say which ${name.toLowerCase()} T${i} has. Pick it in Hardware; RavenOS doesn’t guess.`, fixIn: 5 });
    }
    // Build checks (2026-12-23): the hotend sets the heater's limits and thermistor, so the printer's default one is
    // only written once you say it's the one on T{i} (or pick another).
    if (h.hotend && !x.hw.picked.includes(`T${i}.hotend`)) {
      const name = x.lists?.hotends.find((o) => o.id === h.hotend)?.title ?? h.hotend;
      L.push({ level: 'error', title: `Hotend: confirm it`, text: `T${i}’s hotend is the printer’s default, ${name}. Its thermistor and heater limits are written from it, so confirm it’s the one on your toolhead, or pick yours in Hardware.`, hotendAsk: i, fixIn: 5 });
    }
    // Q619: the blower's pin, once more before the save
    const blower = h.partFan?.startsWith(FAN_CHOICE_PREFIX) ? hl?.partFan.find((o) => o.id === h.partFan) : undefined;
    if (blower) L.push({ level: 'warning', ...cpapNotice(i, cpapPinFrom(blower.ports, x.hw.heads, i)), fixIn: 5 });
    // 2026-12-12: nothing is guessed: a sensor whose board nobody picked can't be saved.
    if (needsBoard(h.filamentSensor)) {
      const s = FILAMENT_SENSORS.find((c) => c.id === h.filamentSensor!.id);
      L.push({ level: 'error', title: `${s?.title ?? h.filamentSensor!.id}: pick its board`, text: `Pick the board T${i}’s filament sensor is plugged into (main board or Toolhead T${i}) in Hardware. RavenOS writes its pins only for the board you pick.`, fixIn: 5 });
    }
    // Ours: a filament sensor no board has the pins for can't be saved (DESIGN: "it can only be saved once it's wired").
    const list = x.lists?.heads[i]?.filamentSensor ?? [];
    if (h.filamentSensor && x.lists && !sensorWired(h.filamentSensor, list)) {
      const s = FILAMENT_SENSORS.find((c) => c.id === h.filamentSensor!.id);
      L.push({ level: 'error', title: `${s?.title ?? h.filamentSensor.id}: not wired`, text: `No board here has the pins for it${s ? ` (it needs ${s.needs})` : ''}. Pick another sensor or None, or add the pin to the board data.`, fixIn: 5 });
    }
  });
  // Q376 = 1: on a printer with more than one toolhead, warn when some have a filament sensor and others don't.
  const withSensor = x.hw.heads.flatMap((h, i) => (h.filamentSensor ? [`T${i}`] : []));
  if (x.hw.heads.length > 1 && withSensor.length && withSensor.length < x.hw.heads.length)
    x.hw.heads.forEach((h, i) => {
      if (h.filamentSensor) return;
      const has = withSensor.join(' and ');
      I[`T${i}`]!.push({
        level: 'warning',
        title: 'No filament sensor on this toolhead',
        text: `${has} ${withSensor.length > 1 ? 'have' : 'has'} a filament sensor, T${i} has none. If T${i} runs out of filament, the print won’t pause by itself. If T${i} has a sensor, pick it in Hardware. If it really has none, you can save as it is.`,
        fixIn: 5,
      });
    });
  const parts = [
    ['chamberLighting', 'Chamber lighting'],
    ['chamberAirFilter', 'Chamber air filter'],
    ['toolheadAlignmentSystem', 'Toolhead alignment'],
  ] as const;
  for (const [k, name] of parts)
    if (needsBoard(x.hw[k])) I.general.push({ level: 'error', title: `${name}: pick its board`, text: `Pick the board the ${name.toLowerCase()} is plugged into in Hardware. Nothing is written for a board you didn’t pick.`, fixIn: 5 });
  if (x.motors && x.oldSlotNames)
    I.motion.push({ level: 'error', title: 'Motor slots not checked yet', text: 'This setup was saved by an older version, which named the motor slots differently. The app moves them to the new names as soon as it has read your boards. If this stays, scan again in Main controller.', fixIn: 2 });
  if (x.motors) {
    for (const m of motionIssues(x.motors, x.motionBoards, !!x.extraBoards)) {
      const slot = /both on/.test(m.text);
      I.motion.push({ level: m.level, title: slot ? 'Two motors on the same driver slot' : undefined, text: m.text, fixIn: 5 });
    }
  }
  if (x.addonNotFlashed.length)
    I.mmu.push({
      level: 'warning',
      text: `${x.addonNotFlashed.join(' and ')} not flashed yet. You can save now, but Klipper only connects to the unit once its boards run the Pi’s Klipper: flash it in Accessories.`,
      fixIn: 5,
    });
  for (const c of motorConstantClashes(x.addons, x.autotune)) I.addons.push({ level: 'error', title: `${c.motor}: defined twice`, text: motorClashText(c), fixIn: 7 });
  return I;
}

export const issueCount = (I: Issues, level: IssueLevel) => Object.values(I).reduce((n, L) => n + L.filter((i) => i.level === level).length, 0);

// ---- Configuration files ------------------------------------------------------------------

export type FileState = 'changed' | 'created' | 'unchanged';
/** One file of a save, compared with the printer's copy (config-save.ts reviewFiles; nothing is written yet). */
export interface ConfigFile {
  fileName: string;
  state: FileState;
  diff: string | null;
  exists?: boolean;
  /** Written without asking. Only an editable RavenOS.cfg isn't. */
  overwrite?: boolean;
  order?: number;
  /** Edited on the printer since the app last wrote it. */
  changedOnDisk?: boolean;
  /** The file on the printer now. */
  diskContent?: string | null;
  /** What the app writes now, and what it wrote last (the merge base). */
  newContent?: string;
  lastSavedContent?: string | null;
  /** What to remember as the merge base after writing, when it differs from newContent (printer.cfg lines the user kept carry the app's value). */
  baseContent?: string;
}

/** Files only we write (add-ons, your macros, own config lines). */
export interface OwnFile {
  fileName: string;
  /** "BTT ViViD add-on", "your macros", "your config lines". */
  from: string;
  /** A folder copied as it is. */
  folder?: boolean;
  /** A13: the printer paths this row writes (your macros, your config lines); the MMU folder has none (copied once). */
  paths?: string[];
}

/**
 * A13: the badge and line of an own-file row from the printer's copies (planOwnFiles' states). Unknown (not read yet,
 * or the MMU folder) = the plain "New file" row as before. Files you changed on the printer are listed under the row.
 */
export function ownRowView(o: OwnFile, states: Record<string, OwnFileState> | null): { badge: string; text: string } {
  const plain = { badge: 'New file', text: o.folder ? 'Folder will be copied as it is.' : 'File will be created.' };
  const S = (o.paths ?? []).map((p) => states?.[p]).filter((x): x is OwnFileState => !!x);
  if (!o.paths?.length || S.length !== o.paths.length) return plain;
  const n = (k: OwnFileState) => S.filter((x) => x === k).length;
  const [fresh, upd, same, kept] = [n('new'), n('update'), n('same'), n('edited')];
  if (fresh === S.length) return plain;
  if (same + kept === S.length) return { badge: 'No updates', text: kept ? 'Nothing to write: the rest is already the same on the printer.' : 'Already the same on the printer: nothing to write.' };
  const f = (c: number, w: string) => (c ? [`${c} ${w}`] : []);
  if (!o.folder) return { badge: 'Pending changes', text: 'The printer’s copy will be updated.' };
  return { badge: 'Pending changes', text: [...f(fresh, 'new'), ...f(upd, 'updated'), ...f(same, 'already the same')].join(' · ') + '.' };
}

/** keep = the printer's file stays · accept = our version replaces an edited one · write = undo "keep" · merge = both. */
export type FileAction = 'keep' | 'accept' | 'write' | 'merge';
export type Intent = 'success' | 'warning' | 'danger' | 'info' | 'indeterminate';

export interface FileRow {
  intent: Intent;
  badge: string;
  /** Second badge: edited on the printer. */
  changedOnDisk: boolean;
  text: string;
  actions: { action: FileAction; title: string; intent: Intent }[];
  needsDecision: boolean;
}

/** The generated file that has the "Make editable" switch: RavenOS.cfg (T6 step 7). */
export const isGeneratedFile = (name: string) => name === 'RavenOS.cfg';
/** The generated file with "Make editable" on: no longer overwritten without asking. */
export const isEditableGenerated = (f: ConfigFile) => isGeneratedFile(f.fileName) && f.overwrite === false;

/** An editable RavenOS.cfg you haven't edited since the configurator last wrote it: the new version is written without asking. */
export const autoTakesTheirs = (f: ConfigFile) => isEditableGenerated(f) && f.state === 'changed' && !f.changedOnDisk;

/** A three-way merge is possible: base, your file and the new one are all known. */
export const canMerge = (f: ConfigFile) => isEditableGenerated(f) && f.changedOnDisk === true && f.newContent != null && f.lastSavedContent != null && f.diskContent != null;

/** What the Summary shows for one file. `taken` / `kept` = your choice for it, `merged` = you merged it. */
export function fileRow(f: ConfigFile, taken: boolean, kept: boolean, merged = false): FileRow {
  return isEditableGenerated(f) ? editableGeneratedRow(f, taken || autoTakesTheirs(f), kept, merged) : writtenRow(f, kept);
}

/** A file the save writes by itself: printer.cfg (your own part stays in it) and RavenOS.cfg. Only printer.cfg can be left out. */
function writtenRow(f: ConfigFile, kept: boolean): FileRow {
  const own = !isGeneratedFile(f.fileName);
  const row = (intent: Intent, badge: string, text: string, actions: FileRow['actions'] = []): FileRow =>
    ({ intent, badge, text, actions: own ? actions : [], changedOnDisk: !!f.changedOnDisk, needsDecision: false });
  if (f.state === 'unchanged') return row('indeterminate', 'No updates', 'Already the same on the printer: nothing to write.');
  const isNew = f.state === 'created';
  const badge = isNew ? 'New file' : 'Pending changes';
  if (own && kept)
    return row('warning', badge, isNew ? 'Left out of this save: the printer won’t get this file.' : 'Left out of this save: the printer keeps the file it has.', [
      { action: 'write', title: 'Write it', intent: 'success' },
    ]);
  const text = isNew
    ? 'The printer doesn’t have this file yet; the save adds it.'
    : own
      ? 'The save updates it. The lines you wrote yourself stay, and the old file is kept beside it as a backup.'
      : 'The save replaces it with the new version and keeps the old file beside it as a backup.';
  return row('success', badge, text, [{ action: 'keep', title: 'Skip', intent: 'indeterminate' }]);
}

/** RavenOS.cfg made editable (DESIGN decision 38): Keep mine · Merge… · Take theirs, like the mock-up's summary7–9. */
function editableGeneratedRow(f: ConfigFile, taken: boolean, kept: boolean, merged: boolean): FileRow {
  const decided = taken || kept || merged;
  const needsDecision = f.state === 'changed' && !decided;
  const actions: FileRow['actions'] = [];
  if (f.state === 'changed') {
    actions.push({ action: 'keep', title: 'Keep mine', intent: 'indeterminate' });
    if (canMerge(f)) actions.push({ action: 'merge', title: 'Merge…', intent: 'info' });
    actions.push({ action: 'accept', title: 'Take theirs', intent: 'warning' });
  }
  // "Changed on disk" shows as its own badge next to this one (changedOnDisk).
  const badge = f.state === 'changed' ? 'Pending changes' : f.state === 'unchanged' ? 'No updates' : 'New file';
  let text = f.changedOnDisk ? 'Editable · your edits are kept.' : 'Editable · the configurator never overwrites your edits without asking.';
  if (f.state === 'changed') {
    if (merged) text = 'Your edits and the configurator’s changes will be combined (backup to this PC first).';
    else if (kept) text = 'Your file stays exactly as it is; the configurator’s new lines are not added.';
    else if (taken) text = f.changedOnDisk ? 'The configurator’s version will be written; your edits are only in the backup on this PC.' : 'No edits of yours in it, so the new version is written (backup first). Your edits are never overwritten without asking.';
    else text = 'You and the configurator both changed it: review the changes, then Keep mine, Merge or Take theirs.';
  }
  const intent: Intent = needsDecision ? 'danger' : merged || (taken && !f.changedOnDisk) ? 'success' : taken ? 'warning' : 'indeterminate';
  return { intent, badge, changedOnDisk: !!f.changedOnDisk, text, actions, needsDecision };
}

/**
 * What goes to the save: overwrite and skip lists plus merged files. An editable RavenOS.cfg you haven't
 * edited is put on the overwrite list by itself; a merged file is on neither list (the merged text is sent instead).
 */
export function saveLists(files: ConfigFile[], ow: string[], ig: string[], merged: Record<string, string>) {
  const isMerged = (n: string) => merged[n] !== undefined;
  const auto = files.filter((f) => autoTakesTheirs(f) && !ig.includes(f.fileName) && !isMerged(f.fileName)).map((f) => f.fileName);
  return {
    overwriteFiles: [...new Set([...ow, ...auto])].filter((n) => !isMerged(n)),
    skipFiles: ig.filter((n) => !isMerged(n)),
    mergedFiles: Object.entries(merged).map(([fileName, content]) => ({ fileName, content })),
  };
}

/** Your choice for a file → the two lists a save works with: `ow` = write our version over it, `ig` = leave it alone. */
export function applyFileAction(a: FileAction, name: string, ow: string[], ig: string[]): { ow: string[]; ig: string[] } {
  const others = { ow: ow.filter((n) => n !== name), ig: ig.filter((n) => n !== name) };
  if (a === 'accept') return { ...others, ow: [...others.ow, name] };
  if (a === 'keep') return { ...others, ig: [...others.ig, name] };
  return others; // write: back to normal · merge: the merged text is sent instead
}

/** The files of yours and of add-ons a save also writes: one per MMU unit, per macro folder and per loose file of yours, your config lines. */
export function ownFiles(a: AddonState): OwnFile[] {
  // A5: a unit brings the maker's config folder from its library add-on (copied once, never overwritten).
  const F: OwnFile[] = a.mmus
    .flatMap((u) => {
      const k = mmuKind(u.type);
      const to = k?.addon.configFolder?.to;
      return k && to ? [{ fileName: `${to}/`, from: `${k.title} add-on · the maker’s config, copied only when not there yet`, folder: true }] : [];
    })
    .filter((f, i, all) => all.findIndex((x) => x.fileName === f.fileName) === i);
  // Only top-level .cfg files are written (the include picks up those); see own-files.ts.
  for (const m of a.macros) {
    const paths = m.files.filter((f) => macroNameOk(f.name)).map((f) => `${m.dir}/${f.name}`);
    F.push({ fileName: `${m.dir}/ (${paths.length} file${paths.length === 1 ? '' : 's'})`, from: 'your macros', folder: true, paths });
  }
  for (const f of a.looseFiles ?? []) F.push({ fileName: f.name, from: 'your macro file', paths: [f.name] });
  if (a.configLines.trim()) F.push({ fileName: OWN_LINES_FILE, from: 'your config lines', paths: [OWN_LINES_FILE] });
  return F;
}

/** Why "Confirm and save" is disabled, or null (errors first, then open file decisions). */
export function saveBlock(I: Issues, rows: FileRow[]): string | null {
  const e = issueCount(I, 'error');
  if (e) return `Fix the ${e} error${e > 1 ? 's' : ''} first (red sections).`;
  if (rows.some((r) => r.needsDecision)) return 'Choose what happens to the files marked “Review changes” first';
  return null;
}

/** "tools T0–T3 → slots 0–3" for the MMU section. */
export function unitLine(a: AddonState, n: number, heads: string[]): string {
  const u = a.mmus[n]!;
  const r = toolRange(a.mmus, n);
  return `${u.slots} slots · feeds ${heads[u.feed] ?? 'T0'} · tools T${r.first}–T${r.last} → slots 0–${u.slots - 1}`;
}

/** Q536 Summary line of an AMS / MMU row: "ViViD × 2 (units 1–2) · 8 slots · with buffers · feeds T0 · T0–T7". */
export function rowLine(a: AddonState, r: MmuRow, heads: string[]): string {
  const t = rowTools(a.mmus, r);
  const name = mmuKind(r.type)?.name ?? r.type;
  // Q543: units count from 1, as the maker names them (see rowName).
  const units = r.count > 1 ? `units ${r.first + 1}–${r.first + r.count}` : `unit ${r.first + 1}`;
  const k = mmuKind(r.type);
  const m = macroSets(k).length > 1 ? ` · ${(a.mmus[r.first]!.macros ?? 'maker') === 'ravenos' ? 'RavenOS macros' : macroLabel(k, 'maker').replace(' own', '')}` : '';
  return `${name} × ${r.count} (${units}) · ${t.slots} slots · ${r.count > 1 ? 'with buffers' : 'with buffer'}${m} · feeds ${heads[r.feed] ?? 'T0'} · T${t.first}–T${t.last}`;
}

/** File rows as they come over IPC → checked rows, in their order. */
export function configFilesFrom(raw: unknown): ConfigFile[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as { fileName?: unknown }).fileName === 'string')
    .map((f) => ({
      fileName: f.fileName as string,
      state: (['changed', 'created', 'unchanged'].includes(f.state as string) ? f.state : 'unchanged') as FileState,
      diff: typeof f.diff === 'string' ? f.diff : null,
      exists: f.exists === true,
      overwrite: f.overwrite === true,
      order: typeof f.order === 'number' ? f.order : 99,
      changedOnDisk: f.changedOnDisk === true,
      diskContent: typeof f.diskContent === 'string' ? f.diskContent : null,
      newContent: typeof f.newContent === 'string' ? f.newContent : undefined,
      lastSavedContent: typeof f.lastSavedContent === 'string' ? f.lastSavedContent : null,
      ...(typeof f.baseContent === 'string' ? { baseContent: f.baseContent } : {}),
    }))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

/** An error from the desktop app → its own words, without Electron's IPC prefix. */
export const errorText = (raw: string): string => raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '').trim();
