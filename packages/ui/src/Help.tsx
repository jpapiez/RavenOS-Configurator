// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { HELP } from '@r3dtech/core';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * The (?) next to a field's label (Q187): click (or tap, it works on touch screens unlike hover tips) opens a box with what
 * the setting does, how it works and where it comes from. Text lives in core's HELP (help-text.ts) so the online docs can
 * reuse it. Closes on a click outside, Escape, or the ×.
 */
export function Help(props: { id: string }) {
  const h = HELP[props.id];
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; up: boolean } | null>(null);

  useEffect(() => {
    if (!at) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !btn.current?.contains(t)) setAt(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setAt(null);
    const away = () => setAt(null);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', away);
    document.addEventListener('scroll', away, true);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', away);
      document.removeEventListener('scroll', away, true);
    };
  }, [at]);

  if (!h) return null;
  const toggle = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (at) return setAt(null);
    const r = btn.current!.getBoundingClientRect();
    const w = 380;
    const left = Math.max(12, Math.min(r.left - 24, window.innerWidth - w - 12));
    const up = r.bottom > window.innerHeight * 0.6;
    setAt({ left, top: up ? r.top - 8 : r.bottom + 8, up });
  };

  return (
    <>
      <button ref={btn} type="button" className={`help-q${at ? ' on' : ''}`} aria-label={`What is ${h.title}?`} aria-expanded={!!at} onClick={toggle}>
        ?
      </button>
      {at &&
        createPortal(
          <div
            ref={box}
            className={`help-box${at.up ? ' up' : ''}`}
            role="dialog"
            aria-label={h.title}
            style={{ left: at.left, ...(at.up ? { bottom: window.innerHeight - at.top } : { top: at.top }) }}
          >
            <div className="hb-head">
              <b>{h.title}</b>
              <button type="button" aria-label="Close" onClick={() => setAt(null)}>
                ×
              </button>
            </div>
            <p className="hb-what">{h.what}</p>
            {h.how && h.how.length > 0 && (
              <>
                <span className="hb-lbl">How it works</span>
                <ul>
                  {h.how.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </>
            )}
            {h.source && (
              <div className="hb-src">
                <span className="hb-lbl">Based on</span>{' '}
                {h.source.link ? (
                  <a href={h.source.link} target="_blank" rel="noreferrer">
                    {h.source.text} ↗
                  </a>
                ) : (
                  h.source.text
                )}
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
