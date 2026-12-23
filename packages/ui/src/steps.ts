// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/** The new-printer flow (PROCESS.md): Welcome, then the 10 steps. */
export type ScreenId = 'welcome' | 'os' | 'comms' | 'interface' | 'screen' | 'builder' | 'write' | 'boot' | 'updates' | 'config' | 'done';

export interface StepInfo {
  id: ScreenId;
  /** 0 = Welcome (shown as "i", never counted as a step). */
  n: number;
  name: string;
  /** Long name for the screen title and the header. */
  title: string;
  sub: string;
}

export const STEPS: StepInfo[] = [
  { id: 'welcome', n: 0, name: 'Welcome', title: 'Welcome', sub: 'about the project' },
  { id: 'os', n: 1, name: 'OS selection', title: 'OS selection', sub: 'Pi model + what to build' },
  { id: 'comms', n: 2, name: 'Communications', title: 'Communications', sub: 'USB, CAN bus or both' },
  { id: 'interface', n: 3, name: 'Interface', title: 'Interface', sub: 'Mainsail' },
  { id: 'screen', n: 4, name: 'Screen', title: 'Screen & camera', sub: 'touch screen, camera' },
  { id: 'builder', n: 5, name: 'Connection & Login', title: 'Connection & Login', sub: 'name, network, login, time zone' },
  { id: 'write', n: 6, name: 'Build & write', title: 'Build & write', sub: 'drive, then write + check' },
  { id: 'boot', n: 7, name: 'First boot', title: 'First boot & pairing', sub: 'waits for the Pi' },
  { id: 'updates', n: 8, name: 'Updates check', title: 'Updates check', sub: 'everything installed' },
  { id: 'config', n: 9, name: 'Hardware config', title: 'Hardware configuration', sub: 'boards, toolhead, add-ons' },
  { id: 'done', n: 10, name: 'Reboot & done', title: 'Reboot, check, backup & done', sub: 'check, backup, open the interface' },
];

export const STEP_COUNT = STEPS.length - 1;

export const stepOf = (id: ScreenId): StepInfo => STEPS.find((s) => s.id === id)!;

/** The step after / before this one in the flow (Welcome → 1 → … → last). */
export function neighbour(id: ScreenId, dir: 1 | -1): ScreenId | null {
  const i = STEPS.findIndex((s) => s.id === id) + dir;
  return STEPS[i]?.id ?? null;
}

/** "Show this screen when the app starts" (Welcome). Kept in the app's own storage, default on. */
const WELCOME_KEY = 'r3dtech.showWelcome';
export function showWelcomeOnStart(): boolean {
  try {
    return localStorage.getItem(WELCOME_KEY) !== '0';
  } catch {
    return true;
  }
}
export function setShowWelcomeOnStart(on: boolean): void {
  try {
    localStorage.setItem(WELCOME_KEY, on ? '1' : '0');
  } catch {
    /* storage blocked: the screen just shows again next time */
  }
}
