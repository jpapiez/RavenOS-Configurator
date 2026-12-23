// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { LiveTerminal } from './LiveTerminal';
import { useEffect, useRef, useState } from 'react';
import {
  buildFacts,
  defaultBus,
  flashError,
  isManual,
  methodPlan,
  nowLine,
  roleLabel,
  shortVersion as shortV,
  flashRequest,
  isBridge,
  boardWho,
  upToDate,
  METHOD_NAME,
  METHOD_TIP,
  PRIO,
  BASE_CAPS,
  type Bus,
  type EngineCaps,
  type KlipperVersions,
  type Method,
  type PrepBoard,
} from '@r3dtech/core';
import type { Host } from './host';
import { BoardPic } from './ControllerStep';

const shortVersion = (v?: string) => shortV(v) ?? '';

/**
 * Step 7 · inner step 4 · Board preparation (mock-up `mockups/app.html#config` "Step 7 · 4", DESIGN §2 step 7 "Inner step 4").
 * One row per board to flash, the method highlighted (Automatic → DFU / BOOT → SD card), Talks over USB / CAN,
 * DFU steps that open by themselves and close when the Pi sees the board, details + log while flashing, one line when done.
 * Flashing is run by our flasher on the Pi; what it can't do is greyed with the reason.
 */
export interface FlashState {
  m?: Method;
  /** What the finished flash was built for. */
  bus?: Bus;
  st: 'ready' | 'wait' | 'flash' | 'done' | 'err';
  error?: string;
  log: string[];
  doneN?: number;
  card?: string;
  /** When flashing started (ms), for the elapsed time in the top bar. */
  t0?: number;
}
export type FlashMap = Record<string, FlashState>;

export interface PrepProps {
  host: Host;
  address: string;
  boards: PrepBoard[];
  versions: KlipperVersions | null;
  caps: EngineCaps | null;
  /** The Pi has a CAN interface that answered (from the toolboard scan). */
  canAvail: boolean;
  canIface: string;
  /** The bitrate of the Pi's CAN bus (read from can0); CAN firmware must match it. null = unknown. */
  canBitrate?: number | null;
  /** A board flashed for CAN showed up on the bus with this UUID: the toolhead gets it (Summary writes canbus_uuid). */
  onCanUuid?(key: string, uuid: string): void;
  state: FlashMap;
  bus: Record<string, Bus>;
  onState(fn: (s: FlashMap) => FlashMap): void;
  onBus(key: string, b: Bus): void;
  onBack(): void;
  onNext(): void;
}

const fresh = (): FlashState => ({ st: 'ready', log: [] });
/** The bus a board is flashed over (Communication in Main controller; Mix = each board's own switch). */
export const boardBus = (b: PrepBoard, bus: Record<string, Bus>, canAvail: boolean): Bus => b.want ?? (canAvail && b.canT ? (bus[b.key] ?? defaultBus(b, canAvail)) : 'USB');
/** Done = flashed here, or already on the Pi's Klipper over the bus it was found on (run 5: "1 of 3 done" with every board up to date). */
export const boardReady = (b: PrepBoard, s: FlashState | undefined, bus: Bus, v: KlipperVersions): boolean =>
  s?.st === 'done' || (!['flash', 'wait', 'err'].includes(s?.st ?? 'ready') && upToDate(b, v) && bus === b.found);
