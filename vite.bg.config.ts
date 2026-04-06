import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Service worker bundle (IIFE for broad MV3 compatibility).
 */
export default defineConfig({
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, 'src/background/serviceWorker.ts'),
      name: 'WbpBackground',
      formats: ['iife'],
      fileName: () => 'background.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
