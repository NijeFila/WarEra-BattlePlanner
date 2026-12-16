/**
 * Builds the extension into `dist/`.
 *
 * Each extension context (service worker, content script, page-world bridge) is bundled as its own
 * self-contained IIFE, because Chrome loads them as classic scripts. The manifest is generated from
 * `src/manifest.json` with the version taken from `package.json`, so the version lives in one place.
 *
 * Usage:
 *   node scripts/build.mjs            production build
 *   node scripts/build.mjs --watch    rebuild on change (reload the extension in chrome://extensions)
 */

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'dist');
const watch = process.argv.includes('--watch');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));

/** One IIFE bundle per extension context. */
const entries = [
  { entry: 'src/background/serviceWorker.ts', fileName: 'background.js', name: 'WbpBackground' },
  { entry: 'src/content/bootstrap.ts', fileName: 'content.js', name: 'WbpContent', css: 'content.css' },
  { entry: 'src/inject/wareraMapBridge.ts', fileName: 'warera-map-bridge.js', name: 'WbpMapBridge' },
];

function writeManifest() {
  const manifest = JSON.parse(readFileSync(resolve(root, 'src/manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  writeFileSync(resolve(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function copyPublic() {
  cpSync(resolve(root, 'public'), outDir, { recursive: true });
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
copyPublic();
writeManifest();

for (const { entry, fileName, name, css } of entries) {
  await build({
    configFile: false,
    root,
    logLevel: watch ? 'warn' : 'info',
    resolve: { alias: { '@': resolve(root, 'src') } },
    define: { __WBP_VERSION__: JSON.stringify(pkg.version) },
    build: {
      outDir,
      emptyOutDir: false,
      target: 'chrome120',
      minify: true,
      sourcemap: false,
      cssCodeSplit: false,
      watch: watch ? {} : null,
      lib: {
        entry: resolve(root, entry),
        name,
        formats: ['iife'],
        fileName: () => fileName,
        cssFileName: css ? css.replace(/\.css$/, '') : undefined,
      },
    },
  });
}

if (watch) {
  console.log('Watching for changes. Reload the extension in chrome://extensions after a rebuild.');
} else {
  console.log(`Built WarEra Battle Planner ${pkg.version} into dist/`);
}
