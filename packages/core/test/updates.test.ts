// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  MoonrakerClient,
  MoonrakerError,
  defaultSelection,
  parseGithubCompare,
  parseUpdateNotice,
  plannedRestarts,
  printBlocksUpdates,
  runUpdates,
  systemUpdateMinutes,
  updateItems,
  updatePlan,
  type UpdateEvent,
  type UpdateStatus,
} from '../src/index.js';
import { defaultState, startFakeMoonraker } from './fake-moonraker.js';

/** What the bench Pi 5 reported on 2026-12-05 after [update_manager] was added (trimmed). */
const BENCH: UpdateStatus = {
  busy: false,
  version_info: {
    system: { package_count: 11, package_list: ['libegl-mesa0'] },
    moonraker: { configured_type: 'git_repo', channel: 'dev', version: 'v0.11.0-0', remote_version: 'v0.11.0-11', commits_behind: new Array(11).fill({ sha: 'abc', author: 'Eric Callahan', date: '1796208874', subject: 'metadata: fix linting errors' }), owner: 'Arksine', repo_name: 'moonraker', is_valid: true, warnings: [], anomalies: [] },
    klipper: {
      configured_type: 'git_repo',
      channel: 'dev',
      version: '?',
      remote_version: '?',
      is_valid: false,
      commits_behind: [],
      warnings: ['Failed to detect tracking remote for branch r3dtech', 'Failed to detect repo url'],
      anomalies: ["Repo has untracked source files: ['klippy/extras/beacon.py', 'klippy/extras/ratos.py', 'klippy/kinematics/ratos_hybrid_corexy.py']"],
    },
    mainsail: { configured_type: 'web', channel: 'stable', version: 'v2.19.0', remote_version: 'v2.19.0', owner: 'mainsail-crew', repo_name: 'mainsail' },
    'mainsail-config': { configured_type: 'git_repo', version: 'v1.2.1-0', remote_version: 'v1.2.1-1', commits_behind: [{}], is_valid: true },
    timelapse: { configured_type: 'git_repo', version: 'v0.0.1-143', remote_version: 'v0.0.1-143', commits_behind: [], is_valid: true },
    beacon: { configured_type: 'git_repo', version: '?', remote_version: '?', detached: true, is_valid: false, warnings: ['Failed to detect git branch', 'Failed to detect repo url', 'Detached HEAD detected'] },
  },
};

describe('updateItems', () => {
  it('turns the bench status into plain rows, A–Z with the system last', () => {
    const items = updateItems(BENCH);
    expect(items.map((i) => i.name)).toEqual(['beacon', 'klipper', 'mainsail', 'mainsail-config', 'moonraker', 'timelapse', 'system']);
    const by = Object.fromEntries(items.map((i) => [i.name, i]));
    expect(by.moonraker).toMatchObject({ kind: 'update', behind: 11, canInstall: true, defaultOn: true, label: 'Moonraker', repoUrl: 'https://github.com/Arksine/moonraker' });
    expect(by.moonraker!.commits![0]).toMatchObject({ subject: 'metadata: fix linting errors', author: 'Eric Callahan', date: 1796208874 });
    expect(by.mainsail).toMatchObject({ kind: 'current', canInstall: false });
    expect(by.klipper!.kind).toBe('problem');
    expect(by.klipper!.problem!.title).toBe('Not installed from GitHub');
    expect(by.klipper!.problem!.detail).toContain('3 extra files');
    expect(by.klipper!.current).toBeUndefined(); // "?" is hidden
    expect(by.beacon!.problem!.title).toBe('Not installed from GitHub');
    expect(by.system).toMatchObject({ kind: 'update', packages: 11, canInstall: true, defaultOn: false });
    expect([...defaultSelection(items)]).toEqual(['mainsail-config', 'moonraker']);
  });

  it('still shows versions for a copy Moonraker can’t follow, from Klipper and the app’s own GitHub check', () => {
    const onlyPi = updateItems(BENCH, { klipperVersion: 'v0.14.0-7-ge6c3e65f' }).find((i) => i.name === 'klipper')!;
    expect(onlyPi).toMatchObject({ current: 'v0.14.0-7', kind: 'problem' });
    const same = updateItems(BENCH, { klipperVersion: 'v0.14.0-7-ge6c3e65f', github: { klipper: { behind: 0, commits: [] } } }).find((i) => i.name === 'klipper')!;
    expect(same).toMatchObject({ kind: 'current', current: 'v0.14.0-7', latest: 'v0.14.0-7', canInstall: false });
    const gh = parseGithubCompare({ ahead_by: 2, commits: [{ sha: 'a1', commit: { message: 'first\n\nbody', author: { name: 'Kevin', date: '2026-12-01T00:00:00Z' } } }, { sha: 'b2', commit: { message: 'second' } }] })!;
    expect(gh.commits.map((c) => c.subject)).toEqual(['second', 'first']); // newest first, like Moonraker
    const behind = updateItems(BENCH, { klipperVersion: 'v0.14.0-7-ge6c3e65f', github: { klipper: gh } }).find((i) => i.name === 'klipper')!;
    expect(behind).toMatchObject({ kind: 'update', behind: 2, canInstall: false, cantInstall: 'Not installed from GitHub' });
  });

  it('names a detached, dirty or corrupt repo', () => {
    const one = (e: object) => updateItems({ busy: false, version_info: { x: { configured_type: 'git_repo', is_valid: true, ...e } } })[0]!;
    expect(one({ detached: true }).problem!.title).toBe('Not on a branch');
    expect(one({ is_dirty: true, commits_behind: [{}] })).toMatchObject({ canInstall: false });
    expect(one({ corrupt: true }).problem!.title).toBe('Folder is damaged');
    expect(one({}).kind).toBe('current');
  });

  it('never shows a host MCU row (rebuilt with Klipper, decision 49)', () => {
    expect(updateItems(defaultStatus()).some((i) => i.name === 'host-mcu')).toBe(false);
  });
});

