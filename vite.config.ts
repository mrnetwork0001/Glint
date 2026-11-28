import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  server: {
    port: 5173,
    // Localhost only, so the dev server is not reachable from the LAN. Tunnels (cloudflared,
    // ngrok) connect to localhost and still work. GLINT_WEB_HOST=0.0.0.0 opens it to the LAN again
    // (for example when the phone loads the app by the computer's LAN address).
    host: process.env.GLINT_WEB_HOST?.trim() || '127.0.0.1',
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
        // The public landing page is NOT part of the glasses package; see vite.site.config.ts.
      },
    },
  },
});
