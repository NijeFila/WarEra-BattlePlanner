import { defineConfig } from 'vite';
import { resolve } from 'node:path';

/**
 * Content script bundle: bootstrap + overlay + UI (single IIFE).
 */
export default defineConfig({
  resolve: {
    alias: { '@': resolve(__dirname, 'src') },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, 'src/content/bootstrap.ts'),
      name: 'WbpContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        assetFileNames: 'content.css',
      },
    },
    cssCodeSplit: false,
  },
});
