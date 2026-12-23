// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useMemo, useState, type ReactNode } from 'react';
import {
  applyFileAction,
  canMerge,
  connectionLine,
  type SummaryToolboard,
  isEditableGenerated,
  isGeneratedFile,
  merge3,
  mergedText,
  boardOf,
  cameraScreen,
  driverOf,
  fileRow,
  issueCount,
  motorStatus,
  motorTuning,
  tuningCounts,
  tuningLine,
  type AutotuneDb,
  ownFiles,
  saveBlock,
  stepperOf,
  splitSlot,
  summaryIssues,
  mmuRows,
  rowLine,
  rowName,
  mmuKind,
  type AddonState,
  type ConfigFile,
  type FileAction,
  type HwLists,
  type HwOption,
  type HwState,
  type Intent,
  type Issue,
  type MotionBoard,
  type Motor,
  type WillInstall,
  type OwnWriteResult,
  type BlockNote,
  type OwnNote,
  type OwnFileState,
  ownRowView,
  ownNoteText,
  blockNoteText,
  noteId,
  fanTitle,
  macroNameOk,
  type BuildCheck,
  provisionable,
} from '@r3dtech/core';

/**
 * Step 7 · inner step 8 · Summary, "Confirm your setup" (mock-up `#config?summary…`, DESIGN §2 step 7 "Inner step 7").
 * The sections (General, Toolhead T0 / T1, Motion, MMU, Add-ons & extras) with their checks, then the configuration files
 * compared with the Pi's (nothing is written yet), then Confirm and save.
 */
/** One add-on in the save's "Install the add-ons" stage (§2a). */
export interface AddonRow {
  name: string;
  state: 'waiting' | 'installing' | 'installed' | 'already' | 'failed' | 'removing' | 'removed' | 'kept' | 'later';
  /** The installer's latest line while it runs. */
  line?: string;
}

export interface SaveState {
  state: 'edit' | 'saving' | 'saved' | 'failed';
  /** Stage running (0-based). */
  stage: number;
  error?: string;
  /** Where the backup went. */
  backup?: string;
  /** What the save did per file (and the backup next to it on the Pi). */
  results?: { fileName: string; action: string; backup?: string }[];
  /** What "Write your own files" did. */
  own?: OwnWriteResult;
  /** Q31: Klipper restarted · waits for the print to finish · nothing changed, no restart. */
  restart?: 'restarted' | 'printing' | 'nothing';
  /** What "Install the add-ons" did per add-on. */
  addons?: AddonRow[];
}

export interface SummaryProps {
  printerName: string;
  mainBoard: string;
  mainDetected: boolean;
  extra: string[];
  toolboards: SummaryToolboard[];
  /** CAN boards are written by UUID (always since T6 step 7). */
  canSave: boolean;
  /** Boards / the Beacon the save can't find on the Pi (each blocks the save). */
  boardsMissing: string[];
  /** The main board's CAN UUID when it sits on the CAN bus. */
  mainCanUuid?: string;
  /** The main board is set to CAN, UUID or not. */
  mainOnCan?: boolean;
  idex: boolean;
  hw: HwState;
  lists: HwLists | null;
  onHw(s: HwState): void;
  motors: Motor[] | null;
  motionBoards: MotionBoard[];
  /** Q575: an older save's motor slots aren't moved to our names yet. */
  oldSlotNames?: boolean;
  /** TMC Autotune's motor list (design-motor-tuning): null = couldn't be read, 'loading' = reading. */
  autotune: AutotuneDb | null | 'loading';
  /** The save can write main boards 2–4. */
  extraBoards?: boolean;
  addons: AddonState;
  plugins: WillInstall[];
  components: string[] | null;
  /** Per MMU unit with its own boards: flashed / total. */
  unitFlash: Record<number, { done: number; total: number }>;
  addonNotFlashed: string[];
  files: ConfigFile[] | 'loading' | { error: string } | null;
  onReloadFiles(): void;
  /** Your choices per file: write over it / leave it alone. */
  ow: string[];
  ig: string[];
  onFiles(ow: string[], ig: string[]): void;
  /** "Make RavenOS.cfg editable": true/false, null = unknown yet. */
  editable: boolean | null;
  canEditable: boolean;
  onEditable(v: boolean): void;
  /** Q345 / Q344: printer.cfg's YOUR PRINTER lines you changed, removed or that moved there; "Use Configurator's" per line. */
  blockNotes?: BlockNote[];
  onUseOurs?(id: string): void;
  /** Build checks of the files about to be written (null = not read yet); the save needs every one ticked. */
  checks?: BuildCheck[] | null;
  ticked?: string[];
  onTick?(id: string, on: boolean): void;
  /** Q348: your files on the printer the save leaves alone; "Use Configurator's" per file. */
  ownNotes?: OwnNote[];
  /** A13: each file of yours against the printer's copy; empty until read. */
  ownStates?: Record<string, OwnFileState>;
  onOwnUseOurs?(path: string): void;
  /** Files you merged (Keep mine · Merge · Take theirs): file name → merged text. */
  merged: Record<string, string>;
  onMerged(name: string, text: string | null): void;
  save: SaveState;
  onSave(): void;
  /** Install the add-ons before the save (files only), so the build checks can read a unit's config they bring. */
  onProvision?(): void;
  provision?: { state: 'running' | 'done' | 'failed'; rows: AddonRow[]; error?: string } | null;
  onEdit(inner: number): void;
  onBack(): void;
  onNext(): void;
}

