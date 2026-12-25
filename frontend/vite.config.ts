/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';

const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8080';

// noVNC probes H.264 with a top-level await that decodes a test frame through WebCodecs. On some
// Android tablets VideoDecoder.flush() never settles, so the whole bundle hangs and the page stays
// blank. x11vnc never offers H.264, so skip the probe.
const H264_PROBE = 'supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport();';
function skipNovncH264Probe(): Plugin {
  return {
    name: 'skip-novnc-h264-probe',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').includes('@novnc/novnc/core/util/browser.js')) return null;
      if (!code.includes(H264_PROBE)) this.error('noVNC H.264 probe not found; recheck skipNovncH264Probe after the upgrade');
      return { code: code.replace(H264_PROBE, 'supportsWebCodecsH264Decode = false;'), map: null };
    },
  };
}

export default defineConfig({
  plugins: [skipNovncH264Probe(), react(), tailwindcss()],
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
