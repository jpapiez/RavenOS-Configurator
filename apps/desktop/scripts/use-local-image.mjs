// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Until R3DTechOS releases are published: hand an image we built ourselves (R3DTechOS/build-local.sh) to the app as if it
// were a release. Compresses it (.img → .img.xz) if needed, puts it in the download cache under its SHA-256 and writes
// images.json into the app's data folder. Step 1 then offers it, and step 4 finds it "Already in the cache".
//
//   node apps/desktop/scripts/use-local-image.mjs ../R3DTechOS/out/R3DTechOS-0.1.0-20261206-rpi64.img [version]
//   node apps/desktop/scripts/use-local-image.mjs --remove     (back to the built-in preview list)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const APP = 'Raven 3D Tech Tools';
const userData =
  process.platform === 'win32' ? path.join(process.env.APPDATA, APP) : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', APP) : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), APP);
const cacheDir =
  process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA, 'r3dtech-tools', 'images')
    : process.platform === 'darwin'
      ? path.join(os.homedir(), 'Library', 'Caches', 'r3dtech-tools', 'images')
      : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'r3dtech-tools', 'images');
const manifest = path.join(userData, 'images.json');

const [arg, versionArg] = process.argv.slice(2);
if (!arg) {
  console.error('Usage: use-local-image.mjs <image.img|image.img.xz> [version]   |   --remove');
  process.exit(2);
}
if (arg === '--remove') {
  await fs.rm(manifest, { force: true });
  console.log(`Removed ${manifest}: the app shows the preview list again.`);
  process.exit(0);
}

const src = path.resolve(arg);
if (!existsSync(src)) throw new Error(`No such file: ${src}`);
await fs.mkdir(cacheDir, { recursive: true });

let xzFile = src;
if (!src.endsWith('.xz')) {
  xzFile = path.join(cacheDir, `incoming-${process.pid}.img.xz`);
  console.log(`Compressing ${path.basename(src)} (xz, all cores; a few minutes)…`);
  await new Promise((resolve, reject) => {
    const out = createWriteStream(xzFile, { mode: 0o600 });
    const xz = spawn('xz', ['-c', '-T0', '-6', src], { stdio: ['ignore', 'pipe', 'inherit'] });
    xz.stdout.pipe(out);
    xz.on('error', reject);
    out.on('finish', () => (xz.exitCode === 0 || xz.exitCode === null ? resolve() : reject(new Error('xz failed'))));
    xz.on('exit', (c) => c !== 0 && reject(new Error(`xz exited ${c}`)));
  });
}

console.log('SHA-256…');
const h = createHash('sha256');
for await (const c of createReadStream(xzFile, { highWaterMark: 4 << 20 })) h.update(c);
const sha = h.digest('hex');
const size = (await fs.stat(xzFile)).size;
const cached = path.join(cacheDir, `${sha}.img.xz`);
if (xzFile.startsWith(cacheDir)) await fs.rename(xzFile, cached);
else await fs.copyFile(xzFile, cached);

const m = /(\d+\.\d+\.\d+(?:-[\w.]+)?)-(\d{8})/.exec(path.basename(src));
const version = versionArg || m?.[1] || '0.1.0';
const date = m ? `${m[2].slice(0, 4)}-${m[2].slice(4, 6)}-${m[2].slice(6)}` : new Date().toISOString().slice(0, 10);
const ALL_PI = ['pi3', 'pi4', 'pi5', 'cm4', 'cm5'];
const local = {
  schema: 1,
  generated: new Date().toISOString(),
  os: [
    {
      id: 'r3dtechos',
      name: 'RavenOS',
      description: 'Klipper Mainline with our own macros, IDEX and VAOC. (Local build, not a published release.)',
      source: 'r3dtech',
      recommended: true,
      logo: 'r3dtechos',
      releases: [
        // url is never fetched: the file is already in the cache under its SHA-256.
        { version, date, channel: 'stable', url: `https://github.com/Raven3DTech/RavenOS-Configurator/releases/download/v${version}/${path.basename(cached)}`, size, sha256: sha, debian: 'trixie', pi: ALL_PI, features: ['configurator', 'cloud-init', 'pairing', 'idex'] },
      ],
    },
  ],
};
await fs.mkdir(userData, { recursive: true });
await fs.writeFile(manifest, JSON.stringify(local, null, 2));
console.log(`In the cache: ${cached} (${(size / 1e9).toFixed(2)} GB)\nImage list: ${manifest}\nStart the app: step 1 shows RavenOS v${version}, step 4 finds it in the cache.`);

