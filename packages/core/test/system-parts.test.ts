// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { systemPartsPollMs, systemPartsView, type SystemPartsStatus } from '../src/system-parts.js';

const base: SystemPartsStatus = {
  parts: true, pending: false, version: 'v0.1.0-dev-12-gabc1234', installing: false, blocked: '', result: '', when: null,
  message: '', restartNeeded: false, bootedAt: 1000,
};
const v = (over: Partial<Extract<SystemPartsStatus, { parts: true }>>) => systemPartsView({ ...base, ...over } as SystemPartsStatus);

describe('systemPartsView (design §10b, Q382 = 2)', () => {
  it('shows nothing when the parts are current or the Pi predates the helper', () => {
    expect(v({})).toBeNull();
    expect(systemPartsView({ parts: false })).toBeNull();
    expect(systemPartsView(null)).toBeNull();
  });

  it('offers Install when the folder has new parts', () => {
    const x = v({ pending: true })!;
    expect(x.tone).toBe('warn');
    expect(x.title).toBe('RavenOS v0.1.0-dev.12 has new system parts');
    expect(x.button).toEqual({ label: 'Install', disabled: false, why: '' });
    expect(v({ pending: true, version: '' })!.title).toBe('RavenOS has new system parts');
  });

  it('greys Install with the reason from the Pi', () => {
    expect(v({ pending: true, blocked: 'Not while the printer prints.' })!.button).toEqual({
      label: 'Install', disabled: true, why: 'Not while the printer prints.',
    });
  });

  it('shows the run while it installs', () => {
    const x = v({ pending: true, installing: true })!;
    expect(x.tone).toBe('busy');
    expect(x.button).toBeUndefined();
  });

  it('a failed install says why and offers it again', () => {
    const x = v({ pending: true, result: 'failed', message: 'ravenos-system: no user pi' })!;
    expect(x.tone).toBe('bad');
    expect(x.text).toMatch(/^No user pi\. The parts from before/);
    expect(x.button?.label).toBe('Install again');
  });

  it('after an install that needs a restart, says so until the Pi restarts', () => {
    expect(v({ result: 'ok', restartNeeded: true, when: 2000, bootedAt: 1000 })!.text).toMatch(/next restart of the Pi/);
    expect(v({ result: 'ok', restartNeeded: true, when: 2000, bootedAt: 3000 })).toBeNull();
    expect(v({ result: 'ok', restartNeeded: false, when: 2000 })).toBeNull();
  });

  it('asks often only while it installs', () => {
    expect(systemPartsPollMs({ ...base, installing: true } as SystemPartsStatus)).toBe(2000);
    expect(systemPartsPollMs(base)).toBe(15000);
    expect(systemPartsPollMs(null)).toBe(15000);
  });
});