const ADDON_STATE: Record<AddonRow['state'], string> = {
  waiting: 'waiting',
  installing: 'installing',
  installed: 'installed',
  already: 'already installed',
  failed: 'failed',
  removing: 'removing (no longer used)',
  removed: 'removed (no longer used)',
  kept: 'stays (your printer’s config uses it)',
  later: 'no longer used, removed with the next save (a print is running)',
};
/** "Beacon plugin: installed"; before the save, what will happen. */
function addonStage(plugins: WillInstall[], rows: AddonRow[] | undefined): string {
  if (rows?.length) return rows.map((r) => `${r.name}: ${r.state === 'installing' && r.line ? r.line : ADDON_STATE[r.state]}`).join(' · ');
  if (!plugins.length) return 'nothing to install';
  return plugins.map((x) => `${x.name} (downloaded from GitHub, linked into Klipper, added to Mainsail’s updates)`).join(' · ');
}

const INNER_NAME: Record<number, string> = { 2: 'Main controller', 3: 'Toolboards & connection', 5: 'Hardware', 6: 'Accessories', 7: 'Extras & settings' };

/** The board tag after a choice (blue = toolboard, purple = main board), as RatOS. */
function Tag({ o, tb, main }: { o?: HwOption; tb: string | null; main: string }) {
  const b = o ? boardOf(o) : null;
  if (b === 'toolboard') return <span className="pinb t">{tb ?? 'toolboard'}</span>;
  if (b === 'controlboard') return <span className="pinb m">{main}</span>;
  return null;
}

