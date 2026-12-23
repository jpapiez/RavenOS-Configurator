// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Add-ons by GitHub link (docs/design-q596-github-addons.md): reads a public repo's file list and Python files, and lets
// core's github-addon.ts say what it brings into Klipper. Nothing from the repo is run on this PC.
'use strict';

const core = require('../lib/core.cjs');

const API = 'https://api.github.com/repos/';
const RAW = 'https://raw.githubusercontent.com/';
const HEADERS = { 'User-Agent': 'RavenOS', Accept: 'application/vnd.github+json' };
const MAX_FILE = 1_000_000;
const seen = new Map(); // link → { found, at }: asked again after 10 minutes

async function api(path) {
  let r;
  try {
    r = await fetch(API + path, { headers: HEADERS, signal: AbortSignal.timeout(15000) });
  } catch {
    throw new Error('No connection to GitHub.');
  }
  if (r.status === 404) throw new Error('Not found on GitHub. Check the link; a private repository can’t be added.');
  if (r.status === 403 || r.status === 429) {
    const at = Number(r.headers.get('x-ratelimit-reset')) * 1000;
    throw new Error(`GitHub’s hourly limit is reached. Try again ${at ? `after ${new Date(at).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false })}` : 'in an hour'}.`);
  }
  if (!r.ok) throw new Error(`GitHub didn’t answer (${r.status}).`);
  return r.json();
}

/** What a link brings: core's FoundAddon. Throws the reason when it can't be added. */
async function inspect(link) {
  const name = core.githubName(String(link));
  if (!name) throw new Error('Not a GitHub repository link.');
  const had = seen.get(name.toLowerCase());
  if (had && Date.now() - had.at < 600_000) return had.found;
  const info = await api(name);
  const [owner, repo] = String(info.full_name).split('/');
  const branch = String(info.default_branch);
  if (!/^[\w./-]+$/.test(branch)) throw new Error('This repository’s branch name can’t be used.');
  const commit = `${owner}/${repo}`;
  const tree = await api(`${commit}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const paths = (tree.tree || []).filter((t) => t.type === 'blob').map((t) => String(t.path));
  const text = {};
  await Promise.all(
    core.pythonToRead(paths).map(async (p) => {
      const r = await fetch(`${RAW}${commit}/${branch}/${p}`, { headers: { 'User-Agent': 'RavenOS' }, signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (!r || !r.ok) throw new Error('GitHub didn’t answer. Try again.');
      const t = await r.text();
      if (t.length <= MAX_FILE) text[p] = t;
    }),
  );
  const licence = info.license && info.license.spdx_id && info.license.spdx_id !== 'NOASSERTION' ? String(info.license.spdx_id) : '';
  const found = core.addonFromRepo({ owner, repo, branch, licence, description: String(info.description || '').slice(0, 300), paths }, text);
  if (found.error) throw new Error(found.error);
  seen.set(name.toLowerCase(), { found, at: Date.now() });
  return found;
}

module.exports = { inspect };
