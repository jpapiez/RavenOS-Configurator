// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Step 5 · First boot & pairing: live progress while the Pi starts (PLAN A3).
//
// The app watches from outside: the name appears on the network → the Pi installs
// the picked pieces (option B, r3dtech-status.py on port 7130) → Moonraker answers
// → Klipper runs.

import { sameHost, type FoundPrinter, type InstallingPi } from './discovery.js';
import type { ConnectionSummary } from './moonraker.js';

export type StageId = 'network' | 'install' | 'moonraker' | 'klipper';
export type StageStatus = 'wait' | 'run' | 'done' | 'warn';

export interface Stage {
  id: StageId;
  label: string;
  status: StageStatus;
  detail: string;
  /** Seconds since watching started, when it finished. */
  at?: number;
}

export interface LogLine {
  t: number; // seconds since start
  text: string;
}

/** One piece the Pi installs on its first start (r3dtech-install.sh). Times are seconds since the Pi booted (its wall clock jumps at first-boot NTP sync). */
export interface InstallPiece {
  id: string;
  label: string;
  state: 'wait' | 'run' | 'done' | 'fail';
  start: number | null;
  end: number | null;
}

/** GET http://<pi>:7130/r3dtech/status */
export interface InstallStatus {
  state: 'running' | 'failed' | 'done';
  pieces: InstallPiece[];
  log: string[];
  /** Q365: the running (or failed) piece's own log lines, newest last, for the live terminal under its row. */
  current?: { id: string; lines: string[] };
  /** The Pi's clock when it answered (its times are compared with this, not the PC's clock). */
  now: number;
  /** The Pi's hostname (Q189: the network scan finds a Pi that is still installing by it). */
  hostname?: string;
  /** A2: before the first piece, the Pi is still waiting for its clock (time server) and the internet (github.com). `since` = Pi's clock. */
  waiting?: { clock: boolean; internet: boolean; since: number };
}

export const INSTALL_STATUS_PORT = 7130;

/** "Installing Klipper host MCU… 2 of 9" and the share done (0–1). */
export function installSummary(st: InstallStatus): { text: string; done: number; total: number; current?: InstallPiece } {
  const total = st.pieces.length;
  const done = st.pieces.filter((p) => p.state === 'done').length;
  const current = st.pieces.find((p) => p.state === 'run' || p.state === 'fail');
  const text =
    st.state === 'done'
      ? `All ${total} pieces installed`
      : st.state === 'failed'
        ? `${current?.label ?? 'A piece'} failed (${done} of ${total} done)`
        : current
          ? `Installing ${current.label}… ${done + 1} of ${total}`
          : st.waiting && !st.waiting.internet
            ? `The Pi has no internet yet… 0 of ${total}`
            : st.waiting
              ? `Waiting for the Pi’s clock… 0 of ${total}`
              : `Starting… 0 of ${total}`;
  return { text, done, total, current };
}

/** Seconds a piece took (or has been running, by the Pi's clock). */
export function pieceSecs(p: InstallPiece, now: number): number | undefined {
  if (p.start === null) return undefined;
  return Math.max(0, (p.end ?? now) - p.start);
}

export interface BootState {
  stages: Stage[];
  /** The Pi's install progress, once its status page answered. */
  install?: InstallStatus;
  log: LogLine[];
  /** The Moonraker we're talking to once found. */
  found?: FoundPrinter;
  ip?: string;
  /** True once all stages are done: the app can connect. */
  ready: boolean;
  /** A help text when something takes longer than it should. */
  hint?: string;
  /** Whether a LAN scan has run (it repeats every ~30 s until the Pi is found, Q189). */
  scanned: boolean;
}

