// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Moonraker websocket (JSON-RPC 2.0) client (PLAN A2).
//
// Used for live data: notify_update_response (update progress, step 6),
// notify_klippy_ready / _shutdown / _disconnected, notify_status_update after
// printer.objects.subscribe, notify_gcode_response.

/** The bits of a WebSocket we use; the browser, Electron and Node 22 ones all fit. */
export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface MoonrakerSocketOptions {
  /** ws://host[:port]/websocket — MoonrakerClient.websocketUrl gives it. */
  url: string;
  apiKey?: string;
  /** Shown in Moonraker's connection list. */
  clientName?: string;
  clientVersion?: string;
  /** Timeout for each call in ms (default 10 s). */
  timeoutMs?: number;
  /** Injected for tests; defaults to the global WebSocket. */
  createSocket?: WebSocketFactory;
}

export class MoonrakerRpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly method: string,
  ) {
    super(message);
    this.name = 'MoonrakerRpcError';
  }
}

type Handler = (...params: unknown[]) => void;

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const OPEN = 1;

export class MoonrakerSocket {
  private ws?: WebSocketLike;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly opts: Required<Omit<MoonrakerSocketOptions, 'apiKey'>> & { apiKey?: string };
  /** Set after identify. */
  connectionId?: number;

  constructor(opts: MoonrakerSocketOptions) {
    this.opts = {
      clientName: 'RavenOS',
      clientVersion: '0.1.0',
      timeoutMs: 10_000,
      createSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
      ...opts,
    };
  }

  get connected(): boolean {
    return this.ws?.readyState === OPEN;
  }

  /** Open the socket and identify (with the API key when we have one). */
  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = this.opts.createSocket(this.opts.url);
      this.ws = ws;
      ws.onopen = () => {
        const params: Record<string, unknown> = {
          client_name: this.opts.clientName,
          version: this.opts.clientVersion,
          type: 'desktop',
          url: 'https://github.com/Raven3DTech/RavenOS-Configurator',
        };
        if (this.opts.apiKey) params.api_key = this.opts.apiKey;
        this.call<{ connection_id: number }>('server.connection.identify', params)
          .then((r) => {
            this.connectionId = r.connection_id;
            settled = true;
            resolve();
          })
          .catch((e: Error) => {
            settled = true;
            ws.close();
            reject(e);
          });
      };
      ws.onmessage = (ev) => this.onMessage(ev.data);
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new MoonrakerRpcError(`Could not open ${this.opts.url}`, 0, 'connect'));
        }
      };
      ws.onclose = (ev) => {
        this.failAll(`Connection closed${ev?.reason ? ': ' + ev.reason : ''}`);
        this.emit('close', ev);
        if (!settled) {
          settled = true;
          reject(new MoonrakerRpcError(`Connection to ${this.opts.url} closed`, 0, 'connect'));
        }
      };
    });
  }

  close(): void {
    this.ws?.close(1000, 'bye');
    this.ws = undefined;
  }

  /** Call a JSON-RPC method, e.g. call('printer.info'). */
  call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== OPEN) return Promise.reject(new MoonrakerRpcError('Not connected', 0, method));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new MoonrakerRpcError('No answer in time', 0, method));
      }, this.opts.timeoutMs);
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify(params ? { jsonrpc: '2.0', method, params, id } : { jsonrpc: '2.0', method, id }));
    });
  }

  /**
   * Listen for a notification (e.g. 'notify_update_response') or 'close'.
   * Returns a function that removes the handler.
   */
  on(method: string, handler: Handler): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }

  /** Subscribe to printer objects; updates arrive as notify_status_update. Returns the first full status. */
  subscribe(objects: Record<string, string[] | null>): Promise<{ eventtime: number; status: Record<string, Record<string, unknown>> }> {
    return this.call('printer.objects.subscribe', { objects });
  }

  private onMessage(data: unknown): void {
    let msg: { id?: number; method?: string; params?: unknown[]; result?: unknown; error?: { code: number; message: string } };
    try {
      msg = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new MoonrakerRpcError(msg.error.message, msg.error.code, p.method));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) this.emit(msg.method, ...(Array.isArray(msg.params) ? msg.params : []));
  }

  private emit(method: string, ...params: unknown[]): void {
    for (const h of this.handlers.get(method) ?? []) {
      try {
        h(...params);
      } catch {
        /* a broken handler must not break the socket */
      }
    }
  }

  private failAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new MoonrakerRpcError(reason, 0, p.method));
      this.pending.delete(id);
    }
  }
}
