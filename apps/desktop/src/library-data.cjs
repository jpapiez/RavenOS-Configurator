// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Our hardware library (Q523 L5): library/ is the only source of boards, printers, parts, pictures and documents.
// Read from disk on every call: the Profiler writes there while it runs. Nothing is downloaded.
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../lib/core.cjs');

// Dev: the repo's library/ (the Profiler writes there); built app: the copy in lib/library.
const LIBRARY_DIRS = [path.join(__dirname, '..', '..', '..', 'library'), path.join(__dirname, '..', 'lib', 'library')];
const libraryRoot = () => LIBRARY_DIRS.find((d) => fs.existsSync(path.join(d, 'boards')));
// Every .cfg: a board can have a second pin set (config-3z.cfg).
const LIB_TEXT = /^(board-definition\.json|firmware\.config|[a-z0-9][a-z0-9._-]*\.cfg)$/i;
const LIB_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

/** Our library's text files: board id → file name → text. */
function libraryFiles() {
  const root = libraryRoot();
  const out = {};
  if (!root) return out;
  for (const id of fs.readdirSync(path.join(root, 'boards'))) {
    if (!LIB_ID.test(id)) continue;
    const dir = path.join(root, 'boards', id);
    if (!fs.existsSync(path.join(dir, 'board-definition.json'))) continue;
    out[id] = {};
    for (const n of fs.readdirSync(dir)) if (LIB_TEXT.test(n)) out[id][n] = fs.readFileSync(path.join(dir, n), 'utf8');
  }
  return out;
}

/** Q523 L3: our printers and parts (library/printers/<id>/printer.json, library/<kind>/<id>.json), as read. */
function libraryEntries() {
  const root = libraryRoot();
  const out = { printers: [], hotends: [], extruders: [], probes: [], accessories: [] };
  if (!root) return out;
  const read = (f) => {
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  };
  const pdir = path.join(root, 'printers');
  if (fs.existsSync(pdir)) for (const id of fs.readdirSync(pdir)) if (LIB_ID.test(id)) out.printers.push(read(path.join(pdir, id, 'printer.json')));
  for (const kind of ['hotends', 'extruders', 'probes', 'accessories']) {
    const dir = path.join(root, kind);
    if (fs.existsSync(dir)) for (const n of fs.readdirSync(dir)) if (/^[a-z0-9][a-z0-9._-]*\.json$/i.test(n)) out[kind].push(read(path.join(dir, n)));
  }
  for (const k of Object.keys(out)) out[k] = out[k].filter((e) => e && typeof e === 'object' && typeof e.id === 'string');
  return out;
}

/** The whole library as the config writer, the lists and the flasher read it: path → text. */
async function files() {
  const boards = libraryFiles();
  if (!Object.keys(boards).length) throw new Error('The hardware library is missing from this app: please install it again.');
  return core.libraryFileSet(boards, core.libraryAsFiles(libraryEntries()));
}

/** For the library line: files that fail our checks. */
async function status() {
  const f = await files();
  return { failed: [...core.boardsFromFiles(f).failed, ...core.printersFromFiles(f).failed] };
}

/** The board and printer lists. */
async function lists() {
  const f = await files();
  return { boards: core.boardsFromFiles(f).boards, printers: core.printersFromFiles(f).printers };
}

/** A picture's or document's place on disk for its library path ("configuration/boards/<id>/<name>"), or null. */
function onDisk(file) {
  const m = /^configuration\/(boards|printers)\/([a-z0-9][a-z0-9-]{0,79})\/([\w-][\w.-]*)$/.exec(file ?? '');
  const f = m && path.join(libraryRoot(), m[1], m[2], m[3]);
  return f && fs.existsSync(f) ? f : null;
}

/** A board photo, BOOT picture or printer picture, as a data: URL; null = none. */
async function picture(kind, id) {
  const own = onDisk(core.pictureFile(kind, id, await files()));
  if (!own) return null;
  const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' }[path.extname(own).slice(1).toLowerCase()];
  return `data:${type};base64,${(await fs.promises.readFile(own)).toString('base64')}`;
}

/** An MMU/MCU unit's photo from our library (library/mmus), as a data: URL, or null. */
async function unitPicture(id) {
  const name = core.libraryMmuOf(id)?.photo;
  const dir = libraryRoot();
  const m = /^[\w-][\w.-]*\.(png|jpe?g|webp)$/i.exec(name ?? '');
  if (!m || !dir) return null;
  const buf = await fs.promises.readFile(path.join(dir, 'mmus', name)).catch(() => null);
  return buf ? `data:image/${m[1].toLowerCase().replace('jpg', 'jpeg')};base64,${buf.toString('base64')}` : null;
}

/** A board's manual / wiring drawing: { buf, ext }; null = none. */
async function boardDoc(kind, id) {
  const own = onDisk(core.boardDocFile(kind, id, await files()));
  return own ? { buf: await fs.promises.readFile(own), ext: path.extname(own).slice(1).toLowerCase() } : null;
}

/** Older versions kept a downloaded copy of other data in <userData>/ratos-data; nothing reads it any more. */
function removeOldCache() {
  return fs.promises.rm(path.join(app.getPath('userData'), 'ratos-data'), { recursive: true, force: true }).catch(() => {});
}

module.exports = { status, picture, unitPicture, boardDoc, lists, files, libraryRoot, removeOldCache, LIBRARY_DIRS };
