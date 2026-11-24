import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  server: {
    port: 5173,
    host: true,
    // The Telegram Mini App must be opened over HTTPS: allow the usual dev tunnel hosts.
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app'],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        // Pass the real client address on (X-Forwarded-For) so the backend's pairing rate limit
        // is per device, not one shared 127.0.0.1 bucket.
        xfwd: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        // Glasses app (Even Hub entrypoint) and the Telegram Mini App companion (dist/miniapp/).
        main: `${root}index.html`,
        miniapp: `${root}miniapp/index.html`,
        // Public marketing page (dist/landing/); "Launch app" links back to the root app.
        landing: `${root}landing/index.html`,
      },
    },
  },
});
