// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q190 = 2 (2026-12-09): while the RavenOS repo is private, a Pi can't fetch it from GitHub, so Moonraker's update
// manager can't follow it. Step 8 gets a "RavenOS" row from here instead: the Pi's folder (read over SSH) against this
// PC's RavenOS repo (branch main), and "Update" sends the missing commits as a git bundle over SSH and fast-forwards.
// Once the repo is public, the Pi's own [update_manager RavenOS] takes over again (r3dtech-install.sh adds it then).
'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { q } = require('./pi-ssh.cjs');
const { partsCommand, partsNeedInstall, installStart, installStatus, startOutcome, parseStatus } = require('./ravenos-parts.cjs');

const NAME = 'RavenOS';
const BRANCH = 'main';
const PI_DIR = 'printer_data/config/RavenOS';
const SHA = /^[0-9a-f]{40}$/;

const { sourceDir: srcDir } = require('./source-dir.cjs');
const localRepo = () => path.join(srcDir(), 'RavenOS');

function git(args, { buffer = false } = {}) {
  return new Promise((resolve, reject) =>
    execFile('git', ['-C', localRepo(), ...args], { maxBuffer: 256 << 20, encoding: buffer ? 'buffer' : 'utf-8' }, (e, out, err) =>
      e ? reject(Object.assign(new Error(String(err || e.message).trim()), { code: e.code })) : resolve(out),
    ),
  );
}
const has = (sha) => git(['cat-file', '-e', `${sha}^{commit}`]).then(() => true, () => false);
const isAncestor = (a, b) => git(['merge-base', '--is-ancestor', a, b]).then(() => true, () => false);
const label = (sha) => git(['describe', '--tags', '--always', sha]).then((s) => s.trim(), () => sha.slice(0, 7));

