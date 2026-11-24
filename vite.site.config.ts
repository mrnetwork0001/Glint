import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config.ts';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * Website build: landing page + the companion app, for hosting on the web.
 * Kept out of dist/ so the glasses package (glint.ehpk) only contains the app.
 */
export default mergeConfig(base, defineConfig({
  build: {
    outDir: 'dist-site',
    rollupOptions: {
      input: { landing: `${root}landing/index.html` },
    },
  },
}));
