// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Files in and out of the FAT32 boot partition inside an image file, on Linux and Windows alike: no mounting, no root, no
// mtools. Only what Build & write needs: read a file, write or replace a file, copy a folder.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const END = 0x0fffffff;
const MASK = 0x0fffffff;
const DIR = 0x10;
const LFN = 0x0f;
const LFN_AT = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]; // where a long-name entry keeps its 13 characters
const FULL = 'The boot partition is too small for the install pieces.';

const shortSum = (s) => s.reduce((sum, c) => (((sum & 1) << 7) + (sum >> 1) + c) & 0xff, 0);

/** Opens the FAT32 file system at `offset` (bytes) of `file`. Call close() at the end: that's what writes the tables. */
async function openFat32(file, offset) {
  const fd = await fs.promises.open(file, 'r+');
  try {
    const at = async (pos, len) => {
      const b = Buffer.alloc(len);
      const { bytesRead } = await fd.read(b, 0, len, offset + pos);
      if (bytesRead !== len) throw new Error('The image ends inside its boot partition.');
      return b;
    };
    const put = async (pos, b) => {
      await fd.write(b, 0, b.length, offset + pos);
    };
    const bs = await at(0, 512);
    const sector = bs.readUInt16LE(11);
    const cluster = sector * bs[13];
    const reserved = bs.readUInt16LE(14);
    const copies = bs[16];
    const fatSectors = bs.readUInt32LE(36);
    const root = bs.readUInt32LE(44);
    const info = bs.readUInt16LE(48);
    const dataAt = (reserved + copies * fatSectors) * sector;
    const count = cluster ? Math.floor((bs.readUInt32LE(32) * sector - dataAt) / cluster) : 0;
    if (bs[510] !== 0x55 || bs[511] !== 0xaa || bs.readUInt16LE(22) !== 0 || !fatSectors || count < 1 || (count + 2) * 4 > fatSectors * sector)
      throw new Error("The boot partition isn't FAT32.");
    const fat = await at(reserved * sector, fatSectors * sector);
    let next = 2; // where the search for a free cluster goes on
    let dirty = false;

    const get = (c) => fat.readUInt32LE(c * 4) & MASK;
    const set = (c, v) => {
      fat.writeUInt32LE(((fat.readUInt32LE(c * 4) & ~MASK) | v) >>> 0, c * 4);
      dirty = true;
    };
    const posOf = (c) => dataAt + (c - 2) * cluster;
    const chain = (first) => {
      const out = [];
      for (let c = first; c >= 2 && c < 0x0ffffff7; c = get(c)) {
        if (c > count + 1 || out.length > count) throw new Error('The boot partition is damaged.');
        out.push(c);
      }
      return out;
    };
    const allocate = (n) => {
      const out = [];
      for (let seen = 0; out.length < n && seen < count; seen++, next = next > count ? 2 : next + 1) if (get(next) === 0) out.push(next);
      if (out.length < n) throw new Error(FULL);
      out.forEach((c, i) => set(c, out[i + 1] ?? END));
      return out;
    };
    const free = (first) => chain(first).forEach((c) => set(c, 0));
    const readChain = async (first) => Buffer.concat(await Promise.all(chain(first).map((c) => at(posOf(c), cluster))));
    const writeNew = async (data) => {
      if (!data.length) return 0;
      const cs = allocate(Math.ceil(data.length / cluster));
      for (let i = 0; i < cs.length; i++) {
        const part = Buffer.alloc(cluster);
        data.copy(part, 0, i * cluster, (i + 1) * cluster);
        await put(posOf(cs[i]), part);
      }
      return cs[0];
    };

    /** A folder's entries: { name, short, attr, first, size, slot } (slot = the place of its 8.3 entry). */
    const list = (raw) => {
      const out = [];
      let long = [];
      for (let slot = 0; slot * 32 < raw.length; slot++) {
        const e = raw.subarray(slot * 32, slot * 32 + 32);
        if (e[0] === 0) break;
        if (e[0] === 0xe5) {
          long = [];
        } else if (e[11] === LFN) {
          if (e[0] & 0x40) long = [];
          long.unshift({ sum: e[13], text: LFN_AT.map((i) => e.readUInt16LE(i)) });
        } else {
          const sum = shortSum([...e.subarray(0, 11)]);
          const codes = long.every((l) => l.sum === sum) ? long.flatMap((l) => l.text) : [];
          const stop = codes.findIndex((c) => c === 0 || c === 0xffff);
          const base = e.toString('latin1', 0, 8).trimEnd();
          const ext = e.toString('latin1', 8, 11).trimEnd();
          const short = ext ? `${base}.${ext}` : base;
          const name = codes.length ? String.fromCharCode(...(stop < 0 ? codes : codes.slice(0, stop))) : short;
          long = [];
          if (!(e[11] & 0x08)) out.push({ name, short, attr: e[11], first: ((e.readUInt16LE(20) << 16) | e.readUInt16LE(26)) >>> 0, size: e.readUInt32LE(28), slot });
        }
      }
      return out;
    };
    const find = (entries, name) => {
      const n = name.toUpperCase();
      return entries.find((e) => e.name.toUpperCase() === n || e.short.toUpperCase() === n);
    };
    // FAT has no time zone and the Pi reads FAT times as UTC: a local time here (AEDT = UTC+11) put the boot files
    // 11 h "in the future" on the Pi, so ravenos-ab saw a pending boot update and made no safety copy (bench SD, 12-15)
    const stamp = (e, created) => {
      const d = new Date();
      const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
      const date = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
      if (created) {
        e.writeUInt16LE(time, 14);
        e.writeUInt16LE(date, 16);
      }
      e.writeUInt16LE(date, 18);
      e.writeUInt16LE(time, 22);
      e.writeUInt16LE(date, 24);
    };
    const pointTo = (e, first, size) => {
      e.writeUInt16LE(first >>> 16, 20);
      e.writeUInt16LE(first & 0xffff, 26);
      e.writeUInt32LE(size, 28);
    };
    /** The 8.3 name that goes with a long one: CMDLINE.TXT when it fits, else like R3DTEC~1.PY. */
    const shortFor = (name, entries) => {
      const clean = (s) => s.toUpperCase().replace(/[^A-Z0-9!#$%&'()@^_`{}~-]/g, '');
      const dot = name.lastIndexOf('.');
      const rawBase = dot > 0 ? name.slice(0, dot) : name;
      const rawExt = dot > 0 ? name.slice(dot + 1) : '';
      const base = clean(rawBase);
      const ext = clean(rawExt).slice(0, 3);
      const taken = new Set(entries.map((e) => e.short));
      const full = (b) => (ext ? `${b}.${ext}` : b);
      let use = base;
      if (!base || base !== rawBase.toUpperCase() || ext !== rawExt.toUpperCase() || base.length > 8 || taken.has(full(base)))
        for (let i = 1; ; i++) {
          use = `${base.slice(0, 7 - String(i).length)}~${i}`;
          if (!taken.has(full(use))) break;
        }
      return Buffer.from(use.padEnd(8) + ext.padEnd(3), 'latin1');
    };

    /** Adds an entry to the folder starting at cluster `dir`. */
    const addEntry = async (dir, name, attr, first, size) => {
      if (!name || name.length > 255 || /[\\/:*?"<>|\x00-\x1f]/.test(name)) throw new Error(`Bad file name: ${name}`);
      let raw = await readChain(dir);
      const short = shortFor(name, list(raw));
      const sum = shortSum([...short]);
      const parts = Math.ceil(name.length / 13);
      const entry = Buffer.alloc((parts + 1) * 32);
      for (let p = 0; p < parts; p++) {
        const e = entry.subarray((parts - 1 - p) * 32, (parts - p) * 32);
        e[0] = (p + 1) | (p === parts - 1 ? 0x40 : 0);
        e[11] = LFN;
        e[13] = sum;
        LFN_AT.forEach((i, k) => {
          const at2 = p * 13 + k;
          e.writeUInt16LE(at2 < name.length ? name.charCodeAt(at2) : at2 === name.length ? 0 : 0xffff, i);
        });
      }
      const e = entry.subarray(parts * 32);
      short.copy(e);
      e[11] = attr;
      stamp(e, true);
      pointTo(e, first, size);

      // the first run of free places that's long enough; everything after the end mark is free
      let run = 0;
      let slot = 0;
      let ended = false;
      for (; slot * 32 < raw.length && run < parts + 1; slot++) {
        if (!ended && raw[slot * 32] === 0) {
          ended = true;
          raw.fill(0, slot * 32); // whatever is behind the end mark is old and must not come back
        }
        run = ended || raw[slot * 32] === 0xe5 ? run + 1 : 0;
      }
      const cs = chain(dir);
      while (run < parts + 1) {
        const [c] = allocate(1);
        set(cs[cs.length - 1], c);
        cs.push(c);
        await put(posOf(c), Buffer.alloc(cluster));
        raw = Buffer.concat([raw, Buffer.alloc(cluster)]);
        const more = Math.min(cluster / 32, parts + 1 - run);
        run += more;
        slot = raw.length / 32 - cluster / 32 + more;
      }
      entry.copy(raw, (slot - (parts + 1)) * 32);
      for (let i = 0; i < cs.length; i++) await put(posOf(cs[i]), raw.subarray(i * cluster, (i + 1) * cluster));
    };

    const entriesOf = async (dir) => list(await readChain(dir));
    /** The folder a path is in: its cluster and the last name. */
    const walk = async (p) => {
      const names = p.split('/').filter(Boolean);
      const last = names.pop();
      let dir = root;
      for (const n of names) {
        const e = find(await entriesOf(dir), n);
        if (!e || !(e.attr & DIR)) throw new Error(`No folder ${n} in the boot partition.`);
        dir = e.first || root;
      }
      return { dir, last };
    };

    const api = {
      async read(p) {
        const { dir, last } = await walk(p);
        const e = find(await entriesOf(dir), last);
        if (!e || e.attr & DIR) throw new Error(`There's no ${p} in the boot partition.`);
        return e.size ? (await readChain(e.first)).subarray(0, e.size) : Buffer.alloc(0);
      },
      async write(p, content) {
        const data = Buffer.from(content);
        const { dir, last } = await walk(p);
        const e = find(await entriesOf(dir), last);
        if (e && e.attr & DIR) throw new Error(`${p} is a folder.`);
        if (!e) return addEntry(dir, last, 0x20, await writeNew(data), data.length);
        if (e.first) free(e.first);
        const first = await writeNew(data);
        const pos = posOf(chain(dir)[Math.floor((e.slot * 32) / cluster)]) + ((e.slot * 32) % cluster);
        const raw = await at(pos, 32);
        stamp(raw, false);
        pointTo(raw, first, data.length);
        await put(pos, raw);
      },
      async mkdir(p) {
        const { dir, last } = await walk(p);
        const e = find(await entriesOf(dir), last);
        if (e) {
          if (!(e.attr & DIR)) throw new Error(`${p} is a file.`);
          return;
        }
        const [c] = allocate(1);
        const raw = Buffer.alloc(cluster);
        for (const [i, name, to] of [[0, '.', c], [1, '..', dir === root ? 0 : dir]]) {
          const d = raw.subarray(i * 32, i * 32 + 32);
          d.write(name.padEnd(11), 'latin1');
          d[11] = DIR;
          stamp(d, true);
          pointTo(d, to, 0);
        }
        await put(posOf(c), raw);
        await addEntry(dir, last, DIR, c, 0);
      },
      /** A folder from this computer with everything in it, as `to`. */
      async putDir(from, to) {
        await api.mkdir(to);
        for (const f of await fs.promises.readdir(from, { withFileTypes: true })) {
          if (f.isDirectory()) await api.putDir(path.join(from, f.name), `${to}/${f.name}`);
          else await api.write(`${to}/${f.name}`, await fs.promises.readFile(path.join(from, f.name)));
        }
      },
      async close() {
        try {
          if (!dirty) return;
          for (let i = 0; i < copies; i++) await put((reserved + i * fatSectors) * sector, fat);
          // the free-space note, when there is one
          const fi = info && info !== 0xffff ? await at(info * sector, 512) : null;
          if (fi && fi.readUInt32LE(0) === 0x41615252 && fi.readUInt32LE(484) === 0x61417272) {
            let n = 0;
            for (let c = 2; c < count + 2; c++) if (get(c) === 0) n++;
            fi.writeUInt32LE(n, 488);
            fi.writeUInt32LE(next > count + 1 ? 2 : next, 492);
            await put(info * sector, fi);
          }
          await fd.sync();
        } finally {
          await fd.close();
        }
      },
    };
    return api;
  } catch (e) {
    await fd.close().catch(() => {});
    throw e;
  }
}

/** Opens, runs `use(fat)` and always closes. */
async function withFat32(file, offset, use) {
  const fat = await openFat32(file, offset);
  try {
    return await use(fat);
  } finally {
    await fat.close();
  }
}

module.exports = { openFat32, withFat32 };
