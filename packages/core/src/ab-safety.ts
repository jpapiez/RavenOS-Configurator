// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// A/B safety (docs/design-ab-upgrades.md §9, Q288–Q292): what the "System safety" card on the RavenOS Pi page says.
// The drive holds the running system and a safety copy of the last good one; updates run in place, the copy is
// refreshed 3 hours after a change while the printer is idle. State: GET /server/ravenos/ab (RavenOS ravenos.py →
// ravenos-ab.sh status). Drawn by apps/pi-pages (screens/system.ts).

export type AbSafetySpare = 'none' | 'incomplete' | 'copy' | 'ready' | 'previous' | 'failed';
export type AbSafetyDue = 'now' | 'due' | 'wait' | 'current' | 'never';

export interface AbSafetyStatus {
  ab: true;
  side: 'A' | 'B';
  onTrial: boolean;
  armed: boolean;
  bootChanged: boolean;
  due: AbSafetyDue;
  /** epoch s: the next copy is made after this (only while a change waits out its 3 hours) */
  nextCopy: number | null;
  paused: boolean;
  failedKind: string;
  spare: AbSafetySpare;
  result: string;
  reason: string;
  /** epoch s of the last finished copy */
  when: number | null;
  /** a job (copy, go back) holds the lock */
  preparing: boolean;
  stage: string;
  error: string;
  step: string;
  pct: number | null;
  checks: number | null;
  /** after Go back: this side's Klipper differs from the one that was left, so a board's firmware may be refused (Q288) */
  klipperChanged?: boolean;
  /** design §10a (Q381): files in the RavenOS folder kept as the user changed them when Go back moved the folder */
  ravenosKept?: string[];
  /** why the RavenOS folder couldn't be moved (it stayed as it was) */
  ravenosError?: string;
}

export type AbSafetyAction = 'copy' | 'back' | 'again';
export type AbSafetyTone = 'ok' | 'busy' | 'warn' | 'bad' | 'idle';

export interface AbSafetySideView {
  side: 'A' | 'B';
  running: boolean;
  label: string;
  note: string;
  tone: AbSafetyTone;
}

export interface AbSafetyButton {
  act: AbSafetyAction;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  /** why it's greyed (shown under the buttons) */
  why?: string;
  /** the in-card confirm text; the action runs only after "Yes" */
  confirm: string;
  /** the Pi restarts: the page shows "Restarting…" and waits for it */
  restarts?: boolean;
}

export interface AbSafetyView {
  tone: AbSafetyTone;
  title: string;
  lines: string[];
  sides: AbSafetySideView[];
  /** 0–100 while a copy runs */
  pct?: number;
  buttons: AbSafetyButton[];
}

export const AB_SAFETY_INTRO =
  'This drive holds two systems. The printer runs on one; the other is a safety copy of the last system that worked. ' +
  'Updates run as usual. Three hours after a change, while the printer is idle, the safety copy is brought up to date. ' +
  'If an update goes wrong, Go back starts the safety copy.';

const other = (s: 'A' | 'B') => (s === 'A' ? 'B' : 'A');

