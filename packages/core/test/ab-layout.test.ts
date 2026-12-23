// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { abCmdline, abFstab, abPlan, autobootTxt } from '../src/index.js';

const official = () => {
  const b = new Uint8Array(512);
  const v = new DataView(b.buffer);
  v.setUint32(440, 0xaabbccdd, true);
  [[0x0c, 16384, 1048576], [0x83, 1064960, 5000000]].forEach(([t, s, n], i) => {
    b[446 + i * 16 + 4] = t!;
    v.setUint32(446 + i * 16 + 8, s!, true);
    v.setUint32(446 + i * 16 + 12, n!, true);
  });
  b[510] = 0x55;
  b[511] = 0xaa;
  return b;
};

describe('A/B layout', () => {
  it('partitions are aligned, in order and never overlap', () => {
    const p = abPlan(official(), 0x12345678);
    const all = [p.start, p.bootA, p.bootB, p.rootA];
    all.forEach((x, i) => {
      expect(x.start % 2048).toBe(0);
      if (i) expect(x.start).toBeGreaterThanOrEqual(all[i - 1]!.start + all[i - 1]!.size);
    });
    expect(p.rootA.size).toBeGreaterThanOrEqual(p.oldRoot.size);
    expect(p.container.start + p.container.size).toBe(p.rootA.start + p.rootA.size);
    expect([p.oldId, p.newId]).toEqual(['aabbccdd', '12345678']);
  });
  it('refuses any other image', () => {
    const b = official();
    b[446 + 32 + 4] = 0x83;
    expect(() => abPlan(b, 1)).toThrow(/laid out/);
    expect(() => abPlan(new Uint8Array(512), 1)).toThrow(/laid out/);
  });
  it('the trial side is always the other one', () => {
    expect(autobootTxt(2)).toBe('[all]\ntryboot_a_b=1\nboot_partition=2\n[tryboot]\nboot_partition=3\n');
    expect(autobootTxt(3)).toMatch(/boot_partition=3\n\[tryboot\]\nboot_partition=2\n$/);
  });
  it('cmdline.txt and fstab point at side A', () => {
    expect(abCmdline('console=tty1 root=PARTUUID=aabbccdd-02 rootwait resize\n', 'aabbccdd', '12345678')).toBe('console=tty1 root=PARTUUID=12345678-05 rootwait panic=10\n');
    expect(() => abCmdline('root=/dev/sda2', 'aabbccdd', '12345678')).toThrow();
    expect(abFstab('PARTUUID=aabbccdd-01 /boot/firmware\nPARTUUID=aabbccdd-02 /\n', 'aabbccdd', '12345678')).toBe('PARTUUID=12345678-02 /boot/firmware\nPARTUUID=12345678-05 /\n');
  });
});
