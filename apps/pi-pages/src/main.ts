// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// RavenOS pages on the Pi (T5): our own slim sidebar (Analysis, Analysis macros, VAOC) + "Back to Mainsail".
// /r3dtech/analysis/#live | #macros | #edit/<id> | #run/<macro>/<file>   ·   /r3dtech/vaoc/   ·   /r3dtech/flash/ (Q101)
// ·   /r3dtech/system/ (A/B safety, Q289 = 1; only on A/B drives)   ·   /r3dtech/screen/ (rotation, Q297; only with KlipperScreen)

import './style.css';
import logo from './ravenos-logo-white.svg';
import { h, svg } from './ui';
import { mr } from './moonraker';
import { liveScreen } from './screens/live';
import { macrosScreen } from './screens/macros';
import { editScreen } from './screens/edit';
import { runScreen } from './screens/run';
import { vaocScreen } from './screens/vaoc';
import { flashScreen } from './screens/flash';
import { systemScreen } from './screens/system';
import { screenScreen } from './screens/screen';

export interface Screen {
  crumb: (string | Node)[];
  el: HTMLElement;
  /** called when leaving the screen (stop streams, timers) */
  leave?: () => void;
}

const page = (['vaoc', 'flash', 'system', 'screen'] as const).find((p) => p === document.body.dataset.page) ?? 'analysis';

const ICONS = {
  live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 3v18h18"/><path d="M7 14l3-4 3 3 5-7"/></svg>',
  macros: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h10M7 13h6"/></svg>',
  flash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4"/><path d="M12.5 8.5l-2 3.5h3l-2 3.5"/></svg>',
  system: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2l8 3.5v6c0 5-3.4 9.3-8 10.5-4.6-1.2-8-5.5-8-10.5v-6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>',
  screen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="3" width="12" height="18" rx="2"/><path d="M2 9a10 10 0 0 1 3-5M22 15a10 10 0 0 1-3 5"/></svg>',
  vaoc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
};

// Back to Mainsail (Q388): arrow + text; the narrow sidebar shows the arrow only, like the nav buttons
const BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';

const navBtn = (id: keyof typeof ICONS, href: string, title: string, sub: string) =>
  h('a', { class: 'navbtn', href, 'data-s': id }, svg(ICONS[id]), h('span', {}, title, h('small', {}, sub)));

const sub = h('div', { class: 'sub' }, 'PRINTER TOOLS');
const vaocNav = h('div', { style: 'display:none' }, h('div', { class: 'navlabel' }, 'IDEX'), navBtn('vaoc', '/r3dtech/vaoc/', 'VAOC', 'nozzle alignment T0 ↔ T1'));
const systemNav = navBtn('system', '/r3dtech/system/', 'System safety', 'safety copy, go back');
systemNav.style.display = 'none';
const screenNav = navBtn('screen', '/r3dtech/screen/', 'Screen', 'rotation');
screenNav.style.display = 'none';
const nav = h('nav', {},
  h('div', { class: 'navlabel' }, 'Printer'),
  navBtn('flash', '/r3dtech/flash/', 'Flash boards', 'after a Klipper update'),
  systemNav,
  screenNav,
  h('div', { class: 'navlabel' }, 'Analysis'),
  navBtn('live', '/r3dtech/analysis/#live', 'Realtime Analysis', 'live accelerometer'),
  navBtn('macros', '/r3dtech/analysis/#macros', 'Analysis macros', 'record, compare, input shaper'),
  vaocNav,
);
const crumb = h('span', { class: 'crumb' });
const stateChip = h('span', { class: 'chip' }, h('i', { class: 'dot warn' }), 'Klipper ', h('b', {}, '…'));
const hostChip = h('span', { class: 'chip' }, 'Printer ', h('b', {}, '…'));
// Q627: Moonraker's own state next to Klipper's (websocket up and server.info answering), same dot colours
const mrChip = h('span', { class: 'chip' }, h('i', { class: 'dot warn' }), 'Moonraker ', h('b', {}, '…'));
const setMr = (ok: boolean, text: string) => {
  mrChip.querySelector('i')!.className = 'dot' + (ok ? '' : ' err');
  mrChip.querySelector('b')!.textContent = text;
};
async function pingMoonraker() {
  try {
    await Promise.race([mr.call('server.info'), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 4000))]);
    setMr(true, 'ready');
  } catch {
    setMr(false, 'not reachable');
  }
}
const content = h('div', { class: 'content' });