export function initialBootState(name?: string): BootState {
  return {
    stages: [
      { id: 'network', label: 'On your network', status: 'run', detail: name ? `looking for ${name}.local…` : 'looking for the Pi…' },
      { id: 'install', label: 'Installing your pieces', status: 'wait', detail: 'the Pi installs what you picked in steps 1–5' },
      { id: 'moonraker', label: 'Moonraker answering', status: 'wait', detail: 'Mainsail’s API, on port 80 or 7125' },
      { id: 'klipper', label: 'Klipper running', status: 'wait', detail: 'the Klipper service on the Pi' },
    ],
    log: [],
    ready: false,
    scanned: false,
  };
}

/** What one round of looking saw. */
export interface Observation {
  /** IPs <name>.local resolved to (empty: not yet). */
  resolved?: string[];
  /** Moonraker that answered on one of those IPs, or on the address the user typed. */
  probe?: FoundPrinter | null;
  /** Result of a LAN scan, when one ran. */
  scan?: FoundPrinter[];
  /** Pis whose install page (port 7130) answered in that scan: still installing, no Moonraker yet (Q189). */
  scanInstalling?: InstallingPi[];
  /** The Pi's install status page: undefined = not asked, null = no answer. */
  install?: InstallStatus | null;
  /** A3: the static IP from step 5 answered with this printer's name (install page or Moonraker). */
  atStatic?: string;
}

/** Hints after this many seconds without progress (DESIGN §2 step 5). */
export const HINT_NOT_SEEN_S = 180;
export const HINT_NO_MOONRAKER_S = 300;

const NOT_SEEN_HINT =
  'Not seen on the network yet. Check the Pi has power (red light) and the drive is in. A first boot can take 3–5 minutes. ' +
  'Still nothing? Wrong Wi-Fi password or country, or a 5 GHz-only network, are the usual causes. Use “Find by IP” if you know its address.';
const INSTALL_FAILED_HINT =
  'A piece failed to install. The lines under “Show the install log” say why (often the internet dropped for a moment). Press Retry: the Pi starts again at that piece, nothing needs writing again.';
/** A2: seconds of waiting before the box explains it (the clock usually sets within a few seconds). */
export const HINT_WAITING_S = 15;
const NO_INTERNET_HINT =
  'The Pi is on your network but can’t reach the internet (github.com not found). It needs it to download Klipper, Moonraker and Mainsail. ' +
  'Check that your router has internet; on Wi-Fi, that the Pi joined the right network. The Pi keeps trying for 3 minutes; if it still has none, the install stops and Retry starts it again.';
const NO_CLOCK_HINT =
  'The Pi reaches the internet but hasn’t set its clock yet. Downloads fail while the clock is wrong. This normally takes under a minute; ' +
  'if it stays here, your network may block time servers (port 123).';
const NO_MOONRAKER_HINT =
  'The Pi is on the network but Moonraker isn’t answering yet. The first boot finishes its setup before starting Klipper and Moonraker; give it a few more minutes.';