/** A unified diff with + / - / @@ coloured, file headers left out. */
/** "Make RavenOS.cfg editable" (decision 38), as the mock-up: off = written by the app, on = treated like printer.cfg. */
function EditableSwitch({ name, on, can, onChange }: { name: string; on: boolean; can: boolean; onChange(v: boolean): void }) {
  return (
    <div className="ownp" style={{ gridColumn: '1/-1' }}>
      <label className={`edsw${can ? '' : ' off'}`} data-tip={can ? undefined : 'This Pi’s configurator can’t do this yet. It comes with our configurator update.'}>
        <button type="button" role="switch" aria-checked={on} disabled={!can} className={`tsw${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
        <b>Make {name} editable</b>
      </label>
      {on ? (
        <ul className="ownl">
          <li>
            Edit {name} in Mainsail like printer.cfg: fix a <b>pin</b>, add a <b>second MCU</b>, other includes, your own sections. No overrides in printer.cfg needed.
          </li>
          <li>
            When the app has a new version of a file you edited, this row says <b>Changed on disk</b>: review the diff, then <b>Keep mine</b>, <b>Merge</b> (both combined; you pick where they clash) or <b>Take theirs</b>. Backup to this PC first.
          </li>
          <li>Switch it off again: the next save rewrites {name} (backup first).</li>
        </ul>
      ) : (
        <div className="hint" style={{ margin: '.35rem 0 0' }}>
          Off: {name} is rewritten on every save, after a backup next to it on the Pi and on this PC.
        </div>
      )}
    </div>
  );
}

/** Merge… : your edits and the configurator's changes combined; where both changed the same lines you pick. */
function MergePanel({ f, onUse, onCancel }: { f: ConfigFile; onUse(text: string): void; onCancel(): void }) {
  const r = useMemo(() => {
    try {
      return merge3(f.lastSavedContent ?? '', f.diskContent ?? '', f.newContent ?? '');
    } catch {
      return null;
    }
  }, [f]);
  const [picks, setPicks] = useState<Record<number, 'mine' | 'theirs'>>({});
  if (!r) return <div className="warnbox" style={{ gridColumn: '1/-1' }}>This file is too long to merge line by line. Use Keep mine or Take theirs.</div>;
  const clashes = r.hunks.filter((h) => h.kind === 'clash');
  const done = clashes.every((_, n) => picks[n]);
  return (
    <div className="mrg" style={{ gridColumn: '1/-1' }}>
      <div className="mrg-h">
        <b>Merge {f.fileName}</b>
        <span className="hint">
          {r.fromMine} change{r.fromMine === 1 ? '' : 's'} of yours and {r.fromTheirs} of the configurator&rsquo;s combined
          {clashes.length ? ` · ${clashes.length} clash${clashes.length === 1 ? '' : 'es'} to pick` : ' · no clashes'}
        </span>
      </div>
      {clashes.map((h, n) =>
        h.kind === 'clash' ? (
          <div className="mrg-c" key={n}>
            <div className="hint">Clash {n + 1}: you and the configurator both changed these lines</div>
            <div className="mrg-two">
              {(['mine', 'theirs'] as const).map((side) => (
                <button key={side} type="button" className={`mrg-side${picks[n] === side ? ' on' : ''}`} onClick={() => setPicks({ ...picks, [n]: side })}>
                  <span className="mrg-t">{side === 'mine' ? 'Yours (on the Pi)' : 'The configurator’s'}</span>
                  <pre>{(side === 'mine' ? h.mine : h.theirs).join('\n') || '(removed)'}</pre>
                </button>
              ))}
            </div>
          </div>
        ) : null,
      )}
      <div className="sacts" style={{ margin: 0 }}>
        <button className="btn sm" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn sm primary" disabled={!done} data-tip={done ? undefined : 'Pick a side for every clash first.'} onClick={() => onUse(mergedText(r, picks))}>
          Use the merged file
        </button>
      </div>
    </div>
  );
}

function Diff({ text }: { text: string }) {
  const lines = text.split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode)/.test(l));
  return (
    <pre className="fdiff">
      {lines.map((l, i) => (
        <span key={i} className={l.startsWith('@@') ? 'h' : l.startsWith('+') ? 'a' : l.startsWith('-') ? 'd' : undefined}>
          {l.startsWith('@@') || l.startsWith('+') || l.startsWith('-') ? l : `${l}\n`}
        </span>
      ))}
    </pre>
  );
}

const CIRCLE: Record<Intent, string> = { success: 'ok', warning: 'w', danger: 'bad', info: 'i', indeterminate: '' };

export function SummaryStep(p: SummaryProps) {
  const { hw, lists, addons } = p;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  // Preview links: &fdiff=<file> opens that file's diff, &merge=<file> its Merge panel (screenshots).
  const [diff, setDiff] = useState<string | null>(() => new URLSearchParams(window.location.search).get('fdiff'));
  const [keepX, setKeepX] = useState<number[]>([]);
  const editing = p.save.state === 'edit' || p.save.state === 'failed';

  const I = summaryIssues({
    hw,
    lists,
    mainDetected: p.mainDetected,
    toolboards: p.toolboards,
    canSave: p.canSave,
    mainCanUuid: p.mainCanUuid,
    mainOnCan: p.mainOnCan,
    mainName: p.mainBoard,
    boardsMissing: p.boardsMissing,
    motors: p.motors,
    motionBoards: p.motionBoards,
    oldSlotNames: p.oldSlotNames,
    extraBoards: p.extraBoards,
    addons,
    addonNotFlashed: p.addonNotFlashed,
    xEndstopKeep: keepX,
    autotune: p.autotune === 'loading' ? null : p.autotune,
  });
  const files = Array.isArray(p.files) ? p.files : [];
  const rows = files.map((f) => ({ f, r: fileRow(f, p.ow.includes(f.fileName), p.ig.includes(f.fileName), p.merged[f.fileName] !== undefined) }));
  const [mergeOpen, setMergeOpen] = useState<string | null>(() => new URLSearchParams(window.location.search).get('merge'));
  const own = ownFiles(addons);
  const unticked = p.checks ? p.checks.filter((c) => !p.ticked?.includes(c.id)).length : 0;
  const unread = [...new Set((p.checks ?? []).flatMap((c) => c.unread ?? []))];
  // A first install: a unit's config comes with its add-on, so it can't be read before the add-on is installed.
  const prov = provisionable(unread, addons);
  const wrong = (p.checks ?? []).flatMap((c) => c.wrong ?? []);
  const block = !Array.isArray(p.files)
    ? 'Reading the files from the Pi first'
    : (saveBlock(I, rows.map((x) => x.r)) ??
      (p.checks === null
        ? 'Reading the build checks first'
        : prov.others.length
          ? `${prov.others.join(', ')} can’t be read: printer.cfg includes it, so the build checks can’t be complete`
          : prov.byAddons.length
            ? `${prov.byAddons.join(', ')} comes with an add-on that isn’t on the printer yet: install the add-ons first, then check your build`
          : wrong.length
            ? wrong.join(' ')
          : unticked
            ? `Confirm the ${unticked} build check${unticked > 1 ? 's' : ''} first (Check your build)`
            : null));
  const errs = issueCount(I, 'error');
  const warns = issueCount(I, 'warning');
  const need = rows.some((x) => x.r.needsDecision);
  const short = p.mainBoard.replace(/^BTT /, '');
  // fan choices get our wording (Q332); other ids keep the list's title
  const title = (L: HwOption[] | undefined, id?: string | null) => (id ? fanTitle(id, L?.find((o) => o.id === id)?.title ?? id) : null);
  const opt = (L: HwOption[] | undefined, id?: string | null) => (id ? L?.find((o) => o.id === id) : undefined);

  const dd = (t: ReactNode, v: ReactNode, full?: boolean) => (
    <div className={full ? 'full' : undefined}>
      <dt>{t}</dt>
      <dd>{v}</dd>
    </div>
  );
  const det = (ok: boolean) => <span className={`bd ${ok ? 'ok' : 'bad'}`}>{ok ? 'Detected' : 'Not detected'}</span>;
  const msg = (L: Issue[]) =>
    L.filter((x) => !x.side).map((x, n) => (
      <div key={n} className={`full ${x.level === 'error' ? 'serr' : 'awarn'}`} style={{ margin: 0 }}>
        {x.level === 'error' ? '✕ ' : x.level === 'note' ? 'ⓘ ' : '⚠ '}
        {x.title && (
          <>
            <b>{x.title}</b>
            <br />
          </>
        )}
        {x.text}
        {x.xEndstopAsk !== undefined && editing && (
          <div className="sacts">
            <button
              className="btn sm"
              style={{ borderColor: 'var(--warn)', color: 'var(--warn)' }}
              onClick={() => p.onHw({ ...hw, heads: hw.heads.map((h, i) => (i === x.xEndstopAsk ? { ...h, xEndstop: 'endstop-toolboard' } : h)) })}
            >
              Yes, on the toolboard
            </button>
            <button className="btn sm" onClick={() => setKeepX([...keepX, x.xEndstopAsk!])}>
              No, on the main board
            </button>
          </div>
        )}
        {x.hotendAsk !== undefined && editing && (
          <div className="sacts">
            <button className="btn sm" onClick={() => p.onHw({ ...hw, picked: [...new Set([...hw.picked, `T${x.hotendAsk}.hotend`])], moved: hw.moved.filter((m) => m !== `T${x.hotendAsk}.hotend`) })}>
              Yes, T{x.hotendAsk} has this hotend
            </button>
          </div>
        )}
      </div>
    ));
  const sec = (id: string, name: string, desc: string, all: Issue[], body: ReactNode, edit?: number) => {
    // The PT1000 jumper note sits in its own card beside the Summary (Configure), not in the section.
    const L = all.filter((x) => !x.side);
    const bad = L.some((x) => x.level === 'error');
    const w = !bad && L.some((x) => x.level === 'warning');
    // All sections open by default (user 2026-12-06: no clicking to see); the header still folds one away.
    const isOpen = open[id] ?? true;
    return (
      <div className={`panel sumsec${bad ? ' bad' : w ? ' w' : ''}${isOpen ? ' open' : ''}`} key={id}>
        <div className="sumh" onClick={() => setOpen({ ...open, [id]: !isOpen })}>
          <b>{name}</b>
          {bad ? <span className="bd bad">Has Errors</span> : w ? <span className="bd w">Has Warnings</span> : null}
          <span className="sd">{desc}</span>
          {edit !== undefined && editing && (
            <button
              className="lnk"
              data-tip={`Back to ${INNER_NAME[edit] ?? 'that step'}. The Summary checks everything again when you come back.`}
              onClick={(e) => {
                e.stopPropagation();
                p.onEdit(edit);
              }}
            >
              Edit
            </button>
          )}
          <span className="car">›</span>
        </div>
        <div className="sumb">{body}</div>
      </div>
    );
  };

  const general = sec(
    'general',
    'General',
    `${p.printerName} · ${short}`,
    I.general,
    <>
      <dl className="sdl">
        {dd('Printer', p.printerName, true)}
        {dd(<>Controlboard {det(p.mainDetected)}</>, p.mainBoard)}
        {dd(
          'MCU Cooling Fan',
          lists ? (
            <>
              {title(lists.controllerFan, hw.controllerFan) ?? 'None selected'}
              <Tag o={opt(lists.controllerFan, hw.controllerFan)} tb={null} main={short} />
            </>
          ) : (
            '–'
          ),
        )}
        {dd('Extra main boards', p.extra.length ? p.extra.join(', ') : 'None')}
        {dd('Connection', connectionLine(p.toolboards, undefined, p.mainCanUuid))}
        {msg(I.general)}
      </dl>
      <dl className="sdl">
        {dd('Chamber Lighting', title(lists?.chamberLighting, hw.chamberLighting?.id) ?? 'None')}
        {dd('Chamber Air Filter', title(lists?.chamberAirFilter, hw.chamberAirFilter?.id) ?? 'None')}
        {p.idex && dd('Toolhead Alignment System', title(lists?.toolheadAlignmentSystem, hw.toolheadAlignmentSystem?.id) ?? 'None')}
      </dl>
    </>,
    2,
  );

  const head = (i: number) => {
    const h = hw.heads[i]!;
    const T = `T${i}`;
    const L = I[T as `T${number}`] ?? [];
    const hl = lists?.heads[i];
    const tb = p.toolboards[i];
    const tbTag = tb ? `${tb.name.replace(/^BTT /, '')} ${T}` : null;
    const v = (list: HwOption[] | undefined, id?: string | null) =>
      id ? (
        <>
          {title(list, id)}
          <Tag o={opt(list, id)} tb={tbTag} main={short} />
        </>
      ) : (
        'None selected'
      );
    const fs = h.filamentSensor;
    return sec(
      T,
      `Toolhead ${T}`,
      p.idex ? (i ? 'Right toolhead (dual carriage)' : 'Left toolhead (X)') : 'Toolhead',
      L,
      <>
        <dl className="sdl">
          {dd(<>Toolboard {tb && det(tb.detected)}</>, tb ? tb.name : 'None selected')}
          {dd('Extruder', title(lists?.extruders, h.extruder) ?? 'None selected')}
          {dd('Hotend', title(lists?.hotends, h.hotend) ?? 'None selected')}
          {dd('Thermistor', h.thermistor ?? '–')}
          {dd('Nozzle', `${h.nozzleType} · ${h.nozzle} mm`)}
          {dd(
            'Filament Sensor',
            fs ? (
              <>
                {title(hl?.filamentSensor, fs.id)}
                {fs.connectedTo === 'toolboard' ? <span className="pinb t">{tbTag ?? 'toolboard'}</span> : fs.connectedTo === 'controlboard' ? <span className="pinb m">{short}</span> : <span className="pinb">board not picked</span>}
              </>
            ) : (
              'None'
            ),
          )}
          {msg(L.filter((x) => x.xEndstopAsk === undefined))}
        </dl>
        <dl className="sdl">
          {dd('X Endstop', v(hl?.xEndstop, h.xEndstop))}
          {dd('Y Endstop', v(hl?.yEndstop, h.yEndstop))}
          {dd('Probe', title(lists?.probes, h.probe) ?? 'None selected')}
          {msg(L.filter((x) => x.xEndstopAsk !== undefined))}
        </dl>
        <dl className="sdl">
          {dd('Part cooling fan', v(hl?.partFan, h.partFan))}
          {dd('Hotend cooling fan', v(hl?.hotendFan, h.hotendFan))}
        </dl>
        <dl className="sdl">
          {dd('X Accelerometer', h.xAccelerometer && h.xAccelerometer !== 'none' ? v(hl?.xAccelerometer, h.xAccelerometer) : 'None')}
          {dd('Y Accelerometer', h.yAccelerometer && h.yAccelerometer !== 'none' ? v(hl?.yAccelerometer, h.yAccelerometer) : 'None')}
        </dl>
      </>,
      5,
    );
  };

  const onoff = (b: boolean) => (b ? 'Enabled' : 'Disabled');
  const M = p.motors ?? [];
  const slotName = (m: Motor) => {
    if (m.slot === 'toolboard') return 'toolboard driver';
    const s = splitSlot(m.slot);
    if (!s) return 'no slot';
    const b = p.motionBoards[s.board];
    const t = b?.slots.find((x) => x.key === s.key)?.title ?? s.key;
    return s.board ? `${b?.name ?? 'board 2'} · ${t}` : t;
  };
  const motion = sec(
    'motion',
    'Motion',
    `${M.length} motors · performance mode ${hw.performanceMode ? 'on' : 'off'}`,
    I.motion,
    <>
      <dl className="sdl">
        {dd('Performance mode', onoff(hw.performanceMode))}
        {dd('Stealthchop', onoff(hw.stealthchop))}
        {dd('Standstill Stealth', onoff(hw.standstillStealth))}
        {p.motors && dd('Driver tuning', p.autotune === 'loading' ? 'Reading TMC Autotune’s motor list…' : tuningLine(tuningCounts(M, p.autotune)).replace(/^Driver tuning: /, ''))}
        {msg(I.motion)}
      </dl>
      <dl className="sdl">
        {M.map((m) => {
          const d = driverOf(m.driver);
          const s = stepperOf(m.stepper);
          const st = motorStatus(m);
          const kind = p.autotune !== 'loading' ? motorTuning(m, p.autotune).kind : null;
          const badge =
            st.kind === 'bad' ? <span className="bd bad">over driver max</span> : st.kind === 'warn' ? <span className="bd w">over motor rating</span> : kind === 'autotune' ? <span className="bd ok">TMC Autotune</span> : kind === 'fixed' ? <span className="bd ok">Fixed values</span> : null;
          const ax = m.axis.startsWith('extruder') ? m.axis : m.axis.toUpperCase();
          return (
            <div key={m.axis}>
              <dt>
                {ax} Motion Configuration {badge}
              </dt>
              <dd>
                <b>
                  {d?.title ?? m.driver} @ {m.voltage}V
                </b>
                <br />
                <b>
                  {s?.title ?? m.stepper} @ {m.current}A RMS
                </b>
                <span className="sub">
                  {m.title} · {slotName(m)} · microsteps from the printer definition
                </span>
              </dd>
            </div>
          );
        })}
        {!p.motors && dd('Motors', 'Open Hardware once so the motors are read from the Pi.', true)}
      </dl>
    </>,
    5,
  );

  const heads = hw.heads.map((_, i) => `T${i}`);
  const mmu =
    addons.mmus.length > 0 &&
    sec(
      'mmu',
      'AMS / MMU',
      mmuRows(addons.mmus)
        .map((r) => rowLine(addons, r, heads))
        .join(' · '),
      I.mmu,
      <dl className="sdl">
        {mmuRows(addons.mmus).map((r) => {
          const L = Array.from({ length: r.count }, (_, i) => p.unitFlash[r.first + i]).filter((f): f is { done: number; total: number } => !!f);
          const done = L.reduce((a, f) => a + f.done, 0);
          const total = L.reduce((a, f) => a + f.total, 0);
          const fw = total ? (
            done === total ? <span className="bd ok">✓ {total} boards flashed &amp; checked</span> : <span className="bd w">{total - done} of {total} boards not flashed</span>
          ) : null;
          return (
            <div key={r.first}>
              <dt>
                {rowName(addons.mmus, r)} {fw}
              </dt>
              <dd>
                {rowLine(addons, r, heads)}
                <span className="sub">tool → slot map is a variable · add-on: {mmuKind(r.type)?.addon.name ?? 'not in our library'}</span>
              </dd>
            </div>
          );
        })}
        {msg(I.mmu)}
      </dl>,
      6,
    );

  const cs = p.components ? cameraScreen(p.components) : null;
  const extras = sec(
    'addons',
    'Extras & settings',
    `${p.plugins.length} add-on${p.plugins.length === 1 ? '' : 's'} to install${addons.macros.length || addons.looseFiles?.length ? ' · your macros' : ''}`,
    I.addons,
    <>
      <dl className="sdl">
        {dd(
          'Will also install on the Pi',
          p.plugins.length
            ? p.plugins.map((x) => (
                <span key={x.repo} style={{ display: 'block' }}>
                  {x.name}
                  <span className="sub">
                    {x.repo} · {x.community ? 'Community, not checked by us' : `for: ${x.forWhat}`} · registers with Moonraker&rsquo;s update manager
                  </span>
                </span>
              ))
            : 'Nothing extra',
          true,
        )}
      </dl>
      <dl className="sdl">
        {dd(
          'Your own macros',
          addons.macros.length || addons.looseFiles?.length ? (
            <>
              {addons.macros.map((m) => (
                <span key={m.dir} style={{ display: 'block' }}>
                  {((k) => `${k} file${k === 1 ? '' : 's'}`)(m.files.filter((f) => macroNameOk(f.name)).length)} → config/{m.dir}/
                  <span className="sub">printer.cfg gets [include {m.dir}/*.cfg]; updates never touch it</span>
                </span>
              ))}
              {(addons.looseFiles ?? []).map((f) => (
                <span key={f.name} style={{ display: 'block' }}>
                  config/{f.name}
                  <span className="sub">printer.cfg gets [include {f.name}]; updates never touch it</span>
                </span>
              ))}
            </>
          ) : (
            'None'
          ),
        )}
        {addons.mainsail &&
          dd(
            'Mainsail UI restore',
            <>
              from {addons.mainsail.name}
              <span className="sub">written at the end of step 10, once the printer is checked</span>
            </>,
          )}
        {dd(
          'Camera & screen',
          <>
            {cs ? `${cs.camera} · ${cs.screen}` : '–'}
            <span className="sub">from the Screen step: the screen is built into the image, the camera is installed at first boot</span>
          </>,
        )}
        {msg(I.addons)}
      </dl>
    </>,
    7,
  );

  const act = (a: FileAction, name: string) => {
    if (a === 'merge') {
      setMergeOpen(name);
      setDiff(null);
      return;
    }
    const r = applyFileAction(a, name, p.ow, p.ig);
    p.onFiles(r.ow, r.ig);
    p.onMerged(name, null);
    setDiff(null);
  };
  const fileList =
    p.files === null || p.files === 'loading' ? (
      <div className="cfg-wait">
        <span className="spinner" /> Comparing with the files on the Pi…
      </div>
    ) : 'error' in p.files ? (
      <div className="warnbox">
        Couldn&rsquo;t read the file changes from the Pi: {p.files.error}{' '}
        <button className="lnk" onClick={p.onReloadFiles}>
          Try again
        </button>
      </div>
    ) : (
      <div className="panel flist">
        {rows.map(({ f, r }) => (
          <div className="frow" key={f.fileName}>
            <span className={`scir ${CIRCLE[r.intent]}`} />
            <div>
              <div>
                <span className="fn">{f.fileName}</span>
                <span className={`bd ${r.badge === 'New file' ? 'ok' : r.badge === 'Pending changes' ? 'w' : ''}`}>{r.badge}</span>
                {r.changedOnDisk && <span className="bd i">Changed on disk</span>}
              </div>
              <div className="fx">{r.text}</div>
            </div>
            <div className="fa">
              {editing &&
                (r.needsDecision ? (
                  <button className="btn sm" style={{ borderColor: 'var(--info)', color: 'var(--info)' }} onClick={() => setDiff(diff === f.fileName ? null : f.fileName)}>
                    Review changes
                  </button>
                ) : (
                  r.actions.map((a) => (
                    <button key={a.action} className="lnk" onClick={() => act(a.action, f.fileName)}>
                      {a.title}
                    </button>
                  ))
                ))}
              {editing && f.diff && !r.needsDecision && (
                <button className="lnk" onClick={() => setDiff(diff === f.fileName ? null : f.fileName)}>
                  {diff === f.fileName ? 'Hide diff' : 'View diff'}
                </button>
              )}
              {!r.needsDecision && <span style={{ color: 'var(--ok)' }}>✓</span>}
            </div>
            {diff === f.fileName && f.diff && (
              <>
                <Diff text={f.diff} />
                {(r.needsDecision || f.changedOnDisk) && (
                  <div className="sacts" style={{ gridColumn: '1/-1', margin: 0 }}>
                    {r.actions.map((a) => (
                      <button
                        key={a.action}
                        className="btn sm"
                        style={a.intent === 'warning' ? { borderColor: 'var(--warn)', color: 'var(--warn)' } : a.intent === 'info' ? { borderColor: 'var(--info)', color: 'var(--info)' } : undefined}
                        onClick={() => act(a.action, f.fileName)}
                      >
                        {a.title}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {mergeOpen === f.fileName && canMerge(f) && (
              <MergePanel
                f={f}
                onUse={(text) => {
                  const r = applyFileAction('merge', f.fileName, p.ow, p.ig);
                  p.onFiles(r.ow, r.ig);
                  p.onMerged(f.fileName, text);
                  setMergeOpen(null);
                }}
                onCancel={() => setMergeOpen(null)}
              />
            )}
            {isGeneratedFile(f.fileName) && editing && (
              <EditableSwitch name={f.fileName} on={isEditableGenerated(f) || !!p.editable} can={p.canEditable} onChange={p.onEditable} />
            )}
            {f.fileName === 'printer.cfg' && !!p.blockNotes?.length && (
              <div style={{ gridColumn: '1/-1', margin: '.4rem 0 0' }}>
                <div className="fx" style={{ marginBottom: '.25rem' }}>
                  <b>YOUR PRINTER</b> lines in printer.cfg: your changes are kept.
                </div>
                {p.blockNotes.map((n) => (
                  <div key={noteId(n)} style={{ display: 'flex', alignItems: 'center', gap: '.6rem', margin: '.15rem 0' }}>
                    <span className="fx" style={{ flex: 1, color: n.kind === 'deleted' ? 'var(--warn)' : undefined }}>
                      {blockNoteText(n)}
                    </span>
                    {n.kind !== 'moved' && n.kind !== 'gone' && p.onUseOurs && (
                      <button className="btn sm" onClick={() => p.onUseOurs!(noteId(n))}>
                        Use Configurator’s
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
        {own.map((o) => {
          const v = ownRowView(o, p.ownStates ?? null);
          return (
          <div className="frow" key={o.fileName}>
            <span className="scir ok" />
            <div>
              <div>
                <span className="fn">{o.fileName}</span>
                <span className={`bd ${v.badge === 'New file' ? 'ok' : v.badge === 'Pending changes' ? 'w' : ''}`}>{v.badge}</span>
                <span className="bd">from {o.from}</span>
              </div>
              <div className="fx">{v.text}</div>
              {(p.ownNotes ?? [])
                .filter((n) => (o.folder ? n.path.startsWith(o.fileName.replace(/\/.*$/, '/')) : n.path === o.fileName))
                .map((n) => (
                  <div key={n.path} style={{ display: 'flex', alignItems: 'center', gap: '.6rem', margin: '.25rem 0 0' }}>
                    <span className="fx" style={{ flex: 1 }}>
                      {ownNoteText(n)}
                    </span>
                    {p.onOwnUseOurs && (
                      <button className="btn sm" title={n.kind === 'edited' ? 'Write the copy from your PC folder over it' : 'Remove it from the printer'} onClick={() => p.onOwnUseOurs!(n.path)}>
                        Use Configurator’s
                      </button>
                    )}
                  </div>
                ))}
            </div>
            <div className="fa">
              <span style={{ color: 'var(--ok)' }}>✓</span>
            </div>
          </div>
          );
        })}
      </div>
    );

  // "Write your own files": what was written, or what will be. MMU unit files come with the add-on catalogue (not built yet).
  const ownStage = () => {
    const mmu = own.filter((o) => o.fileName.startsWith('mmu/')).map((o) => o.fileName);
    const mmuNote = mmu.length ? ` · ${mmu.join(', ')}: come with the add-on (not built yet)` : '';
    const r = p.save.own;
    if (r) {
      const parts = [
        r.written.length ? `wrote ${r.written.join(', ')}` : '',
        r.removed.length ? `removed ${r.removed.join(', ')} (no longer in your folder)` : '',
        r.skipped.length ? `skipped ${r.skipped.join(', ')} (only .cfg files at the top of the folder are included)` : '',
        r.kept?.length ? `kept your printer’s ${r.kept.map((k) => k.path).join(', ')}` : '',
        r.printerCfg === 'changed' ? 'include lines added to printer.cfg' : '',
      ].filter(Boolean);
      return (parts.join(' · ') || 'nothing of yours to write') + mmuNote;
    }
    const rest = own.filter((o) => !o.fileName.startsWith('mmu/'));
    return rest.length ? `${rest.map((o) => o.fileName).join(' · ')} + one include line each in printer.cfg${mmuNote}` : `nothing of yours to write${mmuNote}`;
  };
  // Saving: the stages as the mock-up; what the app can't do yet says so (never pretended).
  // Third value: not built yet → never ticked, shown as "–".
  const backups = (p.save.results ?? []).filter((r) => r.backup).map((r) => r.backup!);
  const restartLine =
    p.save.restart === 'printing'
      ? 'a print is running: Klipper restarts when it has finished (while this app is open; otherwise on the next restart)'
      : p.save.restart === 'nothing'
        ? 'nothing changed, so Klipper keeps running'
        : 'so Klipper loads the new files (never during a print)';
  const STAGES: [string, string, boolean?][] = [
    ['Back up to this PC', p.save.backup ? `→ ${p.save.backup}` : 'your printer’s backup folder'],
    // First: an add-on's files are on the Pi before the config that includes them is checked and written.
    ['Install the add-ons', addonStage(p.plugins, p.save.addons)],
    [
      `Write ${files.length} config files`,
      p.save.results
        ? p.save.results.map((r) => `${r.fileName}: ${r.action}`).join(' · ') + (backups.length ? ` · old copies kept on the Pi: ${backups.join(', ')}` : '')
        : `${files.map((f) => f.fileName).join(' · ')} · each old file is kept next to it as <name>-<date>.cfg (last 5)`,
    ],
    ['Write your own files', ownStage()],
    [p.save.restart === 'printing' ? 'Restart Klipper after the print' : 'Restart Klipper', restartLine],
    ['Ready for the reboot', 'the next step reboots the Pi and checks every board'],
  ];
  const prog = p.save.state !== 'edit' && (
    <div className="panel savep">
      <div className="dh" style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span className="k" style={{ fontSize: '.6875rem', fontWeight: 700, letterSpacing: '.14em', textTransform: 'uppercase', color: 'var(--muted)' }}>
          {p.save.state === 'saved' ? 'Saved' : p.save.state === 'failed' ? 'Not saved' : 'Saving'}
        </span>
        {p.save.state === 'saved' ? <span className="pfit">✓ Configuration saved</span> : p.save.state === 'failed' ? <span className="pfit w">Failed</span> : <span className="spinner" />}
      </div>
      <ul className="fst">
        {STAGES.map(([t, s, todo], i) => {
          // the restart still waiting for a print to finish: pending, not ticked
          const c = todo ? 'todo' : i === 4 && p.save.restart === 'printing' ? 'now' : p.save.state === 'saved' || i < p.save.stage ? 'ok' : i === p.save.stage ? (p.save.state === 'failed' ? 'bad' : 'now') : '';
          return (
            <li key={t} className={c}>
              <i>{c === 'ok' ? '✓' : c === 'now' ? '●' : c === 'bad' ? '✕' : c === 'todo' ? '–' : '○'}</i>
              <span>
                {t}
                <span className="sub" style={{ display: 'block', fontSize: '.7rem', color: 'var(--muted)', fontWeight: 400 }}>
                  {i === p.save.stage && p.save.error ? p.save.error : s}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <div className="cs">
      <div className="eyebrow">Summary · 8 of 8</div>
      <h2>Confirm your setup</h2>
      <p className="hint cs-lead">Everything you picked, checked once more, and the files that will be written. Nothing is written until you press Confirm and save.</p>
      {p.save.state === 'saved' ? (
        <div className="panel scanbar">
          <span className="dot" />
          <b>Configuration saved</b>
          <span className="hint">Next: reboot the Pi, check every board, back up this known-good state.</span>
        </div>
      ) : (
        <div className="panel scanbar">
          <span className={`dot${errs ? ' warn' : ''}`} style={errs ? { background: 'var(--err)', boxShadow: '0 0 .5rem rgba(239,68,68,.6)' } : undefined} />
          <b>{errs ? `${errs} error${errs > 1 ? 's' : ''} to fix before saving` : need ? 'One file needs your decision' : 'Ready to save'}</b>
          <span className="hint">
            {warns ? `${warns} warning${warns > 1 ? 's' : ''}: you can still save` : 'no warnings'} · {files.length + own.length} files · {p.plugins.length} add-ons
          </span>
        </div>
      )}

      <h3 className="ch3" style={{ marginTop: '.6rem' }}>
        Confirm configuration
      </h3>
      {general}
      {hw.heads.map((_, i) => head(i))}
      {motion}
      {mmu}
      {extras}

      {p.checks && p.save.state !== 'saved' && (
        <>
          <h3 className="ch3">Check your build</h3>
          <div className="hint" style={{ margin: '0 0 .5rem' }}>
            What the files about to be written say about the parts that move and heat. Check each against your printer and tick it; nothing is written until all are ticked. Change anything and they need ticking again.
          </div>
          {p.checks.map((c) => (
            <div key={c.id} className="panel" style={{ marginBottom: '.5rem' }}>
              <label style={{ display: 'flex', gap: '.5rem', alignItems: 'flex-start', cursor: 'pointer' }}>
                <input type="checkbox" checked={!!p.ticked?.includes(c.id)} disabled={!editing} onChange={(e) => p.onTick?.(c.id, e.target.checked)} />
                <span>
                  <b>{c.title}</b>: {c.ask}
                </span>
              </label>
              <ul className="mono" style={{ margin: '.35rem 0 0', paddingLeft: '1.6rem' }}>
                {c.lines.map((l, n) => (
                  <li key={n}>{l}</li>
                ))}
              </ul>
            </div>
          ))}
        </>
      )}

      <h3 className="ch3">Configuration Files</h3>
      <div className="hint" style={{ margin: '0 0 .5rem' }}>
        What this save does to each file on the printer.
      </div>
      {fileList}

      <div className="cnote">
        <ul style={{ margin: 0, paddingLeft: '1.1rem', display: 'grid', gap: '.35rem' }}>
          <li>
            Everything right? Then save. Something to change? Use <b>Edit</b> on a section or the steps in &ldquo;Setup progress&rdquo;.
          </li>
          <li>
            <b>Back up your printer.cfg and your own files before you save</b>, so you can put them back. Looking after your own changes is up to you.
          </li>
          <li>
            Nothing gets lost: every file that changes is backed up first, next to it on the Pi as <b>&lt;name&gt;-&lt;date&gt;.cfg</b> (the last 5) and in your printer&rsquo;s backup folder on <b>this PC</b>.
          </li>
          <li>Klipper restarts after saving so it loads the new files. During a print the files are saved, and the restart waits until the print has finished.</li>
        </ul>
      </div>
      {prog}

      {!prov.others.length && prov.byAddons.length > 0 && p.onProvision && p.save.state !== 'saving' && p.save.state !== 'saved' && (
        <div className="full awarn" style={{ margin: '0 0 12px' }}>
          <b>Install the add-ons first</b>
          <br />
          {prov.byAddons.join(', ')} comes with its add-on, which isn’t on the printer yet. Installing puts the add-ons’ files on the
          printer only: nothing includes them and Klipper isn’t restarted until you confirm the build checks and save.
          {p.provision?.rows.length ? <div className="sub">{p.provision.rows.map((r) => `${r.name}: ${r.state}`).join(' · ')}</div> : null}
          {p.provision?.state === 'failed' && <div className="serr">{p.provision.error}</div>}
          <div className="sacts">
            <button className="btn sm" disabled={p.provision?.state === 'running'} onClick={p.onProvision}>
              {p.provision?.state === 'running' ? 'Installing…' : p.provision?.state === 'failed' ? 'Try again' : 'Install the add-ons'}
            </button>
          </div>
        </div>
      )}
      <div className="ps-next">
        {editing ? <button className="btn" onClick={p.onBack}>← Extras &amp; settings</button> : <span />}
        {p.save.state === 'saved' ? (
          <button className="btn primary" onClick={p.onNext}>
            Next: Reboot &amp; check →
          </button>
        ) : (
          <span data-tip={block ?? undefined} style={{ display: 'inline-flex' }}>
            <button className="btn primary" disabled={!!block || p.save.state === 'saving'} onClick={p.onSave}>
              {p.save.state === 'saving' ? 'Saving…' : p.save.state === 'failed' ? 'Try again' : 'Confirm and save'}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