document.body.append(
  h('aside', {},
    h('div', { class: 'brand' }, h('img', { src: logo, alt: 'RavenOS' }), sub),
    nav,
    // pages that move the printer put their STOP here (VAOC)
    h('div', { id: 'side-stop', class: 'sidestop' }),
    h('div', { class: 'sidefoot' }, h('a', { class: 'btn back', href: '/', title: 'Back to Mainsail', 'aria-label': 'Back to Mainsail' }, svg(BACK_ICON), h('span', {}, 'Back to Mainsail'))),
  ),
  h('main', {}, h('header', {}, crumb, h('div', { class: 'chips' }, stateChip, mrChip, hostChip)), content),
);

mr.onStatus((s) => {
  const st = s.webhooks?.state ?? '…';
  if (st === 'disconnected') setMr(false, 'not reachable');
  const dot = stateChip.querySelector('i')!;
  dot.className = 'dot' + (st === 'ready' ? '' : st === 'startup' || st === '…' ? ' warn' : ' err');
  stateChip.querySelector('b')!.textContent = st;
});
mr.connect()
  .then(async () => {
    const info = await mr.call<{ hostname: string }>('printer.info');
    hostChip.querySelector('b')!.textContent = info.hostname;
    sub.textContent = `PRINTER TOOLS · ${info.hostname.toUpperCase()}`;
    document.title = `${document.title} · ${info.hostname}`;
    // Hardware decides: VAOC only on IDEX printers
    const objs = await mr.objects().catch(() => [] as string[]);
    if (objs.includes('dual_carriage') || page === 'vaoc') vaocNav.style.display = '';
    // A/B drives only (chosen when the drive was written)
    const ab = await mr.call<{ ab: boolean }>('server.ravenos.ab').catch(() => ({ ab: false }));
    if (ab.ab || page === 'system') systemNav.style.display = '';
    // KlipperScreen only (picked in step 4)
    // plain HTTP: the endpoint takes GET and POST, so its websocket method name isn't the plain path
    const scr = await fetch('/server/ravenos/screen', { cache: 'no-store' }).then((r) => r.json()).then((j) => j.result as { screen: boolean }).catch(() => ({ screen: false }));
    if (scr.screen || page === 'screen') screenNav.style.display = '';
  })
  .catch(() => (stateChip.querySelector('b')!.textContent = 'Moonraker not reachable'));
void pingMoonraker();
setInterval(() => void pingMoonraker(), 5000);
mr.subscribe(['webhooks', 'toolhead', 'gcode_move', 'print_stats', 'dual_carriage']).catch(() => {});

let current: Screen | null = null;
let seq = 0;

async function route() {
  const my = ++seq;
  current?.leave?.();
  current = null;
  const [id = page === 'analysis' ? 'live' : page, ...args] = location.hash.replace(/^#/, '').split('/').map(decodeURIComponent);
  const active = id === 'edit' || id === 'run' ? 'macros' : id;
  nav.querySelectorAll<HTMLElement>('.navbtn').forEach((b) => b.classList.toggle('active', b.dataset.s === active));
  content.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
  let s: Screen;
  try {
    if (page === 'vaoc') s = await vaocScreen();
    else if (page === 'flash') s = await flashScreen();
    else if (page === 'system') s = await systemScreen();
    else if (page === 'screen') s = await screenScreen();
    else if (id === 'macros') s = await macrosScreen();
    else if (id === 'edit') s = await editScreen(args[0] ?? 'new');
    else if (id === 'run') s = await runScreen(args[0] ?? '', args[1]);
    else s = await liveScreen();
  } catch (e) {
    s = { crumb: ['RavenOS'], el: h('div', { class: 'empty' }, `Couldn't load this page: ${(e as Error).message}`) };
  }
  if (my !== seq) {
    s.leave?.();
    return;
  }
  current = s;
  crumb.replaceChildren(...s.crumb.flatMap((c, i) => (i ? [' · ', c] : [c])));
  content.replaceChildren(s.el);
  content.scrollTop = 0;
}

addEventListener('hashchange', route);
route();