/** Apply one observation. Pure: returns a new state. */
export function stepBoot(prev: BootState, obs: Observation, t: number, name?: string): BootState {
  const s: BootState = { ...prev, stages: prev.stages.map((x) => ({ ...x })), log: [...prev.log] };
  const st = (id: StageId) => s.stages.find((x) => x.id === id)!;
  const log = (text: string) => s.log.push({ t: Math.round(t), text });
  const finish = (id: StageId, detail: string, status: StageStatus = 'done') => {
    const g = st(id);
    if (g.status === 'done' && g.detail === detail) return;
    if (g.status !== 'done') g.at = Math.round(t);
    g.status = status;
    g.detail = detail;
  };

  if (obs.scan) {
    s.scanned = true;
    const inst = obs.scanInstalling ?? [];
    const names = (l: { hostname?: string; ip: string }[]) => l.map((f) => f.hostname ?? f.ip).join(', ');
    log(
      `network scan: ${obs.scan.length} Moonraker${obs.scan.length === 1 ? '' : 's'} found${obs.scan.length ? ' (' + names(obs.scan) + ')' : ''}` +
        (inst.length ? `, ${inst.length} Pi${inst.length === 1 ? '' : 's'} installing (${names(inst)})` : ''),
    );
  }

  // 1. On the network: the name resolves, or the scan found a host with our name (Moonraker, or still installing).
  const byScan = name ? obs.scan?.find((f) => sameHost(f.hostname, name)) : undefined;
  const byInstall = name && !byScan ? obs.scanInstalling?.find((f) => sameHost(f.hostname, name)) : undefined;
  const ip = obs.resolved?.[0] ?? obs.atStatic ?? byScan?.ip ?? byInstall?.ip ?? (obs.probe ? obs.probe.ip : undefined);
  if (ip && !s.ip) {
    s.ip = ip;
    log(obs.resolved?.length ? `${name}.local → ${ip}` : obs.atStatic ? `found at its static IP ${ip}` : `found at ${ip}`);
  }
  if (s.ip) finish('network', [name ? `${name}.local` : undefined, s.ip].filter(Boolean).join(' · '));

  // 2. The Pi installs the picked pieces (option B).
  if (obs.install) {
    const prevState = s.install?.state;
    const prevRun = s.install?.pieces.find((x) => x.state === 'run')?.id;
    s.install = obs.install;
    const sum = installSummary(obs.install);
    const run = obs.install.pieces.find((x) => x.state === 'run');
    if (!prevState) log(`install status page answering: ${sum.total} pieces`);
    const wasNoNet = prev.install?.waiting && !prev.install.waiting.internet;
    if (obs.install.waiting && !obs.install.waiting.internet && !wasNoNet) log('the Pi has no internet yet (github.com not found)');
    if (run && run.id !== prevRun) log(`installing ${run.label}`);
    if (obs.install.state === 'done') {
      if (prevState !== 'done') log('all pieces installed');
      finish('install', sum.text);
    } else if (obs.install.state === 'failed') {
      if (prevState !== 'failed') log(sum.text);
      const g = st('install');
      g.status = 'warn';
      g.detail = sum.text;
    } else {
      const g = st('install');
      g.status = 'run';
      g.detail = sum.text;
    }
  } else if (s.ip && st('install').status === 'wait') {
    st('install').status = 'run';
    st('install').detail = 'waiting for the Pi’s install progress (port 7130)…';
  }

  // 3. Moonraker answering.
  const p = obs.probe ?? byScan ?? null;
  // No status page but Moonraker answers: installed before (or already cleaned up), nothing to wait for.
  if (p && st('install').status !== 'done' && !s.install) finish('install', 'already installed');
  if (p) {
    if (!s.found) log(`Moonraker ${p.moonrakerVersion} answering at ${p.address}`);
    s.found = p;
    if (p.needsKey) finish('moonraker', 'answering, but it wants an API key (pairing or Find by IP with a key)', 'warn');
    else finish('moonraker', `Moonraker ${p.moonrakerVersion} · ${p.address.replace(/^http:\/\//, '')}`);
    if (st('klipper').status === 'wait') st('klipper').status = 'run';
  } else if (s.ip && st('moonraker').status === 'wait' && st('install').status === 'done') {
    st('moonraker').status = 'run';
    st('moonraker').detail = 'waiting for Moonraker on port 80 / 7125…';
  }

  // 4. Klipper running: the service is up and Moonraker talks to it, whatever its state.
  if (p && !p.needsKey) {
    const k = p.klippyState;
    if (k === 'disconnected') {
      st('klipper').detail = 'waiting for the Klipper service…';
    } else {
      const prevK = st('klipper').status;
      finish(
        'klipper',
        k === 'ready'
          ? 'Klipper is ready'
          : k === 'startup'
            ? 'Klipper is starting'
            : 'running; it reports an error, normal until the hardware is configured (step 7)',
      );
      if (prevK !== 'done') log(`Klipper ${k}`);
    }
  }

  s.ready = s.stages.every((x) => x.status === 'done');
  const installing = !!s.install && s.install.state === 'running';
  const w = installing ? s.install!.waiting : undefined;
  s.hint = s.ready
    ? undefined
    : s.install?.state === 'failed'
      ? INSTALL_FAILED_HINT
      : w && s.install!.now - w.since >= HINT_WAITING_S
        ? (w.internet ? NO_CLOCK_HINT : NO_INTERNET_HINT)
        : !s.ip && t >= HINT_NOT_SEEN_S
        ? NOT_SEEN_HINT
        : s.ip && !s.found && !installing && t >= HINT_NO_MOONRAKER_S
          ? NO_MOONRAKER_HINT
          : undefined;
  return s;
}

