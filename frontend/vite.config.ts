/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, 'src') },
      // Radix's scroll lock injects a <style> tag that the CSP blocks; see src/lib/remove-scroll-bar.ts
      { find: /^react-remove-scroll-bar$/, replacement: path.resolve(import.meta.dirname, 'src/lib/remove-scroll-bar.ts') },
    ],
  },
  // noVNC uses top-level await, which needs an ES2022 target.
  build: { target: 'es2022', outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
  server: {
    port: 5173,
    proxy: { '/api': { target: backend, ws: true, changeOrigin: false } },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
