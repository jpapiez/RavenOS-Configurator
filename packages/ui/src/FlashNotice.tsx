// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q101 in the app (mock-up mockups/flash-notify.html, "RavenOS-Configurator app" view; Q103 = 1, Q104): when the connected
// printer's boards need flashing after a Klipper update, the same notification as RavenOS's Flash boards page shows as a
// dialog over whatever screen is open; after Cancel it stays as a slim bar at the top. The text comes from core's
// flashView, so the page and the app always say the same thing. Start / Cancel / Close go to the printer's Moonraker;
// the flashing runs on the Pi, so the app may be closed meanwhile.
import { useCallback, useEffect, useRef, useState } from 'react';
import { flashNeedsAttention, flashPollMs, flashView, type UpdateFlashAction, type UpdateFlashButton, type UpdateFlashSpan, type UpdateFlashView } from '@r3dtech/core';
import type { Host, RavenosFlash } from './host';

export interface FlashNoticeState {
  view: UpdateFlashView | null;
  busy: boolean;
  error: string | null;
  act(what: UpdateFlashAction | 'log'): void;
}

/** Asks the printer every 5 s (every second while flashing or waiting for a print). Nothing without a printer. */
export function useFlashNotice(host: Host, address: string | undefined): FlashNoticeState {
  const [data, setData] = useState<RavenosFlash | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = useRef<RavenosFlash | null>(null);
  last.current = data;

  useEffect(() => {
    setData(null);
    if (!address) return;
    let gone = false;
    let timer = 0;
    const tick = async () => {
      try {
        const r = await host.pi.ravenosFlash(address);
        if (!gone) setData(r);
      } catch {
        /* printer unreachable for a moment (Klipper/Moonraker restarting while flashing): keep what we had */
      }
      if (!gone) timer = window.setTimeout(tick, flashPollMs(last.current?.st));
    };
    void tick();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [host, address]);

  const act = useCallback(
    (what: UpdateFlashAction | 'log') => {
      if (what === 'log') return setShowLog((x) => !x);
      if (!address) return;
      setBusy(true);
      setError(null);
      host.pi.ravenosFlash(address, what).then(
        (r) => {
          setData(r);
          setBusy(false);
        },
        (e: unknown) => {
          setError(e instanceof Error ? e.message : String(e));
          setBusy(false);
        },
      );
    },
    [host, address],
  );

  const view = data && flashNeedsAttention(data.st) ? flashView(data.st, { beacon: data.beacon, showLog }) : null;
  return { view, busy, error, act };
}

const spans = (p: UpdateFlashSpan[]) => p.map((x, i) => (x.b ? <b key={i}>{x.t}</b> : <span key={i}>{x.t}</span>));

function Btn({ b, s }: { b: UpdateFlashButton; s: FlashNoticeState }) {
  return (
    <button
      className={['btn', b.primary && 'primary', b.small && 'sm'].filter(Boolean).join(' ')}
      style={b.right ? { marginLeft: 'auto' } : undefined}
      disabled={b.disabled || (s.busy && b.act !== 'log')}
      onClick={() => s.act(b.act)}
    >
      {b.label}
    </button>
  );
}

/** The slim "still need flashing" bar after Cancel, at the top of the screen's content. */
export function FlashBar({ s }: { s: FlashNoticeState }) {
  const v = s.view;
  if (!v || v.modal) return null;
  if (v.kind !== 'slim') return null;
  return (
    <div className="fnt slim">
      <span className="ic">!</span>
      <div style={{ flex: 1 }}>
        <b>{v.title}</b>
        {v.paras.map((p, i) => (
          <div className="fn-note" key={i}>
            {spans(p)}
          </div>
        ))}
        {s.error && <div className="fn-err">{s.error}</div>}
      </div>
      {v.buttons.map((b) => (
        <Btn key={b.label} b={b} s={s} />
      ))}
    </div>
  );
}

/** The notification as a dialog over the screen (needed, waiting, flashing, one board needs you, done). */
export function FlashDialog({ s }: { s: FlashNoticeState }) {
  const v = s.view;
  if (!v || !v.modal) return null;
  return (
    <div className="modal">
      <div className={`fnt${v.ok ? ' ok' : ''}`} role="dialog" aria-labelledby="fnt-t">
        <h2 id="fnt-t">
          <span className="ic">{v.ok ? '✓' : '!'}</span>
          {v.title}
        </h2>
        {v.paras.map((p, i) => (
          <p key={i}>{spans(p)}</p>
        ))}
        {v.ver && <div className="fn-ver">{v.ver}</div>}
        {v.rows.length > 0 && (
          <div className="fn-boards">
            {v.rows.map((r) => (
              <div className={`fn-bd${r.cls === 'skip' ? ' skip' : ''}`} key={r.name}>
                <span className={`s ${r.cls === 'skip' ? '' : r.cls}`}>{r.mark}</span>
                <div className="n">
                  <b>{r.name}</b>
                  <small>{r.what}</small>
                </div>
                <div className="st">
                  {r.txt}
                  {r.pct != null && (
                    <div className="fn-bar">
                      <i style={{ width: `${r.pct}%` }} />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {v.howto.map((x) => (
          <div className="fn-howto" key={x.title}>
            <b>{x.title}</b>
            <div className="why">{x.why}</div>
            <ol>
              {x.steps.map((p, i) => (
                <li key={i}>{spans(p)}</li>
              ))}
            </ol>
          </div>
        ))}
        {(v.buttons.length > 0 || v.note) && (
          <div className="fn-acts">
            {v.buttons.map((b) => (
              <Btn key={b.label} b={b} s={s} />
            ))}
            {v.note && <span className="fn-note" style={{ marginLeft: 'auto' }}>{v.note}</span>}
          </div>
        )}
        {v.log && <pre className="fn-log">{v.log.join('\n')}</pre>}
        {s.error && <div className="fn-err">{s.error}</div>}
      </div>
    </div>
  );
}
