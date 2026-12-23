// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';

/**
 * A drop-down with our own themed list (user, 2026-12-06: "dropdowns are not themed"). Drop-in for <select>: same props,
 * same <option> / <optgroup> children, same onChange. The closed field is the real <select> (so every existing style
 * still applies); only the open list is ours, because the system's own list can't be styled (it showed white on Linux).
 * The options are read from the <select> itself when the list opens; picking one sets its value and fires a normal change.
 * Extras for the open list only: an option's data-sub (small grey text after the label) and data-tags ("Autotune", comma
 * separated), and `foot` (a line under the list, e.g. "Not listed? …").
 */
type Item = { kind: 'group'; label: string } | { kind: 'opt'; value: string; label: string; disabled: boolean; selected: boolean; sub?: string; tags: string[] };

function readItems(el: HTMLSelectElement): Item[] {
  const out: Item[] = [];
  const opt = (o: HTMLOptionElement): Item => ({
    kind: 'opt',
    value: o.value,
    label: o.dataset.label ?? o.text,
    disabled: o.disabled || !!(o.parentElement as HTMLOptGroupElement | null)?.disabled,
    selected: o.selected,
    sub: o.dataset.sub,
    tags: o.dataset.tags ? o.dataset.tags.split(',').filter(Boolean) : [],
  });
  for (const c of Array.from(el.children)) {
    if (c instanceof HTMLOptGroupElement) {
      out.push({ kind: 'group', label: c.label });
      for (const o of Array.from(c.children)) if (o instanceof HTMLOptionElement) out.push(opt(o));
    } else if (c instanceof HTMLOptionElement) out.push(opt(c));
  }
  return out;
}

const usable = (it: Item | undefined): it is Extract<Item, { kind: 'opt' }> => !!it && it.kind === 'opt' && !it.disabled;

export function Select(props: SelectHTMLAttributes<HTMLSelectElement> & { foot?: ReactNode }) {
  const { onMouseDown, onKeyDown, foot, ...rest } = props;
  const ref = useRef<HTMLSelectElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<{ items: Item[]; rect: DOMRect; hi: number } | null>(null);

  const show = () => {
    const el = ref.current;
    if (!el || el.disabled) return;
    const items = readItems(el);
    setOpen({ items, rect: el.getBoundingClientRect(), hi: items.findIndex((i) => i.kind === 'opt' && i.selected) });
  };
  const close = () => setOpen(null);
  const pick = (v: string) => {
    const el = ref.current;
    close();
    if (!el) return;
    el.focus();
    if (el.value === v) return;
    // React's onChange for a <select> listens to the plain "change" event.
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const move = (dir: 1 | -1) =>
    setOpen((o) => {
      if (!o) return o;
      for (let i = o.hi + dir; i >= 0 && i < o.items.length; i += dir) if (usable(o.items[i])) return { ...o, hi: i };
      return o;
    });

  // Close on a click outside the list, on resize, and when the page scrolls under it.
  useEffect(() => {
    if (!open) return;
    const down = (e: globalThis.MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !ref.current?.contains(t)) close();
    };
    const scroll = (e: Event) => {
      if (!pop.current?.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', down);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', scroll, true);
    return () => {
      document.removeEventListener('mousedown', down);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', scroll, true);
    };
  }, [!!open]);

  useEffect(() => {
    pop.current?.querySelector('.hi')?.scrollIntoView({ block: 'nearest' });
  }, [open?.hi, !!open]);

  const mouseDown = (e: MouseEvent<HTMLSelectElement>) => {
    onMouseDown?.(e);
    if (e.button !== 0) return;
    e.preventDefault(); // no system list
    ref.current?.focus();
    open ? close() : show();
  };
  const keyDown = (e: KeyboardEvent<HTMLSelectElement>) => {
    onKeyDown?.(e);
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const it = open.items[open.hi];
      if (usable(it)) pick(it.value);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      close();
    } else if (e.key.length === 1) {
      // Typing a letter jumps to the next option starting with it.
      const k = e.key.toLowerCase();
      const n = open.items.length;
      for (let s = 1; s <= n; s++) {
        const i = (open.hi + s + n) % n;
        const it = open.items[i];
        if (usable(it) && it.label.trim().toLowerCase().startsWith(k)) {
          setOpen({ ...open, hi: i });
          break;
        }
      }
    }
  };

  let list = null;
  if (open) {
    const r = open.rect;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < 220 && above > below;
    const style = {
      left: Math.max(4, Math.min(r.left, window.innerWidth - Math.max(r.width, 180) - 4)),
      minWidth: r.width,
      maxWidth: Math.max(r.width, Math.min(560, window.innerWidth - 8)),
      maxHeight: Math.min(352, up ? above : below),
      ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
    };
    list = createPortal(
      <div ref={pop} className="tsel-pop" role="listbox" style={style} onMouseDown={(e) => e.preventDefault()}>
        {open.items.map((it, i) =>
          it.kind === 'group' ? (
            <div key={`g${i}`} className="g">
              {it.label}
            </div>
          ) : (
            <div
              key={`o${i}`}
              role="option"
              aria-selected={it.selected}
              aria-disabled={it.disabled}
              className={`o${it.selected ? ' sel' : ''}${i === open.hi ? ' hi' : ''}${it.disabled ? ' dis' : ''}`}
              onMouseEnter={() => !it.disabled && setOpen((o) => (o ? { ...o, hi: i } : o))}
              onClick={() => !it.disabled && pick(it.value)}
            >
              {it.sub || it.tags.length ? (
                <>
                  <span className="ol">
                    {it.label}
                    {it.sub && <small> · {it.sub}</small>}
                  </span>
                  <span className="tags">
                    {it.tags.map((t) => (
                      <i key={t}>{t}</i>
                    ))}
                  </span>
                </>
              ) : (
                it.label
              )}
            </div>
          ),
        )}
        {foot && <div className="foot">{foot}</div>}
      </div>,
      document.body,
    );
  }

  return (
    <>
      <select ref={ref} {...rest} onMouseDown={mouseDown} onKeyDown={keyDown} />
      {list}
    </>
  );
}
