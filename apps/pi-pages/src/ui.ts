// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Tiny DOM helpers: no framework, the pages stay small and load fast on the Pi.

type Attrs = Record<string, unknown> & { class?: string; style?: string };
type Child = Node | string | number | null | undefined | false | Child[];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k in el && k !== 'style' && k !== 'class' && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k === 'class' ? 'class' : k, v === true ? '' : String(v));
  }
  append(el, kids);
  return el;
}

/** Replaces an element's children (null/false skipped). */
export function fill(el: Element, ...kids: Child[]): void {
  el.replaceChildren();
  append(el, kids);
}

function append(el: Node, kids: Child[]): void {
  for (const k of kids) {
    if (k === null || k === undefined || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else el.appendChild(typeof k === 'object' ? k : document.createTextNode(String(k)));
  }
}

export function svg(markup: string): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstChild as SVGElement;
}

export const field = (label: string, ...control: Child[]) => h('label', { class: 'field' }, label, ...control);

export function select(options: [string, string][], value: string, onChange: (v: string) => void, extra: Attrs = {}): HTMLSelectElement {
  const s = h('select', { class: 'select', ...extra, onchange: () => onChange(s.value) }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value;
  themeSelect(s);
  return s;
}

/**
 * Our own themed list for a <select> (user 2026-12-07: "drop downs are not themed" — the system list shows white on
 * Linux). Same behaviour as the app's Select.tsx: the closed field stays the real <select>, only the open list is ours;
 * picking sets the value and fires a normal "change". Keyboard: arrows, Enter/Space, Escape, first letter.
 */
let openPop: { close: () => void } | null = null;
export function themeSelect(s: HTMLSelectElement): void {
  let pop: HTMLDivElement | null = null;
  let hi = -1;
  let opts: HTMLOptionElement[] = [];
  const usable = (i: number) => !!opts[i] && !opts[i]!.disabled;
  const mark = () =>
    pop?.querySelectorAll<HTMLElement>('.o').forEach((el, i) => {
      el.classList.toggle('hi', i === hi);
      if (i === hi) el.scrollIntoView({ block: 'nearest' });
    });
  const close = () => {
    if (!pop) return;
    pop.remove();
    pop = null;
    openPop = null;
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('scroll', onScroll, true);
  };
  const outside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (!pop?.contains(t) && t !== s) close();
  };
  const onScroll = (e: Event) => {
    if (!pop?.contains(e.target as Node)) close();
  };
  const pick = (i: number) => {
    const v = opts[i]?.value;
    close();
    s.focus();
    if (v === undefined || v === s.value) return;
    s.value = v;
    s.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const show = () => {
    if (s.disabled) return;
    openPop?.close();
    opts = Array.from(s.options);
    hi = s.selectedIndex;
    const r = s.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < 220 && above > below;
    pop = h('div', { class: 'tsel-pop', role: 'listbox' },
      ...opts.map((o, i) =>
        h('div', {
          role: 'option',
          class: `o${o.selected ? ' sel' : ''}${o.disabled ? ' dis' : ''}`,
          onmouseenter: () => usable(i) && ((hi = i), mark()),
          onclick: () => usable(i) && pick(i),
        }, o.dataset.dot ? h('i', { class: 'cdot', style: `background:${o.dataset.dot}` }) : '', o.text)),
    );
    pop.addEventListener('mousedown', (e) => e.preventDefault());
    Object.assign(pop.style, {
      left: `${Math.max(4, Math.min(r.left, window.innerWidth - Math.max(r.width, 180) - 4))}px`,
      minWidth: `${r.width}px`,
      maxHeight: `${Math.min(352, up ? above : below)}px`,
      ...(up ? { bottom: `${window.innerHeight - r.top + 4}px` } : { top: `${r.bottom + 4}px` }),
    });
    document.body.append(pop);
    openPop = { close };
    mark();
    document.addEventListener('mousedown', outside, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
  };
  s.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no system list
    s.focus();
    pop ? close() : show();
  });
  s.addEventListener('keydown', (e) => {
    if (!pop) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      for (let i = hi + d; i >= 0 && i < opts.length; i += d)
        if (usable(i)) {
          hi = i;
          break;
        }
      mark();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (usable(hi)) pick(hi);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault();
      close();
    } else if (e.key.length === 1) {
      const k = e.key.toLowerCase();
      for (let n = 1; n <= opts.length; n++) {
        const i = (hi + n + opts.length) % opts.length;
        if (usable(i) && opts[i]!.text.trim().toLowerCase().startsWith(k)) {
          hi = i;
          break;
        }
      }
      mark();
    }
  });
}

