// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Windows side of Build & write (Q232 = 2): clear the drive, write it, read it back. Windows asks for admin rights itself
// (its own confirmation, there's no password to pass on), then win-write-helper.cjs does the work.
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../lib/core.cjs');
const { state, run } = require('./image-tools.cjs');

const WIN_DEV = /^\\\\\.\\PHYSICALDRIVE(\d{1,3})$/i;
const diskNumber = (device) => {
  const m = WIN_DEV.exec(device);
  if (!m) throw new Error('Bad drive.');
  return Number(m[1]);
};
const psq = (s) => `'${String(s).replace(/['‘’‚‛]/g, '$&$&')}'`; // PowerShell takes curly quotes as quotes too
const encoded = (script) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
/** In a packed app the helper is a real file next to app.asar (asarUnpack). */
const helper = () => path.join(__dirname, 'win-write-helper.cjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/** The id of the USB adapter a drive sits in when it's one that loses the drive in fast USB mode, else null. */
async function uasTrouble(device) {
  const n = diskNumber(device);
  const out = await run('powershell.exe', encoded(`$d = Get-CimInstance Win32_DiskDrive -Filter 'Index=${n}'; (Get-PnpDeviceProperty -InstanceId $d.PNPDeviceID -KeyName DEVPKEY_Device_Parent).Data`)).catch(() => '');
  const m = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(out);
  const id = m ? `${m[1]}:${m[2]}`.toLowerCase() : '';
  return core.UAS_TROUBLE.includes(id) ? id : null;
}

/** What runs with admin rights: look at the drive once more, clear it, start the helper. */
function adminScript({ n, driveSize, work, device, size, report, exe, script }) {
  const args = [script, work, device, String(size), report].map((a) => `"${a}"`).join(' ');
  return `$ErrorActionPreference = 'Stop'
$report = ${psq(report)}
function Say($m) { [IO.File]::AppendAllText($report, ((ConvertTo-Json -Compress $m) + "\`n")) }
try {
  $d = Get-Disk -Number ${n}
  if ($d.IsSystem -or $d.IsBoot) { throw 'This is a system drive.' }
  if ([string]$d.Size -ne '${driveSize}') { throw 'The drive was changed. Go back to Build & write and pick it again.' }
  if ($d.IsOffline) { Set-Disk -Number ${n} -IsOffline $false }
  if ($d.IsReadOnly) { Set-Disk -Number ${n} -IsReadOnly $false }
  if ($d.PartitionStyle -ne 'RAW') { Clear-Disk -Number ${n} -RemoveData -RemoveOEM -Confirm:$false }
  $env:ELECTRON_RUN_AS_NODE = '1'
  $p = Start-Process -FilePath ${psq(exe)} -ArgumentList ${psq(args)} -WindowStyle Hidden -PassThru -Wait
  Say @{ exit = $p.ExitCode }
} catch { Say @{ error = $_.Exception.Message } }`;
}

/** Same steps and messages as writeLinux. `driveSize` = the drive's size in bytes, checked again with admin rights. */
async function writeWindows(work, device, driveSize, size, expected, send, tmp) {
  const n = diskNumber(device);
  const report = path.join(tmp, 'write.log');
  await fs.promises.writeFile(report, '');
  const inner = adminScript({ n, driveSize, work, device, size, report, exe: process.execPath, script: helper() });
  const outer = `$ErrorActionPreference = 'Stop'
try { Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ${psq(encoded(inner).join(' '))} } catch { exit 5 }`;
  let phase = '';
  let t0 = Date.now();
  let sha = '';
  let error = '';
  let read = 0;
  const secs = () => Math.round((Date.now() - t0) / 1000);
  const onMessage = (m) => {
    if (m.error) error ||= m.error;
    if (m.sha) sha = m.sha;
    if (!m.phase) return;
    if (m.phase !== phase) {
      if (m.phase === 'readback') send({ type: 'done', task: 'write', detail: 'Copied and flushed to the drive', secs: secs() });
      send({ type: 'start', task: m.phase, detail: m.phase === 'write' ? 'Copying the image to the drive' : 'Reading the drive back to compare it with the image' });
      phase = m.phase;
      t0 = Date.now();
    }
    send({ type: 'progress', task: phase, done: m.done, total: size, bytesPerSec: m.done / Math.max(0.1, (Date.now() - t0) / 1000) });
  };
  const poll = () => {
    const text = fs.readFileSync(report, 'utf-8');
    const end = text.lastIndexOf('\n') + 1;
    const lines = text.slice(read, end).split('\n').filter(Boolean);
    read = end;
    lines.forEach((l) => onMessage(JSON.parse(l)));
  };
  const job = { kill: () => fs.writeFileSync(`${report}.stop`, '') }; // Cancel: the helper stops at its next look
  state.current?.children.add(job);
  const code = await new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', encoded(outer), { windowsHide: true, stdio: 'ignore' });
    const timer = setInterval(poll, 300);
    p.on('error', (e) => {
      clearInterval(timer);
      reject(e);
    });
    p.on('exit', (c) => {
      clearInterval(timer);
      resolve(c);
    });
  }).finally(() => state.current?.children.delete(job));
  poll();
  if (state.current?.cancelled) throw new Error('Cancelled.');
  if (code === 5) throw new Error('Windows didn’t give the app admin rights, so nothing was written. Press Try again and choose Yes.');
  if (error) throw new Error(error);
  if (!sha) throw new Error('Writing stopped before it was finished. Press Try again.');
  if (sha !== expected) throw new Error('Read-back check failed: the drive doesn’t hold what was written. Try another card or reader.');
  send({ type: 'done', task: 'readback', detail: 'The drive matches the image', secs: secs() });
}

module.exports = { WIN_DEV, uasTrouble, writeWindows };
