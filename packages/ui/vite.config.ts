// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIBRARY, libraryBoards, libraryEntries } from '../../scripts/read-library.mjs';

const TYPES: Record<string, string> = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' };

// Browser preview only (dev server): our library/ and its board and printer pictures, as the desktop app shows them. Never in a build.
function previewLibrary(): Plugin {
  return {
    name: 'r3dtech-preview-library',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__library', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ boards: libraryBoards(), entries: libraryEntries() }));
      });
      server.middlewares.use('/__pictures/', (req, res, next) => {
        const m = /^\/?(boards|printers)\/([a-z0-9-]+)(?:\?|$)/.exec(req.url ?? '');
        const def = m && join(LIBRARY, m[1]!, m[2]!, m[1] === 'boards' ? 'board-definition.json' : 'printer.json');
        if (!m || !def || !existsSync(def)) return next();
        const d = JSON.parse(readFileSync(def, 'utf8')) as Record<string, unknown>;
        const name = String((m[1] === 'boards' ? d.boardImageFileName : d.image) ?? '');
        const type = TYPES[name.split('.').pop() ?? ''];
        const file = join(LIBRARY, m[1]!, m[2]!, name);
        if (!/^[\w-][\w.-]*$/.test(name) || !type || !existsSync(file)) return next();
        res.setHeader('Content-Type', type);
        res.end(readFileSync(file));
      });
    },
  };
}

// Browser preview only: a unit's photo from our library (library/mmus/<id>.json names it), as the desktop app shows it.
const MMUS = join(LIBRARY, 'mmus');
function previewUnitPhotos(): Plugin {
  return {
    name: 'r3dtech-preview-unit-photos',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__units/', (req, res, next) => {
        const id = decodeURIComponent((req.url ?? '').replace(/^\//, '').split('?')[0]);
        if (!/^[a-z0-9-]+$/.test(id) || !existsSync(join(MMUS, `${id}.json`))) return next();
        const photo = String(JSON.parse(readFileSync(join(MMUS, `${id}.json`), 'utf8')).photo ?? '');
        const ext = photo.split('.').pop() ?? '';
        if (!/^[\w-][\w.-]*$/.test(photo) || !TYPES[ext] || !existsSync(join(MMUS, photo))) return next();
        res.setHeader('Content-Type', TYPES[ext]);
        res.end(readFileSync(join(MMUS, photo)));
      });
    },
  };
}

// `base: './'` so the built files also load from file:// inside Electron.
export default defineConfig({
  base: './',
  plugins: [react(), previewLibrary(), previewUnitPhotos()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5178, strictPort: true },
});
