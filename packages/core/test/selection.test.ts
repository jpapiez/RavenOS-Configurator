// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import {
  SAMPLE_MANIFEST,
  checkCustomImage,
  compareVersions,
  defaultChoice,
  evaluateChoices,
  parseManifest,
  pickRelease,
  type Manifest,
} from '../src/index.js';

const byId = (choices: ReturnType<typeof evaluateChoices>, id: string) => {
  const c = choices.find((x) => x.entry.id === id);
  if (!c) throw new Error(`missing ${id}`);
  return c;
};

/** Two more systems, so the rules for several cards stay tested (the app itself only offers RavenOS, Q611). */
const THREE: Manifest = structuredClone(SAMPLE_MANIFEST);
for (const [id, name] of [['second', 'Second'], ['third', 'Third']] as const) {
  const stable = structuredClone(SAMPLE_MANIFEST.os[0]!.releases[0]!);
  THREE.os.push({ ...structuredClone(SAMPLE_MANIFEST.os[0]!), id, name, disabled: `${name} comes later.`, releases: [stable] });
}

describe('Pi model rules (rule 7)', () => {
  // A Bullseye image (like stock RatOS 2.1) can't boot a Pi 5 or CM5.
  const bullseye = (): Manifest => {
    const m: Manifest = structuredClone(SAMPLE_MANIFEST);
    m.os[0]!.releases.forEach((r) => (r.debian = 'bullseye'));
    return m;
  };

  it('greys out a Bullseye image on a Pi 5 with the Debian reason', () => {
    const r3d = byId(evaluateChoices(bullseye(), 'pi5', 'stable'), 'r3dtechos');
    expect(r3d.selectable).toBe(false);
    expect(r3d.reason).toBe("Not on Pi 5: RavenOS is built on Debian Bullseye, which can't boot a Pi 5.");
  });

  it('greys out a Bullseye image on a CM5 too', () => {
    expect(byId(evaluateChoices(bullseye(), 'cm5', 'stable'), 'r3dtechos').selectable).toBe(false);
  });

  it('allows a Bullseye image on a Pi 4', () => {
    const r3d = byId(evaluateChoices(bullseye(), 'pi4', 'stable'), 'r3dtechos');
    expect(r3d.selectable).toBe(true);
    expect(r3d.reason).toBeUndefined();
  });

  it('RavenOS is the only system the app offers (Q611: no Klipper Mainline or Kalico cards)', () => {
    const c = evaluateChoices(SAMPLE_MANIFEST, 'pi5', 'stable');
    expect(c.map((x) => [x.entry.id, x.selectable])).toEqual([['r3dtechos', true]]);
  });

  it('keeps every OS in the list, even blocked ones (never hidden)', () => {
    expect(evaluateChoices(THREE, 'pi5', 'stable')).toHaveLength(3);
  });

  it('shows a disabled OS greyed with its reason on every Pi', () => {
    for (const pi of ['pi3', 'pi4', 'pi5'] as const) {
      const k = byId(evaluateChoices(THREE, pi, 'stable'), 'third');
      expect(k.selectable).toBe(false);
      expect(k.reason).toBe('Third comes later.');
    }
  });

  it('greys out A/B upgrades on a Pi 3 but keeps the image selectable', () => {
    const r3d = byId(evaluateChoices(SAMPLE_MANIFEST, 'pi3', 'stable'), 'r3dtechos');
    expect(r3d.selectable).toBe(true);
    const ab = r3d.features.find((f) => f.id === 'ab');
    expect(ab?.available).toBe(false);
    expect(ab?.reason).toMatch(/no tryboot/);
  });

  it('offers A/B upgrades on a Pi 5 (switched on 2026-12-11), not on a Pi 3', () => {
    const r3d = byId(evaluateChoices(SAMPLE_MANIFEST, 'pi5', 'stable'), 'r3dtechos');
    expect(r3d.features.find((f) => f.id === 'ab')).toMatchObject({ available: true });
    const pi3 = byId(evaluateChoices(SAMPLE_MANIFEST, 'pi3', 'stable'), 'r3dtechos');
    expect(pi3.features.find((f) => f.id === 'ab')).toMatchObject({ available: false, reason: expect.stringMatching(/tryboot/) });
  });

  it('blocks an image not built for the chosen Pi', () => {
    const m: Manifest = structuredClone(SAMPLE_MANIFEST);
    m.os[0]!.releases.forEach((r) => (r.pi = ['pi4']));
    const r3d = byId(evaluateChoices(m, 'pi3', 'stable'), 'r3dtechos');
    expect(r3d.selectable).toBe(false);
    expect(r3d.reason).toBe("Not on Pi 3: this image isn't built for it.");
  });
});

