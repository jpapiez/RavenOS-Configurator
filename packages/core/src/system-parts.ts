// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// New system parts after a RavenOS update (docs/design-ab-upgrades.md §10b, Q382 = 2, Q385 = 2): what the line on the
// RavenOS System page says. A RavenOS update from Mainsail changes the folder, but the parts ravenos-system.sh installs
// as root (services, permission lines, the apt hook, the A/B scripts, the screen tool) only change when it runs again.
// State: GET /server/ravenos/parts (RavenOS ravenos.py → ravenos-parts.sh status). Drawn by apps/pi-pages.

import { ravenosVersionLabel } from './ravenos-version.js';

export type SystemPartsStatus =
  | { parts: false }
  | {
      parts: true;
      /** the folder's parts differ from the installed ones */
      pending: boolean;
      /** the folder's version as Mainsail shows it (git describe), may be empty */
      version: string;
      installing: boolean;
      /** why Install can't run now; empty = it can */
      blocked: string;
      /** of the last Install: '' (none yet) | 'ok' | 'failed' */
      result: string;
      /** epoch s of the last Install's end */
      when: number | null;
      /** the last line of the last Install's log */
      message: string;
      /** the last Install changed something that takes effect at the next restart of the Pi */
      restartNeeded: boolean;
      /** epoch s of this start of the Pi */
      bootedAt: number;
    };

export type SystemPartsTone = 'warn' | 'busy' | 'bad' | 'idle';

export interface SystemPartsView {
  tone: SystemPartsTone;
  title: string;
  text: string;
  button?: { label: string; disabled: boolean; why: string };
}

/** the script's own error line, as a sentence: "ravenos-system: no user pi" → "No user pi." */
const tidy = (m: string) => {
  const t = m.replace(/^ravenos-(system|parts): /, '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? '' : '.') : '';
};

/** null = nothing to show (parts current, or a Pi set up before this). */
export function systemPartsView(st: SystemPartsStatus | null): SystemPartsView | null {
  if (!st || !st.parts) return null;
  if (st.installing) {
    return { tone: 'busy', title: 'Installing the new system parts…', text: 'Klipper keeps running. This takes a few seconds.' };
  }
  const button = (label: string) => ({ label, disabled: !!st.blocked, why: st.blocked });
  if (st.pending && st.result === 'failed') {
    return {
      tone: 'bad',
      title: "The new system parts didn't install",
      text: `${tidy(st.message) || 'It stopped with an error.'} The parts from before stay in use.`,
      button: button('Install again'),
    };
  }
  if (st.pending) {
    return {
      tone: 'warn',
      title: st.version ? `RavenOS ${ravenosVersionLabel(st.version)} has new system parts` : 'RavenOS has new system parts',
      text: 'The update brought services or permission settings that need installing on the Pi. Klipper keeps running.',
      button: button('Install'),
    };
  }
  if (st.result === 'ok' && st.restartNeeded && st.when != null && st.when > st.bootedAt) {
    return { tone: 'idle', title: 'System parts installed', text: 'Some of them take effect at the next restart of the Pi.' };
  }
  return null;
}

/** How often the page asks: fast while Install runs, slow otherwise. */
export const systemPartsPollMs = (st: SystemPartsStatus | null): number => (st && st.parts && st.installing ? 2000 : 15000);
