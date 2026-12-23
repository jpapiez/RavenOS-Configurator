// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// A small fake Moonraker for unit tests: real HTTP on 127.0.0.1 (so the client's
// fetch, headers, multipart and errors are exercised for real), plus an
// in-memory websocket that speaks Moonraker's JSON-RPC.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WebSocketLike } from '../src/moonraker-socket.js';

export interface FakeState {
  apiKey?: string;
  klippyState: string;
  files: Map<string, string>; // "config/printer.cfg" → text
  versionInfo: Record<string, Record<string, unknown>>;
  rebooted: number;
  upgraded: string[];
  refreshed: string[];
  /** Every request seen: "GET /server/info". */
  log: string[];
  /** Delay before answering /server/info, to test timeouts. */
  slowMs?: number;
  /** Simulate a moonraker.conf without [update_manager]. */
  noUpdateManager?: boolean;
}

export function defaultState(): FakeState {
  return {
    apiKey: 'secret-key',
    klippyState: 'ready',
    files: new Map([
      ['config/printer.cfg', '[include RatOS.cfg]\n'],
      ['config/RatOS/macros.cfg', '[gcode_macro HELLO]\ngcode:\n'],
    ]),
    versionInfo: {
      klipper: { configured_type: 'git_repo', channel: 'dev', version: 'v0.13.0-100', remote_version: 'v0.13.0-112', commits_behind: [{}, {}], is_dirty: false, is_valid: true },
      moonraker: { configured_type: 'git_repo', channel: 'dev', version: 'v0.10.0-5', remote_version: 'v0.10.0-5', commits_behind: [], is_valid: true },
      mainsail: { configured_type: 'web', channel: 'stable', version: 'v2.14.0', remote_version: 'v2.15.0' },
      RatOS: { configured_type: 'git_repo', version: 'v2.1.0-3', remote_version: 'v2.1.0-3', commits_behind: [], is_dirty: true, is_valid: true },
      system: { package_count: 3, package_list: ['libc6', 'openssl', 'curl'] },
    },
    rebooted: 0,
    upgraded: [],
    refreshed: [],
    log: [],
  };
}

