// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "Screen" (Q297 = 3, docs/design-screen-rotation.md): turn KlipperScreen after the first start, the same four choices
// as step 4 of the Configurator. In-card confirm (no pop-ups). The work runs on the Pi through our Moonraker part
// (GET /server/ravenos/screen, POST …?rotation=), which calls the root-owned ravenos-screen.

import { h, fill } from '../ui';
import type { Screen } from '../main';
import { SCREEN_ROTATIONS, type ScreenRotation } from '@r3dtech/core';

interface St {
  screen: boolean;
  rotation: ScreenRotation;
}

async function api(rotation?: ScreenRotation): Promise<St> {
  const q = rotation == null ? '' : `?rotation=${rotation}`;
  const r = await fetch(`/server/ravenos/screen${q}`, { method: rotation == null ? 'GET' : 'POST', cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `HTTP ${r.status}`);
  return j.result as St;
}

const label = (d: ScreenRotation) => SCREEN_ROTATIONS.find((o) => o.deg === d)?.label ?? `${d}°`;

export async function screenScreen(): Promise<Screen> {
  const el = h('div', { class: 'flash ab scr' });
  let st: St | null = null;
  let err = '';
  let asking: ScreenRotation | null = null;
  let busy = false;
  let done = '';

  function render() {
    if (!st) {
      fill(el, h('div', { class: 'empty' }, err || 'Loading…'));
      return;
    }
    if (!st.screen) {
      fill(el, h('div', { class: 'nt idle' }, h('h2', {}, h('span', { class: 'ic' }, 'i'), 'No touch screen installed'),
        h('p', {}, 'Screen rotation is for KlipperScreen. It can be chosen when the drive is written in the RavenOS Configurator (step 4).')));
      return;
    }
    const cur = st.rotation;
    fill(el,
      h('div', { class: `nt${busy ? ' busy' : ' ok'}` },
        h('h2', {}, h('span', { class: `ic${busy ? ' spin' : ''}` }, busy ? '↻' : '✓'), busy ? 'Turning the screen…' : `Screen: ${label(cur)}`),
        h('p', {}, 'Turns the KlipperScreen picture and the touch input together, for a screen mounted sideways or upside down. Works with any touchscreen.'),
        h('div', { class: 'rotpick' }, SCREEN_ROTATIONS.map((o) =>
          h('button', {
            class: `rotbtn${o.deg === cur ? ' sel' : ''}`, disabled: busy || o.deg === cur,
            onclick: () => ((asking = o.deg), (done = ''), render()),
          }, h('span', { class: `rotmini r${o.deg}` }, h('i', {})), h('span', {}, o.label)))),
        asking != null
          ? h('div', { class: 'abask' }, h('p', {}, `Turn the screen to "${label(asking)}"? KlipperScreen restarts, the screen is dark for about 10 seconds. A print keeps running.`),
            h('div', { class: 'acts' },
              h('button', { class: 'btn primary', onclick: () => run(asking!) }, 'Yes'),
              h('button', { class: 'btn', onclick: () => ((asking = null), render()) }, 'Cancel')))
          : null,
        done ? h('p', { class: 'note' }, done) : null,
        err ? h('p', { class: 'aberr' }, err) : null),
      h('p', { class: 'abintro' }, 'Small SPI screens (3.5″ and similar) turn a different way and aren’t covered yet.'));
  }

  async function run(deg: ScreenRotation) {
    asking = null;
    err = '';
    busy = true;
    render();
    try {
      st = await api(deg);
      done = `Done: ${label(deg)}. If the touch doesn't match the picture, tell us which screen you have.`;
    } catch (e) {
      err = (e as Error).message.replace(/^./, (c) => c.toUpperCase());
    }
    busy = false;
    render();
  }

  try {
    st = await api();
  } catch (e) {
    err = `Can't read the screen setting: ${(e as Error).message}. Is RavenOS's Moonraker part installed?`;
  }
  render();
  return { crumb: ['RavenOS', h('b', {}, 'Screen')], el };
}
