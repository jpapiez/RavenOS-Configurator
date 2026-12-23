// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Test stand-ins for library/mmus (the real units come from the Raven Profiler). Used with vi.mock('../src/library-mmus.js').
import type { LibraryMmu } from '../../src/mmu-profiles.js';

const raven = { library: true as const, profiled: '2026-12-09' };

export const LIBRARY_MMUS: LibraryMmu[] = [
  {
    id: 'acme-twin',
    title: 'ACME Twin',
    maker: 'ACME',
    name: 'Twin',
    link: 'https://example.com/twin',
    slots: [4],
    boards: [
      { board: 'acme-twin-main', mcu: 'twin' },
      { board: 'acme-twin-buffer', mcu: 'twinbuf' },
    ],
    addon: {
      name: 'ACME_TWIN',
      repo: 'https://github.com/acme/ACME_TWIN',
      branch: 'master',
      licence: 'GPL-3.0',
      files: ['klippy/extras/twin/'],
      moonrakerFiles: ['moonraker/components/twin_server.py'],
      moonraker: '[twin_server]\n\n[update_manager ACME_TWIN]\ntype: git_repo\npath: ~/ACME_TWIN\norigin: https://github.com/acme/ACME_TWIN.git\n',
      configFolder: { from: 'config/acme-twin', to: 'acme-twin' },
      include: '[include acme-twin/twin.cfg]',
      serialFile: 'acme-twin/twin.cfg',
    },
    needs: ['pause_resume', 'fan'],
    raven,
  },
  {
    id: 'acme-rack',
    title: 'ACME Rack',
    maker: 'ACME',
    name: 'Rack',
    link: 'https://example.com/rack',
    slots: [4, 8, 12],
    boards: [{ board: 'acme-rack-main', mcu: 'rack' }],
    addon: { name: 'rack-plugin', repo: 'https://github.com/acme/rack-plugin', branch: 'main', licence: 'MIT', files: ['rack.py'], moonraker: '[update_manager rack-plugin]\ntype: git_repo\n', include: '[include rack.cfg]' },
    needs: [],
    raven,
  },
];
