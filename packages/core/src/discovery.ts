// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Finding a Pi on the network (PLAN A3, DESIGN §2 step 5).
//
// Order: the name from the Builder as <name>.local (mDNS) → a scan of the PC's
// own subnet(s) for Moonraker → "Find by IP" typed by the user. Everything that
// touches the network is injected, so the rules are tested without a network and
// the same code runs in the Electron main process and (later) on the NAS.

import { MoonrakerClient, type KlippyState } from './moonraker.js';

/** A Moonraker that answered. */
export interface FoundPrinter {
  /** Base URL that worked, e.g. "http://192.168.0.40" or "http://192.168.0.40:7125". */
  address: string;
  ip: string;
  hostname?: string;
  moonrakerVersion: string;
  klippyState: KlippyState;
  /** Moonraker wants an API key we don't have: it's there but we can't use it yet. */
  needsKey?: boolean;
}

export interface ProbeOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiKey?: string;
}

/** Ports to try, in order: Mainsail's nginx proxies Moonraker on 80; 7125 is Moonraker itself. */
export const MOONRAKER_PORTS = [80, 7125] as const;

/** Ask one host whether it runs Moonraker. Never throws: null = nothing there. */
export async function probeHost(host: string, opts: ProbeOptions = {}): Promise<FoundPrinter | null> {
  const { ip, port } = splitHostPort(host);
  const ports = port ? [port] : MOONRAKER_PORTS;
  // All ports at once (a missing host costs one timeout, not one per port); the first port in the list wins.
  const results = await Promise.all(ports.map((p) => probePort(ip, p, opts)));
  return results.find((r) => r && !r.needsKey) ?? results.find((r) => r) ?? null;
}

async function probePort(ip: string, p: number, opts: ProbeOptions): Promise<FoundPrinter | null> {
  const address = p === 80 ? `http://${ip}` : `http://${ip}:${p}`;
  const mr = new MoonrakerClient({ baseUrl: address, apiKey: opts.apiKey, timeoutMs: opts.timeoutMs ?? 1500, fetch: opts.fetch });
  try {
    const server = await mr.serverInfo();
    const printer = await mr.printerInfo().catch(() => undefined);
    return {
      address,
      ip,
      hostname: printer?.hostname,
      moonrakerVersion: server.moonraker_version,
      klippyState: printer?.state ?? server.klippy_state,
    };
  } catch (e) {
    if (e && typeof e === 'object' && 'unauthorized' in e && (e as { unauthorized: boolean }).unauthorized)
      return { address, ip, moonrakerVersion: '?', klippyState: 'disconnected', needsKey: true };
    return null;
  }
}

/** "192.168.0.40", "192.168.0.40:7125", "pi.local", "http://pi.local/" → ip/host + optional port. */
export function splitHostPort(input: string): { ip: string; port?: number } {
  const s = input.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(s);
  const ip = (m?.[1] ?? s).toLowerCase();
  const port = m?.[2] ? Number(m[2]) : undefined;
  return { ip, port };
}

/** What a user may type in "Find by IP": IPv4 or a hostname, optional port. Returns why not, or null. */
export function checkAddress(input: string): string | null {
  const { ip, port } = splitHostPort(input);
  if (!ip) return 'Type the Pi’s IP address or name, e.g. 192.168.0.40 or ratrig300.local';
  if (port !== undefined && (port < 1 || port > 65535)) return 'The port must be between 1 and 65535';
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) return v4.slice(1).every((o) => Number(o) <= 255) ? null : 'That isn’t a valid IP address';
  if (/^\d+(\.\d+)*$/.test(ip)) return 'That isn’t a valid IP address';
  if (!/^[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/.test(ip)) return 'Names may only use letters, digits, dots and “-”';
  return null;
}

// ---- Subnet scan ---------------------------------------------------------------

/** One IPv4 address of this PC, as Node's os.networkInterfaces() gives it. */
export interface LocalAddress {
  address: string;
  netmask: string;
  family: string | number;
  internal: boolean;
  /** Interface name (eno1, wlan0, docker0…), when known. */
  iface?: string;
}

/** Virtual interfaces never lead to a printer: Docker, VMs, VPNs. */
const VIRTUAL_IFACE = /^(docker|br-|veth|virbr|vmnet|vboxnet|tailscale|zt|wg|tun|tap|lxc|lxd|podman|cni|flannel)/i;

const toInt = (ip: string) => ip.split('.').reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
const toIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');

/**
 * Addresses to scan: every host on the PC's private IPv4 subnets, capped at a /24
 * around the PC's own address (a /16 would be 65 000 probes), without the PC itself.
 * Virtual interfaces (Docker 172.17/16, link-local 169.254) are skipped.
 */
export function scanTargets(locals: LocalAddress[]): string[] {
  const out = new Set<string>();
  for (const l of locals) {
    if (l.internal || !(l.family === 'IPv4' || l.family === 4)) continue;
    if (l.iface && VIRTUAL_IFACE.test(l.iface)) continue;
    if (!isPrivateV4(l.address) || l.address.startsWith('169.254.') || l.address.startsWith('172.17.')) continue;
    const ip = toInt(l.address);
    let mask = toInt(l.netmask);
    if (mask < toInt('255.255.255.0')) mask = toInt('255.255.255.0');
    const net = (ip & mask) >>> 0;
    const broadcast = (net | (~mask >>> 0)) >>> 0;
    for (let h = net + 1; h < broadcast; h++) if (h !== ip) out.add(toIp(h));
  }
  return [...out];
}