const clock = (ms: number) => {
  const t = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const stamp = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** What the flashing needs, shared by Board preparation and an add-on's "Firmware for this add-on" box. */
export type FlashProps = Pick<PrepProps, 'host' | 'address' | 'boards' | 'versions' | 'caps' | 'canAvail' | 'canIface' | 'canBitrate' | 'onCanUuid' | 'state' | 'bus' | 'onState' | 'onBus'>;

/** The flashing itself: one board, or all in list order (a board that needs you waits for you, then the next one goes). */
export function useFlasher(props: FlashProps) {
  const { boards, versions, caps, state, onState, canAvail } = props;
  const [running, setRunning] = useState(false);
  const runRef = useRef(false);
  const doneSeq = useRef(Object.values(state).reduce((n, s) => Math.max(n, s.doneN ?? 0), 0));
  const polls = useRef<Record<string, ReturnType<typeof setInterval>>>({});
  const waiters = useRef<Record<string, (ok: boolean) => void>>({});
  useEffect(() => () => Object.values(polls.current).forEach(clearInterval), []);
  const [, tick] = useState(0);
  const flashingNow = boards.find((b) => state[b.key]?.st === 'flash');
  useEffect(() => {
    if (!flashingNow) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [flashingNow]);

  const v0: KlipperVersions = versions ?? { mcus: {} };
  const c0: EngineCaps = caps ?? BASE_CAPS;
  // The bus comes from the comms mode (Mix: the board's own switch in Main controller / Toolboards); without a mode, as before.
  const busOf = (b: PrepBoard): Bus => boardBus(b, props.bus, canAvail);
  const planOf = (b: PrepBoard) => methodPlan(b, busOf(b), c0, props.canBitrate);
  const st = (b: PrepBoard) => state[b.key] ?? fresh();
  const method = (b: PrepBoard) => {
    const p = planOf(b);
    const m = st(b).m;
    return m && p.methods.includes(m) ? m : p.best;
  };
  const set = (key: string, fn: (s: FlashState) => FlashState) => onState((all) => ({ ...all, [key]: fn(all[key] ?? fresh()) }));
  const log = (key: string, line: string) => set(key, (s) => ({ ...s, log: [...s.log, `${stamp()}  ${line}`] }));
  const stopPoll = (key: string) => {
    clearInterval(polls.current[key]);
    delete polls.current[key];
  };

  const flash = async (b: PrepBoard, m: Method): Promise<boolean> => {
    stopPoll(b.key);
    const path = b.board.path!;
    const t0 = Date.now();
    set(b.key, (s) => ({ ...s, m, st: 'flash', error: undefined, t0, log: s.st === 'wait' ? s.log : [] }));
    const v = shortVersion(v0.pi);
    const chip = b.board.chip ? ` (${buildFacts(b, busOf(b), planOf(b)).chip})` : '';
    log(b.key, `Building Klipper${v ? ` ${v}` : ''} on the Pi for the ${b.name}${chip}. Klipper keeps running meanwhile; this takes a minute or two.`);
    const forCan = busOf(b) === 'CAN' && props.canBitrate;
    log(
      b.key,
      m === 'can'
        ? `Built for CAN at ${props.canBitrate! / 1000} kbit/s, then sent over the CAN cable through Katapult; Klipper stops meanwhile.`
        : m === 'dfu' || m === 'boot'
          ? `Then it’s written over USB in ${m === 'boot' ? 'BOOT' : 'DFU'} mode${forCan ? `, built for CAN at ${props.canBitrate! / 1000} kbit/s${planOf(b).katapult ? ', with Katapult first so later updates need no buttons' : ''}` : ''}.`
          : `Then it’s written over USB; ${b.waiting ? 'the board is already in its bootloader' : 'the board restarts into its bootloader by itself'}.${forCan ? ` Built for CAN at ${props.canBitrate! / 1000} kbit/s, with Katapult (put on if it isn’t there yet).` : ''}`,
    );
    try {
      const { method: how, ...opts } = flashRequest(b, m, busOf(b), props.canBitrate, boards.map((x) => x.uuid));
      const res = await props.host.pi.flashBoard(props.address, path, how, undefined, (line) => log(b.key, line), { ...opts, iface: props.canIface });
      if (res?.uuid) props.onCanUuid?.(b.key, res.uuid);
      log(b.key, `✓ Written in ${clock(Date.now() - t0)}. The board came back at its path.`);
      set(b.key, (s) => ({ ...s, st: 'done', bus: busOf(b), doneN: ++doneSeq.current }));
      return true;
    } catch (e) {
      const { reason, output } = flashError(e instanceof Error ? e.message : String(e));
      log(b.key, `✕ ${reason} (after ${clock(Date.now() - t0)}).${output.length ? ' What the Pi reported:' : ''}`);
      set(b.key, (s) => ({ ...s, st: 'err', error: reason, log: [...s.log, ...output.map((l) => `          ${l}`)] }));
      return false;
    }
  };

  /** Manual methods: wait until the Pi sees the board (polled every second), then flash. Resolves when that board is finished. */
  const start = (b: PrepBoard, force?: Method): Promise<boolean> => {
    const m = force ?? method(b);
    if (!m) return Promise.resolve(false);
    if (!isManual(m)) return flash(b, m);
    // a new try starts with an empty log, also after a finished flash for the other bus
    set(b.key, (s) => ({ ...s, m, st: 'wait', error: undefined, log: [] }));
    if (m === 'sd') return Promise.resolve(false); // the SD card waits for "Write firmware to card"
    log(b.key, m === 'boot' ? 'Looking for a drive called RPI-RP2 on the Pi’s USB…' : 'Looking for a board in DFU mode on the Pi’s USB (STM32 0483:df11)…');
    return new Promise((resolve) => {
      stopPoll(b.key);
      waiters.current[b.key] = resolve;
      polls.current[b.key] = setInterval(() => {
        props.host.pi.dfuDetect(props.address, b.board.path!).then(
          (found) => {
            if (!found || !polls.current[b.key]) return;
            stopPoll(b.key);
            delete waiters.current[b.key];
            log(b.key, 'Found it in DFU mode.');
            void flash(b, m).then(resolve);
          },
          (e: unknown) => log(b.key, `${e instanceof Error ? e.message : String(e)}`),
        );
      }, 1000);
    });
  };

  const writeCard = async (b: PrepBoard) => {
    log(b.key, 'Building the firmware on the Pi for the SD card…');
    try {
      const onCan = busOf(b) === 'CAN' && props.canBitrate;
      const where = await props.host.pi.sdFirmware(props.address, b.board.path!, onCan ? props.canBitrate! : undefined, onCan && isBridge(b, 'CAN') && !b.board.can?.bridge ? true : undefined, boardWho(b));
      if (!where) return log(b.key, 'Not saved (cancelled).');
      log(b.key, `firmware.bin saved to ${where}. Put the card in the board and turn the power on.`);
      set(b.key, (s) => ({ ...s, card: where }));
    } catch (e) {
      log(b.key, `✕ ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const checkCard = async (b: PrepBoard) => {
    const ok = await props.host.pi.boardDetect(props.address, b.board.path!, boardWho(b)).catch(() => false);
    if (ok) {
      log(b.key, 'The board came back with the new firmware.');
      set(b.key, (s) => ({ ...s, st: 'done', bus: busOf(b), doneN: ++doneSeq.current }));
    } else log(b.key, 'Not back yet. Is the card in, and the power on? (When it worked, the file on the card is renamed FIRMWARE.CUR.)');
  };

  const todo = boards.filter((b) => st(b).st !== 'done' && method(b) && !(upToDate(b, v0) && busOf(b) === b.found));
  const flashAll = async () => {
    setRunning(true);
    runRef.current = true;
    for (const b of todo) {
      if (!runRef.current) break;
      if (st(b).st === 'done') continue;
      await start(b);
    }
    runRef.current = false;
    setRunning(false);
  };

  const ok = (b: PrepBoard) => boardReady(b, state[b.key], busOf(b), v0);
  const done = boards.filter(ok).length;
  const all = boards.length > 0 && done === boards.length;
  const flashed = boards.some((b) => st(b).st === 'done');
  /** Row handlers for one board. */
  const rowProps = (b: PrepBoard) => ({
    b,
    link: busOf(b),
    s: st(b),
    m: method(b),
    running,
    onLink: (v: Bus) => (props.onBus(b.key, v), set(b.key, () => fresh())),
    onMethod: (m: Method) => set(b.key, (s) => ({ ...s, m, st: s.st === 'wait' && !isManual(m) ? 'ready' : s.st })),
    onFlash: () => void start(b),
    onFound: () => {
      const m = method(b);
      const w = waiters.current[b.key];
      delete waiters.current[b.key];
      if (m) void flash(b, m).then((ok) => w?.(ok));
    },
    onCard: () => void writeCard(b),
    onCheckCard: () => void checkCard(b),
    onCancel: () => {
      stopPoll(b.key);
      runRef.current = false; // Cancel also stops Flash all
      waiters.current[b.key]?.(false);
      delete waiters.current[b.key];
      set(b.key, (s) => ({ ...s, st: 'ready' }));
    },
  });
  // Row order (user 2026-12-04): still to do on top, finished ones at the bottom in the order they finished; all done = normal order again.
  const order = all ? boards : [...boards.filter((b) => st(b).st !== 'done'), ...boards.filter((b) => st(b).st === 'done').sort((a, b) => (st(a).doneN ?? 0) - (st(b).doneN ?? 0))];
  return { st, start, flashAll, todo, running, flashingNow, done, all, flashed, order, rowProps };
}

/** The flash rows, the same in Board preparation and in an add-on's firmware box. */
export function FlashRows({ props, f }: { props: FlashProps; f: ReturnType<typeof useFlasher> }) {
  if (!props.versions || !props.caps) return null;
  return (
    <div className="crows">
      {f.order.map((b) => (
        <Row key={b.key} {...props} {...f.rowProps(b)} />
      ))}
    </div>
  );
}

export function PrepStep(props: PrepProps) {
  const { boards, versions, caps, canAvail } = props;
  const f = useFlasher(props);
  const { st, flashingNow, running, todo, done, all, flashed } = f;

  // Screenshots/reviews: ?prepdemo=all presses Flash all, ?prepdemo=dfu starts the first board in DFU mode.
  const demo = useRef(false);
  useEffect(() => {
    const d = new URLSearchParams(window.location.search).get('prepdemo');
    if (!d || demo.current || !boards.length) return;
    demo.current = true;
    if (d === 'all') void f.flashAll();
    if (d === 'dfu') {
      void f.start(boards[0]!, 'dfu');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boards.length]);

  if (!versions || !caps)
    return (
      <div className="cs">
        <Head />
        <div className="cfg-wait">
          <span className="spinner" /> Reading Klipper versions from the Pi…
        </div>
      </div>
    );

  const busy = boards.some((b) => st(b).st === 'flash');
  const waiting = boards.some((b) => st(b).st === 'wait');
  const failed = boards.filter((b) => st(b).st === 'err').length;
  const cur = flashingNow ? st(flashingNow) : undefined;
  // Every board already runs the Pi's Klipper (read from the boards): nothing to flash (user 2026-12-12).
  const current = all && !flashed;
  const head = current ? 'All boards up to date' : all ? (done === boards.filter((b) => st(b).st === 'done').length ? 'All boards flashed' : 'All boards ready') : busy && flashingNow ? `Flashing ${flashingNow.name}` : waiting ? 'Waiting for a board' : failed ? `Flashing failed on ${failed} board${failed > 1 ? 's' : ''}` : 'Ready to flash';
  const pi = shortVersion(versions.pi);

  return (
    <div className="cs">
      <Head />
      <div className="panel scanbar prepbar">
        <span className={`dot${busy || waiting ? ' busy' : failed ? ' warn' : ''}`} />
        <b>{head}</b>
        {cur?.t0 && <span className="hint mono">{clock(Date.now() - cur.t0)}</span>}
        <span className="hint">
          {boards.length > 1 ? `${done} of ${boards.length} done · ` : `${boards.length} board · `}Klipper {pi || '(version unknown)'} from the Pi
        </span>
        <span className="hint fover" data-tip="From the Pi: whether a CAN interface answered in the toolboard scan. Each board talks over the bus set by Communication in Main controller (Mix: each board’s own switch).">
          {canAvail ? `USB & CAN bus (${props.canIface})` : 'USB only (no CAN interface)'}
        </span>
        <span className="acts">
          {!all && !current && (
            <button className="btn sm primary" disabled={running || busy || waiting || !todo.length} onClick={() => void f.flashAll()} data-tip={todo.length ? undefined : 'Nothing the app can flash right now'}>
              {done ? 'Flash the rest' : 'Flash all'}
            </button>
          )}
        </span>
        <div className={`rbar big${busy ? ' run' : ''}`}>
          <i style={{ width: `${boards.length ? Math.round((done / boards.length) * 100) : 0}%` }} />
        </div>
      </div>

      {!boards.length && <div className="warnbox">No boards to flash: pick the main board in Main controller and the toolboards in Toolboards &amp; connection.</div>}

      <FlashRows props={props} f={f} />

      <div className="cnote">
        ⓘ&nbsp; Each board gets the best way it can do, highlighted: <b>Automatic</b> first, then <b>DFU mode</b>, and <b>SD card</b> only if nothing else works. Each board talks over <b>USB or CAN</b>, as set by Communication in Main controller (Mix: each board’s own switch); in CAN mode the main board stays on USB as the USB-to-CAN bridge. Every board that talks CAN gets <b>Katapult</b>, so later updates need no buttons; it replaces the maker’s bootloader, so the SD card no longer flashes that board. Flashing stops Klipper for about 15 s per board and starts it again; nothing
        else restarts. Each board’s Klipper version is checked once the printer is set up (Summary). The Pi’s own Klipper part is rebuilt automatically.
      </div>

      <div className="ps-next">
        <button className="btn" onClick={props.onBack}>← Toolboards</button>
        <button className="btn primary" onClick={props.onNext} data-tip={all ? undefined : 'You can go on and flash later; Klipper only connects to boards on the same version.'}>
          Next: Hardware →
        </button>
      </div>
    </div>
  );
}

function Head() {
  return (
    <>
      <div className="eyebrow">Board preparation · 4 of 8</div>
      <h2>Flash your boards</h2>
      <p className="hint cs-lead">Every board needs the same Klipper as the Pi. Flash them all at once; when a board needs you (DFU mode or an SD card), its steps open by themselves.</p>
    </>
  );
}

function Row(
  props: FlashProps & {
    b: PrepBoard;
    link: Bus;
    s: FlashState;
    m?: Method;
    running: boolean;
    onLink(v: Bus): void;
    onMethod(m: Method): void;
    onFlash(): void;
    onFound(): void;
    onCard(): void;
    onCheckCard(): void;
    onCancel(): void;
  },
) {
  const { b, s, m, link: bus, versions, caps, canAvail } = props;
  const plan = methodPlan(b, bus, caps!, props.canBitrate);
  // Up to date only on the bus it already talks: a USB board that is to go on CAN still needs its CAN flash.
  const same = upToDate(b, versions!) && bus === b.found;
  const pi = shortVersion(versions!.pi);
  const badge =
    s.st === 'done' ? (
      <span className="pfit" data-tip="Flashed and found again at its path. Its Klipper version is checked when Klipper restarts after the Summary.">✓ Flashed</span>
    ) : s.st === 'flash' ? (
      <span className="pfit i">Flashing…</span>
    ) : s.st === 'wait' ? (
      <span className="pfit i">{m === 'sd' ? 'Waiting for the card' : m === 'boot' ? 'Waiting for BOOT mode' : 'Waiting for DFU mode'}</span>
    ) : s.st === 'err' ? (
      <span className="pfit w">Failed</span>
    ) : same ? (
      <span className="pfit" data-tip="It already runs the same Klipper as the Pi (read from the board). Flash all skips it; Flash again only if you want to.">✓ Up to date</span>
    ) : b.cur === 'new' ? (
      <span className="pfit i" data-tip="Nothing on it yet: it gets Klipper now.">Not flashed yet</span>
    ) : !b.now ? null /* Q24 (user 2026-12-06): no badge while the version can't be read; step 10 checks it. */ : (
      <span className="pfit w" data-tip="Its Klipper doesn’t match the Pi’s (or isn’t known yet), so Klipper won’t connect until it’s flashed.">Update needed</span>
    );
  // Only the ways that work for this board here; the reason it can't be flashed (if none) is in the line above.
  const shown = PRIO.filter((k) => plan.methods.includes(k));
  const locked = s.st === 'flash' || s.st === 'done';
  return (
    <div className={`prow crow prep${s.st === 'done' ? ' main' : ''}`}>
      <div className="pth">
        <BoardPic host={props.host} address={props.address} b={b.board} unit={b.picOf} />
      </div>
      <div className="pmain">
        <b>{b.name}</b>
        <div className="cmeta">
          {bus} · {roleLabel(b)}
          {b.board.chip ? ` · ${buildFacts(b, bus, plan, undefined, props.canBitrate).chipLabel}` : ''}
        </div>
        <div className="pdesc">
          {s.st === 'done' ? (
            <>
              Now: <span className="hlname">Klipper {pi || 'from the Pi'}</span> (just flashed) on {bus}.
            </>
          ) : (
            <>
              Now: {nowLine(b)} → <span className="hlname">Klipper {pi || 'from the Pi'}</span>. {plan.why}
              {b.board.flashNote && <> {b.board.flashNote}</>}
            </>
          )}
        </div>
        <div className="bopts msel">
          <span className="pl">Talks over:</span>
          {/* Options that can't be used here are hidden, not greyed: the mode (or Mix switch) fixes the bus, and CAN only shows when the board and the Pi can do it. */}
          {(['USB', 'CAN'] as Bus[]).filter((v) => (b.want != null ? v === b.want : v === 'USB' || (canAvail && b.canT))).map((v) => {
            const tip =
              (b.want != null ? 'Set by Communication in Main controller (Mix: the board’s own USB / CAN switch in Main controller or Toolboards). ' : '') +
              (v === 'CAN' ? 'Talks to the Pi over the CAN bus. Katapult is installed with it, so later updates need no buttons.' : 'Talks to the Pi over its own USB cable. No Katapult.');
            return (
              <button key={v} className={`sz${bus === v ? ' on' : ''}`} disabled={locked} onClick={() => props.onLink(v)} data-tip={tip}>
                {v}
                {b.found === v && b.cur !== 'new' && b.onUsb !== false && <span style={{ opacity: 0.6, fontWeight: 500 }}> · found</span>}
              </button>
            );
          })}
        </div>
        {shown.length > 0 && (
          <div className="bopts msel">
            <span className="pl">How:</span>
            {shown.map((k) => (
              <button key={k} className={`sz${m === k ? ' on' : ''}`} disabled={locked} onClick={() => props.onMethod(k)} data-tip={METHOD_TIP[k]}>
                {METHOD_NAME[k]}
              </button>
            ))}
          </div>
        )}
        {s.st === 'done' && (
          <div className="fsum">
            <span className="okc">✓ Flashed:</span> built for {b.board.chip ? `${b.board.chip}` : 'this board'} · found again at its path · its Klipper version is checked once the printer is set up (Summary)
          </div>
        )}
      </div>
      <div className="pbadges">{badge}</div>
      {s.st === 'done' ? (
        <span className="ctag">Done</span>
      ) : (
        <button className={`btn sm${s.st === 'flash' || s.st === 'wait' || ((same || (b.cur !== 'new' && !b.now)) && s.st !== 'err') ? '' : ' primary'}`} disabled={!m || s.st === 'flash' || s.st === 'wait' || props.running} onClick={props.onFlash} data-tip={m ? undefined : plan.why}>
          {s.st === 'err' ? 'Try again' : same ? 'Flash again' : 'Flash'}
        </button>
      )}
      {s.st === 'wait' && m && <HowTo {...props} plan={plan} />}
      {(s.st === 'flash' || s.st === 'err') && <LiveTerminal className="flat" title={`${b.name} · flashing`} lines={s.log} live={s.st === 'flash'} />}
    </div>
  );
}

/** Generic steps when the board's definition has none (ours). */
const GENERIC: Record<'jumper' | 'buttons' | 'rp2040' | 'sd', { title: string; steps: string[]; after: string }> = {
  jumper: {
    title: 'Put the board into DFU mode (BOOT0 jumper)',
    steps: ['Turn the printer’s power off.', 'Put a jumper on the two BOOT0 pins.', 'Connect the board’s USB port to the Pi.', 'Turn the power on, or press RESET.'],
    after: 'After flashing: remove the BOOT0 jumper and press RESET, or the board starts in DFU mode again.',
  },
  buttons: {
    title: 'Put the board into DFU mode (BOOT + RESET buttons)',
    steps: ['Connect the board’s USB port to the Pi.', 'Press and hold BOOT.', 'Press and release RESET.', 'Release BOOT.'],
    after: 'After flashing it restarts by itself.',
  },
  rp2040: {
    title: 'Put the board into BOOT mode (RP2040)',
    steps: ['Unplug the board’s USB.', 'Press and hold BOOT.', 'Plug the USB into the Pi.', 'Release BOOT. It shows up as a drive called RPI-RP2.'],
    after: 'After flashing it restarts by itself.',
  },
  sd: {
    title: 'Flash from an SD card',
    steps: [
      'Put a micro-SD card (FAT32, up to 32 GB) in this computer and press Write firmware to card; it is saved as firmware.bin.',
      'Turn the printer’s power off and put the card in the board’s SD slot.',
      'Turn the power on and wait 30 seconds.',
      'Press Check now. When it worked, the file on the card is renamed FIRMWARE.CUR.',
    ],
    after: 'Take the card out afterwards.',
  },
};

function HowTo(props: FlashProps & { b: PrepBoard; s: FlashState; m?: Method; plan: ReturnType<typeof methodPlan>; onFound(): void; onCard(): void; onCheckCard(): void; onCancel(): void; onMethod(m: Method): void }) {
  const { b, m, s, plan } = props;
  const [img, setImg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    if (m !== 'sd' && b.board.dfu?.hasImage && b.board.path) void props.host.pi.dfuImage(props.address, b.board.path).then((u) => live && setImg(u), () => {});
    return () => {
      live = false;
    };
  }, [props.host, props.address, b, m]);
  const kind = m === 'sd' ? 'sd' : b.rp2040 ? 'rp2040' : b.board.dfu?.jumper ? 'jumper' : 'buttons';
  const g = GENERIC[kind];
  const own = m !== 'sd' && b.board.dfu?.steps.length ? b.board.dfu.steps : null;
  const title = own ? g.title.replace(/ \(.*\)$/, '') : g.title;
  const look = m === 'sd' ? (s.card ? 'Waiting for the board to come back after the card…' : 'Write the firmware to a card first.') : m === 'boot' ? 'Looking for a drive called RPI-RP2 on the Pi’s USB…' : 'Looking for a board in DFU mode on the Pi’s USB (STM32 0483:df11)…';
  return (
    <div className="howto">
      <div className="hpic">
        {img ? (
          <>
            <img className="dfuimg" src={img} alt={`Where BOOT and RESET are on the ${b.name}`} />
            <div className="hsrc">Picture and steps: our board library</div>
          </>
        ) : (
          <span className="hdraw" dangerouslySetInnerHTML={{ __html: boardDiagram(kind === 'sd' ? 'sd' : kind === 'jumper' ? 'jumper' : 'buttons') }} />
        )}
      </div>
      <div className="htext">
        <b>{title}</b>
        <ol>
          {(own ?? g.steps).map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ol>
        <div className="hafter">ⓘ&nbsp; {g.after}</div>
        <div className="hwait">
          <span className="spinner" />
          {look}
          <span className="acts">
            {m === 'sd' && <button className="btn sm" onClick={props.onCard}>Write firmware to card</button>}
            {m === 'sd' ? (
              <button className="btn sm" disabled={!s.card} onClick={props.onCheckCard}>Check now</button>
            ) : (
              <button className="btn sm" onClick={props.onFound} data-tip="Not needed: the Pi checks by itself every second and starts as soon as the board shows up.">Check now</button>
            )}
            <button className="btn sm ghost" onClick={props.onCancel}>Cancel</button>
          </span>
        </div>
        {m !== 'sd' && plan.methods.includes('sd') && (
          <div className="hint" style={{ marginTop: '.4rem' }}>
            Can’t get it into DFU mode?{' '}
            <button className="lnk" onClick={() => props.onMethod('sd')}>
              Use an SD card instead
            </button>
            .
          </div>
        )}
        {s.log.length > 0 && <pre className="flog">{s.log.join('\n')}</pre>}
      </div>
    </div>
  );
}

/** A board drawn with the BOOT0 jumper, the BOOT + RESET buttons or the SD slot (mock-up boardDiagram). */
function boardDiagram(kind: 'jumper' | 'buttons' | 'sd'): string {
  const g = 'var(--accent)';
  if (kind === 'sd')
    return `<svg viewBox="0 0 220 130"><rect x="6" y="10" width="208" height="110" rx="8" fill="#16301f" stroke="#2f6b47" stroke-width="2"/><rect x="150" y="80" width="64" height="30" rx="3" fill="#0d0f13" stroke="${g}" stroke-width="2.5" class="hot"/><text x="182" y="100" fill="${g}" font-size="11" text-anchor="middle" font-weight="700">SD slot</text><rect x="20" y="30" width="44" height="44" rx="3" fill="#0d0f13" stroke="#374151"/><text x="42" y="56" fill="#6b7280" font-size="9" text-anchor="middle">MCU</text><rect x="0" y="44" width="16" height="22" rx="2" fill="#9ca3af"/><text x="206" y="24" fill="#6b7280" font-size="8" text-anchor="end">diagram, not to scale</text></svg>`;
  const bt =
    kind === 'jumper'
      ? `<g class="hot"><rect x="140" y="40" width="34" height="18" rx="2" fill="#0d0f13" stroke="${g}" stroke-width="2.5"/><circle cx="150" cy="49" r="3" fill="${g}"/><circle cx="164" cy="49" r="3" fill="${g}"/></g><text x="157" y="74" fill="${g}" font-size="11" text-anchor="middle" font-weight="700">BOOT0</text><circle cx="185" cy="98" r="8" fill="#262b36" stroke="#4b5563" stroke-width="2"/><text x="185" y="120" fill="#9ca3af" font-size="9" text-anchor="middle">RESET</text>`
      : `<g class="hot"><circle cx="138" cy="52" r="10" fill="#262b36" stroke="${g}" stroke-width="2.5"/></g><text x="138" y="78" fill="${g}" font-size="11" text-anchor="middle" font-weight="700">BOOT</text><circle cx="186" cy="52" r="10" fill="#262b36" stroke="#9ca3af" stroke-width="2"/><text x="186" y="78" fill="#d1d5db" font-size="11" text-anchor="middle" font-weight="700">RESET</text>`;
  return `<svg viewBox="0 0 220 130"><rect x="6" y="10" width="208" height="110" rx="8" fill="#16301f" stroke="#2f6b47" stroke-width="2"/><rect x="24" y="34" width="44" height="44" rx="3" fill="#0d0f13" stroke="#374151"/><text x="46" y="60" fill="#6b7280" font-size="9" text-anchor="middle">MCU</text><rect x="90" y="96" width="34" height="24" rx="3" fill="#9ca3af"/><text x="107" y="90" fill="#d1d5db" font-size="9" text-anchor="middle">USB-C</text>${bt}<text x="206" y="24" fill="#6b7280" font-size="8" text-anchor="end">diagram, not to scale</text></svg>`;
}
