// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T3 (DESIGN-OWN-ENGINE §11, user 2026-12-07): "Configurator" opened on a printer with nothing saved yet
 * still opens step 9 with that printer picked. We read which printer it is from its running config:
 * printer.cfg and the files it includes, looking for printers/<id>/<size>.cfg
 * (RavenOS.cfg → [include RavenOS/printers/v-core-4-idex/500.cfg]; a printer taken over from another setup works the same way).
 */

export interface PrinterGuess {
  id: string;
  size: string;
  /** The include line it came from, for the log. */
  from: string;
}

/** Reads a file under the config root; null when it doesn't exist. */
export type ConfigReader = (path: string) => Promise<string | null>;

const INCLUDE = /^\s*\[include\s+([^\]\s]+)\s*\]/;
const PRINTER = /(?:^|\/)printers\/([a-z0-9][a-z0-9._-]*)\/([a-z0-9][a-z0-9._-]*)\.cfg$/i;
/** Files in a printer's folder that aren't a size. */
const NOT_A_SIZE = new Set(['macros', 'config', 'printer', 'steppers', 'tmc', 'idex', 'homing']);

/** The include paths in one file, comments ignored, made relative to the config root (Klipper: relative to the file). */
export function includesOf(text: string, file: string): string[] {
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.replace(/[#;].*$/, '').match(INCLUDE);
    if (!m) continue;
    const p = normalise(m[1]!.startsWith('/') ? m[1]! : dir + m[1]!);
    if (p) out.push(p);
  }
  return out;
}

function normalise(p: string): string | null {
  const parts: string[] = [];
  for (const s of p.split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') {
      if (!parts.length) return null; // outside the config root
      parts.pop();
    } else parts.push(s);
  }
  return parts.join('/');
}

/** printers/<id>/<size>.cfg → guess; the printer's own <id>.cfg and macros don't count. */
export function guessFromPath(p: string): PrinterGuess | null {
  const m = p.match(PRINTER);
  if (!m) return null;
  const [, id, size] = m as unknown as [string, string, string];
  if (size === id || NOT_A_SIZE.has(size.toLowerCase())) return null;
  return { id, size, from: p };
}

/**
 * Follows the includes from printer.cfg (breadth first, at most `maxFiles` files, no globs) and returns every
 * printers/<id>/<size>.cfg it finds, in order. The caller keeps the first one its printer library knows.
 */
export async function detectPrinter(read: ConfigReader, maxFiles = 40): Promise<PrinterGuess[]> {
  const seen = new Set<string>();
  const queue = ['printer.cfg'];
  const out: PrinterGuess[] = [];
  while (queue.length && seen.size < maxFiles) {
    const f = queue.shift()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const g = guessFromPath(f);
    if (g && !out.some((o) => o.id === g.id && o.size === g.size)) out.push(g);
    if (/[*?[]/.test(f)) continue;
    let text: string | null = null;
    try {
      text = await read(f);
    } catch {
      text = null;
    }
    if (text == null) continue;
    for (const inc of includesOf(text, f)) {
      if (seen.has(inc)) continue;
      // A size file is enough by its name; no need to download it.
      const gi = guessFromPath(inc);
      if (gi) {
        seen.add(inc);
        if (!out.some((o) => o.id === gi.id && o.size === gi.size)) out.push(gi);
      } else queue.push(inc);
    }
  }
  return out;
}
