import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig, type Plugin } from 'vite';
import base from './vite.config.ts';

const root = fileURLToPath(new URL('.', import.meta.url));

/** Writes the console to dist-site/app/index.html too, so /app works on any static host. */
function consoleCopyAtApp(): Plugin {
  return {
    name: 'glint-console-copy-at-app',
    apply: 'build',
    closeBundle() {
      mkdirSync(`${root}dist-site/app`, { recursive: true });
      copyFileSync(`${root}dist-site/index.html`, `${root}dist-site/app/index.html`);
    },
  };
}

/**
 * Website build: landing page + the companion app, for hosting on the web.
 * Kept out of dist/ so the glasses package (glint.ehpk) only contains the app.
 */
export default mergeConfig(base, defineConfig({
  plugins: [consoleCopyAtApp()],
  build: {
    outDir: 'dist-site',
    rollupOptions: {
      input: { landing: `${root}landing/index.html` },
    },
  },
}));
