// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_PRINTER_FILE,
  HINT_NOT_SEEN_S,
  MoonrakerClient,
  checkAddress,
  connectionChecks,
  fmtElapsed,
  initialBootState,
  isValidPrinterName,
  parsePrinterFile,
  parseStorage,
  probeHost,
  probeInstallPage,
  scanInstallPages,
  removePrinter,
  sameHost,
  scanHosts,
  scanTargets,
  splitHostPort,
  stepBoot,
  upsertPrinter,
  watchFirstBoot,
  type BootDeps,
  type BootState,
  type ConnectionSummary,
  type FoundPrinter,
  type InstallPiece,
  type InstallStatus,
  installSummary,
  pieceSecs,
} from '../src/index.js';
import { startFakeMoonraker } from './fake-moonraker.js';

const pi = (over: Partial<FoundPrinter> = {}): FoundPrinter => ({
  address: 'http://192.168.0.44',
  ip: '192.168.0.44',
  hostname: 'kitchen-v4',
  moonrakerVersion: 'v0.11.0',
  klippyState: 'ready',
  ...over,
});

describe('addresses and names (A3)', () => {
  it('splits host and port from what people type', () => {
    expect(splitHostPort('192.168.0.40')).toEqual({ ip: '192.168.0.40', port: undefined });
    expect(splitHostPort(' http://Bench.local:7125/ ')).toEqual({ ip: 'bench.local', port: 7125 });
  });

  it('checks "Find by IP" input with a reason', () => {
    expect(checkAddress('192.168.0.40')).toBeNull();
    expect(checkAddress('ratrig300.local')).toBeNull();
    expect(checkAddress('192.168.0.40:7125')).toBeNull();
    expect(checkAddress('')).toContain('IP address or name');
    expect(checkAddress('192.168.0.400')).toBe('That isn’t a valid IP address');
    expect(checkAddress('192.168.1')).toBe('That isn’t a valid IP address');
    expect(checkAddress('my pi')).toContain('letters, digits');
    expect(checkAddress('pi.local:99999')).toContain('port');
  });

  it('follows the Builder name rule and compares hostnames loosely', () => {
    expect(isValidPrinterName('kitchen-v4')).toBe(true);
    expect(isValidPrinterName('Kitchen')).toBe(false);
    expect(isValidPrinterName('-pi')).toBe(false);
    expect(sameHost('Bench-Pi5.local', 'bench-pi5')).toBe(true);
    expect(sameHost('a', undefined)).toBe(false);
  });
});

