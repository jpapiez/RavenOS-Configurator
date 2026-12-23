// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Moonraker HTTP client (PLAN A2).
//
// Typed for the parts the app uses in steps 5–8: printer/server/machine info,
// the update manager, files, reboot and object queries. Only the fields we read
// are typed; everything else stays available on the raw objects.
//
// Safety: this client only *offers* actions such as reboot() and upgrade().
// The app decides when to call them, and asks the user first (PLAN A4/A6 gates).

export interface MoonrakerOptions {
  /** e.g. "http://192.168.0.40" or "http://ratrig300.local:7125" */
  baseUrl: string;
  /** Moonraker API key from pairing. Sent as X-Api-Key, never logged. */
  apiKey?: string;
  /** Per-request timeout in ms (default 10 s). */
  timeoutMs?: number;
  /** Injected for tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** A Moonraker answer with an error body, or a transport failure. */
export class MoonrakerError extends Error {
  constructor(
    message: string,
    /** HTTP status, or 0 when Moonraker could not be reached. */
    readonly status: number,
    readonly path: string,
  ) {
    super(message);
    this.name = 'MoonrakerError';
  }
  /** True when the Pi didn't answer at all (offline, wrong IP, timeout). */
  get unreachable(): boolean {
    return this.status === 0;
  }
  /** True when Moonraker wants an API key we don't have, or it's wrong. */
  get unauthorized(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

// ---- Result types (subset) ---------------------------------------------------

export type KlippyState = 'ready' | 'startup' | 'shutdown' | 'error' | 'disconnected';

export interface PrinterInfo {
  state: KlippyState;
  state_message: string;
  hostname: string;
  software_version: string;
  config_file?: string;
  [key: string]: unknown;
}

export interface ServerInfo {
  klippy_connected: boolean;
  klippy_state: KlippyState;
  components: string[];
  failed_components: string[];
  registered_directories: string[];
  warnings: string[];
  moonraker_version: string;
  api_version_string?: string;
  [key: string]: unknown;
}

export interface SystemInfo {
  cpu_info: {
    cpu_count?: number;
    bits?: string;
    processor?: string;
    cpu_desc?: string;
    hardware_desc?: string;
    /** e.g. "Raspberry Pi 4 Model B Rev 1.5" */
    model?: string;
    total_memory?: number;
    memory_units?: string;
    [key: string]: unknown;
  };
  distribution: {
    name?: string;
    id?: string;
    version?: string;
    version_parts?: { major?: string; minor?: string; build_number?: string };
    codename?: string;
    [key: string]: unknown;
  };
  available_services?: string[];
  service_state?: Record<string, { active_state: string; sub_state: string }>;
  [key: string]: unknown;
}

/** One entry in the update manager's version_info (git repo, web client or system). */
export interface UpdateEntry {
  configured_type?: string; // "git_repo" | "web" | "zip" | "system" | ...
  channel?: string;
  /** git repos */
  version?: string;
  remote_version?: string;
  full_version_string?: string;
  is_dirty?: boolean;
  is_valid?: boolean;
  corrupt?: boolean;
  detached?: boolean;
  commits_behind?: unknown[];
  warnings?: string[];
  anomalies?: string[];
  /** system packages */
  package_count?: number;
  package_list?: string[];
  [key: string]: unknown;
}

export interface UpdateStatus {
  busy: boolean;
  github_rate_limit?: number;
  github_requests_remaining?: number;
  github_limit_reset_time?: number;
  version_info: Record<string, UpdateEntry>;
  [key: string]: unknown;
}

export interface FileEntry {
  path: string;
  modified: number;
  size: number;
  permissions?: string;
}

export interface DirectoryListing {
  dirs: { dirname: string; modified: number; size: number; permissions?: string }[];
  files: { filename: string; modified: number; size: number; permissions?: string }[];
  disk_usage?: { total: number; used: number; free: number };
  root_info?: { name: string; permissions: string };
}

export interface ObjectsQueryResult {
  eventtime: number;
  status: Record<string, Record<string, unknown>>;
}

/** Objects to query: name → fields (null = all fields). */
export type ObjectsRequest = Record<string, string[] | null>;

// ---- Client ------------------------------------------------------------------

export class MoonrakerClient {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: MoonrakerOptions) {
    this.baseUrl = normaliseBaseUrl(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** ws:// or wss:// URL of this Moonraker's websocket. */
  get websocketUrl(): string {
    return this.baseUrl.replace(/^http/, 'ws') + '/websocket';
  }

  // -- info

  printerInfo(): Promise<PrinterInfo> {
    return this.get('/printer/info');
  }

  serverInfo(): Promise<ServerInfo> {
    return this.get('/server/info');
  }

  async systemInfo(): Promise<SystemInfo> {
    const r = await this.get<{ system_info: SystemInfo }>('/machine/system_info');
    return r.system_info;
  }

  /** Moonraker's parsed config (moonraker.conf and its includes), section → options. */
  async serverConfig(): Promise<Record<string, Record<string, unknown>>> {
    const r = await this.get<{ config: Record<string, Record<string, unknown>> }>('/server/config');
    return r.config;
  }

  queryObjects(objects: ObjectsRequest): Promise<ObjectsQueryResult> {
    const q = Object.entries(objects)
      .map(([name, fields]) =>
        fields && fields.length ? `${encodeURIComponent(name)}=${fields.map(encodeURIComponent).join(',')}` : encodeURIComponent(name),
      )
      .join('&');
    return this.get(`/printer/objects/query?${q}`);
  }

  // -- update manager

  /** Cached status; doesn't contact GitHub. */
  updateStatus(): Promise<UpdateStatus> {
    return this.updateCall(() => this.get('/machine/update/status'));
  }

  /** Ask Moonraker to check for updates (all, or one entry by name). */
  updateRefresh(name?: string): Promise<UpdateStatus> {
    return this.updateCall(() => this.post('/machine/update/refresh', name ? { name } : undefined, 120_000));
  }

  /**
   * Install updates (all, or one entry by name). Progress arrives on the websocket
   * as notify_update_response. ⛔ The app asks before the first real update (A4).
   */
  upgrade(name?: string): Promise<string> {
    return this.updateCall(() => this.post('/machine/update/upgrade', name ? { name } : undefined, 30 * 60_000));
  }

  /** A 404 on the generic update routes means the update manager isn't loaded at all. */
  private async updateCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof MoonrakerError && e.status === 404 && e.message === 'Not Found')
        throw new MoonrakerError(UPDATE_MANAGER_OFF, 404, e.path);
      throw e;
    }
  }

