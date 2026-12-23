// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// "Your boards need flashing" (Q101; mock-up mockups/flash-notify.html, agreed Q103 = 1 / Q104). One description of the
// notification, drawn by the RavenOS Flash boards page on the Pi (apps/pi-pages) and by the app's dialog (packages/ui),
// so both always say the same thing. The state comes from our Moonraker part: GET /server/ravenos/flash.

export interface UpdateFlashBoard {
  role: string;
  name: string;
  what?: string;
  how: 'usb' | 'dfu' | 'can' | 'host' | 'none';
  status: 'todo' | 'running' | 'done' | 'failed';
  step?: string;
  pct?: number | null;
  seconds?: number;
  error?: string | null;
}

export interface UpdateFlashState {
  state: 'none' | 'needed' | 'waiting' | 'flashing' | 'manual' | 'done' | 'cancelled';
  why?: string;
  from?: string;
  to?: string;
  since?: string;
  boards?: UpdateFlashBoard[];
  log?: string[];
  klipper_error?: string;
}

export type UpdateFlashAction = 'start' | 'cancel' | 'close';

/** A piece of text; bold pieces are drawn bold. */
export interface UpdateFlashSpan {
  t: string;
  b?: boolean;
}

export interface UpdateFlashRow {
  /** '' = numbered, waiting · done · bad = not flashed · run = working now · skip = not ours (Beacon) */
  cls: '' | 'done' | 'bad' | 'run' | 'skip';
  /** what the round mark shows: the number, ✓, ! or – (empty while running: a spinner) */
  mark: string;
  name: string;
  what: string;
  txt: string;
  pct: number | null;
}

export interface UpdateFlashButton {
  /** 'log' = show/hide the details */
  act: UpdateFlashAction | 'log';
  label: string;
  primary?: boolean;
  disabled?: boolean;
  small?: boolean;
  /** pushed to the right end of the row */
  right?: boolean;
}

export interface UpdateFlashHowto {
  title: string;
  why: string;
  steps: UpdateFlashSpan[][];
}

export interface UpdateFlashView {
  /** slim = the one-line bar after Cancel; full = the notification */
  kind: 'full' | 'slim';
  ok: boolean;
  title: string;
  paras: UpdateFlashSpan[][];
  ver: string | null;
  rows: UpdateFlashRow[];
  howto: UpdateFlashHowto[];
  buttons: UpdateFlashButton[];
  /** right-hand note in the button row ("Board 2 of 4 · about 2 min left") */
  note: string | null;
  /** the last log lines, when the details are shown */
  log: string[] | null;
  /** whether the app shows it as a dialog over the screen (the page always shows it in place) */
  modal: boolean;
}

/** "v0.14.0-8-gf7e0207c4" → "v0.14.0-8" */
export const shortKlipper = (v?: string) => (v ?? '').replace(/-g[0-9a-f]+(-dirty)?$/, '');