describe('LAN scan (A3)', () => {
  it('scans the /24 around each private address, not the PC itself or virtual nets', () => {
    const t = scanTargets([
      { address: '192.168.0.2', netmask: '255.255.255.0', family: 'IPv4', internal: false },
      { address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true },
      { address: '172.17.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false },
      { address: '172.19.0.1', netmask: '255.255.0.0', family: 'IPv4', internal: false, iface: 'br-8317e1e2ee48' }, // Docker network
      { address: '192.168.122.1', netmask: '255.255.255.0', family: 'IPv4', internal: false, iface: 'virbr0' }, // VM bridge
      { address: '10.1.2.3', netmask: '255.255.0.0', family: 4, internal: false }, // /16 capped to /24
      { address: '203.0.113.5', netmask: '255.255.255.0', family: 'IPv4', internal: false }, // public
      { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', internal: false },
    ]);
    expect(t).toHaveLength(253 + 253);
    expect(t).toContain('192.168.0.1');
    expect(t).toContain('192.168.0.254');
    expect(t).not.toContain('192.168.0.2');
    expect(t).not.toContain('192.168.0.255');
    expect(t).toContain('10.1.2.200');
    expect(t).not.toContain('10.1.3.1');
  });

  it('probes with limited concurrency and returns finds sorted by IP', async () => {
    let inFlight = 0;
    let most = 0;
    const seen: string[] = [];
    const found = await scanHosts(['10.0.0.9', '10.0.0.10', '10.0.0.2', '10.0.0.3'], {
      concurrency: 2,
      onFound: (p) => seen.push(p.ip),
      probe: async (h) => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return h === '10.0.0.3' ? null : pi({ ip: h, address: `http://${h}` });
      },
    });
    expect(most).toBe(2);
    expect(found.map((f) => f.ip)).toEqual(['10.0.0.2', '10.0.0.9', '10.0.0.10']);
    expect(seen.sort()).toEqual(['10.0.0.10', '10.0.0.2', '10.0.0.9']);
  });
});

describe('probe against a fake Moonraker (A3)', () => {
  let fake: Awaited<ReturnType<typeof startFakeMoonraker>>;
  beforeEach(async () => (fake = await startFakeMoonraker()));
  afterEach(() => fake.close());

  it('finds Moonraker on an explicit port and reports its hostname', async () => {
    const port = Number(new URL(fake.url).port);
    const p = await probeHost(`127.0.0.1:${port}`, { apiKey: 'secret-key' });
    expect(p).toMatchObject({ ip: '127.0.0.1', hostname: 'bench-pi5', klippyState: 'ready', moonrakerVersion: 'v0.10.0-5' });
  });

  it('marks a Moonraker that wants a key', async () => {
    const port = Number(new URL(fake.url).port);
    expect(await probeHost(`127.0.0.1:${port}`)).toMatchObject({ needsKey: true });
  });

  it('returns null where nothing answers', async () => {
    const port = Number(new URL(fake.url).port);
    await fake.close();
    expect(await probeHost(`127.0.0.1:${port}`, { timeoutMs: 300 })).toBeNull();
    fake = await startFakeMoonraker();
  });

  it('reads the clock offset from the Date header', async () => {
    const mr = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key' });
    expect(Math.abs((await mr.clockOffsetMs())!)).toBeLessThan(2000);
    // a PC clock one hour ahead → Pi looks one hour behind
    const off = await mr.clockOffsetMs(() => Date.now() + 3_600_000);
    expect(off!).toBeLessThan(-3_590_000);
  });
});

describe('first-boot progress (A3)', () => {
  it('starts looking for <name>.local', () => {
    const s = initialBootState('kitchen-v4');
    expect(s.stages.map((x) => [x.id, x.status])).toEqual([
      ['network', 'run'],
      ['install', 'wait'],
      ['moonraker', 'wait'],
      ['klipper', 'wait'],
    ]);
    expect(s.stages[0]!.detail).toBe('looking for kitchen-v4.local…');
  });

  it('walks network → Moonraker → Klipper with times and a log', () => {
    let s = initialBootState('kitchen-v4');
    s = stepBoot(s, { resolved: [] }, 10, 'kitchen-v4');
    expect(s.stages[0]!.status).toBe('run');
    s = stepBoot(s, { resolved: ['192.168.0.44'], probe: null }, 48, 'kitchen-v4');
    expect(s.stages[0]).toMatchObject({ status: 'done', at: 48, detail: 'kitchen-v4.local · 192.168.0.44' });
    // Moonraker waits until the install is done (option B)
    expect(s.stages[2]).toMatchObject({ status: 'wait' });
    s = stepBoot(s, { probe: pi({ klippyState: 'disconnected' }) }, 120, 'kitchen-v4');
    expect(s.stages[1]).toMatchObject({ status: 'done', detail: 'already installed' });
    expect(s.stages[2]).toMatchObject({ status: 'done', at: 120 });
    expect(s.stages[3]).toMatchObject({ status: 'run', detail: 'waiting for the Klipper service…' });
    expect(s.ready).toBe(false);
    s = stepBoot(s, { probe: pi() }, 130, 'kitchen-v4');
    expect(s.stages[3]).toMatchObject({ status: 'done', at: 130, detail: 'Klipper is ready' });
    expect(s.ready).toBe(true);
    expect(s.log.map((l) => l.text)).toEqual(['kitchen-v4.local → 192.168.0.44', 'Moonraker v0.11.0 answering at http://192.168.0.44', 'Klipper ready']);
  });

  it('treats a Klipper error as running (normal before step 7)', () => {
    const s = stepBoot(initialBootState(), { probe: pi({ klippyState: 'error' }) }, 5);
    expect(s.ready).toBe(true);
    expect(s.stages[3]!.detail).toContain('normal until the hardware is configured');
  });

  it('warns when Moonraker wants a key, and is not ready', () => {
    const s = stepBoot(initialBootState(), { probe: pi({ needsKey: true }) }, 5);
    expect(s.stages[2]!.status).toBe('warn');
    expect(s.ready).toBe(false);
  });

  it('shows the Pi installing its pieces, a failed piece, then done (option B)', () => {
    const piece = (id: string, label: string, state: InstallPiece['state'], start: number | null = null, end: number | null = null): InstallPiece => ({ id, label, state, start, end });
    const st = (state: InstallStatus['state'], pieces: InstallPiece[]): InstallStatus => ({ state, pieces, log: ['[10:00:00] hello'], now: 1000 });
    let s = stepBoot(initialBootState('kitchen-v4'), { resolved: ['192.168.0.44'], install: null }, 40, 'kitchen-v4');
    expect(s.stages[1]).toMatchObject({ status: 'run', detail: 'waiting for the Pi’s install progress (port 7130)…' });
    const running = st('running', [piece('system', 'System packages', 'done', 100, 400), piece('klipper', 'Klipper host MCU', 'run', 400), piece('finish', 'Start everything + check', 'wait')]);
    s = stepBoot(s, { install: running }, 400, 'kitchen-v4');
    expect(s.stages[1]).toMatchObject({ status: 'run', detail: 'Installing Klipper host MCU… 2 of 3' });
    expect(installSummary(running)).toMatchObject({ done: 1, total: 3 });
    expect(pieceSecs(running.pieces[0]!, 1000)).toBe(300);
    expect(pieceSecs(running.pieces[1]!, 1000)).toBe(600);
    // installing for 10 minutes is no reason for the "Moonraker isn't answering" hint
    expect(stepBoot(s, { install: running }, 900, 'kitchen-v4').hint).toBeUndefined();
    const failed = st('failed', [running.pieces[0]!, piece('klipper', 'Klipper host MCU', 'fail', 400, 500), running.pieces[2]!]);
    s = stepBoot(s, { install: failed }, 500, 'kitchen-v4');
    expect(s.stages[1]).toMatchObject({ status: 'warn', detail: 'Klipper host MCU failed (1 of 3 done)' });
    expect(s.hint).toContain('Press Retry');
    expect(s.ready).toBe(false);
    const done = st('done', [running.pieces[0]!, piece('klipper', 'Klipper host MCU', 'done', 600, 900), piece('finish', 'Start everything + check', 'done', 900, 960)]);
    s = stepBoot(s, { install: done, probe: pi() }, 980, 'kitchen-v4');
    expect(s.stages[1]).toMatchObject({ status: 'done', detail: 'All 3 pieces installed' });
    expect(s.ready).toBe(true);
    expect(s.log.map((l) => l.text)).toContain('installing Klipper host MCU');
    expect(s.log.map((l) => l.text)).toContain('all pieces installed');
  });

  it('A2: says the Pi has no internet (or no clock yet) instead of a silent "Starting…"', () => {
    const pieces: InstallPiece[] = [{ id: 'system', label: 'System packages', state: 'wait', start: null, end: null }];
    const st = (waiting: InstallStatus['waiting'], now: number): InstallStatus => ({ state: 'running', pieces, log: [], now, waiting });
    let s = stepBoot(initialBootState('kitchen-v4'), { resolved: ['192.168.0.44'], install: st({ clock: false, internet: false, since: 100 }, 105) }, 40, 'kitchen-v4');
    expect(s.stages[1]!.detail).toBe('The Pi has no internet yet… 0 of 1');
    expect(s.hint).toBeUndefined(); // the first seconds are normal
    expect(s.log.filter((l) => /no internet/.test(l.text))).toHaveLength(1);
    s = stepBoot(s, { install: st({ clock: false, internet: false, since: 100 }, 120) }, 55, 'kitchen-v4');
    expect(s.hint).toMatch(/can’t reach the internet/);
    expect(s.log.filter((l) => /no internet/.test(l.text))).toHaveLength(1); // logged once
    s = stepBoot(s, { install: st({ clock: false, internet: true, since: 100 }, 125) }, 60, 'kitchen-v4');
    expect(s.stages[1]!.detail).toBe('Waiting for the Pi’s clock… 0 of 1');
    expect(s.hint).toMatch(/hasn’t set its clock/);
    s = stepBoot(s, { install: st(undefined, 130) }, 65, 'kitchen-v4');
    expect(s.stages[1]!.detail).toBe('Starting… 0 of 1');
    expect(s.hint).toBeUndefined();
  });

  it('finds the Pi by name in a scan when mDNS fails', () => {
    const s = stepBoot(initialBootState('kitchen-v4'), { resolved: [], scan: [pi({ ip: '192.168.0.9', hostname: 'other' }), pi()] }, 25, 'kitchen-v4');
    expect(s.scanned).toBe(true);
    expect(s.ip).toBe('192.168.0.44');
    expect(s.ready).toBe(true);
    expect(s.log[0]!.text).toBe('network scan: 2 Moonrakers found (other, kitchen-v4)');
  });

  it('finds a Pi that is still installing by the name its install page gives (Q189)', () => {
    const s = stepBoot(
      initialBootState('kitchen-v4'),
      { resolved: [], scan: [pi({ ip: '192.168.0.9', hostname: 'other' })], scanInstalling: [{ ip: '192.168.0.19', hostname: 'kitchen-v4' }] },
      40,
      'kitchen-v4',
    );
    expect(s.ip).toBe('192.168.0.19');
    expect(s.stages[0]!.status).toBe('done');
    expect(s.stages[1]!.status).toBe('run');
    expect(s.found).toBeUndefined();
    expect(s.log[0]!.text).toBe('network scan: 1 Moonraker found (other), 1 Pi installing (kitchen-v4)');
  });

  it('shows a hint after 3 minutes without the Pi', () => {
    expect(stepBoot(initialBootState('x'), { resolved: [] }, HINT_NOT_SEEN_S - 1, 'x').hint).toBeUndefined();
    expect(stepBoot(initialBootState('x'), { resolved: [] }, HINT_NOT_SEEN_S, 'x').hint).toContain('Not seen on the network yet');
  });
});

describe('watchFirstBoot loop (A3)', () => {
  const fakeClock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it('resolves the name, probes until Klipper runs, then stops', async () => {
    let resolves = 0;
    let probes = 0;
    const deps: BootDeps = {
      // counts .local lookups only; the plain-name second try never answers here
      resolve: async (n) => (n.endsWith('.local') && ++resolves >= 3 ? ['192.168.0.44'] : []),
      // 1st probe: nothing yet, 2nd: Moonraker without Klipper, 3rd: ready
      probe: async () => (++probes >= 3 ? pi() : probes === 2 ? pi({ klippyState: 'disconnected' }) : null),
      scan: async () => [],
    };
    const states: BootState[] = [];
    const clock = fakeClock();
    const end = await watchFirstBoot(deps, { name: 'kitchen-v4', onUpdate: (s) => states.push(s), ...clock, scanAfterMs: 60_000 });
    expect(end.ready).toBe(true);
    expect([resolves, probes]).toEqual([3, 3]);
    expect(states).toHaveLength(1 + 5);
    expect(end.found?.hostname).toBe('kitchen-v4');
    expect(states.at(-1)).toBe(end);
  });

  it('tries the plain name (router DNS) when <name>.local fails', async () => {
    const asked: string[] = [];
    const deps: BootDeps = {
      resolve: async (n) => (asked.push(n), n === 'kitchen-v4' ? ['192.168.0.44'] : []),
      probe: async () => pi(),
      scan: async () => [],
    };
    const end = await watchFirstBoot(deps, { name: 'kitchen-v4', onUpdate: () => {}, ...fakeClock() });
    expect(asked).toEqual(['kitchen-v4.local', 'kitchen-v4']);
    expect(end.ready).toBe(true);
  });

  it('A3: finds the Pi at its static IP when the name doesn’t resolve, only if it gives our name', async () => {
    const deps = (hostname: string): BootDeps => ({
      resolve: async () => [],
      probe: async (h) => (h === '192.168.0.63' ? pi({ ip: '192.168.0.63', hostname }) : null),
      scan: async () => [],
      installStatus: async (h) => (h === '192.168.0.63' ? { state: 'done', pieces: [], log: [], now: 1, hostname } : null),
    });
    const ours = await watchFirstBoot(deps('kitchen-v4'), { name: 'kitchen-v4', staticIp: '192.168.0.63', onUpdate: () => {}, ...fakeClock(), scanAfterMs: 60_000 });
    expect(ours.ready).toBe(true);
    expect(ours.ip).toBe('192.168.0.63');
    expect(ours.log.map((l) => l.text)).toContain('found at its static IP 192.168.0.63');
    // another device holds the address (the test bench on .63, 2026-12-11): not taken
    const ac = new AbortController();
    const clock = fakeClock();
    let rounds = 0;
    const other = await watchFirstBoot(deps('r3dtech-testbench'), { name: 'kitchen-v4', staticIp: '192.168.0.63', signal: ac.signal, onUpdate: () => ++rounds > 5 && ac.abort(), ...clock, scanAfterMs: 600_000 });
    expect(other.ip).toBeUndefined();
  });

  it('runs one LAN scan after scanAfterMs when the name never resolves', async () => {
    let scans = 0;
    const deps: BootDeps = {
      resolve: async () => [],
      probe: async () => pi(),
      scan: async () => (scans++, [pi()]),
    };
    const end = await watchFirstBoot(deps, { name: 'kitchen-v4', onUpdate: () => {}, ...fakeClock(), intervalMs: 3000, scanAfterMs: 9000 });
    expect(scans).toBe(1);
    expect(end.ready).toBe(true);
  });

  it('scans again every 30 s until found, then follows the installing Pi (Q189)', async () => {
    let scans = 0;
    const asked: string[] = [];
    const deps: BootDeps = {
      resolve: async () => [],
      probe: async () => pi({ ip: '192.168.0.19', address: 'http://192.168.0.19' }),
      scan: async () => (scans++, []),
      // the Pi only shows up on the third scan
      scanInstalling: async () => (scans >= 3 ? [{ ip: '192.168.0.19', hostname: 'kitchen-v4' }] : []),
      installStatus: async (h) => (asked.push(h), { state: 'done', pieces: [], log: [], now: 1 }),
    };
    const end = await watchFirstBoot(deps, { name: 'kitchen-v4', onUpdate: () => {}, ...fakeClock(), intervalMs: 3000, scanAfterMs: 9000, rescanMs: 30_000 });
    expect(scans).toBe(3);
    expect(asked[0]).toBe('192.168.0.19');
    expect(end.ready).toBe(true);
  });

  it('uses a typed address directly and stops when aborted', async () => {
    const ac = new AbortController();
    let probes = 0;
    const deps: BootDeps = {
      resolve: async () => {
        throw new Error('should not resolve');
      },
      probe: async (h) => {
        expect(h).toBe('192.168.0.40');
        if (++probes === 3) ac.abort();
        return null;
      },
      scan: async () => [],
    };
    const end = await watchFirstBoot(deps, { address: '192.168.0.40', onUpdate: () => {}, signal: ac.signal, ...fakeClock() });
    expect(probes).toBe(3);
    expect(end.ready).toBe(false);
  });
});

describe('connection checks (A3)', () => {
  const summary: ConnectionSummary = {
    address: 'http://192.168.0.40',
    moonrakerVersion: 'v0.11.0',
    klippyState: 'ready',
    failedComponents: [],
    warnings: [],
    updateManager: false,
    diskFree: 228e9,
    diskTotal: 252e9,
  };

  it('passes a good Pi and flags the missing update manager', () => {
    const c = Object.fromEntries(connectionChecks(summary, 500).map((x) => [x.id, x]));
    expect(c.moonraker!.status).toBe('ok');
    expect(c.clock!.status).toBe('ok');
    expect(c.update_manager!.status).toBe('warn');
    expect(c.disk).toMatchObject({ status: 'ok', detail: '228 GB free of 252 GB' });
    expect(c.internet!.status).toBe('later');
  });

  it('fails a wrong clock with how far off it is', () => {
    const clock = connectionChecks(summary, -3 * 86400_000).find((x) => x.id === 'clock')!;
    expect(clock.status).toBe('fail');
    expect(clock.detail).toMatch(/^3 days behind/);
  });

  it('formats the time column', () => {
    expect(fmtElapsed(130)).toBe('2:10');
    expect(fmtElapsed(5)).toBe('0:05');
  });
});

describe('paired printers (A3)', () => {
  const t0 = new Date('2026-12-05T01:00:00Z');
  const t1 = new Date('2026-12-05T02:00:00Z');

  it('adds a printer, keeps its id when the address changes', () => {
    let { file, printer } = upsertPrinter(EMPTY_PRINTER_FILE, { name: 'Bench-Pi5', address: 'http://192.168.0.40', piModel: 'Raspberry Pi 5' }, t0);
    expect(printer).toMatchObject({ id: 'bench-pi5', name: 'bench-pi5', pairedAt: t0.toISOString() });
    ({ file, printer } = upsertPrinter(file, { name: 'bench-pi5', address: 'http://192.168.0.41' }, t1));
    expect(file.printers).toHaveLength(1);
    expect(printer).toMatchObject({ id: 'bench-pi5', address: 'http://192.168.0.41', pairedAt: t0.toISOString(), lastSeen: t1.toISOString(), piModel: 'Raspberry Pi 5' });
  });

  it('gives a different Pi with the same name its own id', () => {
    let { file } = upsertPrinter(EMPTY_PRINTER_FILE, { name: 'ratos', address: 'http://a', piModel: 'Raspberry Pi 4' }, t0);
    ({ file } = upsertPrinter(file, { name: 'ratos', address: 'http://b', piModel: 'Raspberry Pi 5' }, t0));
    expect(file.printers.map((p) => p.id)).toEqual(['ratos', 'ratos-2']);
    expect(removePrinter(file, 'ratos').printers.map((p) => p.id)).toEqual(['ratos-2']);
  });

  it('reads a broken file as empty', () => {
    expect(parsePrinterFile(null).printers).toEqual([]);
    expect(parsePrinterFile({ version: 2, printers: [] }).printers).toEqual([]);
    expect(parsePrinterFile({ version: 1, printers: [{ id: 'a', name: 'a', address: 'x' }, { id: 3 }] }).printers).toHaveLength(1);
  });
});

describe('install page probe (Q189)', () => {
  const fakeFetch = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;

  it('reads the hostname from a status page, ignores anything else', async () => {
    expect(await probeInstallPage('192.168.0.19', { fetch: fakeFetch({ state: 'running', pieces: [], hostname: 'ravenos-pi3' }) })).toEqual({
      ip: '192.168.0.19',
      hostname: 'ravenos-pi3',
    });
    expect(await probeInstallPage('192.168.0.19', { fetch: fakeFetch({ state: 'running', pieces: [] }) })).toEqual({ ip: '192.168.0.19', hostname: undefined });
    expect(await probeInstallPage('192.168.0.19', { fetch: fakeFetch({ hello: 1 }) })).toBeNull();
    expect(await probeInstallPage('192.168.0.19', { fetch: fakeFetch({}, false) })).toBeNull();
    const boom = (async () => {
      throw new Error('refused');
    }) as unknown as typeof fetch;
    expect(await probeInstallPage('192.168.0.19', { fetch: boom })).toBeNull();
  });

  it('scans hosts and returns the ones answering, sorted by IP', async () => {
    const found = await scanInstallPages(['192.168.0.30', '192.168.0.19', '192.168.0.5'], {
      probeInstall: async (h) => (h === '192.168.0.5' ? null : { ip: h, hostname: 'p' }),
    });
    expect(found.map((f) => f.ip)).toEqual(['192.168.0.19', '192.168.0.30']);
  });
});

describe('drive split (Q312)', () => {
  const ab = { layout: 'ab', disk: 128e9, boot: 1.1e9, system: 17.2e9, spare: 17.2e9, data: 92.5e9 };

  it('reads the install’s record and rejects broken ones', () => {
    expect(parseStorage(ab)).toEqual(ab);
    expect(parseStorage({ layout: 'standard', disk: 64e9, boot: 0.5e9, system: 63e9 })).toEqual({ layout: 'standard', disk: 64e9, boot: 0.5e9, system: 63e9 });
    expect(parseStorage({ ...ab, data: undefined })).toBeUndefined();
    expect(parseStorage({ ...ab, layout: 'x' })).toBeUndefined();
    expect(parseStorage(undefined)).toBeUndefined();
    expect(parseStorage('nope')).toBeUndefined();
  });

  it('shows one free number once the split is known', () => {
    const s: ConnectionSummary = {
      address: 'http://192.168.0.63', moonrakerVersion: 'v0.11.0', klippyState: 'ready', failedComponents: [], warnings: [], updateManager: true,
      diskFree: 86e9, diskTotal: 90e9, storage: parseStorage(ab),
    };
    expect(connectionChecks(s, 0).find((x) => x.id === 'disk')!.detail).toBe('86 GB free for your printer files');
  });
});
