// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// design-t9-no-ratos §2a (Q145 = 2): after step 9 saves, the add-ons the picked hardware needs are installed on the Pi
// with RavenOS/scripts/ravenos-addon.sh, as the printer user over SSH (no root). The script checks every step first,
// so a second run changes nothing. The renderer sends only an add-on's name; the library entry is looked up here.
// Add-ons by GitHub link (Q596) go the same way as library ones; the Pi keeps their list (Moonraker database), so any PC can
// remove them again.
// Beacon (printer data) → ravenos-addon.sh; every library add-on (Raven Profiler) → ravenos-addon.py with its entry.
'use strict';

const core = require('../lib/core.cjs');
const { q } = require('./pi-ssh.cjs');

/**
 * Run on the Pi: does printer.cfg, or a file it includes, have one of these sections? Prints the first file that does.
 * Follows [include] as Klipper does, so the backups next to the files don't count.
 */
const USES = `
import glob, os, re, sys
root = os.path.expanduser("~/printer_data/config")
want = re.compile(r"^\\[\\s*(" + "|".join(sys.argv[1:]) + r")[\\s\\]]")
todo, seen = [os.path.join(root, "printer.cfg")], set()
while todo:
    f = os.path.realpath(todo.pop(0))
    if f in seen or not os.path.isfile(f):
        continue
    seen.add(f)
    for line in open(f, errors="replace"):
        if want.match(line):
            print(os.path.relpath(f, root))
            sys.exit()
        m = re.match(r"^\\[\\s*include\\s+([^\\]]+?)\\s*\\]", line)
        if m:
            todo += sorted(glob.glob(os.path.join(os.path.dirname(f), m.group(1))))
`;

const DB = ['r3dtech', 'githubAddons'];
const { inspect } = require('./github-addons.cjs');