export function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

export interface ScanOptions extends ProbeOptions {
  /** Hosts probed at once (default 96). */
  concurrency?: number;
  onFound?: (p: FoundPrinter) => void;
  /** Called after each host, for a progress bar. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  /** Injected for tests. */
  probe?: (host: string, opts: ProbeOptions) => Promise<FoundPrinter | null>;
}

/** Probe every target; resolves with all Moonrakers found, sorted by IP. */
export async function scanHosts(targets: string[], opts: ScanOptions = {}): Promise<FoundPrinter[]> {
  const probe = opts.probe ?? probeHost;
  return pool(targets, opts, (host) => probe(host, opts), opts.onFound);
}

/** Run probe over targets, `concurrency` at a time; the hits sorted by IP. */
async function pool<T extends { ip: string }>(
  targets: string[],
  opts: { concurrency?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void },
  probe: (host: string) => Promise<T | null>,
  onFound?: (p: T) => void,
): Promise<T[]> {
  const found: T[] = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < targets.length && !opts.signal?.aborted) {
      const host = targets[next++]!;
      const p = await probe(host).catch(() => null);
      done++;
      if (p && !opts.signal?.aborted) {
        found.push(p);
        onFound?.(p);
      }
      opts.onProgress?.(done, targets.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 96, targets.length) }, worker));
  return found.sort((a, b) => toInt(a.ip) - toInt(b.ip));
}

// ---- Pis still installing (Q189) -------------------------------------------------

/** A Pi whose first-start install page (port 7130) answered: no Moonraker yet, but it says its name. */
export interface InstallingPi {
  ip: string;
  hostname?: string;
}

/** Port of the Pi's install progress page (r3dtech-status.py); same value as first-boot's INSTALL_STATUS_PORT. */
const INSTALL_PAGE_PORT = 7130;

/** Ask one host for its install page. Never throws: null = nothing there. */
export async function probeInstallPage(host: string, opts: ProbeOptions = {}): Promise<InstallingPi | null> {
  const { ip } = splitHostPort(host);
  const f = opts.fetch ?? fetch;
  try {
    const res = await f(`http://${ip}:${INSTALL_PAGE_PORT}/r3dtech/status`, { signal: AbortSignal.timeout(opts.timeoutMs ?? 1500) });
    if (!res.ok) return null;
    const j = (await res.json()) as { state?: unknown; pieces?: unknown; hostname?: unknown };
    if (!j || typeof j.state !== 'string' || !Array.isArray(j.pieces)) return null;
    return { ip, hostname: typeof j.hostname === 'string' && j.hostname ? j.hostname : undefined };
  } catch {
    return null;
  }
}

/** Every host whose install page answers, sorted by IP. */
export async function scanInstallPages(
  targets: string[],
  opts: ScanOptions & { probeInstall?: (host: string, o: ProbeOptions) => Promise<InstallingPi | null> } = {},
): Promise<InstallingPi[]> {
  const probe = opts.probeInstall ?? probeInstallPage;
  return pool(targets, opts, (host) => probe(host, opts));
}

// ---- Names ---------------------------------------------------------------------

/** Builder rule: lowercase letters, digits and "-", 1–63 long, not starting/ending with "-". */
export function isValidPrinterName(name: string): boolean {
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name);
}

/** "kitchen-v4" → "kitchen-v4.local"; leaves names that already have a dot alone. */
export function mdnsName(name: string): string {
  const n = name.trim().toLowerCase();
  return n.includes('.') ? n : `${n}.local`;
}

/** Hostname match ignoring case and a trailing ".local". */
export function sameHost(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const norm = (s: string) => s.trim().toLowerCase().replace(/\.local\.?$/, '');
  return norm(a) === norm(b);
}

/** Q298: what the PC saw at the static IP typed in step 5 (ping or a TCP answer; the hostname when Moonraker answers). */
export interface IpInUse {
  inUse: boolean;
  hostname?: string;
}

/** Q298: the note under the static IP field: a clash warning, or null when the address is free. */
export function ipInUseText(r: IpInUse, ip: string, ourName: string): { level: 'warn' | 'info'; text: string } | null {
  if (!r.inUse) return null;
  if (r.hostname && sameHost(r.hostname, ourName))
    return { level: 'info', text: `${r.hostname} already answers at ${ip}. That’s fine if you’re setting up the same Pi again.` };
  return {
    level: 'warn',
    text: `Something on your network already answers at ${ip}${r.hostname ? ` (${r.hostname})` : ''}. Two devices on one address both lose their connection. Pick a free address outside your router’s automatic range, or switch that device off for good.`,
  };
}

/** Q298: shown whenever Static IP is on. */
export const ROUTER_RESERVATION_NOTE =
  'Does your router already keep a fixed address for this Pi (a reservation)? Then leave Static IP off: the router hands it that address by itself.';
