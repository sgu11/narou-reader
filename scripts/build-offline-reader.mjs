import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';

process.env.NODE_ENV = 'production';
await build({
  envDir: false,
  configFile: false,
  publicDir: false,
  resolve: { alias: { '@': resolve('src') } },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'public',
    emptyOutDir: false,
    lib: {
      entry: resolve('src/offline/saved-reader.tsx'),
      name: 'ShosetuSavedReader',
      formats: ['iife'],
      fileName: () => 'offline-reader.js',
      cssFileName: 'offline-reader',
    },
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning);
      },
    },
  },
});

// Service worker update checks compare imported script bytes, so the asset digest triggers an update.
const digest = createHash('sha256');
for (const asset of [
  'offline-shell.html',
  'offline-shell.js',
  'offline-shell.css',
  'offline-reader.js',
  'offline-reader.css',
]) {
  digest
    .update(asset)
    .update('\0')
    .update(await readFile(resolve('public', asset)))
    .update('\0');
}
const stamp = digest.digest('hex').slice(0, 24);
await writeFile(resolve('public/offline-build.js'), `self.SHOSETU_OFFLINE_BUILD = "${stamp}";\n`);
