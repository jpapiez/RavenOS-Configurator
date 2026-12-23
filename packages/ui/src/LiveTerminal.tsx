// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q365 = 1 (mockups/terminal-view.html): a live terminal right under the running process.
// Never taller than 5 cm (user 2026-12-12, was 500 px; its own scrollbar), follows the newest line by itself unless the user
// scrolled up to read; the page scrolls by itself so the box is on screen.
import { useEffect, useLayoutEffect, useRef } from 'react';

export function LiveTerminal({ title, lines, live, follow = true, className }: { title: string; lines: string[] | null; live: boolean; follow?: boolean; className?: string }) {
  const pre = useRef<HTMLPreElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true); // at the bottom → keep following

  useLayoutEffect(() => {
    const el = pre.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  // The page brings the box into view when it opens (smooth, so a viewer can follow it on video).
  useEffect(() => {
    if (follow) box.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [follow]);

  return (
    <div className={`term${className ? ` ${className}` : ''}`} ref={box}>
      <div className="th">
        <span>{title}</span>
        <span>{live ? <><i className="live-dot" /> live</> : lines ? `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}` : ''}</span>
      </div>
      <pre
        ref={pre}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {lines === null
          ? 'Loading…'
          : lines.length
            ? lines.map((l, i) => (/^\[\d\d:\d\d:\d\d\] == /.test(l) ? <span key={i} className="h">{l + '\n'}</span> : l + '\n'))
            : 'Nothing yet…'}
        {live && <span className="fcur">▍</span>}
      </pre>
    </div>
  );
}