  // -- files

  listFiles(root = 'config'): Promise<FileEntry[]> {
    return this.get(`/server/files/list?root=${encodeURIComponent(root)}`);
  }

  /** path is relative to roots, e.g. "config" or "config/RatOS". */
  getDirectory(path = 'config', extended = false): Promise<DirectoryListing> {
    return this.get(`/server/files/directory?path=${encodeURIComponent(path)}&extended=${extended}`);
  }

  /** Download a file's bytes, e.g. downloadFile('config', 'printer.cfg'). */
  async downloadFile(root: string, path: string): Promise<Uint8Array> {
    const res = await this.request('GET', `/server/files/${encodeURIComponent(root)}/${encodePath(path)}`, undefined, this.timeoutMs * 6);
    return new Uint8Array(await res.arrayBuffer());
  }

  async downloadText(root: string, path: string): Promise<string> {
    return new TextDecoder().decode(await this.downloadFile(root, path));
  }

  /** Upload (create or overwrite) a file. dir is relative to the root, "" for the root itself. */
  async uploadFile(root: string, filePath: string, content: Uint8Array | string): Promise<void> {
    const slash = filePath.lastIndexOf('/');
    const dir = slash >= 0 ? filePath.slice(0, slash) : '';
    const name = slash >= 0 ? filePath.slice(slash + 1) : filePath;
    const form = new FormData();
    form.append('root', root);
    if (dir) form.append('path', dir);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
    await this.request('POST', '/server/files/upload', form, this.timeoutMs * 6);
  }

  async deleteFile(root: string, path: string): Promise<void> {
    await this.request('DELETE', `/server/files/${encodeURIComponent(root)}/${encodePath(path)}`);
  }

  // -- step 8: checks and backup

  async objectsList(): Promise<string[]> {
    return (await this.get<{ objects: string[] }>('/printer/objects/list')).objects;
  }

  async databaseNamespaces(): Promise<string[]> {
    return (await this.get<{ namespaces: string[] }>('/server/database/list')).namespaces;
  }

