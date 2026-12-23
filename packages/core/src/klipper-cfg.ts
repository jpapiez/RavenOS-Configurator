// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * T6 (docs/design-t6-config-writer.md): reading Klipper .cfg text as data. This is our own small reader for Klipper's config format.
 */

export interface CfgSection {
  /** Section header without brackets, e.g. "board_pins btt-octopus-pro-h723-11". */
  name: string;
  /** Option → raw value (multi-line values joined with "\n", comments removed). Later lines win, as in Klipper. */
  options: Record<string, string>;
}

/** Strip a "#" or ";" comment (Klipper: a comment starts at # or ; at line start or after whitespace). */
function stripComment(line: string): string {
  const m = /(^|\s)[#;]/.exec(line);
  return (m ? line.slice(0, m.index) : line).replace(/\s+$/, '');
}

/** Klipper .cfg text → sections in file order (a section that appears twice is merged, later options win). */
export function parseCfg(text: string): CfgSection[] {
  const out: CfgSection[] = [];
  const byName = new Map<string, CfgSection>();
  let cur: CfgSection | null = null;
  let key: string | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = stripComment(raw);
    if (!line.trim()) continue;
    const head = /^\[([^\]]+)\]$/.exec(line.trim());
    if (head && !/^\s/.test(line)) {
      const name = head[1]!.trim().replace(/\s+/g, ' ');
      cur = byName.get(name) ?? null;
      if (!cur) {
        cur = { name, options: {} };
        byName.set(name, cur);
        out.push(cur);
      }
      key = null;
      continue;
    }
    if (!cur) continue;
    if (/^\s/.test(line) && key !== null) {
      // Continuation of a multi-line value.
      const prev = cur.options[key]!;
      cur.options[key] = prev === '' ? line.trim() : `${prev}\n${line.trim()}`;
      continue;
    }
    const kv = /^([^:=\s][^:=]*?)\s*[:=]\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1]!.trim().toLowerCase();
    cur.options[key] = kv[2]!.trim();
  }
  return out;
}

/** A board_pins "aliases" value → ordered [name, pin] pairs. Empty entries are skipped. */
export function parseAliases(value: string): [string, string][] {
  const out: [string, string][] = [];
  for (const part of value.split(/[,\n]/)) {
    const m = /^\s*([^=\s]+)\s*=\s*(\S+)\s*$/.exec(part);
    if (m) out.push([m[1]!, m[2]!]);
  }
  return out;
}

/** Writes one section: "[name]" then "key: value" lines; multi-line values are indented. */
export function formatSection(name: string, options: [string, string | number | boolean][]): string {
  const lines = [`[${name}]`];
  for (const [k, v] of options) {
    const s = String(v);
    if (s.includes('\n')) lines.push(`${k}:`, ...s.split('\n').map((l) => `\t${l}`));
    else lines.push(`${k}: ${s}`);
  }
  return lines.join('\n');
}
