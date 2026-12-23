// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// Bundle packages/core into one CommonJS file for the Electron main process
// (main.cjs can't load TypeScript). Output: apps/desktop/lib/core.cjs.
import { build } from 'vite';
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');

await build({
  configFile: false,
  logLevel: 'warn',
  build: {
    lib: { entry: join(root, 'packages', 'core', 'src', 'index.ts'), formats: ['cjs'], fileName: () => 'core.cjs' },
    outDir: join(here, '..', 'lib'),
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rollupOptions: { external: [/^node:/] },
  },
});
console.log('core bundled to apps/desktop/lib/core.cjs');
// Our library (Raven Profiler A2): shipped next to core.cjs, read by library-data.cjs.
if (existsSync(join(root, 'library'))) cpSync(join(root, 'library'), join(here, '..', 'lib', 'library'), { recursive: true });
