// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MoonrakerClient, MoonrakerError, MoonrakerRpcError, MoonrakerSocket, UPDATE_MANAGER_OFF, updateRows } from '../src/index.js';
import { FakeSocket, startFakeMoonraker } from './fake-moonraker.js';

type Fake = Awaited<ReturnType<typeof startFakeMoonraker>>;

describe('Moonraker HTTP client (A2)', () => {
  let fake: Fake;
  let mr: MoonrakerClient;

  beforeEach(async () => {
    fake = await startFakeMoonraker();
    mr = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key' });
  });
  afterEach(() => fake.close());

  it('normalises the address and derives the websocket URL', () => {
    const c = new MoonrakerClient({ baseUrl: '192.168.0.40/' });
    expect(c.baseUrl).toBe('http://192.168.0.40');
    expect(c.websocketUrl).toBe('ws://192.168.0.40/websocket');
    expect(new MoonrakerClient({ baseUrl: 'https://pi.local:7125' }).websocketUrl).toBe('wss://pi.local:7125/websocket');
  });

  it('reads printer, server and machine info', async () => {
    expect((await mr.printerInfo()).hostname).toBe('bench-pi5');
    expect((await mr.serverInfo()).moonraker_version).toBe('v0.10.0-5');
    expect((await mr.systemInfo()).cpu_info.model).toBe('Raspberry Pi 5 Model B Rev 1.0');
  });

  it('builds the "Connected to" summary for step 5', async () => {
    const s = await mr.connectionSummary();
    expect(s).toMatchObject({
      hostname: 'bench-pi5',
      os: 'Debian GNU/Linux 12 (bookworm)',
      piModel: 'Raspberry Pi 5 Model B Rev 1.0',
      klipperVersion: 'v0.13.0-100',
      moonrakerVersion: 'v0.10.0-5',
      klippyState: 'ready',
      diskFree: 54e9,
      failedComponents: [],
      updateManager: true,
    });
  });

  it('explains a missing update manager (seen on the bench Pi 5)', async () => {
    fake.state.noUpdateManager = true;
    expect((await mr.connectionSummary()).updateManager).toBe(false);
    const e = (await mr.updateStatus().catch((x: unknown) => x)) as MoonrakerError;
    expect(e.status).toBe(404);
    expect(e.message).toBe(UPDATE_MANAGER_OFF);
    // a 404 for an unknown entry keeps Moonraker's own message
    fake.state.noUpdateManager = false;
    expect(((await mr.upgrade('nope').catch((x: unknown) => x)) as Error).message).toContain('nope');
  });

  it('sends the API key and reports a wrong one as unauthorised', async () => {
    const bad = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'wrong' });
    const e = await bad.serverInfo().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(MoonrakerError);
    expect((e as MoonrakerError).unauthorized).toBe(true);
    expect((e as MoonrakerError).message).toBe('Unauthorized');
  });

  it('reports an unreachable Pi without throwing a raw fetch error', async () => {
    await fake.close();
    const e = (await mr.serverInfo().catch((x: unknown) => x)) as MoonrakerError;
    expect(e).toBeInstanceOf(MoonrakerError);
    expect(e.unreachable).toBe(true);
    expect(e.message).toContain('could not connect');
    fake = await startFakeMoonraker(); // so afterEach has something to close
  });

  it('times out a Pi that does not answer', async () => {
    fake.state.slowMs = 300;
    const slow = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key', timeoutMs: 50 });
    const e = (await slow.serverInfo().catch((x: unknown) => x)) as MoonrakerError;
    expect(e.unreachable).toBe(true);
    expect(e.message).toContain('no answer in time');
  });

  it('queries printer objects with and without field lists', async () => {
    const r = await mr.queryObjects({ webhooks: null, print_stats: ['state'] });
    expect(r.status.webhooks).toEqual({ state: 'ready', state_message: 'ready' });
    expect(r.status.print_stats).toEqual({ state: 'standby' });
  });

  it('reads update status and turns it into step 6 rows', async () => {
    const rows = updateRows(await mr.updateStatus());
    expect(rows.map((r) => r.name)).toEqual(['klipper', 'mainsail', 'moonraker', 'RatOS', 'system']);
    const by = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(by.klipper).toMatchObject({ current: 'v0.13.0-100', latest: 'v0.13.0-112', needsUpdate: true });
    expect(by.moonraker!.needsUpdate).toBe(false);
    expect(by.mainsail!.needsUpdate).toBe(true);
    expect(by.RatOS!.problem).toBe('Local changes on the Pi');
    expect(by.system).toMatchObject({ type: 'system', packages: 3, needsUpdate: true });
  });

  it('refreshes and upgrades one entry or all', async () => {
    await mr.updateRefresh('klipper');
    await mr.updateRefresh();
    expect(fake.state.refreshed).toEqual(['klipper', '*']);
    await mr.upgrade('klipper');
    expect(fake.state.upgraded).toEqual(['klipper']);
    const e = (await mr.upgrade('nope').catch((x: unknown) => x)) as MoonrakerError;
    expect(e.status).toBe(404);
    expect(e.message).toContain("No updater registered for 'nope'");
  });

  it('lists, downloads, uploads and deletes config files', async () => {
    expect((await mr.listFiles('config')).map((f) => f.path).sort()).toEqual(['RatOS/macros.cfg', 'printer.cfg']);
    const dir = await mr.getDirectory('config');
    expect(dir.files.map((f) => f.filename)).toEqual(['printer.cfg']);
    expect(dir.dirs.map((d) => d.dirname)).toEqual(['RatOS']);
    expect(await mr.downloadText('config', 'RatOS/macros.cfg')).toContain('HELLO');

    await mr.uploadFile('config', 'R3DTech/r3dtech.cfg', '# Raven 3D Tech\n');
    await mr.uploadFile('config', 'top.cfg', new TextEncoder().encode('x=1'));
    expect(fake.state.files.get('config/R3DTech/r3dtech.cfg')).toBe('# Raven 3D Tech\n');
    expect(fake.state.files.get('config/top.cfg')).toBe('x=1');

    await mr.deleteFile('config', 'top.cfg');
    expect(fake.state.files.has('config/top.cfg')).toBe(false);
    const e = (await mr.downloadText('config', 'missing.cfg').catch((x: unknown) => x)) as MoonrakerError;
    expect(e.status).toBe(404);
  });

  it('only reboots when asked', async () => {
    await mr.connectionSummary();
    await mr.updateStatus();
    expect(fake.state.rebooted).toBe(0);
    await mr.reboot();
    expect(fake.state.rebooted).toBe(1);
  });
});