function defaultStatus(): UpdateStatus {
  return { busy: false, version_info: defaultState().versionInfo };
}

describe('updatePlan', () => {
  it('takes only ticked, installable rows; system first, Moonraker last', () => {
    const items = updateItems(BENCH);
    expect(updatePlan(items, defaultSelection(items))).toEqual(['mainsail-config', 'moonraker']);
    expect(updatePlan(items, new Set(['moonraker', 'system', 'klipper', 'mainsail-config']))).toEqual(['system', 'mainsail-config', 'moonraker']);
    expect(updatePlan(items, new Set(['mainsail-config']))).toEqual(['mainsail-config']);
    const s = defaultStatus();
    s.version_info.moonraker!.commits_behind = [{}];
    const all = updateItems(s);
    expect(updatePlan(all, new Set(all.map((i) => i.name)))).toEqual(['system', 'klipper', 'mainsail', 'moonraker']);
  });
});

describe('restarts', () => {
  it('says what each update restarts and plans Moonraker restarts last', () => {
    const items = updateItems(BENCH, { managedServices: { 'mainsail-config': ['klipper'], timelapse: ['klipper', 'moonraker'] } });
    const by = Object.fromEntries(items.map((i) => [i.name, i]));
    expect(by.klipper!.restarts).toEqual(['klipper']);
    expect(by.moonraker!.restarts).toEqual(['moonraker']);
    expect(by.mainsail!.restarts).toEqual([]);
    expect(by['mainsail-config']!.restarts).toEqual(['klipper']);
    expect(by.system!.restarts).toEqual([]);
    expect(plannedRestarts(items, ['mainsail-config', 'moonraker'])).toEqual(['klipper', 'moonraker']);
    const s: UpdateStatus = structuredClone(BENCH);
    s.version_info.timelapse!.commits_behind = [{}];
    const all = updateItems(s, { managedServices: { timelapse: ['klipper', 'moonraker'] } });
    expect(updatePlan(all, new Set(['moonraker', 'timelapse', 'mainsail-config']))).toEqual(['mainsail-config', 'timelapse', 'moonraker']);
    expect(printBlocksUpdates('printing')).toBe(true);
    expect(printBlocksUpdates('standby')).toBe(false);
  });

  it('waits for Klipper after an update that restarts it', async () => {
    const events: UpdateEvent[] = [];
    await runUpdates(
      { upgrade: async () => 'ok', status: async () => defaultStatus(), waitForServer: async () => true, waitForKlipper: async () => 'ready' },
      ['mainsail-config', 'mainsail'],
      (e) => events.push(e),
      { 'mainsail-config': ['klipper'], mainsail: [] },
    );
    const lines = events.filter((e) => e.type === 'line').map((e) => (e as { text: string }).text);
    expect(lines).toEqual([
      'Waiting for Klipper to start again…',
      'Mainsail config updated, Klipper restarted successfully',
      'Mainsail updated successfully (reload the page to see the new version)',
    ]);
  });

  it('closes every update with a checked result line', async () => {
    const events: UpdateEvent[] = [];
    await runUpdates(
      {
        upgrade: async () => 'ok',
        status: async () => defaultStatus(),
        waitForServer: async () => true,
        waitForKlipper: async () => 'error',
        waitForService: async (s) => s === 'crowsnest',
      },
      ['klipper', 'crowsnest', 'KlipperScreen', 'system', 'moonraker'],
      (e) => events.push(e),
      { klipper: ['klipper'], crowsnest: ['crowsnest'], KlipperScreen: ['KlipperScreen'], system: [], moonraker: ['moonraker'] },
    );
    const last = events.filter((e) => e.type === 'line').map((e) => (e as { text: string }).text).filter((t) => / updated/.test(t));
    expect(last).toEqual([
      'Klipper updated, but Klipper says “error” after the restart. Check it in Mainsail.',
      'Crowsnest updated and restarted successfully',
      'KlipperScreen updated, but KlipperScreen isn’t running after the restart. Check it in Mainsail.',
      'System packages updated successfully',
      'Moonraker updated and restarted successfully',
    ]);
  });
});

