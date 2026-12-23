// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { emptyAddons, linkedAddons, willInstall, type AddonState } from '../src/addons.js';
import { addonFromRepo, addonSections, pythonToRead, type FoundAddon, type RepoFacts } from '../src/github-addon.js';

const MOD = 'class X: pass\ndef load_config_prefix(config):\n    return X()\n';
const facts = (paths: string[], more: Partial<RepoFacts> = {}): RepoFacts => ({ owner: 'me', repo: 'my-addon', branch: 'main', licence: 'GPL-3.0', description: '', paths, ...more });
const ok = (r: FoundAddon | { error: string }) => {
  if ('error' in r) throw new Error(r.error);
  return r;
};

describe('add-ons by GitHub link (Q596)', () => {
  it('finds modules by what they contain, wherever they are; tests and scripts are left out', () => {
    const paths = ['src/led.py', 'src/notes.py', 'simulator/app.py', 'tests/led.py', 'setup.py', 'install-led.sh', '.github/x.py'];
    expect(pythonToRead(paths)).toEqual(['src/led.py', 'src/notes.py']);
    const f = ok(addonFromRepo(facts(paths), { 'src/led.py': MOD, 'src/notes.py': 'x = 1' }));
    expect(f.modules).toEqual(['led']);
    expect(f.ownScript).toBe('install-led.sh');
    expect(f.addon.files).toEqual(['src/led.py']);
    expect(f.addon.moonraker).toContain('[update_manager my-addon]\ntype: git_repo');
    expect(f.addon.moonraker).not.toContain('virtualenv');
  });
  it('brings the helpers beside a module that it names', () => {
    const f = ok(addonFromRepo(facts(['a.py', 'helper.py', 'data.cfg', 'other.py', 'other.cfg']), { 'a.py': `import helper\nF = "data.cfg"\n${MOD}`, 'helper.py': '', 'other.py': '' }));
    expect(f.addon.files.sort()).toEqual(['a.py', 'data.cfg', 'helper.py']);
    expect(f.modules).toEqual(['a']);
  });
  it('links a package as one folder and installs its Python packages', () => {
    const f = ok(addonFromRepo(facts(['tune/__init__.py', 'tune/cmd.py', 'requirements.txt']), { 'tune/__init__.py': 'from .tune import load_config as load_config\n', 'tune/cmd.py': MOD }));
    expect(f.addon).toMatchObject({ files: ['tune/'], linkFolders: true, requirements: 'requirements.txt' });
    expect(f.addon.moonraker).toContain('virtualenv: ~/klippy-env\nrequirements: requirements.txt');
    expect(addonSections(f.addon)).toEqual(['tune']);
  });
  it('says why a repo can’t be added', () => {
    const why = (p: string[], t = {}, m = {}) => (addonFromRepo(facts(p, m), t) as { error: string }).error;
    expect(why(['Configuration/A.cfg'])).toMatch(/only config files.*Your own macros/);
    expect(why(['README.md'])).toMatch(/nothing to install/);
    expect(why(['klippy/klippy.py'])).toMatch(/printer software itself/);
    expect(why(['beacon.py'], { 'beacon.py': MOD }, { owner: 'beacon3d', repo: 'beacon_klipper' })).toMatch(/pick its hardware/);
    expect(why(['a/x.py', 'b/x.py'], { 'a/x.py': MOD, 'b/x.py': MOD })).toMatch(/more than once/);
  });
  it('TMC Autotune comes with every setup, never by link (Q605)', () => {
    const s: AddonState = { ...emptyAddons(), github: ['https://github.com/AndrewMcGr/klipper_tmc_autotune', 'https://github.com/a/b'] };
    const auto = { name: 'Klipper TMC Autotune', repo: 'andrewmcgr/klipper_tmc_autotune', forWhat: 'Driver tuning · GPL-3.0', piId: 'klipper_tmc_autotune' };
    expect(willInstall(emptyAddons(), [null])).toEqual([auto]);
    expect(willInstall(s, [null])).toEqual([auto, expect.objectContaining({ repo: 'https://github.com/a/b', community: true })]); // a saved link isn't installed twice
    expect(linkedAddons(s)).toEqual(['https://github.com/a/b']);
    expect(addonFromRepo(facts(['autotune_tmc.py'], { owner: 'andrewmcgr', repo: 'klipper_tmc_autotune' }), {})).toEqual({ error: expect.stringMatching(/already part of every setup/) });
  });
});