/** Colour drop-down: a coloured dot in the field and in the list (mock-up). */
export function colorSelect(options: [string, string][], value: string, onChange: (v: string) => void): HTMLElement {
  const dot = h('i', { class: 'cdot in', style: `background:${value}` });
  const s = select(options, value, (v) => ((dot.style.background = v), onChange(v)), { style: 'padding-left:2rem;width:100%' });
  Array.from(s.options).forEach((o) => (o.dataset.dot = o.value));
  return h('span', { class: 'csel' }, dot, s);
}

/** Segmented buttons (single or multi pick). */
export function seg(options: [string, string][], on: string[], onChange: (on: string[]) => void, multi = false): HTMLDivElement {
  const box = h('div', { class: 'seg' });
  let cur = [...on];
  const draw = () => {
    box.replaceChildren(
      ...options.map(([v, l]) =>
        h('button', {
          type: 'button',
          class: cur.includes(v) ? 'on' : '',
          onclick: () => {
            cur = multi ? (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]) : [v];
            draw();
            onChange(cur);
          },
        }, l),
      ),
    );
  };
  draw();
  return box;
}

/** RavenOS-style on/off switch. */
export function toggle(on: boolean, onChange: (on: boolean) => void): HTMLButtonElement {
  const b = h('button', { type: 'button', class: on ? 'sw' : 'sw off', 'aria-pressed': String(on) });
  b.onclick = () => {
    on = !on;
    b.className = on ? 'sw' : 'sw off';
    b.setAttribute('aria-pressed', String(on));
    onChange(on);
  };
  return b;
}

/** Themed slider (user 2026-12-08: no white or blue sliders): the green fill follows the value (CSS --p). */
export function range(min: number, max: number, value: number, onInput: (v: number) => void, onChange?: (v: number) => void): HTMLInputElement {
  const r = h('input', { type: 'range', min, max, value });
  r.value = String(value);
  const paint = () => r.style.setProperty('--p', `${((+r.value - min) / (max - min || 1)) * 100}%`);
  r.addEventListener('input', () => (paint(), onInput(+r.value)));
  if (onChange) r.addEventListener('change', () => onChange(+r.value));
  paint();
  return r;
}

/** In-page dialog (never the browser's confirm(): it blocks the page). Resolves with the pressed button's value. */
export function modal(title: string, body: Child, buttons: { label: string; value: string; kind?: 'primary' | 'danger' }[], foot?: Child): Promise<string | null> {
  return new Promise((resolve) => {
    const bg = h('div', { class: 'modal-bg' });
    const close = (v: string | null) => {
      bg.remove();
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close(null);
    document.addEventListener('keydown', onKey);
    bg.append(
      h('div', { class: 'modal', role: 'dialog' },
        h('h2', {}, title),
        body,
        foot
          ? h('div', { class: 'mrow' }, h('span', { class: 'mfoot' }, foot), h('div', { class: 'row', style: 'margin-top:0' }, ...buttons.map((b) => h('button', { class: `btn ${b.kind ?? ''}`, onclick: () => close(b.value) }, b.label))))
          : h('div', { class: 'row' }, ...buttons.map((b) => h('button', { class: `btn ${b.kind ?? ''}`, onclick: () => close(b.value) }, b.label))),
      ),
    );
    bg.addEventListener('click', (e) => e.target === bg && close(null));
    document.body.append(bg);
  });
}

export function toast(msg: string, err = false): void {
  const t = h('div', { class: err ? 'toast err' : 'toast' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), err ? 9000 : 4500);
}

export const fmtTime = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today ${hm}`;
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `yesterday ${hm}`;
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + hm;
};
