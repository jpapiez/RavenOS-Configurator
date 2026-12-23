// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Which long jobs are running right now, so an app update never closes the app in the middle of one.
'use strict';

const JOBS = {
  'img-build': 'the drive is written',
  'img-backup': 'the drive backup is done',
  'emmc-open': 'the eMMC is open',
  'engine-flash': 'the board is flashed',
  'ravenos-flash': 'the board is flashed',
  'engine-sd-firmware': 'the firmware is built',
  'updates-run': 'the Pi’s updates are done',
  'raven-save': 'the configuration is saved',
  'raven-restart': 'Klipper has restarted',
  'pi-install-addon': 'the add-on is installed',
  'pi-remove-addon': 'the add-on is removed',
  'pi-install-linked': 'the add-on is installed',
  'pi-remove-unlinked': 'the add-on is removed',
  'pi-autotune-motors': 'the motor list is read',
  'pi-write-own-files': 'the files are written',
  'pi-mainsail-restore': 'Mainsail’s settings are restored',
  'done-reboot': 'the Pi has restarted',
  'done-backup': 'the backup is done',
};
const running = new Map();

/** Counts the jobs above; call before any ipcMain.handle. */
function watch(ipcMain) {
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) =>
    handle(channel, !JOBS[channel] ? fn : async (...a) => {
      running.set(channel, (running.get(channel) ?? 0) + 1);
      try {
        return await fn(...a);
      } finally {
        running.set(channel, running.get(channel) - 1);
      }
    });
}

/** "the drive is written" (to put after "Wait until"), or null when nothing is running. */
function current() {
  for (const [c, n] of running) if (n > 0) return JOBS[c];
  return null;
}

module.exports = { watch, current };