/** Network access the watcher needs; the desktop app passes IPC calls, tests pass fakes. */
export interface BootDeps {
  resolve(name: string): Promise<string[]>;
  probe(host: string): Promise<FoundPrinter | null>;
  scan(): Promise<FoundPrinter[]>;
  /** Scan for install pages (port 7130) alongside the Moonraker scan (Q189); missing = not asked. */
  scanInstalling?(): Promise<InstallingPi[]>;
  /** The Pi's install status page (option B); missing = not asked. */
  installStatus?(host: string): Promise<InstallStatus | null>;
}

export interface WatchOptions {
  /** The printer name from the Builder (hostname), if known. */
  name?: string;
  /** An address typed in "Find by IP"; skips the name lookup. */
  address?: string;
  /** A3: the static IP set in step 5 (no /prefix). Tried when the name doesn't resolve; only taken when the Pi there gives `name`. */
  staticIp?: string;
  intervalMs?: number;
  /** Run a LAN scan after this long without finding the name (default 10 s; a scan takes ~3 s). */
  scanAfterMs?: number;
  /** Scan again this often until the Pi is found (default 30 s, Q189). */
  rescanMs?: number;
  signal?: AbortSignal;
  onUpdate(state: BootState): void;
  /** Injected for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A3: is our Pi at the static IP? Only when it gives the printer's name: another device may hold that address (Q298). */
async function atStaticIp(deps: BootDeps, ip: string, name: string): Promise<string | undefined> {
  const inst = deps.installStatus ? await deps.installStatus(ip).catch(() => null) : null;
  if (inst?.hostname) return sameHost(inst.hostname, name) ? ip : undefined;
  const p = await deps.probe(ip).catch(() => null);
  return p && sameHost(p.hostname, name) ? ip : undefined;
}

/** Look every few seconds until the Pi is ready or the signal aborts. Resolves with the last state. */
export async function watchFirstBoot(deps: BootDeps, opts: WatchOptions): Promise<BootState> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();
  const interval = opts.intervalMs ?? 3000;
  const scanAfter = opts.scanAfterMs ?? 10_000;
  const rescan = opts.rescanMs ?? 30_000;
  let lastScan: number | undefined;
  let state = initialBootState(opts.address ? undefined : opts.name);
  if (opts.address) state.stages[0]!.detail = `checking ${opts.address}…`;
  opts.onUpdate(state);

  while (!opts.signal?.aborted) {
    const t = (now() - start) / 1000;
    const obs: Observation = {};
    try {
      if (opts.address) {
        if (deps.installStatus && state.install?.state !== 'done') obs.install = await deps.installStatus(opts.address).catch(() => null);
        if (!obs.install || obs.install.state === 'done') obs.probe = await deps.probe(opts.address);
      } else {
        const host = state.ip ?? undefined;
        // mDNS first; many routers also register the DHCP hostname, so the plain name is the second try.
        if (!host && opts.name) {
          obs.resolved = await deps.resolve(`${opts.name}.local`).catch(() => []);
          if (!obs.resolved.length) obs.resolved = await deps.resolve(opts.name).catch(() => []);
          if (!obs.resolved.length && opts.staticIp) obs.atStatic = await atStaticIp(deps, opts.staticIp, opts.name);
        }
        const target = host ?? obs.resolved?.[0] ?? obs.atStatic;
        if (target) {
          // While the Pi installs, ask its status page; Moonraker only answers once that's done.
          if (deps.installStatus && state.install?.state !== 'done') obs.install = await deps.installStatus(target).catch(() => null);
          if (!obs.install || obs.install.state === 'done') obs.probe = await deps.probe(target);
        }
        else if (lastScan === undefined ? now() - start >= scanAfter || !opts.name : opts.name && now() - lastScan >= rescan) {
          lastScan = now();
          const [found, installing] = await Promise.all([deps.scan(), deps.scanInstalling?.().catch(() => []) ?? Promise.resolve([])]);
          obs.scan = found;
          obs.scanInstalling = installing;
        }
      }
    } catch {
      /* one failed round is not an error; try again */
    }
    if (opts.signal?.aborted) break;
    state = stepBoot(state, obs, t, opts.address ? undefined : opts.name);
    opts.onUpdate(state);
    if (state.ready) break;
    // Q365: the live terminal under the installing piece needs its lines about every second
    await sleep(state.install?.state === 'running' ? Math.min(interval, 1000) : interval);
  }
  return state;
}

