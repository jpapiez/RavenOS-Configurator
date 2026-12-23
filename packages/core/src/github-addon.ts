// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * Add-ons by GitHub link (docs/design-q596-github-addons.md): what a repository brings into Klipper, worked out from its
 * file list and the text of its Python files. Pure: the desktop app reads GitHub, this decides.
 */
import { AUTOTUNE_ADDON, githubName, libraryAddons } from './addons.js';
import type { LibraryAddon } from './library-addon.js';

/** A library add-on's shape plus what only linked add-ons need; sent as it is to the Pi's ravenos-addon.py. */
export interface LinkedAddon extends LibraryAddon {
  /** pip requirements file in the repo, installed into Klipper's Python environment. */
  requirements?: string;
  /** Folder entries in `files` are linked as one folder (a package that reads its own data files). */
  linkFolders?: boolean;
}

export interface RepoFacts {
  owner: string;
  repo: string;
  branch: string;
  licence: string;
  description: string;
  /** Every file in the repo. */
  paths: string[];
}

export interface FoundAddon {
  url: string;
  title: string;
  description: string;
  licence: string;
  /** Config sections it brings, by name: "autotune_tmc", "led_effect". */
  modules: string[];
  /** It needs Python packages of its own. */
  python: boolean;
  /** It has its own install script, which we don't run. */
  ownScript?: string;
  addon: LinkedAddon;
}

const SKIP_DIR = /(^|\/)(\.[^/]+|tests?|testing|ci|docs?|examples?|simulator|scripts|tools|moonraker)(\/)/i;
const NOT_MODULES = new Set(['setup.py', 'conftest.py']);
const PATH_OK = /^(?!\/)(?!.*\.\.)[\w./-]+$/;
const base = (p: string) => p.split('/').pop()!;
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** The Python files whose text decides (at most `max`, the shallowest first). */
export function pythonToRead(paths: string[], max = 60): string[] {
  return paths
    .filter((p) => p.endsWith('.py') && PATH_OK.test(p) && !SKIP_DIR.test(p) && !NOT_MODULES.has(base(p)))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    .slice(0, max);
}

/** Klipper, its forks and Moonraker: not add-ons. */
const isFirmware = (paths: string[]) => paths.includes('klippy/klippy.py') || paths.includes('moonraker/moonraker.py') || paths.includes('moonraker/server.py');

/** The add-on in a repo, or why there is none (shown as it is). `text` = the files of pythonToRead. */
export function addonFromRepo(r: RepoFacts, text: Record<string, string>): FoundAddon | { error: string } {
  const full = `${r.owner}/${r.repo}`;
  const url = `https://github.com/${full}`;
  const same = (repo: string) => githubName(repo)?.toLowerCase() === full.toLowerCase();
  if (isFirmware(r.paths)) return { error: `${full} is the printer software itself, not an add-on.` };
  if (same(AUTOTUNE_ADDON.repo)) return { error: 'TMC Autotune is already part of every setup. Pick it on the motors you want, in Hardware.' };
  if (same('https://github.com/beacon3d/beacon_klipper') || libraryAddons().some((a) => same(a.repo)))
    return { error: `${full} comes by itself when you pick its hardware in the app.` };
  const about = { url, title: r.repo, description: r.description, licence: r.licence || 'no licence given' };

  const isModule = (p: string) => /^def load_config(_prefix)?\s*\(/m.test(text[p] ?? '') || /^from\s+\S+\s+import\s+.*\bload_config(_prefix)?\b/m.test(text[p] ?? '');
  const found = Object.keys(text).filter((p) => PATH_OK.test(p) && isModule(p));
  const folders = found.filter((p) => base(p) === '__init__.py' && dirOf(p)).map(dirOf);
  const single = found.filter((p) => base(p) !== '__init__.py' && !folders.some((d) => p.startsWith(`${d}/`)));
  if (!folders.length && !single.length) {
    return { error: r.paths.some((p) => p.endsWith('.cfg')) ? `${full} has no Klipper module, only config files. Download them and add them under Your own macros.` : `${full} has no Klipper module, so there is nothing to install.` };
  }
  // helpers beside a module that it names: "import motor_constants", "motor_database.cfg"
  const files = new Set(single);
  for (const m of single)
    for (const p of r.paths) {
      if (dirOf(p) !== dirOf(m) || files.has(p) || NOT_MODULES.has(base(p)) || !PATH_OK.test(p)) continue;
      const word = p.endsWith('.cfg') ? base(p) : p.endsWith('.py') ? base(p).slice(0, -3) : '';
      if (word && new RegExp(`\\b${word.replace(/[.\\-]/g, '\\$&')}\\b`).test(text[m]!)) files.add(p);
    }
  const links = [...files, ...folders.map((d) => `${d}/`)];
  const names = links.map((f) => base(f.replace(/\/$/, '')));
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return { error: `${full} has ${twice} more than once, so the app can’t tell which one to install. Install it by hand, as its page says.` };
  const name = r.repo.replace(/[^\w.-]+/g, '-');
  const requirements = r.paths.includes('requirements.txt') ? 'requirements.txt' : undefined;
  const ownScript = r.paths.find((p) => /^[^/]*install[^/]*\.sh$/i.test(p) && !/uninstall/i.test(p));
  return {
    ...about,
    modules: [...single.map((p) => base(p).slice(0, -3)), ...folders.map(base)].sort(),
    python: !!requirements,
    ...(ownScript ? { ownScript } : {}),
    addon: {
      name,
      repo: `${url}.git`,
      branch: r.branch,
      licence: about.licence,
      files: links,
      ...(folders.length ? { linkFolders: true } : {}),
      ...(requirements ? { requirements } : {}),
      moonraker:
        `[update_manager ${name}]\ntype: git_repo\nchannel: dev\npath: ~/${name}\norigin: ${url}.git\nprimary_branch: ${r.branch}\n` +
        (requirements ? `virtualenv: ~/klippy-env\nrequirements: ${requirements}\n` : '') +
        'managed_services: klipper\n',
    },
  };
}

/** Config sections an add-on's files answer to, to see whether a printer's config still uses it. */
export const addonSections = (a: LibraryAddon): string[] =>
  a.files.filter((f) => !f.endsWith('.cfg')).map((f) => base(f.replace(/\/$/, '')).replace(/\.py$/, ''));
