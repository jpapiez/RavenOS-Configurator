// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Step 6 · Updates check (PLAN A4, DESIGN §2 step 6).
//
// Turns Moonraker's update manager status into plain-language rows, picks a safe
// order for "Update all" and runs it one component at a time. Moonraker's own
// update goes last, because Moonraker restarts itself and the app has to wait
// for it to come back.

import { MoonrakerError, type UpdateEntry, type UpdateStatus } from './moonraker.js';

export type UpdateKind = 'update' | 'current' | 'problem' | 'missing';

export interface UpdateProblem {
  /** Short, e.g. "Not on a branch". */
  title: string;
  /** One or two sentences: what it means and what happens now. */
  detail: string;
}

export interface UpdateCommit {
  sha: string;
  subject: string;
  author?: string;
  /** Unix seconds. */
  date?: number;
  tag?: string;
}

export interface UpdateItem {
  /** Moonraker's name ("klipper", "mainsail", "system"). */
  name: string;
  /** Shown name ("Klipper", "System packages"). */
  label: string;
  /** Small line under the name. */
  sub?: string;
  kind: UpdateKind;
  current?: string;
  latest?: string;
  /** Commits behind (git repos). */
  behind?: number;
  /** What the update brings (git repos), newest first. */
  commits?: UpdateCommit[];
  /** System packages waiting, and their names. */
  packages?: number;
  packageList?: string[];
  /** GitHub page for the repo / the newest release, for "what's new". */
  repoUrl?: string;
  releaseUrl?: string;
  problem?: UpdateProblem;
  /** Has a tick box: Moonraker can install it. */
  canInstall: boolean;
  /** Why there's an update but no tick box. */
  cantInstall?: string;
  /** Ticked when the screen opens (everything except the system packages). */
  defaultOn: boolean;
  /** Services the update restarts ("klipper", "moonraker", …). */
  restarts: string[];
}

const LABELS: Record<string, [string, string?]> = {
  klipper: ['Klipper', 'printer firmware on the Pi'],
  moonraker: ['Moonraker', 'the API Mainsail and this app talk to'],
  mainsail: ['Mainsail', 'web interface'],
  fluidd: ['Fluidd', 'web interface'],
  'mainsail-config': ['Mainsail config', 'Mainsail’s macros for Klipper'],
  'r3dtech-configurator': ['Configurator', 'hardware configuration (step 9)'],
  timelapse: ['Timelapse', 'add-on'],
  beacon: ['Beacon', 'probe add-on'],
  // RavenOS's ravenos-addon.sh names Cartographer's Moonraker entry as Cartographer3D's docs do
  cartographer_plugin: ['Cartographer', 'probe add-on'],
  crowsnest: ['Crowsnest', 'camera'],
  KlipperScreen: ['KlipperScreen', 'printer screen'],
  system: ['System packages', 'Debian'],
  // Q190 = 2: sent from this PC while the repo is private (channel "from this PC")
  RavenOS: ['RavenOS', 'macros and printer settings'],
};

/** Public upstreams the app can check itself when Moonraker can't (a copy without git history). */
export const KNOWN_REPOS: Record<string, string> = { klipper: 'Klipper3d/klipper', moonraker: 'Arksine/moonraker' };

/** Plain words for the update manager's warnings; undefined when the repo is fine. */
export function describeProblem(e: UpdateEntry): UpdateProblem | undefined {
  const warnings = (e.warnings ?? []).join(' ');
  const anomalies = e.anomalies ?? [];
  const untracked = anomalies.find((a) => a.startsWith('Repo has untracked source files'));
  const extra = untracked ? ` It also has ${countList(untracked)} extra files that aren't part of it (add-ons copied in).` : '';
  if (e.corrupt) return { title: 'Folder is damaged', detail: 'Its git folder is corrupt, so it can’t be updated here. Mainsail’s update page can repair it.' + extra };
  if (/repo url|tracking remote/i.test(warnings))
    return { title: 'Not installed from GitHub', detail: 'It was copied onto the Pi instead of installed from GitHub, so Moonraker can’t update it.' + extra };
  if (e.detached || /detached/i.test(warnings))
    return { title: 'Not on a branch', detail: 'It was installed at a fixed version, so Moonraker can’t update it.' + extra };
  if (e.is_dirty) return { title: 'Changed on the Pi', detail: 'Files were changed by hand. An update would overwrite them, so it’s left alone.' + extra };
  if (e.is_valid === false) return { title: 'Can’t be checked', detail: (e.warnings ?? []).join('; ') || 'The update manager says this entry isn’t valid.' };
  return undefined;
}

function countList(s: string): number {
  const m = s.match(/\[(.*)\]/);
  return m ? m[1]!.split(',').filter((x) => x.trim()).length : 0;
}

function known(v: string | undefined): string | undefined {
  return v && v !== '?' ? v : undefined;
}

