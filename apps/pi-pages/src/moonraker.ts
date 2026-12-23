// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Moonraker on the same address as the page: JSON-RPC over /websocket, files over HTTP.

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
type Listener = (params: unknown[]) => void;

export interface PrinterStatus {
  webhooks?: { state?: string; state_message?: string };
  toolhead?: { homed_axes?: string; position?: number[]; extruder?: string };
  gcode_move?: { gcode_position?: number[]; homing_origin?: number[] };
  dual_carriage?: { carriage_0?: string; carriage_1?: string };
  print_stats?: { state?: string };
  /** where the nozzle really is right now (toolhead.position is the end of the move being made) */
  motion_report?: { live_position?: number[] };
  [k: string]: Record<string, unknown> | undefined;
}

class Moonraker {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, Set<Listener>>();
  private ready: Promise<void> | null = null;
  status: PrinterStatus = {};
  private statusCbs = new Set<(s: PrinterStatus) => void>();
  private subscribed: Record<string, null> = {};

  connect(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise((resolve, reject) => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/websocket`);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('Moonraker not reachable'));
      ws.onclose = () => {
        this.ready = null;
        for (const p of this.pending.values()) p.reject(new Error('Moonraker connection closed'));
        this.pending.clear();
        this.status.webhooks = { state: 'disconnected' };
        this.emitStatus();
        setTimeout(() => this.connect().then(() => this.resubscribe()).catch(() => {}), 2000);
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data as string);
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? 'Moonraker error'));
          else p.resolve(msg.result);
          return;
        }
        if (msg.method === 'notify_status_update') this.mergeStatus(msg.params[0]);
        else if (msg.method === 'notify_klippy_ready' || msg.method === 'notify_klippy_disconnected' || msg.method === 'notify_klippy_shutdown') {
          // Klipper restarted: subscribe again once it's back
          setTimeout(() => this.resubscribe(), 1500);
        }
        this.listeners.get(msg.method)?.forEach((cb) => cb(msg.params ?? []));
      };
    });
    return this.ready;
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    await this.connect();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.ws!.send(JSON.stringify({ jsonrpc: '2.0', method, params, id }));
    });
  }

  on(method: string, cb: Listener): () => void {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method)!.add(cb);
    return () => this.listeners.get(method)!.delete(cb);
  }

  onStatus(cb: (s: PrinterStatus) => void): () => void {
    this.statusCbs.add(cb);
    cb(this.status);
    return () => this.statusCbs.delete(cb);
  }

  private emitStatus() {
    this.statusCbs.forEach((cb) => cb(this.status));
  }

  private mergeStatus(upd: Record<string, Record<string, unknown>>) {
    for (const [k, v] of Object.entries(upd)) this.status[k] = { ...(this.status[k] ?? {}), ...v };
    this.emitStatus();
  }

  async subscribe(objects: string[]): Promise<void> {
    for (const o of objects) this.subscribed[o] = null;
    await this.resubscribe();
  }

  private async resubscribe() {
    try {
      const info = await this.call<{ state: string; state_message: string }>('printer.info');
      this.status.webhooks = { state: info.state, state_message: info.state_message };
      if (info.state === 'ready') {
        const r = await this.call<{ status: PrinterStatus }>('printer.objects.subscribe', { objects: this.subscribed });
        this.mergeStatus(r.status as Record<string, Record<string, unknown>>);
      } else {
        this.emitStatus();
        setTimeout(() => this.resubscribe(), 2000);
      }
    } catch {
      /* reconnect handles it */
    }
  }

  async objects(): Promise<string[]> {
    return (await this.call<{ objects: string[] }>('printer.objects.list')).objects;
  }

  /** Runs G-code; resolves when Klipper has processed it (add M400 to wait for the moves too). */
  gcode(script: string): Promise<unknown> {
    return this.call('printer.gcode.script', { script });
  }

  emergencyStop(): Promise<unknown> {
    return this.call('printer.emergency_stop');
  }

  async dbGet<T>(namespace: string, key: string, fallback: T): Promise<T> {
    try {
      return (await this.call<{ value: T }>('server.database.get_item', { namespace, key })).value;
    } catch {
      return fallback;
    }
  }

  dbSet(namespace: string, key: string, value: unknown): Promise<unknown> {
    return this.call('server.database.post_item', { namespace, key, value });
  }

  // Files in Moonraker's "config" root (printer_data/config)
  async list(dir: string): Promise<{ filename: string; modified: number; size: number }[]> {
    const r = await fetch(`/server/files/directory?path=${encodeURIComponent('config/' + dir)}&extended=false`);
    // a folder that doesn't exist yet (no recordings) = empty
    if (r.status === 404 || r.status === 400) return [];
    if (!r.ok) throw new Error(`Listing ${dir} failed (${r.status})`);
    return ((await r.json()).result.files ?? []) as { filename: string; modified: number; size: number }[];
  }

  /** Every file under config/<dir>/ (paths relative to it). Never fails for a folder that doesn't exist yet. */
  async listAll(dir: string): Promise<string[]> {
    const r = await fetch('/server/files/list?root=config');
    if (!r.ok) throw new Error(`Listing ${dir} failed (${r.status})`);
    const pre = dir.replace(/\/$/, '') + '/';
    return ((await r.json()).result as { path: string }[]).filter((f) => f.path.startsWith(pre)).map((f) => f.path.slice(pre.length));
  }

  async read(path: string): Promise<Response | null> {
    const r = await fetch(`/server/files/config/${path.split('/').map(encodeURIComponent).join('/')}`, { cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Reading ${path} failed (${r.status})`);
    return r;
  }

  async write(path: string, data: Blob | string): Promise<void> {
    const i = path.lastIndexOf('/');
    const fd = new FormData();
    fd.append('root', 'config');
    if (i > 0) fd.append('path', path.slice(0, i));
    fd.append('file', typeof data === 'string' ? new Blob([data], { type: 'text/plain' }) : data, path.slice(i + 1));
    const r = await fetch('/server/files/upload', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(`Saving ${path} failed (${r.status})`);
  }

  async remove(path: string): Promise<void> {
    const r = await fetch(`/server/files/config/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' });
    if (!r.ok && r.status !== 404) throw new Error(`Deleting ${path} failed (${r.status})`);
  }
}

export const mr = new Moonraker();
