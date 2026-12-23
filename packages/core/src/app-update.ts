// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * App updater (L6, docs/design-l6-app-updater.md): what a GitHub release says, whether it is newer, and which of its files
 * belongs to this install. No network here (apps/desktop/src/updater.cjs does that).
 */
export type InstallKind = 'nsis' | 'deb' | 'appimage' | 'source';
export interface AppUpdateFile {
  name: string;
  url: string;
  size: number;
  sha256: string;
}
export interface AppRelease {
  version: string;
  /** ISO date it was published */
  date: string;
  /** release notes as plain text */
  notes: string;
  /** release page in the browser */
  page: string;
  /** the file for this install; null = the release has none (or no checksum), so only the page can be opened */
  file: AppUpdateFile | null;
}
export type AppUpdateCheck = { state: 'newest' } | { state: 'newer'; release: AppRelease } | { state: 'none' } | { state: 'offline' };

/** "v0.10.0" → [0, 10, 0]; null = not a release version (-dev, -beta …). */
export function releaseNumbers(v: unknown): [number, number, number] | null {
  const m = typeof v === 'string' ? /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v.trim()) : null;
  return m ? [+m[1]!, +m[2]!, +m[3]!] : null;
}

/** true when `a` is a newer release than `b`. An unknown version is never newer. */
export function isNewerRelease(a: string, b: string): boolean {
  const x = releaseNumbers(a);
  const y = releaseNumbers(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** Markdown of the release page → readable plain text (headings, bullets, bold, links). */
export function plainNotes(md: unknown): string {
  return (typeof md === 'string' ? md : '')
    .replace(/\r/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^(\s*)[*+-]\s+/gm, '$1• ')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20000);
}

const ENDING: Record<Exclude<InstallKind, 'source'>, (arch: string) => RegExp> = {
  nsis: () => /-setup\.exe$/,
  deb: (arch) => (arch === 'arm64' ? /-arm64\.deb$/ : /-amd64\.deb$/),
  appimage: (arch) => (arch === 'arm64' ? /-arm64\.AppImage$/ : /-x86_64\.AppImage$/),
};

/**
 * GitHub's "latest release" answer → our release. null = not a usable release (draft, pre-release, odd version).
 * Only files under `filesFrom` (our own repo's download address) count, and only with GitHub's SHA-256.
 */
export function readRelease(json: unknown, kind: InstallKind, arch: string, filesFrom: string): AppRelease | null {
  const j = json as Record<string, unknown> | null;
  if (!j || typeof j !== 'object' || j.draft || j.prerelease) return null;
  const n = releaseNumbers(j.tag_name);
  if (!n) return null;
  let file: AppUpdateFile | null = null;
  if (kind !== 'source' && Array.isArray(j.assets)) {
    const want = ENDING[kind](arch);
    for (const a of j.assets as Record<string, unknown>[]) {
      const sha = typeof a?.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(a.digest)?.[1] : undefined;
      if (typeof a?.name !== 'string' || !/^[\w.-]+$/.test(a.name) || !want.test(a.name)) continue;
      if (typeof a.browser_download_url !== 'string' || !a.browser_download_url.startsWith(filesFrom) || typeof a.size !== 'number' || a.size <= 0 || !sha) continue;
      file = { name: a.name, url: a.browser_download_url, size: a.size, sha256: sha };
      break;
    }
  }
  return { version: n.join('.'), date: typeof j.published_at === 'string' ? j.published_at : '', notes: plainNotes(j.body), page: typeof j.html_url === 'string' ? j.html_url : '', file };
}