/** "v0.14.0-7-ge6c3e65f" → "v0.14.0-7" (what Moonraker shows); the hash is kept separately. */
export function shortVersion(v: string | undefined): string | undefined {
  return v?.replace(/-g[0-9a-f]{7,40}(-dirty)?$/, '').replace(/-dirty$/, '');
}

/** The commit hash in a git describe version ("v0.14.0-7-ge6c3e65f" → "e6c3e65f"). */
export function versionSha(v: string | undefined): string | undefined {
  return v?.match(/-g([0-9a-f]{7,40})/)?.[1];
}

function parseCommits(list: unknown): UpdateCommit[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
    .map((c) => ({
      sha: String(c.sha ?? ''),
      subject: String(c.subject ?? '').trim() || '(no description)',
      author: typeof c.author === 'string' ? c.author : undefined,
      date: c.date !== undefined && c.date !== null && !isNaN(Number(c.date)) ? Number(c.date) : undefined,
      tag: typeof c.tag === 'string' ? c.tag : undefined,
    }));
}

/** The app's own check against GitHub for a copy Moonraker can't follow (see KNOWN_REPOS). */
export interface GithubCompare {
  /** Commits on GitHub that the Pi doesn't have. */
  behind: number;
  commits: UpdateCommit[];
  /** e.g. "v0.14.0-12" when known. */
  latest?: string;
}

export interface UpdateItemOptions {
  /** Klipper's version from printer.info: shown when Moonraker can't read the repo. */
  klipperVersion?: string;
  /** The app's own GitHub check, by entry name. */
  github?: Record<string, GithubCompare>;
  /** managed_services from moonraker.conf ([update_manager <name>]), by entry name. */
  managedServices?: Record<string, string[]>;
}

/** What an update restarts: Klipper and Moonraker restart themselves; the rest as moonraker.conf says. */
export function restartsFor(name: string, type: string | undefined, managed?: string[]): string[] {
  if (name === 'klipper') return ['klipper'];
  if (name === 'moonraker') return ['moonraker'];
  if (name === 'system' || type === 'web') return [];
  return [...new Set(managed ?? [])];
}

const SERVICE_LABEL: Record<string, string> = {
  klipper: 'Klipper',
  moonraker: 'Moonraker',
  crowsnest: 'Crowsnest',
  KlipperScreen: 'KlipperScreen',
  'r3dtech-configurator': 'the configurator',
};
export const serviceLabel = (s: string): string => SERVICE_LABEL[s] ?? s;

/** Every service the planned updates restart, Klipper first. */
export function plannedRestarts(items: UpdateItem[], plan: string[]): string[] {
  const all = new Set(items.filter((i) => plan.includes(i.name)).flatMap((i) => i.restarts));
  return [...all].sort((a, b) => (a === 'klipper' ? -1 : b === 'klipper' ? 1 : a === 'moonraker' ? -1 : b === 'moonraker' ? 1 : a.localeCompare(b)));
}

/** Klipper states during which nothing may be updated. */
export function printBlocksUpdates(printState: string | undefined): boolean {
  return printState === 'printing' || printState === 'paused';
}

const ghUrl = (e: UpdateEntry): string | undefined =>
  typeof e.owner === 'string' && typeof e.repo_name === 'string' ? `https://github.com/${e.owner}/${e.repo_name}` : undefined;

export function updateItems(status: UpdateStatus, opts: UpdateItemOptions = {}): UpdateItem[] {
  const items = Object.entries(status.version_info).map(([name, e]): UpdateItem => {
    const [label, sub] = LABELS[name] ?? [name, e.configured_type === 'web' ? 'web interface' : 'add-on'];
    if (name === 'system') {
      const n = e.package_count ?? e.package_list?.length ?? 0;
      return { name, label, sub, kind: n > 0 ? 'update' : 'current', packages: n, packageList: e.package_list ?? [], canInstall: n > 0, defaultOn: false, restarts: [] };
    }
    const problem = describeProblem(e);
    const commits = parseCommits(e.commits_behind);
    let current = known(e.version) ?? (name === 'klipper' ? shortVersion(opts.klipperVersion) : undefined);
    let latest = known(e.remote_version);
    let behind = typeof e.commits_behind_count === 'number' ? e.commits_behind_count : Array.isArray(e.commits_behind) ? e.commits_behind.length : undefined;
    let shownCommits = commits;
    const gh = opts.github?.[name];
    if (problem && gh) {
      behind = gh.behind;
      shownCommits = gh.commits;
      latest = gh.latest ?? (gh.behind === 0 ? current : undefined);
    }
    const needs = (behind ?? 0) > 0 || (!!current && !!latest && current !== latest);
    const repoUrl = ghUrl(e) ?? (KNOWN_REPOS[name] ? `https://github.com/${KNOWN_REPOS[name]}` : undefined);
    const releaseUrl = e.configured_type === 'web' && repoUrl && latest ? `${repoUrl}/releases/tag/${latest}` : undefined;
    // A copy Moonraker can't follow still gets versions (and green when current); only the tick box is missing.
    const kind: UpdateKind = problem && !(gh || current) ? 'problem' : needs ? 'update' : problem && !gh ? 'problem' : 'current';
    const canInstall = !problem && kind === 'update';
    return {
      name,
      label,
      sub: e.channel ? `${sub ?? ''}${sub ? ' · ' : ''}${e.channel}` : sub,
      kind,
      current,
      latest,
      behind,
      commits: shownCommits.length ? shownCommits : undefined,
      repoUrl,
      releaseUrl,
      problem,
      canInstall,
      cantInstall: kind === 'update' && !canInstall ? problem?.title : undefined,
      defaultOn: canInstall,
      restarts: restartsFor(name, e.configured_type, opts.managedServices?.[name]),
    };
  });

  // DESIGN §8 decision 49: no host MCU row. It is rebuilt with every Klipper update / board flash.
  // A–Z by name; the system packages stay at the bottom, as in Mainsail.
  return items.sort((a, b) => Number(a.name === 'system') - Number(b.name === 'system') || a.label.localeCompare(b.label));
}

