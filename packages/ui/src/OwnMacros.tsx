// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import {
  addOwn,
  looseNameError,
  macroDirErrorAt,
  macroNameOk,
  macrosFromFolder,
  motorClashText,
  motorConstantClashes,
  type AddonState,
  type AutotuneDb,
  type OwnMacros,
} from '@r3dtech/core';
import { Help } from './Help';

/**
 * Anything else → Your own macros (docs/design-own-macros-multi.md): any number of folders (each config/<name>/ + one
 * include line) and single .cfg files (Q455 = 2: straight into config/, one include line each). Drop them on the row or
 * use the pickers.
 */
export interface OwnMacrosProps {
  state: AddonState;
  onState(s: AddonState): void;
  autotune?: AutotuneDb | null;
  icon: ReactNode;
}

type Read = { path: string; text: string };
const isCfg = (n: string) => /\.cfg$/i.test(n);
/** A dropped folder is read 3 levels deep and up to this many .cfg files: enough to list what's skipped, never a whole disk. */
const MAX_DEPTH = 3;
const MAX_FILES = 500;

const readAll = (r: FileSystemDirectoryReader) =>
  new Promise<FileSystemEntry[]>((res, rej) => {
    const out: FileSystemEntry[] = [];
    const next = () =>
      r.readEntries((b) => {
        if (!b.length) res(out);
        else {
          out.push(...b);
          next();
        }
      }, rej);
    next();
  });
const fileOf = (e: FileSystemFileEntry) => new Promise<File>((res, rej) => e.file(res, rej));

async function walk(d: FileSystemDirectoryEntry, prefix: string, depth: number, out: Read[]): Promise<void> {
  for (const e of await readAll(d.createReader())) {
    if (out.length >= MAX_FILES) return;
    if (e.isDirectory) {
      if (depth < MAX_DEPTH) await walk(e as FileSystemDirectoryEntry, `${prefix}/${e.name}`, depth + 1, out);
    } else if (isCfg(e.name)) out.push({ path: `${prefix}/${e.name}`, text: await (await fileOf(e as FileSystemFileEntry)).text() });
  }
}

/** What was dropped: folders (each read as a macro folder) and loose .cfg files. Entries must be taken before the first await. */
async function readDrop(dt: DataTransfer): Promise<{ folders: OwnMacros[]; loose: { name: string; text: string }[] }> {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry()).filter((e): e is FileSystemEntry => !!e);
  const folders: OwnMacros[] = [];
  const loose: { name: string; text: string }[] = [];
  // A drag source without file-system entries: its plain files only (folders can't come that way).
  if (!entries.length) {
    for (const f of [...dt.files].filter((f) => isCfg(f.name))) loose.push({ name: f.name, text: await f.text() });
    return { folders, loose };
  }
  for (const e of entries) {
    if (e.isDirectory) {
      const files: Read[] = [];
      await walk(e as FileSystemDirectoryEntry, e.name, 1, files);
      const m = macrosFromFolder(files);
      if (m) folders.push(m);
    } else if (isCfg(e.name)) loose.push({ name: e.name, text: await (await fileOf(e as FileSystemFileEntry)).text() });
  }
  return { folders, loose };
}

const YOU = <span className="pfit i">Picked by you</span>;

