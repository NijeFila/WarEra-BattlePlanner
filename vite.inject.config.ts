import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Page-world bridge (MAIN world): posts deck.gl viewport snapshots to the content script via window.postMessage.
 * Built as IIFE; loaded only from app.warera.io (see manifest web_accessible_resources).
 */
export default defineConfig({
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, 'src/inject/wareraMapBridge.ts'),
      name: 'WbpWareraMapBridge',
      formats: ['iife'],
      fileName: () => 'warera-map-bridge.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