/** The ticks the screen opens with. */
export function defaultSelection(items: UpdateItem[]): Set<string> {
  return new Set(items.filter((i) => i.canInstall && i.defaultOn).map((i) => i.name));
}

/**
 * Names to pass to upgrade(), in a safe order: system packages first, then Klipper,
 * the rest, and Moonraker last (it restarts itself). Only ticked, installable rows.
 */
export function updatePlan(items: UpdateItem[], selected: Set<string>): string[] {
  const chosen = items.filter((i) => i.canInstall && selected.has(i.name));
  const names = chosen.map((i) => i.name);
  const restartsMoonraker = new Set(chosen.filter((i) => i.restarts.includes('moonraker')).map((i) => i.name));
  // Anything that restarts Moonraker goes near the end, Moonraker itself last.
  const weight = (n: string) => (n === 'system' ? 0 : n === 'klipper' ? 1 : n === 'moonraker' ? 4 : restartsMoonraker.has(n) ? 3 : 2);
  return names.sort((a, b) => weight(a) - weight(b));
}

/** Rough time for the system packages, by Pi generation ("about 6 min"). */
export function systemUpdateMinutes(packages: number, piModel?: string): number {
  const gen = Number(piModel?.match(/Raspberry Pi (\d)/)?.[1] ?? 4);
  const perPackage = gen >= 5 ? 15 : gen === 4 ? 35 : 80; // seconds
  return Math.max(1, Math.round((packages * perPackage) / 60));
}

/** notify_update_response → one log line. */
export interface UpdateNotice {
  application?: string;
  message: string;
  complete: boolean;
}

export function parseUpdateNotice(p: unknown): UpdateNotice | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as Record<string, unknown>;
  if (typeof o.message !== 'string') return null;
  return { application: typeof o.application === 'string' ? o.application : undefined, message: o.message.trimEnd(), complete: o.complete === true };
}

/** GitHub's compare API answer → GithubCompare (base = the Pi's commit, head = the default branch). */
export function parseGithubCompare(body: unknown): GithubCompare | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { ahead_by?: number; commits?: { sha: string; commit?: { message?: string; author?: { name?: string; date?: string } } }[] };
  if (typeof b.ahead_by !== 'number') return null;
  const commits = (b.commits ?? [])
    .map((c) => ({
      sha: c.sha,
      subject: (c.commit?.message ?? '').split('\n')[0]!.trim() || '(no description)',
      author: c.commit?.author?.name,
      date: c.commit?.author?.date ? Math.round(Date.parse(c.commit.author.date) / 1000) : undefined,
    }))
    .reverse();
  return { behind: b.ahead_by, commits };
}

// ---- Running "Update all" ------------------------------------------------------

export type UpdateEvent =
  | { type: 'start'; name: string }
  | { type: 'line'; name?: string; text: string }
  | { type: 'restarting'; name: string }
  | { type: 'done'; name: string }
  | { type: 'failed'; name: string; message: string }
  | { type: 'finished'; done: string[]; failed: string[] };

export interface UpdateRunDeps {
  upgrade(name: string): Promise<unknown>;
  status(): Promise<UpdateStatus>;
  /** Resolves true once Moonraker answers again (it restarts after updating itself). */
  waitForServer(timeoutMs: number): Promise<boolean>;
  /** Resolves Klipper's state once it has finished starting ("ready", "error", …), or undefined on timeout. */
  waitForKlipper?(timeoutMs: number): Promise<string | undefined>;
  /** Resolves true once a systemd service (crowsnest, KlipperScreen, …) is running again, false on timeout. */
  waitForService?(service: string, timeoutMs: number): Promise<boolean>;
}