function when(iso: string | undefined, now: Date): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = now.toDateString() === d.toDateString();
  return (today ? 'today ' : d.toLocaleDateString() + ' ') + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** About 45 s a board (measured on the 500: 17–20 s each, plus Klipper's restart), never less than a minute. */
const minutes = (n: number) => Math.max(1, Math.round(n * 0.75));

function row(b: UpdateFlashBoard, i: number, st: UpdateFlashState): UpdateFlashRow {
  const host = b.how === 'host';
  const base = { name: b.name, what: b.what ?? '', pct: null as number | null };
  if (b.status === 'done') return { ...base, cls: 'done', mark: '✓', txt: `${host ? 'rebuilt' : 'done'}${b.seconds != null ? ` · ${b.seconds} s` : ''}` };
  if (b.status === 'failed') return { ...base, cls: 'bad', mark: '!', txt: 'not flashed' };
  if (b.status === 'running') return { ...base, cls: 'run', mark: '', txt: b.step || 'Working…', pct: b.pct ?? null };
  const txt = st.state === 'waiting' ? 'waits for the print' : st.state === 'flashing' ? 'next' : host ? 'will be rebuilt' : 'will be flashed';
  return { ...base, cls: '', mark: String(i + 1), txt };
}

const BEACON: UpdateFlashRow = { cls: 'skip', mark: '–', name: 'Beacon', what: 'has its own updater in Mainsail, not flashed here', txt: 'not touched', pct: null };

/**
 * What the notification shows for a state. `beacon`: the printer has a Beacon (shown as "not touched");
 * `showLog`: the details are open.
 */
export function flashView(st: UpdateFlashState, opts: { beacon?: boolean; showLog?: boolean; now?: Date } = {}): UpdateFlashView {
  const boards = st.boards ?? [];
  const now = opts.now ?? new Date();
  const rows = () => [...boards.map((b, i) => row(b, i, st)), ...(opts.beacon && st.state !== 'flashing' ? [BEACON] : [])];
  const since = when(st.since, now);
  const ver = `Klipper ${shortKlipper(st.from)} → ${shortKlipper(st.to)}${since ? ` · update installed ${since}` : ''}`;
  const log = opts.showLog && st.log?.length ? st.log.slice(-12) : null;
  const logBtn = (right: boolean): UpdateFlashButton => ({ act: 'log', label: opts.showLog ? 'Hide details' : 'Show details', small: true, right });
  const v = (x: Partial<UpdateFlashView> & Pick<UpdateFlashView, 'title'>): UpdateFlashView => ({
    kind: 'full', ok: false, paras: [], ver: null, rows: [], howto: [], buttons: [], note: null, log: null, modal: true, ...x,
  });

  switch (st.state) {
    case 'cancelled':
      return v({
        kind: 'slim', modal: false, title: 'Your boards still need flashing.',
        paras: [[{ t: `Klipper ${shortKlipper(st.to)} can't talk to the boards until they're flashed. The printer can't be used.` }]],
        buttons: [{ act: 'start', label: 'Start flashing', primary: true }],
      });
    case 'needed':
      return v({
        title: 'Your boards need flashing',
        paras: [
          [{ t: 'This Klipper update requires your boards to be flashed. This happens automatically when you press Start.', b: true }],
          [{ t: `Until then Klipper can't talk to the boards, so the printer can't be used. Flashing takes about ${minutes(boards.length)} minutes. Nothing moves and nothing heats.` }],
        ],
        ver, rows: rows(),
        buttons: [{ act: 'start', label: 'Start', primary: true }, { act: 'cancel', label: 'Cancel' }],
      });
    case 'waiting':
      return v({
        title: 'Your boards need flashing',
        paras: [
          [{ t: 'This Klipper update requires your boards to be flashed.', b: true }, { t: ' A print is running, so nothing is flashed now.' }],
          [{ t: 'Flashing starts by itself when the print has finished. You can also cancel and start it later.' }],
        ],
        ver, rows: rows(),
        buttons: [{ act: 'start', label: 'Waiting for the print…', primary: true, disabled: true }, { act: 'cancel', label: 'Cancel' }],
      });
    case 'flashing': {
      const n = boards.findIndex((b) => b.status === 'running');
      const left = boards.filter((b) => b.status === 'todo' || b.status === 'running').length;
      return v({
        title: 'Flashing your boards',
        paras: [[{ t: "Don't switch the printer off. Klipper restarts by itself when all boards are done." }]],
        rows: rows(), buttons: [logBtn(false)], log,
        note: n >= 0 ? `Board ${n + 1} of ${boards.length} · about ${minutes(left)} min left` : null,
      });
    }
    case 'manual': {
      const bad = boards.filter((b) => b.status !== 'done');
      const kerr = bad.length === 0 ? st.klipper_error : undefined;
      const names = bad.map((b) => b.name).join(', ') + (bad.length > 1 ? " weren't flashed." : " wasn't flashed.");
      return v({
        title: bad.length > 1 ? 'Some boards need you' : kerr ? "Klipper didn't start" : 'One board needs you',
        paras: [kerr
          ? [{ t: "All boards were flashed, but Klipper didn't get ready: " }, { t: kerr, b: true }]
          : [{ t: `${boards.length - bad.length} of ${boards.length} flashed. ` }, { t: names, b: true }, { t: " Klipper can't start until every board runs the new firmware." }]],
        rows: rows(),
        howto: bad.map((b) => ({
          title: `Flash ${b.name} by hand`,
          why: b.error || "It didn't come back after flashing.",
          steps: [
            [{ t: `Check the ${b.name.toLowerCase().startsWith('toolhead') ? 'toolhead' : 'board'}'s cable is plugged in.` }],
            [{ t: "Or put the board into DFU mode: the RavenOS Configurator's Board preparation shows this board's own steps and picture." }],
            [{ t: 'Press ' }, { t: 'Try again', b: true }, { t: '. A board in DFU mode is found and flashed.' }],
          ],
        })),
        buttons: [{ act: 'start', label: 'Try again', primary: true }, { act: 'cancel', label: 'Later' }, logBtn(true)],
        log,
      });
    }
    case 'done':
      return v({
        ok: true, title: 'All boards flashed',
        paras: [[{ t: `Every board now runs Klipper ${shortKlipper(st.to)}. Klipper has restarted and the printer is ` }, { t: 'ready', b: true }, { t: '.' }]],
        rows: rows(), buttons: [{ act: 'close', label: 'Close' }],
      });
    default:
      return v({
        ok: true, modal: false, title: 'No flashing needed',
        paras: [[{ t: "Every board runs firmware that works with this Klipper. After a Klipper update that needs the boards flashed, it shows here (and under Mainsail's bell)." }]],
      });
  }
}

/** Whether the app should show anything at all for this state (the dialog, or the bar after Cancel). */
export const flashNeedsAttention = (st: UpdateFlashState | null | undefined) => !!st && st.state !== 'none';

/** How often to ask the printer again: every second while something runs, otherwise every 5 s. */
export const flashPollMs = (st: UpdateFlashState | null | undefined) => (st && (st.state === 'flashing' || st.state === 'waiting') ? 1000 : 5000);
