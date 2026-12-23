// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "Flash boards" (Q101, mock-up mockups/flash-notify.html agreed Q103 = 1 / Q104): after a Klipper update that needs
// the boards flashed, this page asks Start / Cancel, shows each board's progress, and what to do for a board that
// can't be flashed automatically. The work runs on the Pi (RavenOS/scripts/ravenos-flash-update.py), driven through
// our Moonraker part: server.ravenos.flash (+ .start / .cancel / .close).

import { h, fill } from '../ui';
import { mr } from '../moonraker';
import type { Screen } from '../main';
import { flashPollMs, flashView, type UpdateFlashAction, type UpdateFlashButton, type UpdateFlashSpan, type UpdateFlashState } from '@r3dtech/core';

type St = UpdateFlashState;

const spans = (p: UpdateFlashSpan[]) => p.map((x) => (x.b ? h('b', {}, x.t) : x.t));

/** The notification itself (also the slim "after Cancel" bar), drawn from the shared description in core. */
export function flashNotice(st: St, act: (what: UpdateFlashAction) => void, opts: { beacon: boolean; showLog: boolean; toggleLog: () => void }): HTMLElement {
  const v = flashView(st, { beacon: opts.beacon, showLog: opts.showLog });
  const btn = (b: UpdateFlashButton) =>
    h('button', {
      class: `btn${b.primary ? ' primary' : ''}${b.small ? ' sm' : ''}`,
      disabled: b.disabled,
      style: [b.disabled ? 'opacity:.5' : '', b.right ? 'margin-left:auto' : ''].filter(Boolean).join(';') || undefined,
      onclick: () => (b.act === 'log' ? opts.toggleLog() : act(b.act)),
    }, b.label);
  if (v.kind === 'slim') {
    return h('div', { class: 'nt slim' }, h('span', { class: 'ic' }, '!'),
      h('div', { style: 'flex:1' }, h('b', {}, v.title), v.paras.map((p) => h('div', { class: 'note' }, spans(p)))),
      v.buttons.map(btn));
  }
  return h('div', { class: `nt${v.ok ? ' ok' : ''}` },
    h('h2', {}, h('span', { class: 'ic' }, v.ok ? '✓' : '!'), v.title),
    v.paras.map((p) => h('p', {}, spans(p))),
    v.ver ? h('div', { class: 'ver' }, v.ver) : null,
    v.rows.length ? h('div', { class: 'boards' }, v.rows.map((r) =>
      h('div', { class: `bd${r.cls === 'skip' ? ' skip' : ''}` },
        h('span', { class: `s ${r.cls === 'skip' ? '' : r.cls}` }, r.mark),
        h('div', { class: 'n' }, h('b', {}, r.name), h('small', {}, r.what)),
        h('div', { class: 'st' }, r.txt, r.pct != null ? h('div', { class: 'fbar' }, h('i', { style: `width:${r.pct}%` })) : null)))) : null,
    v.howto.map((x) => h('div', { class: 'howto' }, h('b', {}, x.title), h('div', { class: 'why' }, x.why), h('ol', {}, x.steps.map((p) => h('li', {}, spans(p)))))),
    v.buttons.length || v.note ? h('div', { class: 'acts' }, v.buttons.map(btn), v.note ? h('span', { class: 'note', style: 'margin-left:auto' }, v.note) : null) : null,
    v.log ? h('pre', {}, v.log.join('\n')) : null);
}

export async function flashScreen(): Promise<Screen> {
  const el = h('div', { class: 'flash' });
  const msg = h('div', { class: 'fmsg' });
  let st: St = { state: 'none' };
  let showLog = false;
  let busy = false;
  let timer = 0;
  let gone = false;
  const objs = await mr.objects().catch(() => [] as string[]);
  const beacon = objs.includes('beacon');

  const render = () => fill(el, flashNotice(st, act, { beacon, showLog, toggleLog: () => ((showLog = !showLog), render()) }), msg);
  async function load() {
    try {
      st = await mr.call<St>('server.ravenos.flash');
      msg.textContent = '';
    } catch (e) {
      msg.textContent = `Can't read the flashing state: ${(e as Error).message}. Is RavenOS's Moonraker part installed?`;
    }
    if (!busy) render();
  }
  async function act(what: UpdateFlashAction) {
    busy = true;
    try {
      st = await mr.call<St>(`server.ravenos.flash.${what}`);
      msg.textContent = '';
    } catch (e) {
      msg.textContent = (e as Error).message;
    }
    busy = false;
    // closing the finished notification goes straight back to Mainsail (user 2026-12-08)
    if (what === 'close' && !msg.textContent) {
      window.location.href = '/';
      return;
    }
    render();
  }
  const tick = async () => {
    if (gone) return;
    await load();
    timer = window.setTimeout(tick, flashPollMs(st));
  };
  await tick();
  return { crumb: ['RavenOS', h('b', {}, 'Flash boards')], el, leave: () => ((gone = true), clearTimeout(timer)) };
}
