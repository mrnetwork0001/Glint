/**
 * Glint backend entry point (`npm run dev:server`).
 *
 * Loads `.env` (if present; real environment variables win), builds the real integrations and
 * starts listening. All wiring lives in ./app.ts (createGlintServer) so tests can inject mocks.
 */
import fs from 'node:fs';
import path from 'node:path';

// Load .env before anything reads process.env. process.loadEnvFile never overrides variables
// that are already set in the environment.
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const { createGlintServer } = await import('./app.ts');
const { createMarketData } = await import('./market_data.ts');
const { createSettingsStore } = await import('./settings_store.ts');
const { createTrackRecordStore, DEFAULT_TRACK_RECORD_PATH } = await import('./track_record_store.ts');
const { createPriceAlertStore } = await import('./price_alert_store.ts');
const { createActedCallsStore } = await import('./acted_calls_store.ts');
const { createSignalStore } = await import('./signal_store.ts');
const { createAssistant } = await import('./assistant/index.ts');
const { createTonBalance } = await import('./venues/ton_balance.ts');
const { createTrustWallet, rpcUrlsFromEnv } = await import('./venues/trust_wallet.ts');
const { PairingManager } = await import('./telegram/pairing.ts');
const { TelegramBot } = await import('./telegram/bot.ts');
const hl = await import('./venues/hyperliquid.ts');
const { findMarketForQuery } = await import('./venues/polymarket.ts');
const { transcribePcm } = await import('./voice/stt.ts');
const { resolveCeilings } = await import('../src/miniapp/settings.ts');

const env = process.env;
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

const ceilings = resolveCeilings({
  maxNotionalUsd: env.GLINT_MAX_NOTIONAL_USD,
  maxLeverage: env.GLINT_MAX_LEVERAGE,
  maxSlippageBps: env.GLINT_MAX_SLIPPAGE_BPS,
});

const settings = createSettingsStore({
  filePath: env.GLINT_SETTINGS_PATH || undefined,
  ceilings,
  defaultOrderProtection: {
    takeProfitPct: num(env.GLINT_DEFAULT_TP_PCT, 3),
    stopLossPct: num(env.GLINT_DEFAULT_SL_PCT, 1.5),
  },
});

const server = createGlintServer({
  env,
  hl: hl.getHyperliquidVenue(),
  marketData: createMarketData(),
  polymarket: (q, opts) => findMarketForQuery(q, { preferConditionId: opts?.preferConditionId ?? null }),
  stt: (req) => transcribePcm(req),
  trackRecord: /^(0|false|off)$/i.test(env.GLINT_TRACK_RECORD ?? '') ? null : createTrackRecordStore({ filePath: env.GLINT_TRACK_RECORD_PATH?.trim() || DEFAULT_TRACK_RECORD_PATH }),
  pairing: new PairingManager(),
  settings,
  // Ask Glint + thread summaries. Provider from the env: Anthropic, else Groq, else RULES (no model).
  createAssistant: (data) => createAssistant({ env, data, log: (m) => console.log(m) }),
  // Read-only balance of the wearer's own TON wallet (mainnet, public toncenter API).
  tonBalance: createTonBalance({ address: env.GLINT_TON_WALLET_ADDRESS, apiKey: env.TONCENTER_API_KEY }),
  // Read-only balances of the wearer's Trust Wallet address on Ethereum, Arbitrum, Base and BNB
  // Chain (one Multicall3 call per chain over public RPCs, each overridable with GLINT_RPC_*).
  trustWallet: createTrustWallet({ address: env.GLINT_TRUST_WALLET_ADDRESS, rpcUrls: rpcUrlsFromEnv(env) }),
  // Voice price alerts, persisted to data/price_alerts.json.
  priceAlerts: createPriceAlertStore(),
  // Calls the wearer acted on, waiting for their 4-hour grade; persisted to data/acted_calls.json.
  actedCalls: createActedCallsStore({ filePath: env.GLINT_ACTED_CALLS_PATH?.trim() || undefined }),
  signalStore: createSignalStore({ filePath: env.GLINT_SIGNALS_PATH?.trim() || undefined }),
  createTelegram: (h) => {
    const r = TelegramBot.fromEnv(
      {
        pairing: h.pairing,
        // /record and /leaderboard: read-only graded records of the chat the command came from.
        recordProvider: h.recordProvider,
        onMessage: h.onMessage,
        onFollowChange: h.onFollowChange,
        onError: (e) => console.warn('[telegram]', e.message),
        initialFollowedChatIds: h.initialFollowedChatIds,
        // Glint filters followed chats itself so it can also list every chat the bot has seen.
        requireFollow: false,
        skipBacklog: !/^(0|false|off)$/i.test(env.GLINT_TG_SKIP_BACKLOG ?? ''),
      },
      env,
    );
    return r.ok ? r.bot : { error: r.error };
  },
});

export { server };

if (process.env.NODE_ENV !== 'test') {
  const port = Number(env.PORT || 8787);
  // Loopback only by default: the glasses reach the backend through the Vite dev proxy. Set
  // GLINT_HOST=0.0.0.0 only if you really need the backend itself on the LAN.
  const host = env.GLINT_HOST?.trim() || '127.0.0.1';
  const httpServer = server.app.listen(port, host, () => {
    console.log(`[glint] backend listening on http://${host.includes(':') ? `[${host}]` : host}:${port}`);
    console.log(
      `[glint] telegram=${env.TELEGRAM_BOT_TOKEN ? 'on' : 'off'} hl-trading=${hl.isConfigured() ? 'on' : 'off'} ` +
        `stt=${env.GROQ_API_KEY || env.OPENAI_API_KEY ? 'on' : 'off'} demoSeed=${env.GLINT_DEMO_SEED?.trim() || (env.TELEGRAM_BOT_TOKEN ? '0' : '1')}`,
    );
  });
  server.start();
  const shutdown = async () => {
    await server.stop();
    httpServer.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
