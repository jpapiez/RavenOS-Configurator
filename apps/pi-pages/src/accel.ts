// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Accelerometer stream straight from Klipper's API through Moonraker's /klippysocket bridge
// (stock Moonraker, no extra component). Hardware decides: only sensors in this printer's config.

import { mr } from './moonraker';
import type { Sample } from './dsp';

export interface Sensor {
  /** Klipper object, e.g. "adxl345 toolboard_t0", "beacon", "lis2dw" */
  object: string;
  label: string;
  method: string;
  params: Record<string, unknown>;
}

function niceName(n: string): string {
  const m = /^toolboard_t(\d+)$/.exec(n);
  if (m) return `Toolhead T${m[1]}`;
  if (n === 'controlboard') return 'Controller board';
  return n.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

/**
 * Accelerometers come from the printer's config sections: Klipper doesn't list adxl345 / lis2dw as printer objects
 * (no status), only Beacon. Found on the 500 (2026-12-07): the toolboard ADXLs were missing from the list.
 */
export async function findSensors(): Promise<Sensor[]> {
  const [objs, cfg] = await Promise.all([
    mr.objects().catch(() => [] as string[]),
    mr
      .call<{ status: { configfile?: { settings?: Record<string, unknown> } } }>('printer.objects.query', { objects: { configfile: ['settings'] } })
      .then((r) => Object.keys(r.status.configfile?.settings ?? {}))
      .catch(() => [] as string[]),
  ]);
  const out: Sensor[] = [];
  for (const o of [...new Set([...objs, ...cfg])]) {
    const [kind, ...rest] = o.split(' ');
    const name = rest.join(' ') || kind!;
    if (kind === 'adxl345' || kind === 'lis2dw') {
      const chip = kind.toUpperCase();
      out.push({
        object: o,
        label: rest.length ? `${niceName(name)} (${chip})` : chip,
        method: `${kind}/dump_${kind}`,
        params: { sensor: name },
      });
    } else if (kind === 'beacon' && !rest.length) {
      out.push({ object: o, label: 'Beacon', method: 'beacon/dump_accel', params: {} });
    } else if (kind === 'beacon' && rest.length && rest[0] !== 'model') {
      out.push({ object: o, label: `Beacon ${name}`, method: 'beacon/dump_accel', params: { sensor: name } });
    }
  }
  // Beacon first (it's on the toolhead and always there when configured), then toolheads, then the rest
  const rank = (s: Sensor) => (s.object.startsWith('beacon') ? 0 : s.object.includes('toolboard') ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

export interface Stream {
  stop(): void;
  /** samples per second, measured */
  rate(): number;
}

/**
 * Streams samples from one sensor. Each batch of [t, x, y, z] goes to onData.
 * Klipper stops streaming by itself when the socket closes.
 */
export function stream(sensor: Sensor, onData: (batch: Sample[]) => void, onError: (msg: string) => void): Stream {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/klippysocket`);
  let count = 0;
  let since = performance.now();
  let lastRate = 0;
  let closed = false;
  ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: sensor.method, params: { ...sensor.params, response_template: {} } }));
  ws.onerror = () => !closed && onError('Klipper stream not reachable (/klippysocket).');
  ws.onclose = () => {
    if (!closed) onError('Klipper stream closed (Klipper restarted or the sensor stopped).');
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data as string);
    if (msg.error) {
      onError(msg.error.message ?? String(msg.error));
      return;
    }
    const p = msg.params;
    if (!p) return;
    // ADXL345 / LIS2DW: {data:[[t,x,y,z]…], errors, overflows}; Beacon: [[t,x,y,z]…]
    const data: Sample[] = Array.isArray(p) ? p : p.data;
    if (!data?.length) return;
    count += data.length;
    onData(data);
  };
  return {
    stop() {
      closed = true;
      ws.close();
    },
    rate() {
      const now = performance.now();
      if (now - since > 1000) {
        lastRate = (count * 1000) / (now - since);
        count = 0;
        since = now;
      }
      return lastRate;
    },
  };
}

/** Growable sample store (Float64, columns t/x/y/z). */
export class SampleBuffer {
  t = new Float64Array(4096);
  x = new Float64Array(4096);
  y = new Float64Array(4096);
  z = new Float64Array(4096);
  n = 0;
  constructor(private max = Infinity) {}
  push(batch: Sample[]) {
    if (this.n + batch.length > this.t.length) this.grow(this.n + batch.length);
    for (const s of batch) {
      this.t[this.n] = s[0];
      this.x[this.n] = s[1];
      this.y[this.n] = s[2];
      this.z[this.n] = s[3];
      this.n++;
    }
    if (this.n > this.max * 1.5) this.keepLast(this.max);
  }
  private grow(min: number) {
    const size = Math.max(min, this.t.length * 2);
    for (const k of ['t', 'x', 'y', 'z'] as const) {
      const a = new Float64Array(size);
      a.set(this[k].subarray(0, this.n));
      this[k] = a;
    }
  }
  keepLast(m: number) {
    if (this.n <= m) return;
    const off = this.n - m;
    for (const k of ['t', 'x', 'y', 'z'] as const) this[k].copyWithin(0, off, this.n);
    this.n = m;
  }
  /** Samples from the last `secs` seconds as tuples. */
  last(secs: number): Sample[] {
    if (!this.n) return [];
    const end = this.t[this.n - 1]!;
    let i = this.n - 1;
    while (i > 0 && end - this.t[i - 1]! <= secs) i--;
    return this.slice(i, this.n);
  }
  slice(a: number, b: number): Sample[] {
    const out: Sample[] = [];
    for (let i = a; i < b; i++) out.push([this.t[i]!, this.x[i]!, this.y[i]!, this.z[i]!]);
    return out;
  }
  all(): Sample[] {
    return this.slice(0, this.n);
  }
}