function create({ sessionFor, unitBoards }) {
  const scripts = (s) => `${s.home}/printer_data/config/RavenOS/scripts`;
  /**
   * A library add-on as the Pi's ravenos-addon.py takes it: the library entry as it is, plus the unit's boards
   * (Klipper name + the maker's USB name, from the library board profiles) so it can fill their serial lines.
   */
  function specOf(id) {
    const a = core.libraryAddonOf(id);
    if (!a) return null;
    const mmu = core.libraryMmus().find((m) => m.addon.name === id);
    return JSON.stringify({ ...a, boards: mmu ? unitBoards(mmu) : [] });
  }
  /** Runs one add-on command: Beacon through ravenos-addon.sh, every library add-on through ravenos-addon.py. */
  async function run(address, id, cmd, sender, why, say) {
    if (!core.isPiAddonId(id)) throw new Error('Unknown add-on.');
    const s = await sessionFor(address, sender, why);
    const lib = specOf(id);
    const script = `${scripts(s)}/${lib ? 'ravenos-addon.py' : 'ravenos-addon.sh'}`;
    if ((await s.run(`test -f ${q(script)}`)).code !== 0) {
      if (cmd === 'remove') return { code: 0, out: `ravenos-addon: ${id} not installed`, err: '' };
      throw new Error(`RavenOS on this Pi is too old (no RavenOS/scripts/${lib ? 'ravenos-addon.py' : 'ravenos-addon.sh'}). Update RavenOS in Mainsail’s Update Manager, then save again.`);
    }
    return lib ? s.run(`python3 ${q(script)} ${cmd}`, { stdin: lib, onLine: say }) : s.run(`bash ${q(script)} ${cmd} ${q(id)}`, { onLine: say });
  }
  /** Installs one add-on; lines go to say. Resolves 'installed' | 'already'. Throws the script's own message. */
  async function install(address, id, sender, say) {
    const r = await run(address, id, 'install', sender, 'install its add-ons', say);
    const out = core.addonScriptResult(r.code, `${r.out}\n${r.err}`);
    if (out.error) throw new Error(out.error);
    return out.state;
  }
  /** A4/A5: removes a library add-on the hardware doesn't use any more. Resolves 'removed' | 'absent' | 'later' (a print is running). */
  async function remove(address, id, sender, say, printing = false) {
    if (!core.libraryAddonOf(id)) throw new Error('Unknown add-on.');
    if (printing) return (await there(address, id, sender)) ? 'later' : 'absent';
    const r = await run(address, id, 'remove', sender, 'remove an add-on it no longer needs', say);
    const out = core.addonScriptResult(r.code, `${r.out}\n${r.err}`);
    if (out.error) throw new Error(out.error);
    return out.state;
  }
  /** Is the add-on's folder on the Pi? */
  async function there(address, id, sender) {
    const s = await sessionFor(address, sender, 'look at its add-ons');
    return (await s.run(`test -d ${q(`${s.home}/${id}`)}`)).code === 0;
  }

  // ---- by GitHub link ----
  const linked = async (mr) => {
    const v = await mr.dbGet(...DB).catch(() => null);
    return Array.isArray(v) ? v.filter((a) => a && typeof a.name === 'string' && typeof a.repo === 'string' && Array.isArray(a.files)) : [];
  };
  async function runLinked(address, addon, cmd, sender, say) {
    const s = await sessionFor(address, sender, `${cmd} an add-on from GitHub`);
    const script = `${scripts(s)}/ravenos-addon.py`;
    const r = await s.run(`python3 ${q(script)} ${cmd}`, { stdin: JSON.stringify({ ...addon, boards: [] }), onLine: say });
    const out = core.addonScriptResult(r.code, `${r.out}\n${r.err}`);
    if (out.error) throw new Error(out.error);
    return out.state;
  }
  /** Installs what the link brings (read from GitHub again; offline: as it was installed before). 'installed' | 'already'. */
  async function installLinked(address, link, mr, sender, say) {
    const list = await linked(mr);
    const name = core.githubName(String(link));
    const before = list.find((a) => core.githubName(a.repo)?.toLowerCase() === name?.toLowerCase());
    let addon;
    try {
      addon = (await inspect(link)).addon;
    } catch (e) {
      if (!before) throw e;
      addon = before;
    }
    const state = await runLinked(address, addon, 'install', sender, say);
    await mr.dbSet(...DB, [...list.filter((a) => a.name !== addon.name), addon]);
    return state;
  }
  /**
   * Removes the add-ons whose link isn't on the list any more. Never TMC Autotune: it comes with every setup (Q605), so an entry
   * from the time it came by link is only taken off the list.
   * [{ name, state: 'removed' | 'later' (a print is running) | 'kept' (the printer's config still uses it) }]
   */
  async function removeUnlinked(address, links, mr, sender, say, printing = false) {
    const want = new Set(links.map((l) => core.githubName(String(l))?.toLowerCase()));
    const list = await linked(mr);
    const rows = [];
    let left = list.filter((a) => a.name !== core.AUTOTUNE_ADDON.name);
    for (const a of left.filter((x) => !want.has(core.githubName(x.repo)?.toLowerCase()))) {
      if (await there(address, a.name, sender)) {
        const s = await sessionFor(address, sender, 'remove an add-on');
        const names = core.addonSections(a).filter((n) => /^[\w.-]+$/.test(n));
        const u = await s.run(`python3 -I - ${names.map(q).join(' ')}`, { stdin: USES });
        if (u.code !== 0) throw new Error(`couldn't check whether your config still uses ${a.name} (${String(u.err).trim().split('\n').pop()})`);
        const state = u.out.trim() ? 'kept' : printing ? 'later' : await runLinked(address, a, 'remove', sender, say);
        if (state !== 'absent') rows.push({ name: a.name, state });
        if (state === 'kept' || state === 'later') continue; // asked again at the next save
      }
      left = left.filter((x) => x.name !== a.name);
    }
    if (left.length !== list.length) await mr.dbSet(...DB, left);
    return rows;
  }
  return { install, remove, installLinked, removeUnlinked };
}

module.exports = { create };