// ---- Checks on the "Connected to" card ---------------------------------------------

export interface Check {
  id: 'moonraker' | 'clock' | 'update_manager' | 'disk' | 'internet';
  label: string;
  status: 'ok' | 'warn' | 'fail' | 'later';
  detail: string;
}

/** Clock off by more than this breaks TLS (downloads, updates). */
export const CLOCK_TOLERANCE_MS = 60_000;
/** Less free space than this is a warning (updates + backups need room). */
export const LOW_DISK_BYTES = 2e9;

export function connectionChecks(summary: ConnectionSummary, clockOffsetMs: number | undefined): Check[] {
  const checks: Check[] = [
    {
      id: 'moonraker',
      label: 'Moonraker answers',
      status: summary.failedComponents.length ? 'warn' : 'ok',
      detail: summary.failedComponents.length ? `failed to load: ${summary.failedComponents.join(', ')}` : summary.moonrakerVersion,
    },
  ];
  if (clockOffsetMs === undefined) checks.push({ id: 'clock', label: 'Clock set', status: 'warn', detail: 'couldn’t read the Pi’s time' });
  else {
    const off = Math.abs(clockOffsetMs);
    checks.push({
      id: 'clock',
      label: 'Clock set',
      status: off <= CLOCK_TOLERANCE_MS ? 'ok' : 'fail',
      detail: off <= CLOCK_TOLERANCE_MS ? 'matches this computer' : `${fmtOffset(clockOffsetMs)} off: downloads and updates will fail until the Pi gets the time (it needs internet for that)`,
    });
  }
  checks.push({
    id: 'update_manager',
    label: 'Update manager',
    status: summary.updateManager ? 'ok' : 'warn',
    detail: summary.updateManager ? 'on: step 6 can check updates' : 'off: moonraker.conf has no [update_manager]; step 6 can’t check updates',
  });
  if (summary.diskFree !== undefined)
    checks.push({
      id: 'disk',
      label: 'Free space',
      status: summary.diskFree >= LOW_DISK_BYTES ? 'ok' : 'warn',
      // Q312: with the drive split known, one number only (the Storage row explains the rest)
      detail: summary.storage?.data
        ? `${fmtBytes(summary.diskFree)} free for your printer files`
        : `${fmtBytes(summary.diskFree)} free${summary.diskTotal ? ' of ' + fmtBytes(summary.diskTotal) : ''}`,
    });
  checks.push({ id: 'internet', label: 'Internet', status: 'later', detail: 'checked in step 6, when Moonraker looks for updates' });
  return checks;
}

export function fmtBytes(n: number): string {
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)} TB`;
  if (n >= 1e9) return `${Math.round(n / 1e9)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.round(n / 1e3)} kB`;
}

function fmtOffset(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  const txt = s >= 86400 ? `${Math.round(s / 86400)} days` : s >= 3600 ? `${Math.round(s / 3600)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`;
  return `${txt} ${ms < 0 ? 'behind' : 'ahead'}`;
}

/** "2:10" for the time column. */
export function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
