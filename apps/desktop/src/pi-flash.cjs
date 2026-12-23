// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// T7 step 3 (docs/design-t7-flasher.md §2.5): the Board preparation calls, run by our own flasher. The board's build
// settings come from our library (core flasher.ts); the Pi runs RavenOS/scripts/ravenos-flash.sh as
// root over SSH (pi-ssh.cjs).
'use strict';

const core = require('../lib/core.cjs');
const libraryData = require('./library-data.cjs');
const { session, q } = require('./pi-ssh.cjs');

const WORK = /^\/tmp\/ravenos-flash\.[A-Za-z0-9]{6,}$/;
const STM32_DFU = '0483:df11';
const RP2040_BOOT = '2e8a:0003';

/** The board behind a boardPath the screens send ("/library/boards/<id>/"), from our library. */
async function boardFor(boardPath) {
  const folder = core.folderOfBoardPath(boardPath);
  if (!folder) throw new Error('Bad board.');
  return core.flashBoardFromFiles(await libraryData.files(), folder);
}

const lastError = (r) => {
  const lines = `${r.err}\n${r.out}`.split('\n').map((l) => l.trim()).filter(Boolean);
  const e = lines.reverse().find((l) => l.startsWith('ERROR: '));
  return e ? e.slice(7) : lines[0] || `The Pi’s flasher stopped (exit ${r.code}).`;
};