export function OwnMacrosRow({ state: s, onState, autotune, icon }: OwnMacrosProps) {
  const folder = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  /** Replace… on folder n: the next folder pick replaces that entry (its name on the printer stays). */
  const replacing = useRef<number | null>(null);
  const [over, setOver] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const loose = s.looseFiles ?? [];
  const any = s.macros.length > 0 || loose.length > 0;
  const clashes = motorConstantClashes(s, autotune);

  const add = (folders: OwnMacros[], files: { name: string; text: string }[]) => {
    if (!folders.length && !files.length) {
      setNote('No .cfg files in what you dropped or picked, so nothing changed.');
      return;
    }
    setNote(null);
    onState(addOwn(s, folders, files));
  };

  const pickFolder = async (list: FileList | null) => {
    const at = replacing.current;
    replacing.current = null;
    if (!list?.length) return;
    const files = await Promise.all(
      [...list].filter((f) => isCfg(f.name)).map(async (f) => ({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, text: await f.text() })),
    );
    const m = macrosFromFolder(files);
    if (!m) return add([], []);
    if (at !== null && s.macros[at]) {
      setNote(null);
      onState({ ...s, macros: s.macros.map((x, i) => (i === at ? { ...m, dir: x.dir } : x)) });
    } else add([m], []);
  };
  const pickFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    add([], await Promise.all([...list].filter((f) => isCfg(f.name)).map(async (f) => ({ name: f.name, text: await f.text() }))));
  };

  const drag = (e: DragEvent) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setOver(true);
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void readDrop(e.dataTransfer).then(
      ({ folders, loose: l }) => add(folders, l),
      () => setNote('Couldn’t read what you dropped. Try “＋ Add a folder…” or “＋ Add a file…”.'),
    );
  };

  return (
    <div
      className={`prow panel ${any ? 'crow main' : 'own'} arow${over ? ' dropon' : ''}`}
      onDragEnter={drag}
      onDragOver={drag}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={drop}
    >
      <div className="pth">{icon}</div>
      <div className="pinfo">
        <b>Your own macros</b>
        <div className="pmeta">
          {any
            ? [s.macros.length && `${s.macros.length} folder${s.macros.length === 1 ? '' : 's'}`, loose.length && `${loose.length} file${loose.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
            : 'none'}
        </div>
        <div className="pdesc">
          {any
            ? 'Copied to the Pi as they are, each switched on with one include line in printer.cfg. Updates never touch them.'
            : 'Bring your own macro folders or single .cfg files: drop them here or pick them on this PC. Each is copied to the Pi and printer.cfg gets one include line for it.'}
        </div>

        {s.macros.map((m, n) => {
          const err = macroDirErrorAt(s.macros, n);
          return (
            <div className="ownent" key={n}>
              <label className="fld" style={{ width: '100%' }}>
                <span className="fl">
                  Folder “{m.name}” · name on the printer <Help id="addon.macro-folder" />
                </span>
                <span className="fsel">
                  <input
                    value={m.dir}
                    spellCheck={false}
                    aria-invalid={!!err}
                    aria-label={`Folder name on the printer for ${m.name}`}
                    onChange={(e) => onState({ ...s, macros: s.macros.map((x, i) => (i === n ? { ...x, dir: e.target.value.trim() } : x)) })}
                  />
                  <button
                    className="btn sm"
                    data-tip="Pick the folder again on this PC: its files replace these, the name on the printer stays."
                    onClick={(e) => {
                      e.preventDefault();
                      replacing.current = n;
                      folder.current?.click();
                    }}
                  >
                    Replace…
                  </button>
                  <button
                    className="btn sm"
                    data-tip="Its include line goes on Save. The folder on the printer stays as it is."
                    onClick={(e) => {
                      e.preventDefault();
                      onState({ ...s, macros: s.macros.filter((_, i) => i !== n) });
                    }}
                  >
                    Remove
                  </button>
                </span>
                {err && <div className="fe">{err}</div>}
              </label>
              <div className="mfiles">
                {m.files.map((f) =>
                  macroNameOk(f.name) ? (
                    <span key={f.name}>{f.name}</span>
                  ) : (
                    <span key={f.name} className="off" data-tip="In a sub-folder, not included (Klipper only reads the folder’s own .cfg files).">
                      {f.name}
                    </span>
                  ),
                )}
              </div>
            </div>
          );
        })}

        {loose.map((f, n) => {
          const err = looseNameError(loose, n);
          return (
            <div className="ownent" key={`f${n}`}>
              <label className="fld" style={{ width: '100%' }}>
                <span className="fl">File · name on the printer, next to printer.cfg</span>
                <span className="fsel">
                  <input
                    value={f.name}
                    spellCheck={false}
                    aria-invalid={!!err}
                    aria-label="File name on the printer"
                    onChange={(e) => onState({ ...s, looseFiles: loose.map((x, i) => (i === n ? { ...x, name: e.target.value.trim() } : x)) })}
                  />
                  <button
                    className="btn sm"
                    data-tip="Its include line goes on Save. The file on the printer stays as it is."
                    onClick={(e) => {
                      e.preventDefault();
                      onState({ ...s, looseFiles: loose.filter((_, i) => i !== n) });
                    }}
                  >
                    Remove
                  </button>
                </span>
                {err && <div className="fe">{err}</div>}
              </label>
            </div>
          );
        })}

        {any && <pre className="flog minc">{['# printer.cfg (added for you)', ...s.macros.map((m) => `[include ${m.dir}/*.cfg]`), ...loose.map((f) => `[include ${f.name}]`)].join('\n')}</pre>}

        {clashes.map((c) => (
          <div key={c.file + c.motor} className="serr" style={{ margin: '8px 0' }}>
            ✕ <span style={{ fontWeight: 700 }}>{c.motor}: defined twice</span>
            <br />
            {motorClashText(c)}
          </div>
        ))}

        <input
          ref={folder}
          type="file"
          hidden
          multiple
          // A folder picker in Electron and in the browser alike.
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => {
            void pickFolder(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={file}
          type="file"
          hidden
          multiple
          accept=".cfg"
          onChange={(e) => {
            void pickFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="bopts">
          <button
            className="btn sm"
            data-tip="Opens a folder picker on this PC. Only its .cfg files are copied."
            onClick={() => {
              replacing.current = null;
              folder.current?.click();
            }}
          >
            ＋ Add a folder…
          </button>
          <button className="btn sm" data-tip="Pick one or more .cfg files. Each goes next to printer.cfg with its own include line." onClick={() => file.current?.click()}>
            ＋ Add a file…
          </button>
          <span className="hint">or drop folders and .cfg files here</span>
        </div>
        {note && <div className="hint">{note}</div>}
      </div>
      <div className="pbadges">{any && YOU}</div>
      {over && <div className="dropmsg">Drop folders or .cfg files here</div>}
    </div>
  );
}
