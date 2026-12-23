// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Served by nginx at /r3dtech/ from the RavenOS folder (Q67): /r3dtech/analysis/, /r3dtech/vaoc/, /r3dtech/flash/, /r3dtech/system/, /r3dtech/screen/, /r3dtech/open/.
// Dev server: PRINTER=192.168.0.40 npx vite → proxies Moonraker so the pages run against a real printer.
const printer = process.env.PRINTER ?? '192.168.0.40';
export default defineConfig({
  base: '/r3dtech/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: { input: { analysis: resolve(import.meta.dirname, 'analysis/index.html'), vaoc: resolve(import.meta.dirname, 'vaoc/index.html'), flash: resolve(import.meta.dirname, 'flash/index.html'), system: resolve(import.meta.dirname, 'system/index.html'), screen: resolve(import.meta.dirname, 'screen/index.html') } },
  },
  server: {
    port: 5179,
    strictPort: true,
    proxy: {
      '/websocket': { target: `ws://${printer}`, ws: true },
      '/klippysocket': { target: `ws://${printer}:7125`, ws: true },
      '^/(printer|server|machine|access|webcam\\d?)/': { target: `http://${printer}` },
    },
  },
});
