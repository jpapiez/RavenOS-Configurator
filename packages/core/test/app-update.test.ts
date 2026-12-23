// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { describe, expect, it } from 'vitest';
import { isNewerRelease, plainNotes, readRelease } from '../src/app-update.js';

const FROM = 'https://github.com/Raven3DTech/RavenOS-Configurator/releases/download/';
const asset = (name: string, o = {}) => ({ name, size: 10, digest: 'sha256:' + 'a'.repeat(64), browser_download_url: FROM + 'v0.2.0/' + name, ...o });
const rel = (o = {}) => ({ tag_name: 'v0.2.0', published_at: '2027-01-20T01:00:00Z', html_url: 'https://github.com/x', body: '## New\n- **a** [b](http://c)', assets: [asset('ravenos-0.2.0-setup.exe'), asset('ravenos-0.2.0-amd64.deb'), asset('ravenos-0.2.0-x86_64.AppImage')], ...o });

describe('app updater', () => {
  it('compares versions as numbers, never offers an older or internal one', () => {
    expect(isNewerRelease('0.10.0', '0.9.0')).toBe(true);
    expect(isNewerRelease('v0.1.0', '0.1.0')).toBe(false);
    expect(isNewerRelease('0.1.0', '0.2.0')).toBe(false);
    expect(isNewerRelease('0.2.0-dev.3', '0.1.0')).toBe(false);
  });
  it('picks the file for this install', () => {
    const f = (k: 'nsis' | 'deb' | 'appimage' | 'source', arch = 'x64') => readRelease(rel(), k, arch, FROM)!.file?.name;
    expect([f('nsis'), f('deb'), f('appimage'), f('source'), f('deb', 'arm64')]).toEqual(['ravenos-0.2.0-setup.exe', 'ravenos-0.2.0-amd64.deb', 'ravenos-0.2.0-x86_64.AppImage', undefined, undefined]);
  });
  it('ignores drafts and pre-releases, and files without checksum or from elsewhere', () => {
    expect(readRelease(rel({ draft: true }), 'deb', 'x64', FROM)).toBeNull();
    expect(readRelease(rel({ prerelease: true }), 'deb', 'x64', FROM)).toBeNull();
    expect(readRelease(rel({ tag_name: 'test' }), 'deb', 'x64', FROM)).toBeNull();
    const one = (o: object) => readRelease(rel({ assets: [asset('ravenos-0.2.0-amd64.deb', o)] }), 'deb', 'x64', FROM)!.file;
    expect(one({ digest: null })).toBeNull();
    expect(one({ browser_download_url: 'https://evil.example/ravenos-0.2.0-amd64.deb' })).toBeNull();
    expect(one({ name: '../ravenos-0.2.0-amd64.deb' })).toBeNull();
  });
  it('shows notes as plain text', () => expect(plainNotes(rel().body)).toBe('New\n• a b'));
});
