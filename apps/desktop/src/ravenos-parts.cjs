// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Q533 (design-q533-parts-ignore-comments.md): whether a RavenOS update needs the system parts installed again. Uses the
// same checksum as the Pi's System page (ravenos-parts.sh sum: whole-line comments and blank lines don't count).
'use strict';

const PARTS_SUM = /^[0-9a-f]{16}$/;

/** Line 1: the folder's parts sum (its own ravenos-parts.sh, no root); line 2: the sum noted at the last install. */
const partsCommand = (dir) =>
  `printf '%s\\n%s\\n' "$(bash ${dir}/scripts/ravenos-parts.sh sum ${dir}/scripts 2>/dev/null)" "$(cat /usr/local/lib/ravenos/parts-sum 2>/dev/null)"`;

/**
 * The decision from partsCommand's output. false = the installed parts match the folder, so skip them; true = install
 * (they differ, or the Pi has no noted sum yet: an older RavenOS).
 */
function partsNeedInstall(out) {
  const [now = '', was = ''] = String(out || '').split('\n').map((l) => l.trim());
  if (!PARTS_SUM.test(now) || !PARTS_SUM.test(was)) return true;
  return now !== was;
}

// Q551 = 1 (2026-12-18): the update installs the parts through the Pi's own passwordless route (sudoers line
// 034-ravenos-parts, the same one the System page's Install uses), so it never asks for the Pi password. The install runs
// in its own unit (ravenos-parts-install); the update follows it through `status` until it's done.
const PARTS_TOOL = '/usr/local/sbin/ravenos-parts';
const installStart = () => `sudo -n ${PARTS_TOOL} install`;
const installStatus = () => `sudo -n ${PARTS_TOOL} status`;

/**
 * How installStart went. 'started'; 'blocked' + reason (our tool said why it can't run now: printing, A/B checks…);
 * 'fallback' = the Pi has no passwordless route yet (set up before it, or by an older RavenOS): use the password box.
 */
function startOutcome(code, out, err) {
  if (code === 0) return { kind: 'started' };
  const msg = String(err || out || '').trim().split('\n').pop() || '';
  if (msg.startsWith('ravenos-parts: ') && !/older RavenOS/.test(msg)) return { kind: 'blocked', reason: msg.slice('ravenos-parts: '.length) };
  return { kind: 'fallback' };
}

/** status's JSON (last line), or null when it couldn't be read. */
function parseStatus(out) {
  const line = String(out || '').trim().split('\n').pop();
  try {
    const j = JSON.parse(line);
    return j && typeof j === 'object' ? j : null;
  } catch {
    return null;
  }
}

module.exports = { partsCommand, partsNeedInstall, installStart, installStatus, startOutcome, parseStatus };
