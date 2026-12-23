// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useRef, useState } from 'react';
import { LiveTerminal } from './LiveTerminal';
import { checksPass, fmtElapsed, type DoneCheck, type MainsailRestoreResult, type MainsailUi, type PairedPrinter, type WebUiId } from '@r3dtech/core';
import type { Connected } from './FirstBoot';
import type { BackupResult, DoneEvent, Host } from './host';
import { STEP_COUNT, stepOf } from './steps';
import { SIM_PRINTER } from './Updates';

interface Props {
  host: Host;
  connected: Connected | null;
  /** Step 3's pick: names the "Open …" buttons. */
  webUi?: WebUiId;
  onBack(): void;
  /** "Board firmware too old": to step 7, where Board preparation flashes boards. */
  onFlash(): void;
  /**
   * Q327 (user 2026-12-12): a new install (built and written by this app) reboots, checks and backs up by itself on
   * opening this step; an existing installation gets one "Reboot & check" button. Once per session (onAutoStarted).
   */
  auto?: boolean;
  onAutoStarted?(): void;
}

function cleanError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}

type Stage = 'down' | 'gone' | 'back' | 'klipper';
const STAGES: [Stage, string][] = [
  ['down', 'Asked the Pi to reboot'],
  ['gone', 'Pi is off the network (shutting down)'],
  ['back', 'Pi is back on the network'],
  ['klipper', 'Klipper has started'],
];

type Phase = 'idle' | 'rebooting' | 'checking' | 'checked' | 'restoring' | 'backing' | 'done';

