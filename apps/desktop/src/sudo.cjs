// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Our own admin password box (Linux). The system's pkexec pop-up didn't always show, so the app asks in its own window,
// checks the password with sudo and asks again when it's wrong. The password stays in memory for one job only.
'use strict';

const { ipcMain } = require('electron');
const { spawn } = require('child_process');
const { spawnRoot } = require('./image-tools.cjs');

let pending = null; // { resolve } while the box is open
let seq = 0;
let lastId = 0; // the box on screen (kept open, greyed, while the password is checked)

ipcMain.handle('admin-password', (_e, id, pw) => {
  if (!pending || pending.id !== id) return false;
  const p = pending;
  pending = null;
  p.resolve(typeof pw === 'string' ? pw : null);
  return true;
});

/** Closes an open box (job cancelled). */
function closeBox(sender) {
  if (!pending) return;
  const p = pending;
  pending = null;
  if (!sender.isDestroyed()) sender.send('admin-password-close', p.id);
  p.resolve(null);
}

function ask(sender, reason, error, pi) {
  if (pending) pending.resolve(null);
  return new Promise((resolve) => {
    const id = ++seq;
    lastId = id;
    pending = { id, resolve };
    if (sender.isDestroyed()) return resolve(null);
    sender.send('admin-password-ask', { id, reason, error, ...(pi ? { pi } : {}) });
  });
}

/**
 * T7: the same box for a printer Pi's password (pi = { user, host }). `test(pw)` → 'ok' | 'wrong' | an error message.
 * Returns the working password, or null when the box is closed.
 */
async function askPiPassword(sender, reason, pi, test) {
  let error;
  const shut = () => !sender.isDestroyed() && sender.send('admin-password-close', lastId);
  for (;;) {
    const pw = await ask(sender, reason, error, pi);
    if (pw === null) {
      shut();
      return null;
    }
    const r = await test(pw);
    shut();
    if (r === 'ok') return pw;
    if (r !== 'wrong') throw new Error(r);
    error = 'Wrong password. Try again.';
  }
}

/** 'ok' | 'wrong' | 'nosudo' (the user isn't allowed to use sudo). */
function check(pw) {
  return new Promise((resolve) => {
    const p = spawn('sudo', ['-S', '-k', '-p', '', '--', 'true'], { stdio: ['pipe', 'ignore', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', () => resolve('nosudo'));
    p.on('exit', (code) => resolve(code === 0 ? 'ok' : /not in the sudoers|not allowed/i.test(err) ? 'nosudo' : 'wrong'));
    p.stdin.on('error', () => {});
    p.stdin.end(pw + '\n');
  });
}

/**
 * Opens our box until a working password is typed. Returns it, or throws when the box is closed.
 * `reason` is shown in the box; `what` ends the "nothing was …" message ("written", "backed up").
 */
async function getPassword(sender, reason, what, isCancelled = () => false) {
  let error;
  const shut = () => !sender.isDestroyed() && sender.send('admin-password-close', lastId);
  for (;;) {
    const pw = await ask(sender, reason, error);
    if (pw === null || isCancelled()) {
      shut();
      throw Object.assign(new Error(`No admin password was given, so nothing was ${what}.`), { noPassword: true });
    }
    const r = await check(pw);
    if (r === 'ok') {
      shut();
      return pw;
    }
    shut();
    if (r === 'nosudo') throw new Error('This computer’s user isn’t allowed to run admin commands (not in the sudo group). Ask whoever set up this computer to add it.');
    error = 'Wrong password. Try again.';
  }
}

module.exports = { getPassword, askPiPassword, spawnRoot, closeBox };