  async databaseNamespace(namespace: string): Promise<unknown> {
    return (await this.get<{ value: unknown }>(`/server/database/item?namespace=${encodeURIComponent(namespace)}`)).value;
  }

  /** One item of Moonraker's database; undefined when it isn't there (404). */
  async dbGet(namespace: string, key: string): Promise<unknown> {
    try {
      return (await this.get<{ value: unknown }>(`/server/database/item?namespace=${encodeURIComponent(namespace)}&key=${encodeURIComponent(key)}`)).value;
    } catch (e) {
      if (e instanceof MoonrakerError && e.status === 404) return undefined;
      throw e;
    }
  }

  async dbSet(namespace: string, key: string, value: unknown): Promise<void> {
    await unwrap(await this.request('POST', '/server/database/item', JSON.stringify({ namespace, key, value })), '/server/database/item');
  }

  async dbDelete(namespace: string, key: string): Promise<void> {
    try {
      await unwrap(await this.request('DELETE', `/server/database/item?namespace=${encodeURIComponent(namespace)}&key=${encodeURIComponent(key)}`), '/server/database/item');
    } catch (e) {
      if (!(e instanceof MoonrakerError && e.status === 404)) throw e;
    }
  }

  // -- machine

  /** ⛔ The app asks before the first reboot (A6). */
  async reboot(): Promise<void> {
    await this.post('/machine/reboot');
  }

  /**
   * Pi clock minus this computer's clock, in ms, from the HTTP Date header
   * (1 s resolution). undefined when the header is missing.
   */
  async clockOffsetMs(now: () => number = Date.now): Promise<number | undefined> {
    const before = now();
    const res = await this.request('GET', '/server/info');
    const after = now();
    await res.body?.cancel();
    const date = res.headers.get('date');
    if (!date) return undefined;
    const pi = Date.parse(date);
    if (Number.isNaN(pi)) return undefined;
    // The header is truncated to whole seconds: compare against the mid-point, allow the truncation.
    const mid = (before + after) / 2;
    const diff = pi - mid;
    return diff < 0 && diff > -1500 ? 0 : diff;
  }

  // -- summary for step 5's "Connected to <name>" card

  async connectionSummary(): Promise<ConnectionSummary> {
    const [printer, server, system, dir, storage] = await Promise.all([
      this.printerInfo().catch(() => undefined),
      this.serverInfo(),
      this.systemInfo().catch(() => undefined),
      this.getDirectory('config').catch(() => undefined),
      this.dbGet('ravenos', 'storage').catch(() => undefined),
    ]);
    return summarise(this.baseUrl, server, printer, system, dir, storage);
  }

  // -- plumbing

  async get<T>(path: string): Promise<T> {
    return unwrap<T>(await this.request('GET', path), path);
  }

  async post<T>(path: string, query?: Record<string, string>, timeoutMs?: number): Promise<T> {
    const qs = query ? '?' + new URLSearchParams(query).toString() : '';
    return unwrap<T>(await this.request('POST', path + qs, undefined, timeoutMs), path);
  }

  /** POST with a JSON body (for values a query string can't carry, e.g. a webcam's extra_data). */
  async postJson<T>(path: string, body: unknown): Promise<T> {
    return unwrap<T>(await this.request('POST', path, JSON.stringify(body)), path);
  }

  private async request(method: string, path: string, body?: FormData | string, timeoutMs = this.timeoutMs): Promise<Response> {
    const headers: Record<string, string> = {};
    if (this.apiKey) headers['X-Api-Key'] = this.apiKey;
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchImpl(this.baseUrl + path, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const why = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'no answer in time' : 'could not connect';
      throw new MoonrakerError(`Moonraker at ${this.baseUrl}: ${why}`, 0, path);
    }
    if (!res.ok) {
      let msg = `${res.status} ${res.statusText}`;
      try {
        const j = (await res.json()) as { error?: { message?: string } };
        if (j.error?.message) msg = j.error.message;
      } catch {
        /* not JSON */
      }
      throw new MoonrakerError(msg, res.status, path);
    }
    return res;
  }
}

async function unwrap<T>(res: Response, path: string): Promise<T> {
  const j = (await res.json()) as { result?: T };
  if (!j || !('result' in j)) throw new MoonrakerError('Unexpected answer (no "result")', res.status, path);
  return j.result as T;
}

function normaliseBaseUrl(url: string): string {
  let u = url.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(u)) u = 'http://' + u;
  return u;
}

