import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));

/**
 * The console lives at /app on the public site (the landing page's "Launch app" goes there, and
 * `npm run build:site` writes dist-site/app/index.html). In dev and preview this maps /app to the
 * console's index.html; without it Vite resolves the extensionless /app to app.json.
 */
function consoleAtApp(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void): void => {
    const m = req.url ? /^\/app\/?(\?.*)?$/.exec(req.url) : null;
    if (m) req.url = `/index.html${m[1] ?? ''}`;
    next();
  };
  return {
    name: 'glint-console-at-app',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  plugins: [consoleAtApp()],
  server: {
    port: 5173,
    // Localhost only, so the dev server is not reachable from the LAN. Tunnels (cloudflared,
    // ngrok) connect to localhost and still work. GLINT_WEB_HOST=0.0.0.0 opens it to the LAN again
    // (for example when the phone loads the app by the computer's LAN address).
    host: process.env.GLINT_WEB_HOST?.trim() || '127.0.0.1',
    // The Telegram Mini App must be opened over HTTPS: allow the usual dev tunnel hosts.
    allowedHosts: ['.trycloudflare.com', '.ngrok-free.app', '.ngrok.app'],
    // The root is the repository, so keep the backend's stores (data/*.json: Telegram ids, message
    // text) out of the dev server. Setting deny replaces Vite's defaults, so they are repeated here.
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', `${root}data/**`] },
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