/** fmt turns epoch seconds into the printer's local time ("Fri 11 Dec, 16:40"). printing = a print runs or is paused. */
export function abSafetyView(st: AbSafetyStatus, fmt: (epochSecs: number) => string, printing = false): AbSafetyView {
  const spareSide = other(st.side);
  const goodCopy = st.spare === 'copy' || st.spare === 'previous';
  const copyWhen = st.when ? fmt(st.when) : '';
  const next = st.nextCopy ? fmt(st.nextCopy) : '';
  const copying = st.preparing && st.step !== 'done';
  const updateFailed = st.spare === 'failed' && st.failedKind === 'update';

  const spareNote: Record<AbSafetySpare, [string, string, AbSafetyTone]> = {
    copy: ['Safety copy', copyWhen ? `from ${copyWhen}` : '', 'ok'],
    previous: ['The system you left', next ? `kept until the next copy, after ${next}` : 'kept until the next copy', 'idle'],
    failed: updateFailed ? ['The updated system', "didn't pass its checks", 'bad'] : ["Didn't pass its checks", st.reason, 'bad'],
    incomplete: ['Copy not finished', copying ? 'being made now' : 'made again later', 'warn'],
    ready: ['Upgrade waiting', 'prepared, not started yet', 'idle'],
    none: ['Empty', 'the first safety copy is made when the printer is idle', 'idle'],
  };
  const [sl, sn, stone] = spareNote[st.spare] ?? spareNote.none;
  const sides: AbSafetySideView[] = [
    { side: st.side, running: true, label: 'Running', note: st.onTrial ? 'on trial, being checked' : 'the printer runs on this one', tone: st.onTrial ? 'busy' : 'ok' },
    { side: spareSide, running: false, label: sl, note: sn, tone: stone },
  ].sort((a, b) => a.side.localeCompare(b.side)) as AbSafetySideView[];

  let tone: AbSafetyTone = 'idle';
  let title = '';
  const lines: string[] = [];
  let pct: number | undefined;

  if (st.onTrial) {
    tone = 'busy';
    title = `Checking system ${st.side} after the restart…`;
    lines.push(`${st.checks ?? 0} of 3 check rounds passed. If it doesn't pass within 5 minutes, the Pi goes back by itself.`);
  } else if (copying) {
    tone = 'busy';
    title = st.paused ? 'Safety copy paused while the printer prints' : 'Making the safety copy…';
    pct = st.pct ?? 0;
    lines.push(st.paused ? 'It carries on by itself after the print.' : `Only the changes are written, at the lowest priority. The printer stays usable.`);
  } else if (st.armed) {
    tone = 'warn';
    title = 'A system update waits for its restart';
    lines.push(`The next restart tries the updated system. If it doesn't pass its checks, the Pi starts the safety copy (system ${spareSide}) by itself.`);
  } else if (updateFailed) {
    tone = 'bad';
    title = "The update didn't pass its checks";
    lines.push(`${st.reason || 'It stopped before its checks were done.'} You're on the safety copy, system ${st.side}.`);
    lines.push(next ? `You can try the updated system again until ${next}; after that the safety copy replaces it.` : 'You can try the updated system again until the next safety copy replaces it.');
  } else if (st.result === 'failed') {
    tone = 'bad';
    title = `System ${spareSide} didn't pass its checks`;
    lines.push(`${st.reason || 'It stopped before its checks were done.'} The Pi went back to system ${st.side}.`);
  } else if (st.bootChanged && !goodCopy) {
    tone = 'warn';
    title = 'A system update waits for a restart';
    lines.push("There's no safety copy yet to fall back on. The first copy is made after the restart.");
  } else if (st.error) {
    tone = 'warn';
    title = "The last safety copy didn't finish";
    lines.push(`${st.error.replace(/^./, (c) => c.toUpperCase())}.`);
  } else if (st.due === 'current') {
    tone = 'ok';
    title = 'The safety copy is up to date';
    lines.push(copyWhen ? `Made ${copyWhen}.` : '');
  } else if (st.due === 'wait') {
    tone = 'idle';
    title = next ? `Next safety copy after ${next}` : 'A change waits for its safety copy';
    lines.push('Something was updated or changed. The copy waits 3 hours, so a problem can show up first, and is made while the printer is idle.');
  } else if (st.due === 'due') {
    tone = 'idle';
    title = 'Safety copy due';
    lines.push("It's made as soon as the printer is idle and Klipper is ready.");
  } else if (st.due === 'now') {
    tone = 'idle';
    title = 'No safety copy yet';
    lines.push('The first one is made as soon as the printer is idle.');
  }

  if (st.ravenosKept?.length && !st.onTrial) {
    lines.push(`RavenOS went back with the system. Kept as you changed it: ${st.ravenosKept.join(', ')}.`);
  }
  if (st.ravenosError && !st.onTrial) {
    lines.push(`RavenOS stayed at its newer version: ${st.ravenosError}.`);
  }
  if (st.klipperChanged && !st.onTrial) {
    lines.push('This system has a different Klipper from the one you left. If Klipper refuses a board, flash that board again.');
  }

  const busy = st.preparing || st.onTrial;
  const blocked = busy ? 'Wait until the current job is done.' : printing ? 'Not while the printer prints.' : '';
  const buttons: AbSafetyButton[] = [];
  if (updateFailed) {
    buttons.push({
      act: 'again', label: 'Try the updated system', primary: true, disabled: !!blocked, why: blocked, restarts: true,
      confirm: `Restart and try the updated system once more? The printer is offline for about a minute. If it doesn't pass its checks, the Pi comes back to system ${st.side} by itself.`,
    });
  }
  if (goodCopy || st.armed) {
    const what = st.armed ? 'the safety copy, without trying the update' : st.spare === 'previous' ? 'the system you left' : `the safety copy${copyWhen ? ` from ${copyWhen}` : ''}`;
    buttons.push({
      act: 'back', label: 'Go back', disabled: !!blocked, why: blocked, restarts: true,
      confirm: `Restart into ${what} (system ${spareSide})? The printer is offline for about a minute. ` +
        'It becomes the running system once it passes its checks. RavenOS goes back to the version of that time; files you changed in it stay as they are. ' +
        'The boards keep their firmware: if Klipper refuses one, flash it again.',
    });
  }
  const copyBlocked = blocked || (st.armed || st.bootChanged ? 'Restart the Pi first: a system update waits for it.' : '');
  if (!updateFailed && st.spare !== 'ready') {
    buttons.push({
      act: 'copy', label: 'Copy now', primary: st.due === 'wait' || st.due === 'due' || st.due === 'now', disabled: !!copyBlocked, why: copyBlocked,
      // always pressable: the look behind "up to date" sees packages, programs and boot files, not e.g. a file the user edited
      confirm: `Make the safety copy now? System ${spareSide} is replaced with the system that runs now. Only do this when everything works.`,
    });
  }
  return { tone, title, lines: lines.filter(Boolean), sides, pct, buttons };
}

/** How often the page asks: fast while something runs, slow otherwise. */
export const abSafetyPollMs = (st: AbSafetyStatus | null): number => (st && (st.preparing || st.onTrial) ? 2000 : 15000);
