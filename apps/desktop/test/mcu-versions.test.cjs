// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ECOM Extensions Pty Ltd
const test = require('node:test');
const assert = require('node:assert');
const { createVersions } = require('../src/mcu-versions.cjs');

const V = 'v0.14.0-17-g9ef7a5b01';
const OCTO = '/dev/serial/by-id/usb-Klipper_stm32f429xx_btt-octopus-pro-429-if00';
const O2S = '/dev/serial/by-id/usb-Klipper_stm32f072xb_ldo-orbitool-o2s-t0-if00';
const starter = async (_a, p) =>
  p === '/printer/info' ? { software_version: `${V}-dirty` } : p === '/printer/objects/list' ? { objects: ['mcu', 'toolhead'] } : { status: { mcu: { mcu_version: V, mcu_constants: { MCU: 'linux' } } } };
const wait = async () => {};

/** Ports as on the Pi: opening one that is already open gives null. */
function ports() {
  const open = new Set();
  let reads = 0;
  return {
    reads: () => reads,
    probe: async () => {
      reads++;
      const out = {};
      for (const p of [OCTO, O2S]) {
        if (open.has(p)) { out[p] = null; continue; }
        open.add(p);
        await new Promise((r) => setTimeout(r, 15));
        open.delete(p);
        out[p] = V;
      }
      return out;
    },
  };
}

test('several requests at once are one read, and every board has its version', async () => {
  const p = ports();
  const v = createVersions({ probe: p.probe, piVersion: async () => V, get: starter, wait });
  const all = await Promise.all([v.read('a'), v.read('a'), v.read('a')]);
  for (const r of all) assert.deepEqual(r.usb, { 'btt-octopus-pro-429': V, 'ldo-orbitool-o2s-t0': V });
  assert.equal(p.reads(), 1);
  assert.deepEqual(all[0].mcus, {}); // the Pi's own process isn't a board
  await v.read('a');
  assert.equal(p.reads(), 2); // a later visit reads again
});

test('two reads side by side do miss boards (why it is one at a time)', async () => {
  const p = ports();
  const [a, b] = await Promise.all([p.probe(), p.probe()]);
  assert.ok([...Object.values(a), ...Object.values(b)].includes(null));
});

test('a board that does not answer is asked again', async () => {
  let n = 0;
  const v = createVersions({ probe: async () => ({ [OCTO]: V, [O2S]: ++n < 2 ? null : V }), piVersion: async () => V, get: starter, wait });
  assert.equal((await v.read('a')).usb['ldo-orbitool-o2s-t0'], V);
  assert.equal(n, 2);
});

test('boards Klipper holds are not asked again and again', async () => {
  let n = 0;
  const get = async (_a, p) => (p === '/printer/info' ? { software_version: V } : p === '/printer/objects/list' ? { objects: ['mcu'] } : { status: { mcu: { mcu_version: V, mcu_constants: { MCU: 'stm32f429xx' } } } });
  const r = await createVersions({ probe: async () => (n++, { [OCTO]: null }), piVersion: async () => V, get, wait }).read('a');
  assert.equal(n, 1);
  assert.equal(r.mcus.mcu, V);
});

test('Klipper restarting: the Pi’s version comes from its folder', async () => {
  const r = await createVersions({ probe: ports().probe, piVersion: async () => V, get: async () => { throw new Error('503'); }, wait }).read('a');
  assert.equal(r.pi, V);
  assert.equal(Object.keys(r.usb).length, 2);
});

test('no SSH: an answer without versions, and a flash is not held up', async () => {
  const v = createVersions({ probe: async () => { throw new Error('no ssh'); }, piVersion: async () => V, get: starter, wait });
  const r = v.read('a');
  await v.idle('a');
  assert.deepEqual((await r).usb, {});
  await v.idle('b');
});
