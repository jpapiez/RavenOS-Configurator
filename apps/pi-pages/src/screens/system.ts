// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "System safety" (A/B drives, docs/design-ab-upgrades.md §9, Q289 = 1): the two systems, the state of the background
// safety copy, Copy now (Q292), Go back and Try the updated system, with an in-card confirm (no pop-ups). The wording
// comes from core (abSafetyView); the work runs on the Pi through our Moonraker part (GET /server/ravenos/ab,
// POST …/copy | back | again). Plain HTTP, not the websocket: the page keeps asking while the Pi restarts.

import { h, fill } from '../ui';
import { mr } from '../moonraker';
import type { Screen } from '../main';
import {
  AB_SAFETY_INTRO, abSafetyPollMs, abSafetyView, systemPartsPollMs, systemPartsView,
  type AbSafetyButton, type AbSafetyStatus, type SystemPartsStatus,
} from '@r3dtech/core';

type Res = AbSafetyStatus | { ab: false };

async function api<T>(path: string, post = false): Promise<T> {
  const r = await fetch(`/server/ravenos/ab${path}`, { method: post ? 'POST' : 'GET', cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `HTTP ${r.status}`);
  return j.result as T;
}

const fmt = (s: number) =>
  new Date(s * 1000).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export async function systemScreen(): Promise<Screen> {
  const el = h('div', { class: 'flash ab' });
  let st: Res | null = null;
  let err = '';
  let asking: AbSafetyButton | null = null;
  let restarting: { label: string; since: number } | null = null;
  let timer = 0;
  let gone = false;
  // new system parts after a RavenOS update (design §10b, Q382 = 2): a line above the card, on every drive
  let parts: SystemPartsStatus | null = null;
  let partsErr = '';
  let partsAsking = false;
  const printing = () => ['printing', 'paused'].includes(String(mr.status.print_stats?.state ?? ''));

  function partsLine() {
    const pv = systemPartsView(parts);
    if (!pv) return null;
    const tone = pv.tone === 'warn' ? '' : ` ${pv.tone}`;
    const icon = pv.tone === 'busy' ? '↻' : pv.tone === 'idle' ? 'i' : '!';
    return h('div', { class: `nt${tone} abparts` },
      h('h2', {}, h('span', { class: `ic${pv.tone === 'busy' ? ' spin' : ''}` }, icon), pv.title),
      h('p', {}, pv.text),
      pv.button
        ? partsAsking
          ? h('div', { class: 'abask' }, h('p', {}, 'Install the new system parts now? Klipper keeps running; nothing is restarted.'),
            h('div', { class: 'acts' },
              h('button', { class: 'btn primary', onclick: () => installParts() }, 'Yes'),
              h('button', { class: 'btn', onclick: () => ((partsAsking = false), render()) }, 'Cancel')))
          : h('div', { class: 'acts' },
            h('button', { class: 'btn primary', disabled: pv.button.disabled, onclick: () => ((partsAsking = true), render()) }, pv.button.label),
            pv.button.why ? h('span', { class: 'note', style: 'margin-left:auto' }, pv.button.why) : null)
        : null,
      partsErr ? h('p', { class: 'aberr' }, partsErr) : null);
  }

  async function installParts() {
    partsAsking = false;
    partsErr = '';
    try {
      const r = await fetch('/server/ravenos/parts/install', { method: 'POST', cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error?.message ?? `HTTP ${r.status}`);
    } catch (e) {
      partsErr = (e as Error).message.replace(/^./, (c) => c.toUpperCase());
    }
    await loadParts();
    render();
    clearTimeout(timer);
    timer = window.setTimeout(tick, 1500);
  }

  async function loadParts() {
    try {
      const r = await fetch('/server/ravenos/parts', { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      // an older RavenOS Moonraker part has no such endpoint: no line, as on a Pi set up before it
      parts = r.ok ? (j.result as SystemPartsStatus) : null;
    } catch {
      /* the Pi is restarting: keep the last state */
    }
  }

  function render() {
    if (restarting) {
      const secs = Math.round((Date.now() - restarting.since) / 1000);
      fill(el, h('div', { class: 'nt' },
        h('h2', {}, h('span', { class: 'ic spin' }, '↻'), restarting.label),
        h('p', {}, `The Pi is restarting (${secs} s). This page comes back by itself when it's up, usually within a minute; the checks after it take about 15 seconds.`)));
      return;
    }
    if (!st) {
      fill(el, partsLine(), h('div', { class: 'empty' }, err || 'Loading…'));
      return;
    }
    if (!st.ab) {
      fill(el, partsLine(), h('div', { class: 'nt' }, h('h2', {}, h('span', { class: 'ic' }, 'i'), 'One system on this drive'),
        h('p', {}, 'System safety needs a drive written with "A/B safety" (Pi 4 or Pi 5, 32 GB or more). It can be chosen when the drive is written in the RavenOS Configurator.')));
      return;
    }
    const v = abSafetyView(st, fmt, printing());
    const tone = v.tone === 'ok' ? ' ok' : v.tone === 'bad' ? ' bad' : v.tone === 'busy' ? ' busy' : v.tone === 'idle' ? ' idle' : '';
    const icon = v.tone === 'ok' ? '✓' : v.tone === 'busy' ? '↻' : v.tone === 'idle' ? 'i' : '!';
    const whys = [...new Set(v.buttons.filter((b) => b.disabled && b.why).map((b) => b.why!))];
    fill(el,
      partsLine(),
      h('div', { class: `nt${tone}` },
        h('h2', {}, h('span', { class: `ic${v.tone === 'busy' ? ' spin' : ''}` }, icon), v.title),
        v.lines.map((l) => h('p', {}, l)),
        v.pct != null ? h('div', { class: 'abpct' }, h('div', { class: 'fbar' }, h('i', { style: `width:${v.pct}%` })), h('span', {}, `${v.pct} %`)) : null,
        h('div', { class: 'absides' }, v.sides.map((s) =>
          h('div', { class: `abside ${s.tone}${s.running ? ' run' : ''}` },
            h('div', { class: 'abname' }, `System ${s.side}`),
            h('b', {}, s.label),
            h('small', {}, s.note)))),
        asking
          ? h('div', { class: 'abask' }, h('p', {}, asking.confirm),
            h('div', { class: 'acts' },
              h('button', { class: 'btn primary', onclick: () => run(asking!) }, 'Yes'),
              h('button', { class: 'btn', onclick: () => ((asking = null), render()) }, 'Cancel')))
          : h('div', { class: 'acts' }, v.buttons.map((b) =>
            h('button', { class: `btn${b.primary ? ' primary' : ''}`, disabled: b.disabled, onclick: () => ((asking = b), render()) }, b.label)),
            whys.length ? h('span', { class: 'note', style: 'margin-left:auto' }, whys.join(' ')) : null),
        err ? h('p', { class: 'aberr' }, err) : null),
      h('p', { class: 'abintro' }, AB_SAFETY_INTRO));
  }

  async function run(b: AbSafetyButton) {
    asking = null;
    err = '';
    try {
      await api(`/${b.act}`, true);
      if (b.restarts) restarting = { label: b.act === 'again' ? 'Restarting into the updated system…' : 'Going back…', since: Date.now() };
    } catch (e) {
      // the Pi may restart before it answers (Go back while an update waits)
      if (b.restarts && e instanceof TypeError) restarting = { label: 'Going back…', since: Date.now() };
      else err = (e as Error).message.replace(/^./, (c) => c.toUpperCase());
    }
    render();
    clearTimeout(timer);
    timer = window.setTimeout(tick, 1500);
  }

  async function load() {
    try {
      const r = await api<Res>('');
      if (restarting) {
        // back once the Pi answers again after going away (a fresh start has a small uptime)
        if (r.ab && (r as AbSafetyStatus & { uptime?: number }).uptime! > 600) return;
        restarting = null;
      }
      st = r;
      if (!asking) err = err && st ? err : '';
    } catch (e) {
      if (!restarting) err = `Can't read the system state: ${(e as Error).message}. Is RavenOS's Moonraker part installed?`;
    }
  }
  const tick = async () => {
    if (gone) return;
    await Promise.all([load(), restarting ? Promise.resolve() : loadParts()]);
    if (!asking && !partsAsking) render();
    timer = window.setTimeout(tick, restarting ? 3000 : Math.min(abSafetyPollMs(st && st.ab ? st : null), systemPartsPollMs(parts)));
  };
  await tick();
  return { crumb: ['RavenOS', h('b', {}, 'System safety')], el, leave: () => ((gone = true), clearTimeout(timer)) };
}