describe('Moonraker websocket (A2)', () => {
  const make = (apiKey?: string, serverKey = 'secret-key', fail = false) => {
    let sock!: FakeSocket;
    const ws = new MoonrakerSocket({
      url: 'ws://pi/websocket',
      apiKey,
      timeoutMs: 50,
      createSocket: (url) => (sock = new FakeSocket(url, serverKey, fail)),
    });
    return { ws, sock: () => sock };
  };

  it('identifies with the API key and makes calls', async () => {
    const { ws, sock } = make('secret-key');
    await ws.connect();
    expect(ws.connected).toBe(true);
    expect(ws.connectionId).toBe(42);
    const id = sock().sent[0]!;
    expect(id.method).toBe('server.connection.identify');
    expect(id.params).toMatchObject({ client_name: 'RavenOS', type: 'desktop', api_key: 'secret-key' });
    expect(await ws.call<{ hostname: string }>('printer.info')).toMatchObject({ hostname: 'bench-pi5' });
    ws.close();
  });

  it('rejects a wrong key at identify', async () => {
    const { ws } = make('wrong');
    await expect(ws.connect()).rejects.toThrow('Unauthorized');
  });

  it('rejects when the socket cannot open', async () => {
    const { ws } = make('secret-key', 'secret-key', true);
    await expect(ws.connect()).rejects.toBeInstanceOf(MoonrakerRpcError);
  });

  it('passes JSON-RPC errors and timeouts through', async () => {
    const { ws, sock } = make('secret-key');
    await ws.connect();
    await expect(ws.call('no.such.method')).rejects.toMatchObject({ code: -32601, method: 'no.such.method' });
    sock().silent.add('printer.info');
    await expect(ws.call('printer.info')).rejects.toThrow('No answer in time');
    ws.close();
  });

  it('delivers notifications (update progress) until unsubscribed', async () => {
    const { ws, sock } = make('secret-key');
    await ws.connect();
    const seen: unknown[] = [];
    const off = ws.on('notify_update_response', (p) => seen.push(p));
    sock().notify('notify_update_response', { application: 'klipper', message: 'Updating…', complete: false });
    off();
    sock().notify('notify_update_response', { application: 'klipper', complete: true });
    expect(seen).toEqual([{ application: 'klipper', message: 'Updating…', complete: false }]);
    ws.close();
  });

  it('subscribes to objects and fails pending calls when the socket closes', async () => {
    const { ws, sock } = make('secret-key');
    await ws.connect();
    expect((await ws.subscribe({ webhooks: ['state'] })).status.webhooks).toEqual({ state: 'ready' });
    sock().silent.add('printer.info');
    let closed = false;
    ws.on('close', () => (closed = true));
    const p = ws.call('printer.info');
    sock().close(1006, 'Pi rebooting');
    await expect(p).rejects.toThrow('Connection closed: Pi rebooting');
    expect(closed).toBe(true);
    await expect(ws.call('printer.info')).rejects.toThrow('Not connected');
  });
});