export function Done({ host, connected, webUi = 'mainsail', onBack, onFlash, auto: autoProp = false, onAutoStarted }: Props) {
  // Latched on opening: the parent marks the run as started, which must not switch this screen's texts mid-run.
  const [auto] = useState(autoProp);
  const ui = 'Mainsail';
  const [printer, setPrinter] = useState<PairedPrinter | null | undefined>(connected?.printer ?? (host.pi.simulated ? SIM_PRINTER : undefined));
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string>();
  const [stages, setStages] = useState<Partial<Record<Stage, number>>>({});
  const [klippyState, setKlippyState] = useState<string>();
  const [rebootStart, setRebootStart] = useState<number>();
  const [checks, setChecks] = useState<DoneCheck[] | null>(null);
  const [klipperVersion, setKlipperVersion] = useState<string>();
  const [folder, setFolder] = useState<string>();
  const [progress, setProgress] = useState<{ n: number; total: number; what: string }>();
  const [backup, setBackup] = useState<BackupResult>();
  // Mainsail UI restore (design-mainsail-restore): the file picked in step 9's Add-ons, from its saved progress.
  // undefined = not loaded yet: the auto start waits for it, or the run would keep the empty value and skip the restore.
  const [mainsail, setMainsail] = useState<MainsailUi | null | undefined>(undefined);
  const [restored, setRestored] = useState<MainsailRestoreResult | { error: string } | null>(null);
  const [, tick] = useState(0);
  // Q365: live terminal lines for the reboot wait and the backup
  const [term, setTerm] = useState<{ reboot: string[]; backup: string[] }>({ reboot: [], backup: [] });
  const say = (k: 'reboot' | 'backup', text: string) => setTerm((t) => ({ ...t, [k]: [...t[k], `[${new Date().toTimeString().slice(0, 8)}] ${text}`] }));
  const lastStage = useRef<Stage | undefined>(undefined);

  useEffect(() => {
    if (printer !== undefined) return;
    void host.pi.listPrinters().then(
      (list) => setPrinter([...list].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0] ?? null),
      () => setPrinter(null),
    );
  }, [host, printer]);
  useEffect(() => {
    void host.pi.backupFolder().then(setFolder, () => undefined);
  }, [host]);
  useEffect(() => {
    if (!printer) return;
    void host.progress.load(printer.name || printer.address, printer.address).then(
      (d) => setMainsail((d as { addons?: { mainsail?: MainsailUi | null } } | null)?.addons?.mainsail ?? null),
      () => setMainsail(null),
    );
  }, [host, printer]);
  // The reboot timer moves once a second.
  useEffect(() => {
    if (phase !== 'rebooting') return;
    let n = 0;
    const id = setInterval(() => {
      tick((x) => x + 1);
      // a line every 5 s while waiting, so the terminal shows it is still looking
      if (++n % 5 === 0) {
        const next = STAGES[STAGES.findIndex(([s]) => s === lastStage.current) + 1];
        if (next) say('reboot', `waiting: ${next[1].toLowerCase()}… (${n} s)`);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [phase]);

  // Q327: a new install starts by itself once the printer and the backup folder are known. Browser preview: &run=1 does the same.
  const runParam = host.pi.simulated && new URLSearchParams(window.location.search).get('run') === '1';
  useEffect(() => {
    if (!(auto || runParam) || !printer || !folder || mainsail === undefined || phase !== 'idle' || checks) return;
    onAutoStarted?.();
    void reboot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, printer, folder, mainsail]);

  const onEvent = (e: DoneEvent) => {
    if (e.type === 'stage') {
      setStages((s) => ({ ...s, [e.stage]: e.secs }));
      if (e.state) setKlippyState(e.state);
      lastStage.current = e.stage;
      say('reboot', `${STAGES.find(([s]) => s === e.stage)?.[1] ?? e.stage} · ${fmtElapsed(e.secs)}${e.state ? ` · Klipper: ${e.state}` : ''}`);
    } else {
      setProgress({ n: e.n, total: e.total, what: e.what });
      say('backup', `${String(e.n).padStart(String(e.total).length)} of ${e.total}  ${e.what}`);
    }
  };

  async function reboot() {
    if (!printer) return;
    setError(undefined);
    setStages({});
    setChecks(null);
    setBackup(undefined);
    setKlippyState(undefined);
    setRebootStart(Date.now());
    lastStage.current = undefined;
    setTerm((t) => ({ ...t, reboot: [] }));
    say('reboot', `rebooting ${printer.name || printer.address}`);
    setPhase('rebooting');
    try {
      const r = await host.pi.reboot(printer.address, onEvent);
      setKlippyState(r.klippyState);
      await check();
    } catch (e) {
      setError(cleanError(e));
      setPhase('idle');
    }
  }

  async function check() {
    if (!printer) return;
    setError(undefined);
    setBackup(undefined);
    setPhase('checking');
    try {
      const r = await host.pi.check(printer.address);
      setChecks(r.checks);
      setKlipperVersion(r.klipperVersion);
      setPhase('checked');
      // A known-good state gets your Mainsail UI back, then is backed up straight away (DESIGN §2 step 9).
      if (checksPass(r.checks)) {
        await restoreMainsail();
        await runBackup();
      }
    } catch (e) {
      setError(cleanError(e));
      setPhase('idle');
    }
  }

  /** Never stops the backup: a failure is shown, and the file can be written again with the button. */
  async function restoreMainsail() {
    if (!printer || !mainsail) return;
    setPhase('restoring');
    setRestored(null);
    try {
      setRestored(await host.pi.mainsailRestore(printer.address, mainsail));
    } catch (e) {
      setRestored({ error: cleanError(e) });
    }
    setPhase('checked');
  }

  async function runBackup() {
    if (!printer || !folder) return;
    setError(undefined);
    setProgress(undefined);
    setTerm((t) => ({ ...t, backup: [] }));
    say('backup', `saving to ${folder}/${printer.name}/`);
    setPhase('backing');
    try {
      setBackup(await host.pi.backup(printer.address, printer.name, folder, onEvent));
      setPhase('done');
    } catch (e) {
      setError(`Backup failed: ${cleanError(e)}`);
      setPhase('checked');
    }
  }

  async function changeFolder() {
    const f = await host.pi.chooseBackupFolder().catch(() => null);
    if (f) setFolder(f);
  }

  const busy = phase === 'rebooting' || phase === 'checking' || phase === 'restoring' || phase === 'backing';
  const passed = !!checks && checksPass(checks);
  const rebootSecs = rebootStart ? (stages.klipper ?? (Date.now() - rebootStart) / 1000) : 0;
  const boards = checks?.filter((c) => c.id.startsWith('mcu')) ?? [];
  // Step numbers inside the screen, done = green.
  const n1 = stages.klipper !== undefined ? 'ok' : phase === 'rebooting' ? 'run' : '';
  const n2 = checks ? (passed ? 'ok' : 'bad') : phase === 'checking' ? 'run' : '';
  const n3 = backup ? 'ok' : phase === 'backing' ? 'run' : '';

  return (
    <section className="screen narrow dn">
      <div className="eyebrow">
        Step {STEP_COUNT} of {STEP_COUNT}
        {printer ? ` · ${printer.name} · ${printer.address.replace(/^https?:\/\//, '')}` : ''}
      </div>
      <h1 className="title">Reboot, check and back up</h1>
      <p className="lead">
        {auto
          ? 'The app now reboots the Pi, checks that Klipper and every board came up, and saves this known-good state to this computer. It runs from start to end by itself; nothing moves.'
          : 'One last reboot proves the printer starts by itself. Then the app checks that Klipper and every board came up, and saves this known-good state to this computer.'}
      </p>

      {host.pi.simulated && (
        <div className="infobox top">
          <b>Browser preview:</b> <b>kitchen-v4</b> reboots in a few seconds and nothing is saved. Add <code>&amp;run=1</code> to run it by itself, <code>&amp;done=fail</code> for a failed check, <code>&amp;done=flash</code> for board firmware that’s too old.
        </div>
      )}
      {printer === null && <div className="warnbox">No Pi is paired yet. Go back to step {stepOf('boot').n} and connect to it first.</div>}
      {error && <div className="warnbox">{error}</div>}

      {/* 1 · Reboot */}
      <div className={`panel dn-card s-${n1}`}>
        <div className="dn-hd">
          <span className={`dn-n ${n1}`}>{n1 === 'ok' ? '✓' : '1'}</span>
          <b>Reboot the Pi</b>
          {rebootStart && <span className="tm">{fmtElapsed(rebootSecs)}</span>}
        </div>
        {phase === 'idle' && !checks && (
          <>
            <p className="dn-p">
              Restarts the whole Pi, like switching it off and on. Takes about a minute. Klipper and {ui} are offline meanwhile; <b>nothing moves</b>.
              {auto && !error ? ' Starting by itself…' : ''}
            </p>
            {(!auto || error) && (
              <div className="dn-actions">
                <button className="btn primary" onClick={() => void reboot()} disabled={!printer || busy} data-tip="Reboots the Pi, then checks and backs up by itself">
                  Reboot &amp; check
                </button>
              </div>
            )}
          </>
        )}
        {rebootStart && (
          <ol className="dn-stages">
            {STAGES.map(([id, label], i) => {
              const at = stages[id];
              const prevDone = i === 0 || stages[STAGES[i - 1]![0]] !== undefined;
              const st = at !== undefined ? 'ok' : phase === 'rebooting' && prevDone ? 'run' : '';
              return (
                <li key={id} className={st}>
                  {st === 'ok' ? <span className="ck">✓</span> : st === 'run' ? <span className="spinner" /> : <span className="dot" />}
                  <span>
                    {label}
                    {id === 'klipper' && klippyState && klippyState !== 'ready' ? ` (${klippyState})` : ''}
                  </span>
                  {at !== undefined && <span className="tm">{fmtElapsed(at)}</span>}
                </li>
              );
            })}
          </ol>
        )}
        {phase === 'rebooting' && <LiveTerminal className="flat" title={`${printer?.name ?? 'pi'} · reboot`} lines={term.reboot} live />}
      </div>

      {/* 2 · Check */}
      <div className={`panel dn-card s-${n2}`}>
        <div className="dn-hd">
          <span className={`dn-n ${n2}`}>{n2 === 'ok' ? '✓' : n2 === 'bad' ? '✕' : '2'}</span>
          <b>Check</b>
          {phase === 'checking' && <span className="hint"><span className="spinner" /> Reading Klipper and its log…</span>}
        </div>
        {!checks && phase !== 'checking' && <p className="dn-p muted">Klipper ready, every board connected, no errors in Klipper’s log since it started.</p>}
        {checks && (
          <ul className="dn-checks">
            {checks.map((c) => (
              <li key={c.id} className={c.state}>
                <span className="ic">{c.state === 'ok' ? '✓' : c.state === 'warn' ? '!' : '✕'}</span>
                <span className="lb">{c.label}</span>
                {c.detail && <span className="dt">{c.detail}</span>}
              </li>
            ))}
          </ul>
        )}
        {checks && !passed && (
          <div className="dn-fail">
            <b>Not backed up:</b> the app only saves a printer that starts cleanly. Fix what’s marked ✕ ({ui} shows the full Klipper log), then check again.
            <div className="dn-actions">
              {checks.some((c) => c.action === 'config') && (
                <button className="btn primary" onClick={onFlash} disabled={busy} data-tip={`Step ${stepOf('config').n}: your choices there are kept`}>
                  Back to Hardware configuration
                </button>
              )}
              {checks.some((c) => c.action === 'flash') && (
                <button className="btn primary" onClick={onFlash} disabled={busy} data-tip={`Step ${stepOf('config').n} › Board preparation flashes the boards Klipper refuses`}>
                  Flash the boards (step {stepOf('config').n})
                </button>
              )}
              <button className="btn" onClick={() => void check()} disabled={busy}>Check again</button>
              <a className="btn" href={printer?.address} target="_blank" rel="noreferrer">Open {ui} ↗</a>
            </div>
          </div>
        )}
      </div>

      {/* Mainsail UI restore: only when a Mainsail UI file was picked in Add-ons */}
      {mainsail && (
        <div className={`panel dn-card s-${restored ? ('error' in restored ? 'bad' : 'ok') : phase === 'restoring' ? 'run' : ''}`}>
          <div className="dn-hd">
            <span className={`dn-n ${restored ? ('error' in restored ? 'bad' : 'ok') : phase === 'restoring' ? 'run' : ''}`}>{restored ? ('error' in restored ? '✕' : '✓') : 'M'}</span>
            <b>Mainsail UI restore</b>
            {phase === 'restoring' && <span className="hint"><span className="spinner" /> Writing your Mainsail layout…</span>}
          </div>
          {!restored && phase !== 'restoring' && <p className="dn-p muted">From “{mainsail.name}”: written once the check passes, before the backup.</p>}
          {!restored && phase !== 'restoring' && checks && checksPass(checks) && (
            <div className="dn-actions">
              <button className="btn" onClick={() => void restoreMainsail()} disabled={busy}>Write it now</button>
            </div>
          )}
          {restored && 'error' in restored && (
            <div className="dn-fail">
              <b>Not written:</b> {restored.error}
              <div className="dn-actions">
                <button className="btn" onClick={() => void restoreMainsail()} disabled={busy}>Write it again</button>
              </div>
            </div>
          )}
          {restored && !('error' in restored) && (
            <ul className="dn-checks">
              <li className="ok"><span className="ic">✓</span><span className="lb">Mainsail settings</span><span className="dt">{restored.written.join(', ') || 'none picked'}</span></li>
              {(restored.cameras.length > 0 || restored.skippedCameras.length > 0) && (
                <li className="ok"><span className="ic">✓</span><span className="lb">Cameras</span><span className="dt">{restored.cameras.join(', ') || 'none'}{restored.skippedCameras.length ? ` · not added: ${restored.skippedCameras.join(', ')} (VAOC camera)` : ''}</span></li>
              )}
              {/* Buttons for macros this printer doesn't have are just left out (Q337 = 2), no note (user 2026-12-14). */}
              <li className="ok"><span className="ic">ⓘ</span><span className="lb">Mainsail open?</span><span className="dt">Reload the page (Ctrl+Shift+R) to see it.</span></li>
            </ul>
          )}
        </div>
      )}

      {/* 3 · Backup */}
      <div className={`panel dn-card s-${n3}`}>
        <div className="dn-hd">
          <span className={`dn-n ${n3}`}>{n3 === 'ok' ? '✓' : '3'}</span>
          <b>Back up your new setup to this computer</b>
        </div>
        <div className="dn-folder">
          <span className="mono">{folder ? `${folder}/${printer?.name ?? '<printer>'}/` : '…'}</span>
          {!host.pi.simulated && (
            <button className="btn sm" onClick={() => void changeFolder()} disabled={busy}>Change…</button>
          )}
        </div>
        {phase === 'backing' && (
          <div className="dn-prog">
            <div className="bar"><span style={{ width: `${progress ? Math.round((progress.n / progress.total) * 100) : 0}%` }} /></div>
            <span className="hint"><span className="spinner" /> {progress ? `${progress.n} of ${progress.total} · ${progress.what}` : 'Listing the files…'}</span>
          </div>
        )}
        {phase === 'backing' && <LiveTerminal className="flat" title={`${printer?.name ?? 'pi'} · backup`} lines={term.backup} live />}
        {backup && (
          <div className="dn-saved">
            <span>
              ✓ Saved {backup.files} config files and the Moonraker database ({fmtSize(backup.bytes)}).
              {backup.skipped.length ? ` Moonraker kept back: ${backup.skipped.join(', ')}.` : ''}
            </span>
            {backup.softwareSkipped.length > 0 && (
              <span className="hint">
                Left out: {backup.softwareSkipped.map((s) => `${s}/`).join(', ')}. That’s installed software, not your settings; it comes back with the image or an update.
              </span>
            )}
            <span className="mono">{backup.folder}</span>
            {!host.pi.simulated && <button className="btn sm" onClick={() => void host.pi.openFolder(backup.folder)}>Open folder</button>}
          </div>
        )}
        {!backup && phase === 'checked' && passed && (
          <div className="dn-actions">
            <button className="btn primary" onClick={() => void runBackup()} disabled={busy || !folder}>Back up now</button>
          </div>
        )}
        {!backup && phase !== 'backing' && !(phase === 'checked' && passed) && (
          <p className="dn-p muted">A copy of this freshly set up, checked printer, so you can always return to it. Runs by itself once the check passes: your config files, the Moonraker database and an info file. Installed software folders are left out. Nothing is left on the Pi.</p>
        )}
      </div>

      {/* Done */}
      {backup && printer && (
        <div className="panel dn-done">
          <div className="dn-big">✓ {printer.name} is ready</div>
          <div className="summary-box">
            <div><span className="k">Address</span>{printer.address.replace(/^https?:\/\//, '')}</div>
            {printer.piModel && <div><span className="k">Raspberry Pi</span>{printer.piModel}</div>}
            {klipperVersion && <div><span className="k">Klipper</span>{klipperVersion.replace(/-g[0-9a-f]+.*$/, '')}</div>}
            <div><span className="k">Boards</span>{boards.length ? boards.map((b) => b.label).join(' · ') : 'none yet'}</div>
          </div>
          <p className="dn-p">From now on you use the printer through {ui}. This app is here again for updates, re-flashing and backups.</p>
          <a className="btn primary" href={printer.address} target="_blank" rel="noreferrer">Open {ui} in your browser ↗</a>
        </div>
      )}

      <div className="navrow">
        <button className="btn" onClick={onBack} disabled={busy}>← Back</button>
      </div>
    </section>
  );
}

function fmtSize(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / 1024 / 1024).toFixed(1)} MB`;
}