function create({ mrFor, ipOf }) {
  /** The printer's name (for its saved build password); null when Moonraker doesn't say. */
  const hostnameOf = async (address) => {
    try {
      const h = (await mrFor(address, 5000).get('/printer/info'))?.hostname;
      return typeof h === 'string' && /^[A-Za-z0-9-]{1,63}$/.test(h) ? h : null;
    } catch {
      return null;
    }
  };
  const sessionFor = async (address, sender, purpose) => session(ipOf(address), await hostnameOf(address), sender, purpose);

  /**
   * Add-on boards (ViViD): the unit's own USB name (vivid_<chip id>) for its Klipper section, read on the Pi: where the
   * section's serial: points (also through /dev/RatOS links), matched against /dev/serial/by-id. Other boards: who as is.
   */
  async function withAddonSerial(address, s, board, who = {}) {
    if (!board.addonUsbName) return who;
    if (!who.mcuName) throw new Error(`Which Klipper section ${board.name} belongs to isn’t known.`);
    let serial = '';
    try {
      const st = await mrFor(address, 8000).get('/printer/objects/query?configfile=settings');
      const v = st?.status?.configfile?.settings?.[`mcu ${who.mcuName}`]?.serial;
      if (typeof v === 'string' && /^\/dev\/[A-Za-z0-9._\/:-]+$/.test(v)) serial = v;
    } catch {
      // Klipper not answering: fall back to the only unit on USB
    }
    const target = serial ? (await s.run(`readlink -f -- ${q(serial)} 2>/dev/null`)).out.trim() : '';
    const list = (await s.run('for f in /dev/serial/by-id/*; do [ -e "$f" ] && printf "%s\\t%s\\n" "${f##*/}" "$(readlink -f -- "$f")"; done')).out;
    const byId = list.split('\n').map((l) => l.split('\t')).filter((p) => p.length === 2).map(([name, real]) => ({ name, real }));
    return { ...who, usbSerial: core.addonUsbSerial(board.addonUsbName, serial ? target || serial : '', byId) };
  }

  /** Runs one ravenos-flash.sh call as root; lines go to say. Throws the script's own error. */
  const script = (s) => `${s.home}/printer_data/config/RavenOS/scripts/ravenos-flash.sh`;
  async function step(s, args, say) {
    const r = await s.sudo(`bash ${q(script(s))} ${args.map(q).join(' ')}`, { onLine: say });
    if (r.code !== 0) throw new Error(lastError(r));
    return r;
  }

  /** A work folder with the plan's seed files; `fn(dir)` runs in it and the folder is always removed. */
  async function inWorkDir(s, plan, say, fn) {
    if ((await s.run(`test -f ${q(script(s))}`)).code !== 0) {
      throw new Error('RavenOS isn’t on this Pi yet (no RavenOS/scripts/ravenos-flash.sh in its config folder). Update RavenOS in Mainsail’s Update Manager, then try again.');
    }
    for (const cmd of new Set(plan.steps.map((st) => st[0]))) {
      if ((await s.run(`grep -qE ${q(`^#   ${cmd} `)} ${q(script(s))}`)).code !== 0) throw new Error('RavenOS on this Pi is older than this app and can’t flash this way yet. Update RavenOS in Mainsail’s Update Manager, then try again.');
    }
    const dir = (await s.run('mktemp -d /tmp/ravenos-flash.XXXXXXXX')).out.trim();
    if (!WORK.test(dir)) throw new Error('The Pi couldn’t make a work folder in /tmp.');
    try {
      for (const [name, text] of Object.entries(plan.files)) await s.put(`${dir}/${name}`, text);
      return await fn(dir);
    } finally {
      await step(s, ['clean', dir], () => {}).catch((e) => say(`Couldn’t remove the work folder ${dir}: ${e.message}`));
    }
  }

  /** The CAN nodes on the bus (stops Klipper for a moment, like Katapult's query always did). */
  async function canQuery(s, iface) {
    const r = await s.sudo(`bash ${q(script(s))} can-query ${q(iface)}`);
    return r.code === 0 ? core.parseCanQuery(`${r.out}\n${r.err}`) : [];
  }

  /**
   * The one new board waiting in Katapult on the CAN bus. After a BOOT mode flash the user first has to connect the CAN
   * cable, so it's looked for up to 5 minutes; else it should be there already (up to 20 s).
   */
  async function newInKatapult(s, iface, known, method, say) {
    const boot = method === 'dfu';
    if (boot) say('Katapult is on it. Now turn the printer’s power off, unplug the board’s USB cable, connect its CAN cable and turn the power on. Klipper then goes on over the CAN cable by itself. If the Pi went off too, start this flash once more when it’s back and pick the CAN cable.');
    const end = Date.now() + (boot ? 300_000 : 20_000);
    for (;;) {
      const now = core.waitingInKatapult(await canQuery(s, iface), known);
      if (now.length === 1) {
        say(`It’s waiting on the CAN bus as ${now[0]}.`);
        return now[0];
      }
      if (now.length > 1) throw new Error(`${now.length} new boards are waiting on the CAN bus (${now.join(', ')}), so the app can’t tell which one this is. Connect only this one, then try again.`);
      if (Date.now() > end) break;
      await new Promise((r) => setTimeout(r, boot ? 6000 : 3000));
    }
    throw new Error(
      boot
        ? 'Katapult is on the board, but it didn’t show up on the CAN bus within 5 minutes, so Klipper isn’t on it yet. Check its CAN cable, power and the 120 Ω jumpers, then flash it again over the CAN cable.'
        : 'No new board is waiting on the CAN bus. Check its CAN cable, power and the 120 Ω jumpers. If they’re fine, flash it in BOOT mode.',
    );
  }

  return {
    boardFor,
    /** The logged-in SSH session for this printer (also used by the add-on installer, pi-addons.cjs). */
    sessionFor,

    /** One flash (engine-flash): plan → seed files → build + flash steps on the Pi. Resolves { uuid } when findUuid found one. */
    async flash(sender, address, boardPath, job, { findUuid = false, skip = [] } = {}, say = () => {}) {
      const board = await boardFor(boardPath);
      const s = await sessionFor(address, sender);
      const plan = core.flashPlan(board, { ...job, findUuid, who: await withAddonSerial(address, s, board, job.who) });
      const iface = job.iface ?? 'can0';
      say(`Building Klipper for ${board.name} (${plan.serial}) on the Pi. This takes a few minutes.`);
      // The new board waits in Katapult on the CAN bus before one of the steps (RP2040, or shipped with Katapult: Q574).
      const onBus = plan.steps.some((st) => st.includes('@UUID'));
      let before = [];
      if (findUuid && !onBus) before = [...skip, ...(await canQuery(s, iface)).map((n) => n.uuid)];
      let found;
      await inWorkDir(s, plan, say, async (dir) => {
        for (const st of plan.steps) {
          if (st.includes('@UUID')) found = await newInKatapult(s, iface, skip, job.method, say);
          await step(s, core.stepArgs(st, dir, found), say);
        }
      });
      if (found) return { uuid: found };
      if (!findUuid) return job.uuid ? { uuid: job.uuid } : {};
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const now = (await canQuery(s, iface)).filter((n) => !before.includes(n.uuid));
        if (now.length === 1) {
          say(`It’s on the CAN bus as ${now[0].uuid}.`);
          return { uuid: now[0].uuid };
        }
        if (now.length > 1) {
          say(`More than one new board answered on the CAN bus (${now.map((n) => n.uuid).join(', ')}), so the app can’t tell which one this is. Its UUID isn’t filled in.`);
          return {};
        }
      }
      say('Flashed, but it didn’t answer on the CAN bus yet: check the CAN cable and the 120 Ω jumper, then scan in Toolboards & connection.');
      return {};
    },

    /** SD card: build only, then hand back the firmware file's bytes. */
    async sdFirmware(sender, address, boardPath, job, say = () => {}) {
      const board = await boardFor(boardPath);
      const plan = core.flashPlan(board, { ...job, method: 'sd' });
      const s = await sessionFor(address, sender);
      return inWorkDir(s, plan, say, async (dir) => {
        for (const st of plan.steps) await step(s, core.stepArgs(st, dir), say);
        return s.get(`${dir}/out/${plan.firmwareFile}`);
      });
    },

    /**
     * Raven Profiler A2: build only (nothing flashed) for a board that isn't in the library yet (`board` = core FlashBoard
     * from the profile's export). Returns the firmware size, Klipper's version and the chip dictionary (klipper.dict) the
     * PC's config check needs.
     */
    async buildCheck(sender, address, board, say = () => {}) {
      const plan = core.buildCheckPlan(board);
      const s = await sessionFor(address, sender, 'build test firmware (nothing is flashed)');
      say(`Building Klipper for ${board.name} on the Pi (build only, nothing is flashed). This takes a few minutes.`);
      return inWorkDir(s, plan, say, async (dir) => {
        for (const st of plan.steps) await step(s, core.stepArgs(st, dir), say);
        const bin = await s.get(`${dir}/out/${plan.firmwareFile}`);
        const dict = await s.get(`${dir}/out/klipper.dict`);
        const version = JSON.parse(dict.toString('utf8')).version;
        return { size: bin.length, version: typeof version === 'string' ? version : '', dict };
      });
    },

    /** Exactly one board in DFU mode (STM32) or BOOT mode (RP2040) on the Pi's USB → true; more than one → error. */
    async dfuDetect(sender, address, boardPath) {
      const board = await boardFor(boardPath);
      const id = /^CONFIG_MACH_RP2040=y$/m.test(board.firmwareConfig) ? RP2040_BOOT : STM32_DFU;
      const s = await sessionFor(address, sender);
      const n = (await s.run('lsusb')).out.split('\n').filter((l) => l.includes(` ${id} `) || l.includes(`ID ${id}`)).length;
      if (n > 1) throw new Error(`${n} boards are in ${id === STM32_DFU ? 'DFU' : 'BOOT'} mode on the Pi. Leave only the one you’re flashing in it.`);
      return n === 1;
    },

    /** The board runs Klipper under its own name (Moonraker's USB list), e.g. after flashing or the SD card. */
    async boardDetect(address, boardPath, who, sender) {
      const board = await boardFor(boardPath);
      if (board.addonUsbName) {
        // an add-on keeps its USB name, so "back" = the unit its Klipper section names answers again
        try {
          await withAddonSerial(address, await sessionFor(address, sender), board, who);
          return true;
        } catch {
          return false;
        }
      }
      const serial = core.serialOf(board, who);
      const res = await mrFor(address, 8000).get('/machine/peripherals/serial');
      return (res?.serial_devices ?? []).some((d) => typeof d?.path_by_id === 'string' && d.path_by_id.endsWith(`_${serial}-if00`));
    },

    /** The Pi's CAN interface: there, up, bitrate (from the link, else from its network config files). */
    async canInterface(sender, address, iface) {
      const s = await sessionFor(address, sender);
      const link = core.parseCanLink((await s.run(`ip -details -json link show ${q(iface)} 2>/dev/null`)).out);
      if (link.exists && link.bitrate) return link;
      const ifupdown = (await s.run(`cat /etc/network/interfaces.d/${q(iface)} 2>/dev/null`)).out;
      const nd = (await s.run(`for f in /etc/systemd/network/*.network; do [ -f "$f" ] && cat "$f" && printf '\\036'; done`)).out.split('\x1e');
      return { ...link, bitrate: link.bitrate ?? core.configuredCanBitrate(iface, ifupdown, nd) };
    },
  };
}

module.exports = { create, boardFor };
