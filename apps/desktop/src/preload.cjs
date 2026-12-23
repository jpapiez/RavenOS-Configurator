// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// The only bridge between the page and the computer. Keep it small: each function = one IPC call.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('r3dtech', {
  platform: process.platform,
  // Q42: r3dtech://configure links from Mainsail's "Configurator" (checked in main.cjs)
  openLinkInitial: () => ipcRenderer.invoke('open-link-initial'),
  onOpenLink: (cb) => {
    const h = (_e, l) => cb(l);
    ipcRenderer.on('open-link', h);
    return () => ipcRenderer.removeListener('open-link', h);
  },
  // L6: the app's own updates (updater.cjs)
  appVersion: () => ipcRenderer.invoke('app-version'),
  appUpdateCheck: () => ipcRenderer.invoke('app-update-check'),
  appUpdateBlocked: () => ipcRenderer.invoke('app-update-blocked'),
  appUpdateInstall: () => ipcRenderer.invoke('app-update-install'),
  appUpdateCancel: () => ipcRenderer.invoke('app-update-cancel'),
  appUpdatePage: () => ipcRenderer.invoke('app-update-page'),
  onAppUpdate: (cb) => {
    const h = (_e, s) => cb(s);
    ipcRenderer.on('app-update-event', h);
    return () => ipcRenderer.removeListener('app-update-event', h);
  },
  isCached: (sha256) => ipcRenderer.invoke('is-cached', sha256),
  // Steps 3–4 (A9): this PC's defaults, drives, profiles, Build & write. Checked again in image.cjs.
  imgManifest: () => ipcRenderer.invoke('img-manifest'),
  imgUpstreamVersions: () => ipcRenderer.invoke('img-upstream-versions'),
  imgPcDefaults: () => ipcRenderer.invoke('img-pc-defaults'),
  imgMakeSshKey: (hostname) => ipcRenderer.invoke('img-make-ssh-key', hostname),
  imgDrives: () => ipcRenderer.invoke('img-drives'),
  imgProfiles: () => ipcRenderer.invoke('img-profiles'),
  imgProfileSave: (name, settings) => ipcRenderer.invoke('img-profile-save', name, settings),
  imgSavePath: (suggested) => ipcRenderer.invoke('img-save-path', suggested),
  imgOfficialOs: () => ipcRenderer.invoke('img-official-os'),
  imgBuild: (job) => ipcRenderer.invoke('img-build', job),
  imgCancel: () => ipcRenderer.invoke('img-cancel'),
  // Q12/Q13: Backup button in the Erase dialog (drive-backup.cjs).
  imgBackup: (device, kind) => ipcRenderer.invoke('img-backup', device, kind),
  imgBackupCancel: () => ipcRenderer.invoke('img-backup-cancel'),
  imgBackupShow: (p) => ipcRenderer.invoke('img-backup-show', p),
  onImgBackupEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('img-backup-event', h);
    return () => ipcRenderer.removeListener('img-backup-event', h);
  },
  // Our own admin password box (sudo.cjs): asked for the write and the drive backups.
  adminPassword: (id, pw) => ipcRenderer.invoke('admin-password', id, pw),
  onAdminPasswordAsk: (cb) => {
    const h = (_e, a) => cb(a);
    ipcRenderer.on('admin-password-ask', h);
    return () => ipcRenderer.removeListener('admin-password-ask', h);
  },
  onAdminPasswordClose: (cb) => {
    const h = (_e, id) => cb(id);
    ipcRenderer.on('admin-password-close', h);
    return () => ipcRenderer.removeListener('admin-password-close', h);
  },
  // Q15: the build saved after every step (image.cjs).
  buildLatest: () => ipcRenderer.invoke('build-latest'),
  buildSave: (r) => ipcRenderer.invoke('build-save', r),
  progressLoad: (key, address) => ipcRenderer.invoke('progress-load', key, address),
  progressSave: (key, data, address) => ipcRenderer.invoke('progress-save', key, data, address),
  progressClear: (key, address) => ipcRenderer.invoke('progress-clear', key, address),
  piDetectPrinter: (address) => ipcRenderer.invoke('pi-detect-printer', address),
  onImgEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('img-event', h);
    return () => ipcRenderer.removeListener('img-event', h);
  },
  // Step 6 · eMMC (rpiboot.cjs)
  emmcOpen: () => ipcRenderer.invoke('emmc-open'),
  emmcCancel: () => ipcRenderer.invoke('emmc-cancel'),
  onEmmcEvent: (cb) => {
    const h = (_e, s) => cb(s);
    ipcRenderer.on('emmc-event', h);
    return () => ipcRenderer.removeListener('emmc-event', h);
  },
  // Step 5 on (A3): finding and talking to the Pi. Checked again in main.cjs.
  piResolve: (name) => ipcRenderer.invoke('pi-resolve', name),
  piProbe: (host) => ipcRenderer.invoke('pi-probe', host),
  piScan: () => ipcRenderer.invoke('pi-scan'),
  piIpInUse: (ip) => ipcRenderer.invoke('pi-ip-in-use', ip),
  piScanInstalling: () => ipcRenderer.invoke('pi-scan-installing'),
  piInstallStatus: (host) => ipcRenderer.invoke('pi-install-status', host),
  piInstallRetry: (host) => ipcRenderer.invoke('pi-install-retry', host),
  piInstallLog: (host, piece) => ipcRenderer.invoke('pi-install-log', host, piece),
  piConnect: (address) => ipcRenderer.invoke('pi-connect', address),
  printersList: () => ipcRenderer.invoke('printers-list'),
  printersSave: (p) => ipcRenderer.invoke('printers-save', p),
  // Step 6 (A4): Moonraker's update manager. Names are checked against Moonraker's own list in main.cjs.
  updatesStatus: (address, refresh) => ipcRenderer.invoke('updates-status', address, refresh === true),
  updatesRun: (address, names) => ipcRenderer.invoke('updates-run', address, names),
  // A/B drives: status and one of three fixed actions (checked in main.cjs).
  onUpdatesEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('updates-event', h);
    return () => ipcRenderer.removeListener('updates-event', h);
  },
  // Step 7 (decision 54): the configurator engine on the Pi; inputs checked in main.cjs.
  enginePrinters: (address) => ipcRenderer.invoke('engine-printers', address),
  enginePrinterImage: (address, id) => ipcRenderer.invoke('engine-printer-image', address, id),
  engineBoards: (address) => ipcRenderer.invoke('engine-boards', address),
  engineBoardImage: (address, id) => ipcRenderer.invoke('engine-board-image', address, id),
  engineUnitImage: (id) => ipcRenderer.invoke('engine-unit-image', id),
  libraryStatus: () => ipcRenderer.invoke('library-status'),
  engineBoardFile: (address, id, kind) => ipcRenderer.invoke('engine-board-file', address, id, kind),
  engineCaps: (address) => ipcRenderer.invoke('engine-caps', address),
  ravenosFlash: (address, what) => ipcRenderer.invoke('ravenos-flash', address, what),
  piToolboards: (address, iface) => ipcRenderer.invoke('pi-toolboards', address, iface),
  piKlipperVersions: (address) => ipcRenderer.invoke('pi-klipper-versions', address),
  engineFlash: (address, boardPath, method, device, opts) => ipcRenderer.invoke('engine-flash', address, boardPath, method, device, opts),
  engineCanInterface: (address, iface) => ipcRenderer.invoke('engine-can-interface', address, iface),
  onFlashEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('flash-event', h);
    return () => ipcRenderer.removeListener('flash-event', h);
  },
  engineDfuDetect: (address, boardPath) => ipcRenderer.invoke('engine-dfu-detect', address, boardPath),
  engineBoardDetect: (address, boardPath, who) => ipcRenderer.invoke('engine-board-detect', address, boardPath, who),
  engineSdFirmware: (address, boardPath, canBitrate, canBridge, who) => ipcRenderer.invoke('engine-sd-firmware', address, boardPath, canBitrate, canBridge, who),
  engineDfuImage: (address, boardPath) => ipcRenderer.invoke('engine-dfu-image', address, boardPath),
  engineHwDefaults: (address, printerId) => ipcRenderer.invoke('engine-hw-defaults', address, printerId),
  engineHwLists: (address, config) => ipcRenderer.invoke('engine-hw-lists', address, config),
  engineSlotLookup: (address, boardPath, axes, extruderless) => ipcRenderer.invoke('engine-slot-lookup', address, boardPath, axes, extruderless),
  enginePrinterSockets: (address, boardPath, axes, config) => ipcRenderer.invoke('engine-printer-sockets', address, boardPath, axes, config),
  piComms: (address) => ipcRenderer.invoke('pi-comms', address),
  piSetComms: (address, mode) => ipcRenderer.invoke('pi-set-comms', address, mode),
  writeOwnFiles: (address, addons, useOurs) => ipcRenderer.invoke('pi-write-own-files', address, addons, useOurs),
  ownCheck: (address, addons) => ipcRenderer.invoke('pi-own-check', address, addons),
  mainsailInfo: (address) => ipcRenderer.invoke('pi-mainsail-info', address),
  mainsailRestore: (address, ui) => ipcRenderer.invoke('pi-mainsail-restore', address, ui),
  ravenFiles: (address, st, lists, own) => ipcRenderer.invoke('raven-files', address, st, lists, own),
  piAutotuneMotors: (address) => ipcRenderer.invoke('pi-autotune-motors', address),
  ravenSave: (address, st, overwriteFiles, skipFiles, mergedFiles, backups, own) => ipcRenderer.invoke('raven-save', address, st, overwriteFiles, skipFiles, mergedFiles, backups, own),
  ravenSetEditable: (address, editable) => ipcRenderer.invoke('raven-set-editable', address, editable),
  ravenRestart: (address) => ipcRenderer.invoke('raven-restart', address),
  installAddon: (address, id) => ipcRenderer.invoke('pi-install-addon', address, id),
  removeAddon: (address, id) => ipcRenderer.invoke('pi-remove-addon', address, id),
  checkGithubAddon: (link) => ipcRenderer.invoke('github-addon-check', link),
  installLinked: (address, link) => ipcRenderer.invoke('pi-install-linked', address, link),
  removeUnlinked: (address, links) => ipcRenderer.invoke('pi-remove-unlinked', address, links),
  onAddonEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('addon-event', h);
    return () => ipcRenderer.removeListener('addon-event', h);
  },
  configSnapshot: (address) => ipcRenderer.invoke('config-snapshot', address),
  // Step 8 (A6): reboot, check, backup. Folders are checked in main.cjs.
  doneDefaultFolder: () => ipcRenderer.invoke('done-default-folder'),
  doneChooseFolder: () => ipcRenderer.invoke('done-choose-folder'),
  doneOpenFolder: (p) => ipcRenderer.invoke('done-open-folder', p),
  doneReboot: (address) => ipcRenderer.invoke('done-reboot', address),
  doneCheck: (address) => ipcRenderer.invoke('done-check', address),
  doneBackup: (address, name, root) => ipcRenderer.invoke('done-backup', address, name, root),
  onDoneEvent: (cb) => {
    const h = (_e, ev) => cb(ev);
    ipcRenderer.on('done-event', h);
    return () => ipcRenderer.removeListener('done-event', h);
  },
});
