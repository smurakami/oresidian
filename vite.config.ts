import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';

function reloadTauriAfterSourceUpdate(): Plugin {
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  return {
    name: 'oresidian-full-reload',
    apply: 'serve',
    handleHotUpdate({ file, server }) {
      if (!file.includes('/src/')) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        server.ws.send({ type: 'full-reload', path: '*' });
      }, 120);
      return [];
    },
  };
}

export default defineConfig({
  plugins: [react(), reloadTauriAfterSourceUpdate()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    hmr: { host: '127.0.0.1', port: 1420 },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: process.env.TAURI_ENV_DEBUG ? false : undefined,
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    css: true,
  },
});