export const SERVICE_RESTART_TIMEOUT_MS = 30_000;

/** The name shown for an update entry ("Mainsail", "System packages", …). */
export const updateLabel = (name: string): string => LABELS[name]?.[0] ?? name;

/**
 * The closing line of one update, after every restart it causes was checked (user, 2026-12-06:
 * "Updated and restarted successfully" for every piece, not only "Klipper is back").
 * problems: restarted services that didn't come back right.
 */
export function updateResultLine(name: string, restarted: string[], problems: string[]): string {
  const label = updateLabel(name);
  if (problems.length) return `${label} updated, but ${problems.join('; ')}. Check it in Mainsail.`;
  if (!restarted.length) return `${label} updated successfully${name === 'mainsail' || name === 'fluidd' ? ' (reload the page to see the new version)' : ''}`;
  const others = restarted.filter((r) => r !== name);
  if (!others.length) return `${label} updated and restarted successfully`;
  const names = others.map((r) => serviceLabel(r));
  const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${label} updated${restarted.includes(name) ? ' and restarted' : ''}, ${who} restarted successfully`;
}

export const KLIPPER_RESTART_TIMEOUT_MS = 90_000;

export const MOONRAKER_RESTART_TIMEOUT_MS = 120_000;

/**
 * What runUpdates returns. The screen takes each row's result from here too: in Electron the reply to the run can
 * arrive before its last events (other channel), and a lost "done"/"failed" left the row on "updating" (2026-12-18).
 */
export interface UpdateRunResult {
  done: string[];
  failed: string[];
  /** name → why it failed */
  errors?: Record<string, string>;
}

/** One component at a time; a failure is logged and the rest still run. */
export async function runUpdates(
  deps: UpdateRunDeps,
  names: string[],
  emit: (e: UpdateEvent) => void,
  restarts: Record<string, string[]> = {},
): Promise<UpdateRunResult> {
  const done: string[] = [];
  const failed: string[] = [];
  const errors: Record<string, string> = {};
  for (const name of names) {
    emit({ type: 'start', name });
    try {
      await deps.upgrade(name);
      const rs = restarts[name] ?? (name === 'klipper' ? ['klipper'] : name === 'moonraker' ? ['moonraker'] : []);
      const restarted: string[] = [];
      const problems: string[] = [];
      if (name === 'moonraker' || rs.includes('moonraker')) {
        await afterMoonraker(deps, emit, name);
        restarted.push('moonraker');
      }
      if (name !== 'moonraker' && rs.includes('klipper') && deps.waitForKlipper) {
        emit({ type: 'line', name, text: 'Waiting for Klipper to start again…' });
        const st = await deps.waitForKlipper(KLIPPER_RESTART_TIMEOUT_MS);
        restarted.push('klipper');
        if (st !== 'ready') problems.push(st ? `Klipper says “${st}” after the restart` : 'Klipper didn’t report back within 90 s');
      }
      for (const svc of rs.filter((r) => r !== 'klipper' && r !== 'moonraker')) {
        if (!deps.waitForService) continue;
        emit({ type: 'line', name, text: `Waiting for ${serviceLabel(svc)} to start again…` });
        restarted.push(svc);
        if (!(await deps.waitForService(svc, SERVICE_RESTART_TIMEOUT_MS))) problems.push(`${serviceLabel(svc)} isn’t running after the restart`);
      }
      emit({ type: 'line', name, text: updateResultLine(name, restarted, problems) });
      done.push(name);
      emit({ type: 'done', name });
    } catch (e) {
      // Moonraker may drop the request while it restarts itself: check whether it really updated.
      if (name === 'moonraker' && e instanceof MoonrakerError && e.unreachable) {
        try {
          await afterMoonraker(deps, emit);
          const left = (await deps.status()).version_info.moonraker?.commits_behind;
          if (!Array.isArray(left) || left.length === 0) {
            emit({ type: 'line', name, text: updateResultLine(name, ['moonraker'], []) });
            done.push(name);
            emit({ type: 'done', name });
            continue;
          }
        } catch {
          /* fall through to failed */
        }
      }
      const message = e instanceof Error ? e.message : String(e);
      failed.push(name);
      errors[name] = message;
      emit({ type: 'failed', name, message });
    }
  }
  emit({ type: 'finished', done, failed });
  return { done, failed, errors };
}

async function afterMoonraker(deps: UpdateRunDeps, emit: (e: UpdateEvent) => void, name = 'moonraker'): Promise<void> {
  emit({ type: 'restarting', name });
  if (!(await deps.waitForServer(MOONRAKER_RESTART_TIMEOUT_MS))) throw new Error('Moonraker didn’t come back within 2 minutes');
}
