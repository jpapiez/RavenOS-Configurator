// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 ECOM Extensions Pty Ltd
// Klipper versions for Board preparation: the Pi's own, and every board's. Only one read per printer at a time: a board's
// USB port can be opened once, so two reads at the same moment each miss boards, and a missed board looked like one that
// needs flashing (300, 2026-12-19).

const TRIES = 3;

/**
 * probe(address, sender) → { <by-id path>: version | null } (USB boards asked directly; throws without SSH)
 * piVersion(address, sender) → the Pi's Klipper version over SSH, or undefined
 * get(address, path) → Moonraker result (throws when it doesn't answer)
 */
function createVersions({ probe, piVersion, get, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const reading = new Map();

  async function readOnce(address, sender) {
    const out = { pi: undefined, mcus: {}, usb: {} };
    // Boards Klipper is connected to (mcu, mcu toolboard_t0 …).
    try {
      out.pi = (await get(address, '/printer/info'))?.software_version;
      const list = await get(address, '/printer/objects/list');
      const names = (list?.objects || []).filter((o) => o === 'mcu' || o.startsWith('mcu '));
      if (names.length) {
        const q = await get(address, `/printer/objects/query?${names.map((n) => encodeURIComponent(n) + '=mcu_version,mcu_constants').join('&')}`);
        for (const n of names) {
          const v = q?.status?.[n]?.mcu_version;
          // The Pi's own host process (the starter setup names it [mcu]) isn't a board: its version must not show as the main board's.
          if (/^linux/i.test(String(q?.status?.[n]?.mcu_constants?.MCU ?? ''))) continue;
          if (typeof v === 'string') out.mcus[n === 'mcu' ? 'mcu' : n.slice(4)] = v;
        }
      }
    } catch {
      /* Klipper not ready: the boards are asked below */
    }
    // USB boards Klipper isn't connected to (a new Pi still runs the starter printer.cfg): ask each board itself, by its
    // USB name (<board id>, <id>-t0, <id>-b2), so Board preparation can say "up to date" (user 2026-12-12).
    try {
      for (let i = 0; i < TRIES; i++) {
        const found = await probe(address, sender);
        for (const [p, v] of Object.entries(found)) {
          const name = /\/usb-Klipper_[a-z0-9]+_(.+)-if\d\d$/i.exec(p)?.[1];
          if (name && typeof v === 'string') out.usb[name] = v;
        }
        // No answer: busy for a moment, so ask again. Boards Klipper holds never answer here; Klipper reported those above.
        if (Object.keys(out.mcus).length || Object.values(found).every((v) => typeof v === 'string')) break;
        if (i < TRIES - 1) await wait(1500);
      }
      // Klipper is just restarting: its version from its folder on the Pi.
      if (!out.pi) out.pi = await piVersion(address, sender);
    } catch {
      /* no SSH or an older Pi: versions come from Klipper only */
    }
    return out;
  }

  /** A second request while one runs gets the same answer. */
  function read(address, sender) {
    if (!reading.has(address)) reading.set(address, readOnce(address, sender).finally(() => reading.delete(address)));
    return reading.get(address);
  }
  /** Before a flash: wait until no read holds the board's port. */
  const idle = (address) => reading.get(address)?.then(() => {}, () => {}) ?? Promise.resolve();
  return { read, idle };
}

module.exports = { createVersions };