const ok = (result: unknown) => ({ status: 200, body: { result } });
const err = (status: number, message: string) => ({ status, body: { error: { code: status, message } } });

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function startFakeMoonraker(state = defaultState()): Promise<{ url: string; state: FakeState; server: Server; close: () => Promise<void> }> {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    state.log.push(`${req.method} ${path}`);
    const send = (r: { status: number; body?: unknown; raw?: string }) => {
      res.statusCode = r.status;
      if (r.raw !== undefined) {
        res.setHeader('content-type', 'application/octet-stream');
        res.end(r.raw);
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(r.body));
      }
    };

    if (state.apiKey && req.headers['x-api-key'] !== state.apiKey) return send(err(401, 'Unauthorized'));

    const files = (root: string) => [...state.files.keys()].filter((k) => k.startsWith(root + '/'));

    if (req.method === 'GET' && path === '/server/info') {
      if (state.slowMs) await new Promise((r) => setTimeout(r, state.slowMs));
      return send(
        ok({
          klippy_connected: true,
          klippy_state: state.klippyState,
          components: state.noUpdateManager ? ['file_manager', 'machine'] : ['file_manager', 'update_manager', 'machine'],
          failed_components: [],
          registered_directories: ['config', 'logs', 'gcodes'],
          warnings: [],
          moonraker_version: 'v0.10.0-5',
          api_version_string: '1.5.0',
        }),
      );
    }
    if (req.method === 'GET' && path === '/printer/info')
      return send(ok({ state: state.klippyState, state_message: 'Printer is ready', hostname: 'bench-pi5', software_version: 'v0.13.0-100' }));
    if (req.method === 'GET' && path === '/machine/system_info')
      return send(
        ok({
          system_info: {
            cpu_info: { cpu_count: 4, model: 'Raspberry Pi 5 Model B Rev 1.0', total_memory: 8_000_000, memory_units: 'kB' },
            distribution: { name: 'Debian GNU/Linux 12 (bookworm)', id: 'debian', version: '12' },
          },
        }),
      );
    if (req.method === 'GET' && path === '/printer/objects/query') {
      const status: Record<string, Record<string, unknown>> = {};
      for (const [name, fields] of url.searchParams) {
        const all: Record<string, unknown> = name === 'webhooks' ? { state: state.klippyState, state_message: 'ready' } : { state: 'standby', filename: '' };
        status[name] = fields ? Object.fromEntries(fields.split(',').map((f) => [f, all[f]])) : all;
      }
      return send(ok({ eventtime: 123.4, status }));
    }
    if (state.noUpdateManager && path.startsWith('/machine/update/')) return send(err(404, 'Not Found'));
    if (req.method === 'GET' && path === '/machine/update/status') return send(ok({ busy: false, github_requests_remaining: 55, version_info: state.versionInfo }));
    if (req.method === 'POST' && path === '/machine/update/refresh') {
      state.refreshed.push(url.searchParams.get('name') ?? '*');
      return send(ok({ busy: false, version_info: state.versionInfo }));
    }
    if (req.method === 'POST' && path === '/machine/update/upgrade') {
      const name = url.searchParams.get('name') ?? '*';
      if (name !== '*' && !state.versionInfo[name]) return send(err(404, `No updater registered for '${name}'`));
      state.upgraded.push(name);
      return send(ok('ok'));
    }
    if (req.method === 'POST' && path === '/machine/reboot') {
      state.rebooted++;
      return send(ok('ok'));
    }
    if (req.method === 'GET' && path === '/server/files/list') {
      const root = url.searchParams.get('root') ?? 'gcodes';
      return send(ok(files(root).map((k) => ({ path: k.slice(root.length + 1), modified: 1, size: state.files.get(k)!.length, permissions: 'rw' }))));
    }
    if (req.method === 'GET' && path === '/server/files/directory') {
      const dir = url.searchParams.get('path') ?? 'gcodes';
      const inDir = files(dir.split('/')[0]!).filter((k) => k.startsWith(dir + '/'));
      const fileNames = inDir.map((k) => k.slice(dir.length + 1)).filter((r) => !r.includes('/'));
      const dirNames = [...new Set(inDir.map((k) => k.slice(dir.length + 1)).filter((r) => r.includes('/')).map((r) => r.split('/')[0]!))];
      return send(
        ok({
          dirs: dirNames.map((d) => ({ dirname: d, modified: 1, size: 4096 })),
          files: fileNames.map((f) => ({ filename: f, modified: 1, size: state.files.get(`${dir}/${f}`)!.length })),
          disk_usage: { total: 64e9, used: 10e9, free: 54e9 },
        }),
      );
    }
    if (req.method === 'POST' && path === '/server/files/upload') {
      const body = await readBody(req);
      const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': String(req.headers['content-type']) }, body }).formData();
      const root = String(form.get('root') ?? 'gcodes');
      const dir = form.get('path') ? String(form.get('path')) : '';
      const file = form.get('file') as File;
      const key = [root, dir, file.name].filter(Boolean).join('/');
      state.files.set(key, await file.text());
      return send({ status: 201, body: { result: { item: { path: [dir, file.name].filter(Boolean).join('/'), root }, action: 'create_file' } } });
    }
    if (path.startsWith('/server/files/')) {
      const key = decodeURIComponent(path.slice('/server/files/'.length));
      if (!state.files.has(key)) return send(err(404, `File ${key} does not exist`));
      if (req.method === 'GET') return send({ status: 200, raw: state.files.get(key)! });
      if (req.method === 'DELETE') {
        state.files.delete(key);
        return send(ok({ item: { path: key }, action: 'delete_file' }));
      }
    }
    return send(err(404, 'Not Found'));
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    server,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

// ---- Fake websocket ----------------------------------------------------------

export class FakeSocket implements WebSocketLike {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: { method: string; params?: Record<string, unknown>; id: number }[] = [];
  /** When set, requests to these methods get no answer (timeout tests). */
  silent = new Set<string>();

  constructor(
    readonly url: string,
    private readonly apiKey?: string,
    fail = false,
  ) {
    queueMicrotask(() => {
      if (fail) {
        this.onerror?.({});
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  send(data: string): void {
    const msg = JSON.parse(data) as { method: string; params?: Record<string, unknown>; id: number };
    this.sent.push(msg);
    if (this.silent.has(msg.method)) return;
    const reply = (body: object) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...body }) }));
    switch (msg.method) {
      case 'server.connection.identify':
        if (this.apiKey && msg.params?.api_key !== this.apiKey) return reply({ error: { code: 401, message: 'Unauthorized' } });
        return reply({ result: { connection_id: 42 } });
      case 'printer.info':
        return reply({ result: { state: 'ready', hostname: 'bench-pi5' } });
      case 'printer.objects.subscribe':
        return reply({ result: { eventtime: 1, status: { webhooks: { state: 'ready' } } } });
      default:
        return reply({ error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
  }

  /** Push a notification from "Moonraker". */
  notify(method: string, ...params: unknown[]): void {
    this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', method, params }) });
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.({ code, reason }));
  }
}