describe('channels', () => {
  it('Stable never shows a beta release', () => {
    const r3d = byId(evaluateChoices(SAMPLE_MANIFEST, 'pi5', 'stable'), 'r3dtechos');
    expect(r3d.release?.version).toBe('0.1.0');
  });

  it('Beta shows the newest release, beta included', () => {
    const r3d = byId(evaluateChoices(SAMPLE_MANIFEST, 'pi5', 'beta'), 'r3dtechos');
    expect(r3d.release?.version).toBe('0.2.0-beta.1');
    expect(r3d.fellBackToStable).toBe(false);
  });

  it('Beta falls back to stable when there is no newer beta, and says so', () => {
    const k = byId(evaluateChoices(THREE, 'pi5', 'beta'), 'third');
    expect(k.release?.version).toBe('0.1.0');
    expect(k.fellBackToStable).toBe(true);
  });

  it('an OS with only beta builds is greyed out on Stable with a reason', () => {
    const m: Manifest = structuredClone(THREE);
    m.os[2]!.releases.forEach((r) => (r.channel = 'beta'));
    const k = byId(evaluateChoices(m, 'pi5', 'stable'), 'third');
    expect(k.selectable).toBe(false);
    expect(k.reason).toMatch(/No stable release yet/);
  });
});

describe('defaultChoice', () => {
  it('pre-selects the recommended OS', () => {
    expect(defaultChoice(evaluateChoices(SAMPLE_MANIFEST, 'pi5', 'stable'))?.entry.id).toBe('r3dtechos');
  });

  it('falls back to the first runnable OS when the recommended one is blocked', () => {
    const m: Manifest = structuredClone(THREE);
    m.os[0]!.releases.forEach((r) => (r.pi = ['pi4']));
    delete m.os[1]!.disabled;
    expect(defaultChoice(evaluateChoices(m, 'pi5', 'stable'))?.entry.id).toBe('second');
  });
});

describe('compareVersions / pickRelease', () => {
  it('orders numerically, not as text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
  });
  it('puts a pre-release before its final version', () => {
    expect(compareVersions('0.2.0-beta.1', '0.2.0')).toBeLessThan(0);
    expect(compareVersions('0.2.0-beta.1', '0.1.0')).toBeGreaterThan(0);
  });
  it('returns nothing for an OS with no releases', () => {
    expect(pickRelease({ ...SAMPLE_MANIFEST.os[0]!, releases: [] }, 'beta').release).toBeUndefined();
  });
});

describe('your own image', () => {
  it('accepts .img, .img.xz and .zip', () => {
    for (const n of ['a.img', 'B.IMG.XZ', 'c.zip']) expect(checkCustomImage(n, 2e9).ok).toBe(true);
  });
  it('rejects other files with a reason', () => {
    const r = checkCustomImage('notes.txt', 2e9);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/Not an image file/);
  });
  it('rejects empty files', () => {
    expect(checkCustomImage('a.img', 0).ok).toBe(false);
  });
  it('always tells the user what the app cannot check', () => {
    expect(checkCustomImage('a.img', 2e9).notes.length).toBeGreaterThan(0);
  });
});

describe('parseManifest', () => {
  const valid = () => JSON.parse(JSON.stringify(SAMPLE_MANIFEST));

  it('accepts the sample (preview) manifest', () => {
    expect(parseManifest(valid()).os).toHaveLength(1);
    expect(parseManifest(JSON.parse(JSON.stringify(THREE))).os[2]!.disabled).toBe('Third comes later.');
  });

  it('keeps what each card builds (components) and rejects broken ones', () => {
    const parts = parseManifest(valid()).os[0]!.releases[0]!.components!;
    expect(parts.map((c) => c.name)).toContain('Klipper Mainline');
    const m = valid();
    m.os[0].releases[0].components = [{ name: 'Klipper' }];
    expect(() => parseManifest(m)).toThrow(/components\[0\]\.version/);
  });

  it('Q522: RavenOS images only; an entry with source "ratos" is refused', () => {
    const m = valid();
    m.os[0].source = 'ratos';
    expect(() => parseManifest(m)).toThrow(/source/);
  });

  it('requires a SHA-256 on every release outside preview data (safety rule 5)', () => {
    const m = valid();
    m.preview = false;
    expect(() => parseManifest(m)).toThrow(/sha256: is required/);
  });

  it('accepts a real manifest with checksums', () => {
    const m = valid();
    m.preview = false;
    for (const os of m.os) for (const r of os.releases) r.sha256 = 'a'.repeat(64);
    expect(parseManifest(m).preview).toBe(false);
  });

  it('rejects plain http downloads', () => {
    const m = valid();
    m.os[0].releases[0].url = 'http://example.com/x.img.xz';
    expect(() => parseManifest(m)).toThrow(/https/);
  });

  it('rejects unknown Pi models and schema versions', () => {
    const m = valid();
    m.os[0].releases[0].pi = ['pi9'];
    expect(() => parseManifest(m)).toThrow(/pi\[0\]/);
    expect(() => parseManifest({ ...valid(), schema: 2 })).toThrow(/unsupported version/);
  });

  it('rejects duplicate OS ids', () => {
    const m = valid();
    m.os.push(structuredClone(m.os[0]));
    expect(() => parseManifest(m)).toThrow(/duplicate id/);
  });
});
