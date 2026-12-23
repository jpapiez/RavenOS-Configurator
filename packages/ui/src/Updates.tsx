// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { LiveTerminal } from './LiveTerminal';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  UPDATE_MANAGER_OFF,
  fmtElapsed,
  plannedRestarts,
  printBlocksUpdates,
  serviceLabel,
  systemUpdateMinutes,
  updateItems,
  updatePlan,
  type PairedPrinter,
  type UpdateCommit,
  type UpdateEvent,
  type UpdateItem,
  type WebUiId,
} from '@r3dtech/core';
import type { Connected } from './FirstBoot';
import { Help } from './Help';
import type { Host, UpdatesSnapshot } from './host';
import { STEP_COUNT, stepOf } from './steps';

interface Props {
  host: Host;
  connected: Connected | null;
  /** Step 3 pick, so the texts name the web page the user will actually see. */
  webUi?: WebUiId;
  /** Missing: no Back button (step 7 can't be opened, e.g. opened from a printer link). */
  onBack?(): void;
  onNext(): void;
}

/** Electron wraps errors from the main process: "Error invoking remote method 'x': Error: <message>". */
function cleanError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');
}

type RunState = 'wait' | 'run' | 'done' | 'failed';

/** A result line with nothing to act on ("… updated successfully"), as opposed to "… updated, but …". */
const isCleanResult = (text: string) => / successfully/.test(text) && !/ updated, but /.test(text);

interface Run {
  plan: string[];
  state: Record<string, RunState>;
  /** Per update: seconds since the run started when it began / ended, and what it's doing now. */
  from: Record<string, number>;
  to: Record<string, number>;
  now: Record<string, string>;
  current?: string;
  errors: Record<string, string>;
  /** Every line, with the update it belongs to (for the terminal under that row). */
  log: { t: number; text: string; who?: string }[];
  restarting: boolean;
  finished: boolean;
  started: number;
  finishedAt?: number;
}

