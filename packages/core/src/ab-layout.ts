// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * A/B upgrades: the drive layout as plain data (docs/design-ab-upgrades.md §2 + §3). MBR, because the official image uses it
 * and the three partitions the Pi's bootloader reads (1 start, 2 boot A, 3 boot B) can all be primary ones.
 */
export interface AbPart {
  /** In sectors of 512 bytes. */
  start: number;
  size: number;
}
export interface AbPlan {
  oldId: string;
  newId: string;
  oldBoot: AbPart;
  oldRoot: AbPart;
  start: AbPart;
  bootA: AbPart;
  bootB: AbPart;
  container: AbPart;
  rootA: AbPart;
  /** Length of the new image. */
  sectors: number;
  /** Sectors holding the partition tables. */
  tables: { sector: number; data: Uint8Array }[];
}

const ALIGN = 2048; // 1 MiB
const START_SIZE = 131072; // 64 MiB
const up = (n: number) => Math.ceil(n / ALIGN) * ALIGN;
const hexId = (n: number) => (n >>> 0).toString(16).padStart(8, '0');

function table(parts: { type: number; start: number; size: number }[], id?: number): Uint8Array {
  const b = new Uint8Array(512);
  const v = new DataView(b.buffer);
  if (id !== undefined) v.setUint32(440, id, true);
  parts.forEach((p, i) => {
    const o = 446 + i * 16;
    b.set([0, 0xfe, 0xff, 0xff, p.type, 0xfe, 0xff, 0xff], o); // LBA only
    v.setUint32(o + 8, p.start, true);
    v.setUint32(o + 12, p.size, true);
  });
  b[510] = 0x55;
  b[511] = 0xaa;
  return b;
}

/** The new layout from the official image's first sector. */
export function abPlan(mbr: Uint8Array, id: number): AbPlan {
  const v = new DataView(mbr.buffer, mbr.byteOffset, mbr.byteLength);
  const part = (i: number) => ({ type: mbr[446 + i * 16 + 4]!, start: v.getUint32(446 + i * 16 + 8, true), size: v.getUint32(446 + i * 16 + 12, true) });
  const [p1, p2, p3, p4] = [part(0), part(1), part(2), part(3)];
  if (mbr[510] !== 0x55 || mbr[511] !== 0xaa || ![0x0b, 0x0c].includes(p1.type) || p2.type !== 0x83 || p3.type || p4.type)
    throw new Error("This image isn't laid out like Raspberry Pi OS, so it can't get the A/B layout.");
  const start = { start: ALIGN, size: START_SIZE };
  const bootA = { start: start.start + start.size, size: up(p1.size) };
  const bootB = { start: bootA.start + bootA.size, size: bootA.size };
  const box = bootB.start + bootB.size;
  const rootA = { start: box + ALIGN, size: up(p2.size) };
  const container = { start: box, size: ALIGN + rootA.size };
  return {
    oldId: hexId(v.getUint32(440, true)),
    newId: hexId(id),
    oldBoot: { start: p1.start, size: p1.size },
    oldRoot: { start: p2.start, size: p2.size },
    start, bootA, bootB, container, rootA,
    sectors: container.start + container.size,
    tables: [
      { sector: 0, data: table([{ type: 0x0c, ...start }, { type: 0x0c, ...bootA }, { type: 0x0c, ...bootB }, { type: 0x0f, ...container }], id) },
      { sector: box, data: table([{ type: 0x83, start: ALIGN, size: rootA.size }]) },
    ],
  };
}

/** autoboot.txt: `normal` starts every time, the other side only once, on a trial start. */
export const autobootTxt = (normal: 2 | 3) => `[all]\ntryboot_a_b=1\nboot_partition=${normal}\n[tryboot]\nboot_partition=${normal === 2 ? 3 : 2}\n`;

/** Side A's cmdline.txt: its own system partition, no enlarging over the whole drive, a crash restarts the Pi. */
export function abCmdline(original: string, oldId: string, newId: string): string {
  const words = original.trim().split(/\s+/).filter((w) => w !== 'resize' && !w.startsWith('panic='));
  const i = words.indexOf(`root=PARTUUID=${oldId}-02`);
  if (i < 0) throw new Error("cmdline.txt doesn't name the system partition as expected.");
  words[i] = `root=PARTUUID=${newId}-05`;
  return [...words, 'panic=10'].join(' ') + '\n';
}

/** Side A's fstab: boot = partition 2, system = partition 5. */
export function abFstab(original: string, oldId: string, newId: string): string {
  if (!original.includes(`PARTUUID=${oldId}-01`) || !original.includes(`PARTUUID=${oldId}-02`)) throw new Error("fstab doesn't name the partitions as expected.");
  return original.replaceAll(`PARTUUID=${oldId}-02`, `PARTUUID=${newId}-05`).replaceAll(`PARTUUID=${oldId}-01`, `PARTUUID=${newId}-02`);
}