async function partsPending(s, dir) {
  const r = await s.run(partsCommand(dir)).catch(() => null);
  return r ? partsNeedInstall(r.out) : true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const INSTALL_LIMIT = 15 * 60_000;

/**
 * Q551 = 1: install the system parts without the password (the Pi's ravenos-parts route). false = this Pi has no such
 * route yet, so the caller uses the password box as before. Throws when the install can't run now or fails.
 */
async function installPartsNoPassword(s, onLine) {
  const r = await s.run(installStart());
  const start = startOutcome(r.code, r.out, r.err);
  if (start.kind === 'fallback') return false;
  if (start.kind === 'blocked') throw new Error(`The RavenOS system parts couldn’t be installed: ${start.reason}`);
  const until = Date.now() + INSTALL_LIMIT;
  let last = '';
  for (;;) {
    await sleep(2000);
    const st = parseStatus((await s.run(installStatus()).catch(() => ({ out: '' }))).out);
    if (st && st.message && st.message !== last) onLine((last = st.message));
    if (st && !st.installing) {
      if (st.result === 'ok') return true;
      throw new Error(`The RavenOS system parts couldn’t be installed: ${st.message || 'the install stopped without a result'}`);
    }
    if (Date.now() > until) throw new Error('The RavenOS system parts didn’t finish installing within 15 minutes (the Pi’s System page shows how it ends).');
  }
}

function create({ sessionFor }) {
  /** The Pi's folder: HEAD and tracked files changed by hand. null = no RavenOS folder there. */
  async function piState(s) {
    const r = await s.run(`cd ${q(`${s.home}/${PI_DIR}`)} 2>/dev/null && git rev-parse HEAD && git status --porcelain --untracked-files=no`);
    if (r.code !== 0) return null;
    const [sha, ...changed] = r.out.split('\n').map((l) => l.trim());
    if (!SHA.test(sha || '')) return null;
    return { sha, changed: changed.filter(Boolean) };
  }

  const problem = (text, extra = {}) => ({ configured_type: 'git_repo', channel: 'from this PC', is_valid: false, warnings: [text], ...extra });

  /** A Moonraker-style update entry for step 8 (core updateItems reads it like any other). */
  async function entry(address, sender) {
    if (!fs.existsSync(path.join(localRepo(), '.git'))) return problem(`RavenOS isn’t on this computer (looked in ${srcDir()}).`);
    let s;
    try {
      s = await sessionFor(address, sender, 'check its RavenOS folder');
    } catch (e) {
      return problem(`The app couldn’t log in to the Pi to check it: ${e.message}`);
    }
    const pi = await piState(s);
    if (!pi) return problem('There’s no RavenOS folder on this Pi.');
    const head = (await git(['rev-parse', BRANCH])).trim();
    const latest = await label(head);
    if (!(await has(pi.sha))) return problem('The Pi has RavenOS changes this computer doesn’t know (made elsewhere), so it’s left alone.', { version: pi.sha.slice(0, 7), remote_version: latest });
    const current = await label(pi.sha);
    if (!(await isAncestor(pi.sha, head))) return problem('The Pi’s RavenOS is on a version that isn’t part of main here, so it’s left alone.', { version: current, remote_version: latest });
    const log = (await git(['log', '--format=%H%x1f%s%x1f%an%x1f%ct', `${pi.sha}..${head}`])).split('\n').filter(Boolean);
    const commits = log.map((l) => {
      const [sha, subject, author, date] = l.split('\x1f');
      return { sha, subject, author, date: Number(date) };
    });
    return {
      configured_type: 'git_repo',
      channel: 'from this PC',
      version: current,
      remote_version: latest,
      full_version_string: current,
      commits_behind: commits,
      commits_behind_count: commits.length,
      is_valid: true,
      is_dirty: pi.changed.length > 0,
      warnings: [],
      anomalies: [],
    };
  }

  /**
   * Send main to the Pi and fast-forward its folder. Restarts Moonraker when our Moonraker part changed (waitForServer
   * waits for it), then Klipper (as managed_services: klipper did; its start links new modules, ravenos-modules.conf).
   */
  async function update(address, sender, { onLine, mr, waitForServer }) {
    const s = await sessionFor(address, sender, 'update its RavenOS folder');
    const pi = await piState(s);
    if (!pi) throw new Error('There’s no RavenOS folder on this Pi.');
    if (pi.changed.length) throw new Error('Files in the Pi’s RavenOS folder were changed by hand, so it’s left alone.');
    const head = (await git(['rev-parse', BRANCH])).trim();
    if (pi.sha === head) return;
    if (!(await has(pi.sha)) || !(await isAncestor(pi.sha, head))) throw new Error('The Pi’s RavenOS isn’t an older version of main here, so it’s left alone.');
    onLine(`Sending ${await label(head)} from this computer…`);
    const bundle = await git(['bundle', 'create', '-', `${pi.sha}..${BRANCH}`], { buffer: true });
    const dir = q(`${s.home}/${PI_DIR}`);
    // origin/main moves too, so the folder looks like a normal pull once the repo is public.
    const r = await s.run(
      `set -e; b=$(mktemp /tmp/ravenos-XXXXXX.bundle); trap 'rm -f "$b"' EXIT; cat > "$b"; cd ${dir}; ` +
        `git fetch -q "$b" ${BRANCH}:refs/remotes/origin/${BRANCH}; git merge -q --ff-only refs/remotes/origin/${BRANCH}; git rev-parse HEAD`,
      { stdin: bundle, onLine },
    );
    if (r.code !== 0) throw new Error(`The Pi couldn’t take the update: ${(r.err || r.out).trim().split('\n').pop()}`);
    if (r.out.trim().split('\n').pop() !== head) throw new Error('The Pi’s RavenOS didn’t end up on the sent version.');
    onLine(`RavenOS is now ${await label(head)}`);
    const changed = (await git(['diff', '--name-only', pi.sha, head])).split('\n');
    // The root-owned parts (screen rotation tool, A/B check, fan, login logo, sudoers lines) are copies made by
    // ravenos-system.sh: a new script in the folder does nothing until it runs again (found on the 500 2026-12-12: the
    // Screen page said "No touch screen installed"). It checks every step first, so running it again is safe.
    // Q533: only when the parts' checksum differs from the one noted at the last install (the same sum the System page
    // uses; comment-only changes don't count), so a comment or a non-part script
    // installs nothing. Q551: installed through the Pi's passwordless route; the password box only on older Pis.
    if (changed.some((f) => f.startsWith('scripts/'))) {
      if (!(await partsPending(s, dir))) onLine('System parts unchanged');
      else {
        onLine('Installing the RavenOS system parts…');
        if (await installPartsNoPassword(s, onLine)) onLine('System parts installed');
        else {
          // a Pi without the passwordless route yet (set up before it): the password box, as before
          const sys = await s.sudo(`bash ${dir}/scripts/ravenos-system.sh ${q(s.user)}`, { onLine });
          if (sys.code !== 0) throw new Error(`The RavenOS system parts couldn’t be installed: ${(sys.err || sys.out).trim().split('\n').pop()}`);
        }
      }
    }
    if (changed.some((f) => f.startsWith('moonraker/'))) {
      onLine('Our Moonraker part changed: restarting Moonraker…');
      await mr.post('/machine/services/restart', { service: 'moonraker' }).catch(() => {});
      if (!(await waitForServer(120_000))) throw new Error('Moonraker didn’t come back within 2 minutes');
    }
    await mr.post('/machine/services/restart', { service: 'klipper' });
  }

  return { NAME, entry, update };
}

module.exports = { create };