function encodePath(p: string): string {
  return p.split('/').map(encodeURIComponent).join('/');
}

export const UPDATE_MANAGER_OFF =
  "Moonraker's update manager is not switched on: moonraker.conf has no [update_manager] section";

// ---- Summary -----------------------------------------------------------------

export interface ConnectionSummary {
  address: string;
  hostname?: string;
  /** e.g. "Debian GNU/Linux 12 (bookworm)" */
  os?: string;
  piModel?: string;
  klipperVersion?: string;
  moonrakerVersion: string;
  klippyState: KlippyState;
  klippyMessage?: string;
  /** Bytes free on the disk holding the config folder. */
  diskFree?: number;
  diskTotal?: number;
  /** Q312: how the drive is split, written by our install (ravenos/storage); missing on Pis we didn't set up. */
  storage?: StorageInfo;
  /** Moonraker components that failed to load (shown as warnings). */
  failedComponents: string[];
  warnings: string[];
  /** False when moonraker.conf has no [update_manager]: step 6 can't check updates. */
  updateManager: boolean;
}

/** Partition sizes in bytes (Q312). A/B: boot = start + boot A + boot B, system = A, spare = B, data = printer files. */
export interface StorageInfo {
  layout: 'ab' | 'standard';
  disk: number;
  boot: number;
  system: number;
  spare?: number;
  data?: number;
}

/** Moonraker's ravenos/storage item → StorageInfo; anything malformed = undefined. */
export function parseStorage(v: unknown): StorageInfo | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === 'number' && (o[k] as number) >= 0 ? (o[k] as number) : undefined);
  const disk = n('disk'), boot = n('boot'), system = n('system');
  if ((o.layout !== 'ab' && o.layout !== 'standard') || !disk || boot === undefined || !system) return undefined;
  if (o.layout === 'ab' && (!n('spare') || !n('data'))) return undefined;
  return { layout: o.layout, disk, boot, system, ...(o.layout === 'ab' ? { spare: n('spare'), data: n('data') } : {}) };
}

export function summarise(
  address: string,
  server: ServerInfo,
  printer?: PrinterInfo,
  system?: SystemInfo,
  dir?: DirectoryListing,
  storage?: unknown,
): ConnectionSummary {
  return {
    storage: parseStorage(storage),
    address,
    hostname: printer?.hostname,
    os: system?.distribution.name,
    piModel: system?.cpu_info.model,
    klipperVersion: printer?.software_version,
    moonrakerVersion: server.moonraker_version,
    klippyState: printer?.state ?? server.klippy_state,
    klippyMessage: printer?.state_message,
    diskFree: dir?.disk_usage?.free,
    diskTotal: dir?.disk_usage?.total,
    failedComponents: server.failed_components ?? [],
    warnings: server.warnings ?? [],
    updateManager: (server.components ?? []).includes('update_manager'),
  };
}

/** Rows for step 6's table: on the Pi / newest / needs update. */
export interface UpdateRow {
  name: string;
  type: string;
  current?: string;
  latest?: string;
  /** System: number of packages. */
  packages?: number;
  needsUpdate: boolean;
  /** A dirty / corrupt / invalid repo can't be updated safely: show why. */
  problem?: string;
}

export function updateRows(status: UpdateStatus): UpdateRow[] {
  return Object.entries(status.version_info)
    .map(([name, e]): UpdateRow => {
      const type = e.configured_type ?? (name === 'system' ? 'system' : 'unknown');
      if (type === 'system' || name === 'system') {
        const n = e.package_count ?? e.package_list?.length ?? 0;
        return { name, type: 'system', packages: n, needsUpdate: n > 0 };
      }
      const problem = e.corrupt
        ? 'Repository is corrupt'
        : e.is_valid === false
          ? 'Repository is not valid'
          : e.is_dirty
            ? 'Local changes on the Pi'
            : e.detached
              ? 'Detached from its branch'
              : undefined;
      const behind = Array.isArray(e.commits_behind) && e.commits_behind.length > 0;
      const differs = !!e.version && !!e.remote_version && e.remote_version !== '?' && e.version !== e.remote_version;
      return { name, type, current: e.version, latest: e.remote_version, needsUpdate: behind || differs, problem };
    })
    .sort((a, b) => (a.name === 'system' ? 1 : b.name === 'system' ? -1 : a.name.localeCompare(b.name)));
}