export function Updates({ host, connected, webUi = 'mainsail', onBack, onNext }: Props) {
  const ui = 'Mainsail';
  const confPath = 'Machine → moonraker.conf';
  // Step 5 hands over the Pi. Opened on its own (preview, screenshots): the last paired Pi.
  const [printer, setPrinter] = useState<PairedPrinter | null | undefined>(connected?.printer ?? (host.pi.simulated ? SIM_PRINTER : undefined));
  const [snap, setSnap] = useState<UpdatesSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string>();
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string>();
  const [checkedAt, setCheckedAt] = useState<number>();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [run, setRun] = useState<Run | null>(null);
  const runRef = useRef<Run | null>(null);
  // the A/B card is preparing or restarting: no Moonraker updates meanwhile (the copy must not catch one half-done)

  useEffect(() => {
    if (printer !== undefined) return;
    void host.pi.listPrinters().then(
      (list) => setPrinter([...list].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0] ?? null),
      () => setPrinter(null),
    );
  }, [host, printer]);

  // Cached status straight away, then a fresh check with GitHub.
  useEffect(() => {
    if (!printer) return;
    let live = true;
    void (async () => {
      try {
        const s = await host.pi.updates(printer.address);
        if (live) setSnap(s);
      } catch (e) {
        if (live) setLoadError(cleanError(e));
        return;
      }
      if (live) await check();
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printer, host]);

  async function check() {
    if (!printer) return;
    setChecking(true);
    setCheckError(undefined);
    try {
      setSnap(await host.pi.updates(printer.address, true));
      setCheckedAt(Date.now());
      setLoadError(undefined);
    } catch (e) {
      setCheckError(cleanError(e));
    } finally {
      setChecking(false);
    }
  }

  const items = useMemo(
    () =>
      snap
        ? updateItems(snap.status, {
            klipperVersion: snap.klipperVersion,
            github: snap.github,
            managedServices: snap.managedServices,
          })
        : [],
    [snap],
  );
  const installable = items.filter((i) => i.canInstall);
  // "Update all": every row with an Update button, in the safe order.
  const plan = useMemo(() => updatePlan(items, new Set(items.filter((i) => i.canInstall).map((i) => i.name))), [items]);
  const running = !!run && !run.finished;
  const restarts = plannedRestarts(items, plan);
  const printing = printBlocksUpdates(snap?.printState);
  // Redraw once a second while updating, so the timers move.
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [running]);
  const failed = run ? Object.keys(run.errors) : [];
  const toggleOpen = (name: string) => {
    const next = new Set(open);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOpen(next);
  };

  async function start(plan: string[]) {
    if (!printer || plan.length === 0) return;
    const r: Run = {
      plan,
      state: Object.fromEntries(plan.map((n) => [n, 'wait' as RunState])),
      from: {},
      to: {},
      now: {},
      errors: {},
      log: [],
      restarting: false,
      finished: false,
      started: Date.now(),
    };
    runRef.current = r;
    setRun({ ...r });
    const t = () => (Date.now() - r.started) / 1000;
    const label = (n?: string) => items.find((i) => i.name === n)?.label ?? n;
    const onEvent = (e: UpdateEvent) => {
      const cur = runRef.current!;
      if (e.type === 'start') {
        cur.state[e.name] = 'run';
        cur.from[e.name] = t();
        cur.current = e.name;
        cur.now[e.name] = 'Starting…';
        cur.log.push({ t: t(), text: `— ${label(e.name)}`, who: e.name });
      } else if (e.type === 'line') {
        // Moonraker names the updater; lines without a name belong to the one running.
        const who = e.name && cur.state[e.name] ? e.name : cur.current;
        if (who) cur.now[who] = e.text;
        cur.log.push({ t: t(), text: e.text, who });
      } else if (e.type === 'restarting') {
        cur.restarting = true;
        cur.now[e.name] = 'Moonraker is restarting, waiting for it to come back…';
        cur.log.push({ t: t(), text: 'Moonraker is restarting, waiting for it to come back…', who: e.name });
      } else if (e.type === 'done') {
        cur.state[e.name] = 'done';
        cur.to[e.name] = t();
        cur.restarting = false;
        // a clean result line fades after 3 s (CSS) and is then removed; "updated, but …" stays
        const text = cur.now[e.name];
        if (text && isCleanResult(text)) {
          const name = e.name;
          setTimeout(() => {
            const c = runRef.current;
            if (!c || c.now[name] !== text) return;
            delete c.now[name];
            setRun({ ...c, now: { ...c.now } });
          }, 3000);
        }
      } else if (e.type === 'failed') {
        cur.state[e.name] = 'failed';
        cur.to[e.name] = t();
        cur.errors[e.name] = e.message;
        cur.now[e.name] = e.message;
        cur.restarting = false;
        cur.log.push({ t: t(), text: `✕ ${label(e.name)}: ${e.message}`, who: e.name });
      }
      setRun({ ...cur, state: { ...cur.state }, now: { ...cur.now }, from: { ...cur.from }, to: { ...cur.to }, log: [...cur.log] });
    };
    try {
      const res = await host.pi.runUpdates(printer.address, plan, onEvent);
      // Each row's result from the reply too: its last events can come after it (and then are lost) in the desktop app.
      for (const n of res.done) if (r.state[n] !== 'done') onEvent({ type: 'done', name: n });
      for (const n of res.failed) if (r.state[n] !== 'failed') onEvent({ type: 'failed', name: n, message: res.errors?.[n] ?? 'The update didn’t finish.' });
    } catch (e) {
      r.log.push({ t: t(), text: `✕ ${cleanError(e)}` });
    }
    r.finished = true;
    r.finishedAt = Date.now();
    setRun({ ...r, log: [...r.log] });
    // Show what the Pi runs now: updated rows turn "current".
    await host.pi.updates(printer.address).then(setSnap, () => undefined);
  }

  // Browser preview only: &run=1 presses Install by itself (for screenshots of the running/done states).
  const autoRun = useRef(host.pi.simulated && new URLSearchParams(window.location.search).get('run') === '1');
  useEffect(() => {
    if (autoRun.current && checkedAt && plan.length > 0 && !run) {
      autoRun.current = false;
      void start(plan);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkedAt, plan]);
  // Browser preview only: &open=<name>,<name> opens those "What's new" lists.
  useEffect(() => {
    const o = host.pi.simulated ? new URLSearchParams(window.location.search).get('open') : null;
    if (o) setOpen(new Set(o.split(',')));
  }, [host]);

  const off = loadError === UPDATE_MANAGER_OFF || checkError === UPDATE_MANAGER_OFF;
  const busy = running || checking;

  return (
    <section className="screen narrow upd">
      <div className="eyebrow">
        Step {stepOf('updates').n} of {STEP_COUNT}
        {printer ? ` · ${printer.name} · ${printer.address.replace(/^https?:\/\//, '')}` : ''}
      </div>
      <h1 className="title">Bring the software up to date</h1>
      <p className="lead">
        Before configuring and flashing, so the boards get the same Klipper that runs on the Pi. Press <b>Update</b> on a row, or <b>Update all</b>; open “What’s new” to see what each
        update brings. Uses Moonraker’s own update manager, the same one you see in {ui}.
      </p>

      {host.pi.simulated && (
        <div className="infobox top">
          <b>Browser preview:</b> made-up versions for <b>kitchen-v4</b>; “Install” only pretends. The desktop app talks to the real Pi.
        </div>
      )}

      {printer === null && <div className="warnbox">No Pi is paired yet. Go back to step {stepOf('boot').n} and connect to it first.</div>}

      {off ? (
        <div className="warnbox">
          <b>The Pi’s update manager is switched off.</b> Its <code>moonraker.conf</code> has no <code>[update_manager]</code> section, so nothing can be checked
          here. Our image switches it on; on a Pi set up by hand, add it in {ui} ({confPath}). You can skip this step: the boards then get the
          Klipper the Pi has now.
        </div>
      ) : (
        loadError && (
          <div className="warnbox">
            Couldn’t read the update status: {loadError}{' '}
            <button
              className="btn"
              onClick={() => {
                setLoadError(undefined);
                setPrinter((p) => (p ? { ...p } : p));
              }}
            >
              Retry
            </button>
          </div>
        )
      )}

      {snap && (
        <>
          <div className="upd-bar">
            {checking ? (
              <span className="hint"><span className="spinner" /> Checking GitHub for newer versions…</span>
            ) : checkError && !off ? (
              <span className="hint warn">Couldn’t check GitHub: {checkError}. These are the versions from the last check.</span>
            ) : (
              <span className="hint">{checkedAt ? 'Checked with GitHub just now' : 'From the last check'}{snap.status.github_requests_remaining !== undefined ? ` · ${snap.status.github_requests_remaining} GitHub checks left this hour` : ''}</span>
            )}
            <button className="btn sm" onClick={() => void check()} disabled={busy}>Check again</button>
          </div>

          {run && <Progress run={run} label={(n) => items.find((i) => i.name === n)?.label ?? n} />}

          <div className="panel upd-list" role="table">
            <div className="upd-row head" role="row">
              <span role="columnheader">Software</span>
              <span role="columnheader">On the Pi</span>
              <span role="columnheader">Newest</span>
              <span role="columnheader" />
            </div>
            {items.map((i) => (
              <Row
                key={i.name}
                elapsed={run ? elapsedOf(run, i.name) : undefined}
                item={i}
                run={run}
                piModel={printer?.piModel}
                busy={busy || printing}
                open={open.has(i.name)}
                onUpdate={() => void start([i.name])}
                onOpen={() => toggleOpen(i.name)}
              />
            ))}
          </div>


          {run && (
            <>
              <details className="log" open={!running && failed.length > 0}>
                <summary>Update log ({run.log.length} {run.log.length === 1 ? 'line' : 'lines'})</summary>
                <pre className="upd-log">{run.log.length ? run.log.map((l) => `${fmtElapsed(l.t).padStart(5)}  ${l.text}`).join('\n') : 'Starting…'}</pre>
              </details>
            </>
          )}

          {printing && (
            <div className="warnbox">
              <b>A print is running.</b> Updates restart Klipper or Moonraker and would stop it, so the Update buttons wait until the print has finished.
            </div>
          )}
          {!running && !printing && plan.length > 0 && (
            <div className="infobox upd-restarts">
              {restarts.length ? (
                <>
                  <b>
                    Updating {plan.length === 1 ? 'this' : 'everything'} restarts {restarts.map(serviceLabel).join(' and ').replace(/ and (?=.* and )/g, ', ')}.
                  </b>{' '}
                  Each restart takes a few seconds; the app waits until {restarts.length === 1 ? 'it is' : 'they are'} back before the next update. Nothing moves:
                  the printer isn’t configured yet.
                </>
              ) : (
                <>
                  <b>No restarts needed</b> for {plan.length === 1 ? 'this update' : 'these updates'}.
                </>
              )}
            </div>
          )}
        </>
      )}

      {!snap && !loadError && printer && <div className="panel upd-loading"><span className="spinner" /> Reading the update status from {printer.name}…</div>}

      <div className="navrow">
        {onBack && <button className="btn" onClick={onBack} disabled={running}>← Back</button>}
        <span className="navright">
          {plan.length > 0 ? (
            <>
              <button className="btn" onClick={onNext} disabled={running} data-tip={run?.finished ? undefined : 'Continue without updating: the boards get the Klipper the Pi has now'}>
                {run?.finished ? 'Next →' : 'Skip'}
              </button>
              <button className="btn primary" onClick={() => void start(plan)} disabled={busy || printing}>
                {running ? 'Updating…' : 'Update all'}
              </button>
            </>
          ) : (
            <span data-tip={snap || off || printer === null || loadError ? undefined : 'Waiting for the update status'}>
              <button className="btn primary" onClick={onNext} disabled={running || (!snap && !off && !loadError && printer !== null)}>
                Next: Hardware configuration →
              </button>
            </span>
          )}
        </span>
      </div>
    </section>
  );
}

function shortPi(model: string): string {
  const m = model.match(/Raspberry Pi (\d)/);
  return m ? `Pi ${m[1]}` : model;
}

function ago(unix?: number): string {
  if (!unix) return '';
  const d = Math.round((Date.now() / 1000 - unix) / 86400);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 45) return `${d} days ago`;
  return new Date(unix * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function statusTag(i: UpdateItem): [string, string, string | undefined] {
  const why = i.problem ? `${i.problem.title}: ${i.problem.detail}` : undefined;
  if (i.kind === 'current') return ['g', '✓ current', undefined];
  if (i.kind === 'missing') return ['', 'not installed', why];
  if (i.kind === 'problem') {
    const short: Record<string, string> = { 'Changed on the Pi': '! changed on Pi', 'Not on a branch': '! not on a branch', 'Folder is damaged': '! damaged' };
    return ['x', short[i.problem?.title ?? ''] ?? '! can’t check', why];
  }
  if (!i.canInstall) return ['x', 'newer on GitHub', i.cantInstall];
  return ['w', 'Update', undefined];
}

interface RowProps {
  item: UpdateItem;
  elapsed?: number;
  run: Run | null;
  piModel?: string;
  busy: boolean;
  open: boolean;
  onUpdate(): void;
  onOpen(): void;
}

function Row({ item: i, run, piModel, busy, open, onUpdate, onOpen, elapsed }: RowProps) {
  const st = run?.state[i.name];
  const isSystem = i.name === 'system';
  const [cls, text, tip] = statusTag(i);
  const hasNews = (i.commits?.length ?? 0) > 0 || !!i.releaseUrl || (isSystem && (i.packageList?.length ?? 0) > 0);
  const showNews = i.kind === 'update' && hasNews;
  return (
    <div className={`upd-row k-${i.kind}${st ? ` r-${st}` : ''}`} role="row">
      <span className="nm">
        <b>{i.label}</b>
        {i.sub && <span className="mono">{i.sub}</span>}
        {i.kind === 'update' && i.canInstall && !st && (
          <span className={`upd-rs${i.restarts.length ? '' : ' none'}`}>
            {i.restarts.length ? `↻ restarts ${i.restarts.map(serviceLabel).join(' + ')}` : 'no restart needed'}
          </span>
        )}
        {showNews && (
          <button className="upd-news" onClick={onOpen} aria-expanded={open}>
            {open ? '▾' : '▸'} What’s new
          </button>
        )}
      </span>
      {isSystem ? (
        <span className="hint span2">
          {i.packages ? `takes about ${systemUpdateMinutes(i.packages, piModel)} min${piModel ? ` on a ${shortPi(piModel)}` : ''}` : 'nothing to update'}
        </span>
      ) : (
        <>
          <span className="mono" data-label="On the Pi">{i.current ?? '—'}</span>
          <span className="mono" data-label="Newest">{i.latest ?? '—'}</span>
        </>
      )}
      <span className="st">
        {st === 'run' ? (
          <span className="tag i"><span className="spinner" /> updating</span>
        ) : st === 'done' ? (
          <span className="tag g">✓ current</span>
        ) : st === 'failed' ? (
          <span className="tag x" data-tip={run?.errors[i.name]}>✕ failed</span>
        ) : st === 'wait' ? (
          <span className="tag">waiting</span>
        ) : i.canInstall ? (
          <button className="upd-btn" onClick={onUpdate} disabled={busy} aria-label={`Update ${i.label}`}>
            Update
          </button>
        ) : (
          <span className={`tag ${cls}`} data-tip={tip}>{text}</span>
        )}
      </span>
      {st && st !== 'run' && run?.now[i.name] && (
        <span className={`upd-now s-${st}${st === 'done' && isCleanResult(run.now[i.name]!) ? ' ok' : ''}`}>
          {st === 'done' ? '✓ ' : st === 'failed' ? '✕ ' : ''}
          {run.now[i.name]}
          {elapsed !== undefined && <span className="tm">{fmtElapsed(elapsed)}</span>}
        </span>
      )}
      {i.problem && !st && (i.kind === 'problem' || i.kind === 'missing' || !i.canInstall) && <span className="why-line">{i.problem.title}. {i.problem.detail}</span>}
      {i.cantInstall && !i.problem && <span className="why-line">{i.cantInstall}.</span>}
      {st === 'run' && run && <LiveTerminal className="flat" title={`${i.label} · updating`} lines={run.log.filter((l) => l.who === i.name).map((l) => `${fmtElapsed(l.t).padStart(5)}  ${l.text}`)} live />}
      {showNews && open && <News item={i} />}
    </div>
  );
}

function News({ item: i }: { item: UpdateItem }) {
  if (i.name === 'system')
    return (
      <div className="upd-detail">
        <div className="pk">{i.packageList!.map((p) => <code key={p}>{p}</code>)}</div>
      </div>
    );
  return (
    <div className="upd-detail">
      {i.commits?.length ? (
        <ol className="cm">
          {i.commits.map((c: UpdateCommit) => (
            <li key={c.sha}>
              <span className="sj">{c.subject}</span>
              <span className="mt">
                {c.author}
                {c.date ? ` · ${ago(c.date)}` : ''}
                {c.tag ? <> · <b>{c.tag}</b></> : null}
                {i.repoUrl && c.sha ? (
                  <>
                    {' · '}
                    <a href={`${i.repoUrl}/commit/${c.sha}`} target="_blank" rel="noreferrer">{c.sha.slice(0, 7)}</a>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {i.releaseUrl && (
        <a className="rel" href={i.releaseUrl} target="_blank" rel="noreferrer">Release notes for {i.latest} on GitHub ↗</a>
      )}
      {!i.releaseUrl && i.repoUrl && i.commits?.length ? (
        <a className="rel" href={`${i.repoUrl}/commits`} target="_blank" rel="noreferrer">All changes on GitHub ↗</a>
      ) : null}
    </div>
  );
}

export const SIM_PRINTER: PairedPrinter = {
  id: 'kitchen-v4',
  name: 'kitchen-v4',
  address: 'http://192.168.0.44',
  piModel: 'Raspberry Pi 5 Model B Rev 1.1',
  pairedAt: '2026-12-05T00:00:00Z',
  lastSeen: '2026-12-05T00:00:00Z',
};


function elapsedOf(run: Run, name: string): number | undefined {
  const a = run.from[name];
  if (a === undefined) return undefined;
  return (run.to[name] ?? (Date.now() - run.started) / 1000) - a;
}

/** Bar + "Updating 1 of 2 · Mainsail config" + total time. */
function Progress({ run, label }: { run: Run; label: (n: string) => string }) {
  const total = run.plan.length;
  const finished = run.plan.filter((n) => run.state[n] === 'done' || run.state[n] === 'failed').length;
  const cur = run.plan.find((n) => run.state[n] === 'run');
  const pct = Math.round(((finished + (cur ? 0.5 : 0)) / total) * 100);
  const secs = ((run.finishedAt ?? Date.now()) - run.started) / 1000;
  const failed = run.plan.filter((n) => run.state[n] === 'failed').length;
  return (
    <div className={`panel upd-prog${run.finished ? (failed ? ' bad' : ' ok') : ''}`}>
      <div className="hd">
        <b>
          {run.finished
            ? failed
              ? `${failed} of ${total} failed`
              : `All ${total === 1 ? 'done' : `${total} done`}`
            : cur
              ? `Updating ${run.plan.indexOf(cur) + 1} of ${total} · ${label(cur)}`
              : 'Starting…'}
        </b>
        <span className="tm">{fmtElapsed(secs)}</span>
      </div>
      <div className="bar"><span style={{ width: `${run.finished ? 100 : pct}%` }} /></div>
      {cur && run.now[cur] && <div className="nowline"><span className="spinner" /> {run.now[cur]}</div>}
    </div>
  );
}