describe('small helpers', () => {
  it('guesses the system update time per Pi', () => {
    expect(systemUpdateMinutes(14, 'Raspberry Pi 5 Model B Rev 1.0')).toBe(4);
    expect(systemUpdateMinutes(14, 'Raspberry Pi 4 Model B Rev 1.5')).toBe(8);
    expect(systemUpdateMinutes(1, 'Raspberry Pi 3 Model B Plus')).toBe(1);
  });
  it('reads notify_update_response', () => {
    expect(parseUpdateNotice({ application: 'klipper', proc_id: 1, message: 'Updating…\n', complete: false })).toEqual({ application: 'klipper', message: 'Updating…', complete: false });
    expect(parseUpdateNotice('x')).toBeNull();
  });
});

describe('runUpdates', () => {
  it('runs each update in order against a fake Moonraker', async () => {
    const fake = await startFakeMoonraker();
    try {
      const mr = new MoonrakerClient({ baseUrl: fake.url, apiKey: 'secret-key' });
      const events: UpdateEvent[] = [];
      let waited = 0;
      const r = await runUpdates(
        { upgrade: (n) => mr.upgrade(n), status: () => mr.updateStatus(), waitForServer: async () => (waited++, true) },
        ['klipper', 'nope', 'moonraker'],
        (e) => events.push(e),
      );
      expect(fake.state.upgraded).toEqual(['klipper', 'moonraker']);
      expect(r.done).toEqual(['klipper', 'moonraker']);
      expect(r.failed).toEqual(['nope']);
      // the reason travels in the reply too (the screen uses it when the 'failed' event came too late)
      expect(Object.keys(r.errors ?? {})).toEqual(['nope']);
      expect(r.errors?.nope).toBeTruthy();
      expect(waited).toBe(1);
      expect(events.map((e) => e.type)).toEqual(['start', 'line', 'done', 'start', 'failed', 'start', 'restarting', 'line', 'done', 'finished']);
    } finally {
      await fake.close();
    }
  });

  it('counts Moonraker as done when it drops the request but comes back updated', async () => {
    const events: UpdateEvent[] = [];
    const r = await runUpdates(
      {
        upgrade: async () => {
          throw new MoonrakerError('fetch failed', 0, '/machine/update/upgrade');
        },
        status: async () => ({ busy: false, version_info: { moonraker: { commits_behind: [] } } }),
        waitForServer: async () => true,
      },
      ['moonraker'],
      (e) => events.push(e),
    );
    expect(r.done).toEqual(['moonraker']);
  });

  it('fails Moonraker when it doesn’t come back', async () => {
    const r = await runUpdates(
      { upgrade: async () => 'ok', status: async () => defaultStatus(), waitForServer: async () => false },
      ['moonraker'],
      () => {},
    );
    expect(r.failed).toEqual(['moonraker']);
  });
});
