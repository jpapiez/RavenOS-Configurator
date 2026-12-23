// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { Fragment, useEffect, useRef, useState } from 'react';
import {
  checkAddress,
  connectionChecks,
  fmtBytes,
  fmtElapsed,
  getPiModel,
  installSummary,
  isValidPrinterName,
  pieceSecs,
  sameHost,
  watchFirstBoot,
  type BootState,
  type Check,
  type ConnectionSummary,
  type FoundPrinter,
  type InstallStatus,
  type PairedPrinter,
  type PiModelId,
  type StorageInfo,
} from '@r3dtech/core';
import { Help } from './Help';
import { LiveTerminal } from './LiveTerminal';
import type { Host } from './host';
import { STEP_COUNT, stepOf } from './steps';

/** Q312: the drive split as one bar + legend, so "128 GB drive, 86 GB free" doesn't raise questions. */
function StorageBar({ s, free }: { s: StorageInfo; free?: number }) {
  const parts: { cls: string; label: string; bytes: number; note?: string }[] = [
    { cls: 'boot', label: 'Start + boot', bytes: s.boot },
    { cls: 'sys', label: s.spare ? 'System A' : 'System', bytes: s.system, note: s.spare ? undefined : free !== undefined ? `${fmtBytes(free)} free` : undefined },
    ...(s.spare ? [{ cls: 'spare', label: 'Spare B', bytes: s.spare }] : []),
    ...(s.data ? [{ cls: 'data', label: 'Your files', bytes: s.data, note: free !== undefined ? `${fmtBytes(free)} free` : undefined }] : []),
  ];
  const pct = (n: number) => `${Math.max(0.8, (n / s.disk) * 100)}%`;
  return (
    <div className="storage">
      <div className="storage-head">{fmtBytes(s.disk)} drive</div>
      <div className="storage-bar">
        {parts.map((p) => (
          <span key={p.cls} className={p.cls} style={{ width: pct(p.bytes) }} title={`${p.label}: ${fmtBytes(p.bytes)}`} />
        ))}
      </div>
      <div className="storage-legend">
        {parts.map((p) => (
          <span key={p.cls}>
            <i className={p.cls} />
            {p.label} <b>{fmtBytes(p.bytes)}</b>
            {p.note && <span className="hint"> ({p.note})</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

/** What step 5 hands on to step 6. */
export interface Connected {
  printer: PairedPrinter;
  summary: ConnectionSummary;
}

interface Props {
  host: Host;
  /** Printer name from the Builder (hostname); empty until the Builder is built. */
  name?: string;
  /** A3: the static IP from step 5 (with or without /prefix); step 7 also looks there. */
  staticIp?: string;
  initial?: Connected | null;
  /** The Pi picked in step 1 and the boot drive from step 4: the waiting tips are for this Pi only. */
  piId?: PiModelId;
  bootFrom?: string;
  onBack(): void;
  onNext(c: Connected): void;
}

type Target = { kind: 'name'; value: string } | { kind: 'address'; value: string } | null;

/** Name → look for <name>.local; anything with a dot, colon or digits only → an address. */
function parseTarget(input: string): { target: Target; error?: string } {
  const v = input.trim().toLowerCase();
  if (!v) return { target: null };
  if (isValidPrinterName(v) && !/^\d+$/.test(v)) return { target: { kind: 'name', value: v } };
  const err = checkAddress(v);
  return err ? { target: null, error: err } : { target: { kind: 'address', value: v } };
}

const ICON: Record<string, string> = { done: '✓', warn: '!', ok: '✓', fail: '✕', later: '…' };

export function FirstBoot({ host, name, staticIp, initial: held, piId, bootFrom, onBack, onNext }: Props) {
  const pi = piId ? getPiModel(piId) : null;
  // A connection kept from earlier only counts for the same printer: a new build with another name looks for the new Pi.
  const [initial, setInitial] = useState(() => (held && (!name || sameHost(held.summary.hostname ?? held.printer.name, name)) ? held : null));
  const [query, setQuery] = useState(name ?? '');
  const [inputError, setInputError] = useState<string>();
  const [target, setTarget] = useState<Target>(() => (name ? { kind: 'name', value: name } : null));
  const [boot, setBoot] = useState<BootState | null>(null);
  const [scan, setScan] = useState<{ busy: boolean; found: FoundPrinter[] } | null>(null);
  const [conn, setConn] = useState<{ busy: boolean; error?: string; summary?: ConnectionSummary; checks?: Check[]; printer?: PairedPrinter } | null>(
    initial ? { busy: false, summary: initial.summary, printer: initial.printer, checks: undefined } : null,
  );
  const started = useRef(Date.now());
  const [retry, setRetry] = useState<{ busy: boolean; error?: string } | null>(null);

  async function retryInstall() {
    const where = boot?.ip ?? (target?.kind === 'address' ? target.value : undefined);
    if (!where) return;
    setRetry({ busy: true });
    try {
      await host.pi.installRetry(where);
      setRetry(null);
    } catch (e) {
      setRetry({ busy: false, error: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e) });
    }
  }

  // Watch the chosen target until Klipper runs.
  useEffect(() => {
    if (!target || initial) return;
    const ac = new AbortController();
    started.current = Date.now();
    setConn(null);
    void watchFirstBoot(
      { resolve: host.pi.resolve, probe: host.pi.probe, scan: host.pi.scan, scanInstalling: host.pi.scanInstalling, installStatus: host.pi.installStatus },
      {
        name: target.kind === 'name' ? target.value : undefined,
        address: target.kind === 'address' ? target.value : undefined,
        // only for the printer that was built (a name typed in by hand is another Pi)
        staticIp: target.kind === 'name' && name && sameHost(target.value, name) ? staticIp?.split('/')[0] : undefined,
        signal: ac.signal,
        onUpdate: (s) => !ac.signal.aborted && setBoot(s),
      },
    ).then((s) => {
      if (!ac.signal.aborted && s.ready && s.found) void connect(s.found.address);
    });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, host]);

  // No name and no address yet: look around the network straight away.
  useEffect(() => {
    if (!name && !initial) void runScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runScan() {
    setScan({ busy: true, found: scan?.found ?? [] });
    const found = await host.pi.scan().catch(() => []);
    setScan({ busy: false, found });
  }

  async function connect(address: string) {
    setConn({ busy: true });
    try {
      const { summary, clockOffsetMs } = await host.pi.connect(address);
      const printer = await host.pi.savePrinter({
        name: summary.hostname ?? address.replace(/^https?:\/\//, ''),
        address,
        piModel: summary.piModel,
        os: summary.os,
      });
      setConn({ busy: false, summary, checks: connectionChecks(summary, clockOffsetMs), printer });
    } catch (e) {
      setConn({ busy: false, error: e instanceof Error ? e.message : String(e) });
    }
  }

  function look() {
    const { target: t, error } = parseTarget(query);
    setInputError(error ?? (t ? undefined : 'Type the printer’s name or IP address'));
    if (t) {
      // "Look for it" always looks again, even when a connection is already shown.
      setInitial(null);
      setBoot(null);
      setTarget({ ...t });
    }
  }

  const shownName = conn?.summary?.hostname ?? (target?.kind === 'name' ? target.value : undefined);
  const ready = !!conn?.summary && !!conn.printer;
  const failing = conn?.checks?.some((c) => c.status === 'fail');

  return (
    <section className="screen narrow fb">
      <div className="eyebrow">
        Step {stepOf('boot').n} of {STEP_COUNT}
        {shownName ? ` · ${shownName}` : ''}
      </div>
      <h1 className="title">Start the Pi</h1>
      <p className="lead">
        Put the drive in the Pi and switch it on. The app finds it on your network by itself: no hotspot, no IP address to type.
      </p>

      {!conn?.summary && (
        <div className="infobox top">
          <b>The first start takes a few minutes.</b> The Pi sets itself up first: it enlarges its system to fill the drive and restarts on its own, so it can take <b>3–5 minutes</b> (longer from an SD card) before it shows up on your network. Leave it switched on and keep this screen open: the app keeps looking by itself, there’s nothing to click.
        </div>
      )}

      {host.pi.simulated && (
        <div className="infobox top">
          <b>Browser preview:</b> this is a made-up Pi, <b>kitchen-v4</b>, that installs its pieces and boots in about 20 seconds (add <code>&amp;install=fail</code> to the address to see a failed piece). The desktop app talks to the real one.
        </div>
      )}

      <div className="panel fb-find">
        <label htmlFor="fb-q">Printer name or IP address</label>
        <div className="fb-row">
          <input
            id="fb-q"
            value={query}
            placeholder="e.g. kitchen-v4 or 192.168.0.44"
            spellCheck={false}
            autoCapitalize="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && look()}
          />
          <button className="btn primary" onClick={look}>Look for it</button>
          <button className="btn" onClick={() => void runScan()} disabled={scan?.busy}>
            {scan?.busy ? 'Scanning…' : 'Scan my network'}
          </button>
        </div>
        {inputError ? <div className="why">{inputError}</div> : <div className="note">The name you gave it in Connection &amp; Login is looked up as <b>name.local</b>; if that doesn’t work, the app scans your network.</div>}
      </div>

      {scan && (scan.busy || scan.found.length > 0 || !target) && (
        <div className="panel fb-scan">
          <div className="fb-scan-head">
            <h3>Found on your network</h3>
            {scan.busy && <span className="hint"><span className="spinner" /> looking for Moonraker on every address…</span>}
          </div>
          {!scan.busy && scan.found.length === 0 && <p className="hint">No printer answered. Is the Pi switched on and on the same network as this computer?</p>}
          {scan.found.map((f) => (
            <div key={f.address} className={`fb-hit${boot?.found?.address === f.address ? ' sel' : ''}`}>
              <div>
                <b>{f.hostname ?? f.ip}</b>
                <span className="hint">
                  {f.ip} · Moonraker {f.moonrakerVersion} · Klipper {f.needsKey ? 'needs an API key' : f.klippyState}
                </span>
              </div>
              <button
                className="btn"
                onClick={() => {
                  setQuery(f.hostname ?? f.ip);
                  setInputError(undefined);
                  setBoot(null);
                  setTarget({ kind: 'address', value: f.address.replace(/^http:\/\//, '') });
                }}
              >
                Use this one
              </button>
            </div>
          ))}
        </div>
      )}

      {boot && !initial && (
        <>
          <div className="panel tasks">
            {boot.stages.map((s) => (
              <Fragment key={s.id}>
              <div className="task">
                <span className={`ic ${s.status === 'done' ? 'd' : s.status === 'run' ? 'r' : s.status === 'warn' ? 'x' : 'w'}`}>{s.status === 'done' || s.status === 'warn' ? ICON[s.status] : ''}</span>
                <div>
                  <div className="tn">{s.label}</div>
                  <div className="td">{s.detail}</div>
                </div>
                <span className="tr">{s.at !== undefined ? fmtElapsed(s.at) : ''}</span>
              </div>
              {s.id === 'install' && boot.install && (
                <InstallPanel st={boot.install} who={`${conn?.summary?.hostname ?? boot.install.hostname ?? shownName ?? 'pi'}`} retry={retry} onRetry={() => void retryInstall()} />
              )}
              </Fragment>
            ))}
          </div>
          <details className="log">
            <summary>Show details ({boot.log.length} {boot.log.length === 1 ? 'line' : 'lines'})</summary>
            <pre>{boot.log.length ? boot.log.map((l) => `${fmtElapsed(l.t).padStart(5)}  ${l.text}`).join('\n') : 'Nothing yet…'}</pre>
          </details>
          {boot.hint && <div className="warnbox fb-hint">{boot.hint}</div>}
        </>
      )}

      {conn?.busy && <div className="panel fb-conn"><span className="spinner" /> Connecting to Moonraker…</div>}
      {conn?.error && (
        <div className="warnbox">
          Couldn’t connect: {conn.error}{' '}
          <button className="btn" onClick={() => boot?.found && void connect(boot.found.address)}>Retry</button>
        </div>
      )}

      {conn?.summary && (
        <div className="panel fb-conn">
          <div className="fb-conn-head">
            <span className="ic d">✓</span>
            <h3>Connected to {conn.summary.hostname ?? conn.summary.address}</h3>
            {conn.printer && <span className="tag g" data-tip="Saved in this app, so it finds this Pi again next time, even if its address changes.">Paired</span>}
          </div>
          <div className="summary-box">
            <div><span className="k">Address</span>{conn.summary.address.replace(/^http:\/\//, '')}</div>
            <div><span className="k">Pi</span>{conn.summary.piModel ?? '—'}</div>
            <div><span className="k">OS</span>{conn.summary.os ?? '—'}</div>
            <div><span className="k">Klipper</span><span>{conn.summary.klipperVersion ?? '—'} <span className="hint">· {conn.summary.klippyState}</span></span></div>
            <div><span className="k">Moonraker</span>{conn.summary.moonrakerVersion}</div>
            {conn.summary.storage ? (
              <div><span className="k">Storage <Help id="pi.storage" /></span><StorageBar s={conn.summary.storage} free={conn.summary.diskFree} /></div>
            ) : (
              conn.summary.diskFree !== undefined && <div><span className="k">Free space</span>{fmtBytes(conn.summary.diskFree)}</div>
            )}
          </div>
          {conn.checks && (
            <div className="fb-checks">
              {conn.checks.map((c) => (
                <div key={c.id} className={`fb-check ${c.status}`}>
                  <span className="ic">{ICON[c.status]}</span>
                  <b>{c.label}</b>
                  <span className="hint">{c.detail}</span>
                </div>
              ))}
            </div>
          )}
          {failing && (
            <div className="navright fb-retry">
              <button className="btn" onClick={() => void connect(conn.summary!.address)}>Check again</button>
            </div>
          )}
        </div>
      )}

      {!ready && !boot?.hint && (
      <div className="infobox">
        {pi && (
          <>
            <b>{pi.label} power:</b> {pi.powerTip}
            <br />
          </>
        )}
        <b>Not found after a few minutes?</b> Check the Wi-Fi name, password and country in Connection &amp; Login; a 5 GHz-only network is a common cause.
        {piId === 'pi4' && bootFrom === 'usb' && ' A Pi 4 booting from USB needs USB boot switched on in its boot order.'}
      </div>
      )}

      <div className="navrow">
        <button className="btn" onClick={onBack}>← Back</button>
        <span data-tip={ready ? undefined : 'Waiting until the app is connected to the Pi'}>
          <button className="btn primary" disabled={!ready} onClick={() => conn?.summary && conn.printer && onNext({ summary: conn.summary, printer: conn.printer })}>
            Next: Updates check →
          </button>
        </span>
      </div>
    </section>
  );
}

/** Option B: the Pi's first-start install, folded into the "Installing your pieces" row (user 2026-12-13):
 *  one title with the count, time and bar, then only the piece running now with a fresh terminal (max 5 cm).
 *  When a piece finishes, the title moves on and the terminal starts empty for the next one. No list. */
const PIECE_NOTE: Record<string, string> = {
  screen: 'the touch screen needs its own display system, so this piece downloads a lot and takes a few minutes',
};
function InstallPanel({ st, who, retry, onRetry }: { st: InstallStatus; who: string; retry: { busy: boolean; error?: string } | null; onRetry(): void }) {
  const sum = installSummary(st);
  const first = st.pieces.find((p) => p.start !== null)?.start ?? null;
  const last = st.state === 'done' ? Math.max(...st.pieces.map((p) => p.end ?? 0)) : st.now;
  const total = first !== null ? Math.max(0, last - first) : undefined;
  const cur = sum.current;
  // older status pages send no per-piece lines: fall back to the last lines of the whole log
  const lines = cur ? (st.current?.id === cur.id ? st.current.lines : st.current ? [] : st.log) : [];
  const secs = cur ? pieceSecs(cur, st.now) : undefined;
  return (
    <div className={`fb-install inline${st.state === 'failed' ? ' failed' : ''}`}>
      <div className="fb-install-head">
        <h3>{sum.text}</h3>
        <span className="hint">{total !== undefined ? `${fmtElapsed(total)}${st.state === 'done' ? '' : ' so far'}` : ''}</span>
      </div>
      <div className="bar">
        <i style={{ width: `${sum.total ? ((st.state === 'done' ? sum.total : sum.done) / sum.total) * 100 : 0}%` }} />
      </div>
      {cur && st.state !== 'done' && (
        <>
          <div className="fb-now">
            <span>
              {cur.state === 'fail' ? 'Stopped here: the lines below say why' : `Now: ${cur.label}`}
              {cur.state === 'run' && PIECE_NOTE[cur.id] ? <span className="hint"> · {PIECE_NOTE[cur.id]}</span> : null}
            </span>
            <span className="hint">{secs !== undefined ? fmtElapsed(secs) : ''}</span>
          </div>
          {/* key = the piece: a new piece gets a new, empty terminal */}
          <LiveTerminal key={cur.id} title={`pi@${who} · ${cur.label}`} lines={lines} live={cur.state === 'run'} />
        </>
      )}
      {st.state === 'failed' && (
        <div className="fb-retry">
          <button className="btn primary" disabled={retry?.busy} onClick={onRetry}>
            {retry?.busy ? 'Starting again…' : `Retry from ${cur?.label ?? 'the failed piece'}`}
          </button>
          <span className="hint">The pieces already installed stay; nothing needs writing again.</span>
          {retry?.error && <div className="why">{retry.error}</div>}
        </div>
      )}
    </div>
  );
}
