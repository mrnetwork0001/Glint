/**
 * Glint backend: wires the real integrations together.
 *
 *   Telegram bot (long poll) -> signal_parser -> noise_filter -> hydrate with REAL Hyperliquid
 *   testnet market data + position and REAL Polymarket odds + sender track record -> signal store
 *   -> Server-Sent Events (/api/stream) -> glasses.
 *
 *   /api/execute accepts only {signalId|messageId, draftId[, voiceTranscript]}. The server looks the
 *   signal up in its own store, fetches the testnet mark itself, rebuilds the draft, runs the safety
 *   gate on server data, places the real order, then sends the threaded Telegram reply with the
 *   real oid + explorer link. Nothing here fabricates hashes, fills, odds or transcripts.
 *
 * Everything external is injected (see GlintDeps) so tests can mock the network.
 */
import crypto from 'node:crypto';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEMO_CHAT_ID,
  UNPAIRED_SESSION,
  WHITELISTED_ORIGINS,
  createHydratedSignal,
  getDemoSeedMessages,
  signalIdOf,
} from '../src/domain/default_signals.ts';
import { evaluateSafetyGate, tightenBounds, type SafetyBoundsConfig, type ServerMark } from '../src/domain/safety_gate.ts';
import {
  buildCloseDraft,
  compileVoiceCommand,
  spokenCoin,
  type DraftOptions,
} from '../src/domain/voice_compiler.ts';
import { parseSignal } from '../src/domain/signal_parser.ts';
import { draftFingerprint } from '../src/domain/draft_fingerprint.ts';
import { appendDigest, scoreMessage, summarizeDigest, type DigestItem } from '../src/domain/noise_filter.ts';
import { buildTonTransferLinks, detectInvoiceRequest, validateTonAddress, type InvoiceRequest } from '../src/domain/ton_links.ts';
import {
  evaluatePositions,
  positionsFromClearinghouseState,
  type GuardianAlert,
  type GuardianPosition,
  type GuardianStateMap,
} from '../src/domain/position_guardian.ts';
import { resolveCeilings } from '../src/miniapp/settings.ts';
import type {
  MiniAppChat,
  MiniAppExecution,
  MiniAppPairing,
  MiniAppStateResponse,
  RiskCeilings,
} from '../src/miniapp/api_types.ts';
import { hlTestnetAddressUrl } from '../src/miniapp/api_types.ts';
import type {
  ExecutionReceipt,
  GlintCoin,
  GramWalletContext,
  HlExecutionDetail,
  HydratedSignal,
  HyperliquidContext,
  PairingSession,
  PolymarketContext,
  SenderTrackRecord,
  SignalSource,
  SmartDraft,
  TelegramDeliveryDetail,
  TelegramSignal,
} from '../src/types/glint.ts';
import type { MarketData } from './market_data.ts';
import type { SettingsStore } from './settings_store.ts';
import type { TrackRecordStore } from './track_record_store.ts';
import type { BotStatus, IncomingTelegramMessage, SendResult } from './telegram/bot.ts';
import { getTelegramInitData, parseAllowedUserIds, requireTelegramInitData } from './telegram/init_data.ts';
import { normalizePairingCode, type PairingManager } from './telegram/pairing.ts';
import type { HlCloseResult, HlOrderResult, HyperliquidVenue } from './venues/hyperliquid.ts';
import { HL_TESTNET_API_URL } from './venues/hyperliquid.ts';
import type { PolymarketResult } from './venues/polymarket.ts';
import type { TranscribePcmRequest, TranscribePcmResult } from './voice/stt.ts';
import { configuredEngines } from './voice/stt.ts';

/* ------------------------------------------------------------------------ */
/* Ports                                                                    */
/* ------------------------------------------------------------------------ */

export type HlPort = Pick<
  HyperliquidVenue,
  'isConfigured' | 'getMarkPrice' | 'getPosition' | 'placeOrder' | 'closePosition'
>;

export interface TelegramPort {
  start(): void;
  stop(): Promise<void>;
  getStatus(): BotStatus;
  sendReply(chatId: string | number, text: string, replyToMessageId?: number): Promise<SendResult>;
  isFollowing(chatId: string | number): boolean;
  follow(chatId: string | number): void;
  unfollow(chatId: string | number): void;
  getFollowedChatIds(): string[];
}

export interface TelegramHandlers {
  pairing: PairingManager;
  onMessage: (m: IncomingTelegramMessage) => Promise<void>;
  onFollowChange: (chatIds: string[]) => void;
  initialFollowedChatIds: string[];
}

export interface GlintDeps {
  env: Record<string, string | undefined>;
  hl: HlPort;
  marketData: MarketData;
  polymarket: (query: string) => Promise<PolymarketResult>;
  stt: (req: TranscribePcmRequest) => Promise<TranscribePcmResult>;
  trackRecord: TrackRecordStore | null;
  pairing: PairingManager;
  settings: SettingsStore;
  /** Builds the Telegram bot (null / {error} when TELEGRAM_BOT_TOKEN is missing or invalid). */
  createTelegram?: (h: TelegramHandlers) => TelegramPort | { error: string } | null;
  now?: () => number;
  log?: (msg: string) => void;
}

export interface GlintServer {
  app: express.Express;
  /** Resolves once demo seeds (if enabled) are hydrated. */
  ready: Promise<void>;
  start(): void;
  stop(): Promise<void>;
  ingestTelegramMessage(m: IncomingTelegramMessage): Promise<'HUD' | 'DIGEST' | 'IGNORED'>;
  runGuardianOnce(): Promise<GuardianAlert[]>;
  getPairing(): PairingSession;
  getSignals(): HydratedSignal[];
}

/* ------------------------------------------------------------------------ */
/* Helpers                                                                  */
/* ------------------------------------------------------------------------ */

const GLINT_COINS: readonly GlintCoin[] = ['ETH', 'SOL', 'BTC', 'TON'];
const PLACEHOLDER_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);
const MAX_SIGNALS = 60;
/** Local Vite dev origins allowed by CORS by default (see GLINT_CORS_ORIGINS). */
export const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const MAX_EXECUTIONS = 200;

type ApiError = { status: number; error: string; message: string; extra?: Record<string, unknown> };

function apiError(status: number, error: string, message: string, extra?: Record<string, unknown>): ApiError {
  return { status, error, message, extra };
}

function isApiError(x: unknown): x is ApiError {
  return Boolean(x && typeof x === 'object' && 'status' in x && 'error' in x && 'message' in x);
}

function sendError(res: Response, e: ApiError): void {
  res.status(e.status).json({ ok: false, error: e.error, message: e.message, ...(e.extra ?? {}) });
}

function envFlag(v: string | undefined): boolean | null {
  if (v === undefined || v.trim() === '') return null;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

function numEnv(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

export function accountAddressFromEnv(env: Record<string, string | undefined>): `0x${string}` | null {
  const raw = env.HL_TESTNET_ACCOUNT_ADDRESS?.trim();
  if (!raw || PLACEHOLDER_ADDRESSES.has(raw.toLowerCase())) return null;
  return /^0x[0-9a-fA-F]{40}$/.test(raw) ? (raw as `0x${string}`) : null;
}

/** Public address of the agent key (never the key itself). */
export function agentAddressFromEnv(env: Record<string, string | undefined>): string {
  const raw = env.HL_TESTNET_AGENT_PRIVATE_KEY?.trim();
  if (!raw) return '';
  const key = raw.startsWith('0x') ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return '';
  try {
    return privateKeyToAccount(key as `0x${string}`).address;
  } catch {
    return '';
  }
}

function isGlintCoin(x: unknown): x is GlintCoin {
  return typeof x === 'string' && (GLINT_COINS as readonly string[]).includes(x.toUpperCase());
}

/** Finds a TON wallet address in free text (friendly 48-char or raw wc:hex). */
export function findTonAddressInText(text: string): string | null {
  const candidates = text.match(/(?:-?\d:[0-9a-fA-F]{64})|(?:\b[A-Za-z0-9_\-+/]{48}\b)/g) ?? [];
  for (const c of candidates) {
    const v = validateTonAddress(c);
    if (v.valid) return c;
  }
  return null;
}

function fmtUsd(px: number | null | undefined): string {
  if (px === null || px === undefined || !Number.isFinite(px)) return '?';
  return px >= 1000 ? px.toFixed(1) : px >= 1 ? px.toFixed(2) : px.toPrecision(4);
}

function hlDetail(r: HlOrderResult | HlCloseResult): HlExecutionDetail {
  return {
    status: r.status,
    ok: r.ok,
    error: r.error ?? null,
    detail: r.detail ?? null,
    oid: r.oid ?? null,
    oids: r.oids ?? [],
    avgPx: r.avgPx ?? null,
    totalSz: r.totalSz ?? null,
    requestedSz: r.requestedSz ?? null,
    markPx: r.markPx ?? null,
    limitPx: r.limitPx ?? null,
    takeProfitPx: r.takeProfitPx ?? null,
    stopLossPx: r.stopLossPx ?? null,
    leverage: r.leverage ?? null,
    legs: (r.legs ?? []).map((l) => ({ ...l })),
    warnings: r.warnings ?? [],
    txHash: r.txHash ?? null,
    explorerUrl: r.explorerUrl ?? null,
    accountExplorerUrl: r.accountExplorerUrl ?? null,
    ...('cancelledTriggerOids' in r ? { cancelledTriggerOids: r.cancelledTriggerOids } : {}),
  };
}

const HL_ERROR_STATUS: Record<string, number> = {
  HL_NOT_CONFIGURED: 503,
  HL_BAD_AGENT_KEY: 503,
  HL_BAD_ACCOUNT_ADDRESS: 503,
  HL_MAINNET_REFUSED: 503,
  HL_NO_POSITION: 409,
  HL_COIN_DELISTED: 409,
  HL_UNKNOWN_COIN: 409,
  HL_REQUEST_FAILED: 502,
  HL_NO_MARK_PRICE: 502,
};

/* ------------------------------------------------------------------------ */
/* Server                                                                   */
/* ------------------------------------------------------------------------ */

export function createGlintServer(deps: GlintDeps): GlintServer {
  const env = deps.env;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.log(m));
  const pairingMgr = deps.pairing;

  const botToken = env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const demoSeedFlag = envFlag(env.GLINT_DEMO_SEED);
  const demoSeed = demoSeedFlag ?? !botToken;
  const demoPairingBypass = demoSeed && !botToken;
  const ceilings: RiskCeilings = resolveCeilings({
    maxNotionalUsd: env.GLINT_MAX_NOTIONAL_USD,
    maxLeverage: env.GLINT_MAX_LEVERAGE,
    maxSlippageBps: env.GLINT_MAX_SLIPPAGE_BPS,
  });
  const defaultNotionalUsd = numEnv(env.GLINT_DEFAULT_NOTIONAL_USD, 250);
  const defaultLeverage = numEnv(env.GLINT_DEFAULT_LEVERAGE, 2);
  const guardianPollMs = Math.max(3_000, numEnv(env.GLINT_GUARDIAN_POLL_MS, 10_000));
  const tonRecipientEnv = (() => {
    const a = env.GLINT_TON_RECIPIENT_ADDRESS?.trim();
    return a && validateTonAddress(a).valid ? a : null;
  })();
  const accountAddress = accountAddressFromEnv(env);
  const agentAddress = agentAddressFromEnv(env);
  /** Telegram user ids allowed to pair and to use the Mini App. Empty = nobody (deny by default). */
  const ownerIds = parseAllowedUserIds(env.GLINT_TELEGRAM_OWNER_IDS);
  /** DEMO_BYPASS only: the one code that pairs (GLINT_DEMO_PAIR_CODE, else random, printed at start). */
  const demoPairCode = demoPairingBypass
    ? (normalizePairingCode(env.GLINT_DEMO_PAIR_CODE) ?? normalizePairingCode(String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'))!)
    : null;
  const demoPairFailures: number[] = [];
  const autoCloseUnprotected = envFlag(env.GLINT_AUTO_CLOSE_UNPROTECTED) ?? true;

  let pairingSession: PairingSession = { ...UNPAIRED_SESSION, hlTestnetAgentAddress: agentAddress, hlTestnetAccountAddress: accountAddress ?? '' };
  /**
   * Bearer token handed to the device that completed POST /api/pair. Every action endpoint checks
   * it, so a paired session is bound to that device, not to "whoever can reach the server".
   */
  let sessionToken: string | null = null;
  let signals: HydratedSignal[] = [];
  let digest: DigestItem[] = [];
  const executions: ExecutionReceipt[] = [];
  const miniappExecutions: MiniAppExecution[] = [];
  const replayKeys = new Set<string>();
  const inflight = new Set<string>();
  const closeInflight = new Set<string>();
  const miniappCodes = new Map<number, { code: string; expiresAt: number }>();
  let manualSeq = 0;

  // Guardian state
  let guardianStateMap: GuardianStateMap = {};
  const guardianAlerts: Array<GuardianAlert & { alertId: string; resolved: boolean }> = [];
  let guardianPositions: GuardianPosition[] = [];
  let guardianLastPollAt: number | null = null;
  let guardianLastError: string | null = null;

  // Polymarket health
  const polyStatus = { lastOkAt: null as number | null, lastError: null as string | null };

  // Telegram
  let telegram: TelegramPort | null = null;
  let telegramError: string | null = botToken ? null : 'TELEGRAM_BOT_TOKEN is not set';

  /* ------------------------------ realtime ------------------------------ */

  const sseClients = new Set<Response>();
  let sseSeq = 0;
  function broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\nid: ${++sseSeq}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of sseClients) {
      try {
        c.write(payload);
      } catch {
        sseClients.delete(c);
      }
    }
  }

  /* ------------------------------ settings ------------------------------ */

  function effectiveBounds(): SafetyBoundsConfig {
    const risk = deps.settings.get().settings.risk;
    return tightenBounds(
      { maxNotionalUsd: ceilings.maxNotionalUsd, maxLeverage: ceilings.maxLeverage, maxSlippageBps: ceilings.maxSlippageBps },
      { maxNotionalUsd: risk.maxNotionalUsd, maxLeverage: risk.maxLeverage, maxSlippageBps: risk.maxSlippageBps },
    );
  }

  function draftOptions(extra: Partial<DraftOptions> = {}): DraftOptions {
    const b = effectiveBounds();
    const prot = deps.settings.get().orderProtection;
    return {
      notionalUsd: Math.min(defaultNotionalUsd, b.maxNotionalUsd),
      maxNotionalUsd: b.maxNotionalUsd,
      leverage: Math.max(1, Math.min(Math.floor(defaultLeverage), Math.floor(b.maxLeverage))),
      slippageBps: Math.floor(b.maxSlippageBps),
      takeProfitPct: prot.takeProfitPct,
      stopLossPct: prot.stopLossPct,
      ...extra,
    };
  }

  /* ------------------------------ hydration ----------------------------- */

  async function buildHlContext(coin: GlintCoin, opts: { fresh?: boolean; markOverride?: number } = {}): Promise<HyperliquidContext> {
    const ctxBase: HyperliquidContext = {
      coin,
      markPx: 0,
      change24hPct: 0,
      fundingRateBp: 0,
      sparklinePts: [],
      liveSource: false,
      endpointUrl: deps.marketData.infoUrl,
      openPosition: { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 0, side: 'FLAT' },
      positionStatus: accountAddress ? 'UNAVAILABLE' : 'NOT_CONFIGURED',
      liquidationPx: null,
      fetchedAt: now(),
      error: null,
    };
    const [ctxR, sparkR, stateR] = await Promise.allSettled([
      deps.marketData.getAssetContexts(opts.fresh).then((all) => all[coin] ?? null),
      deps.marketData.getSparkline(coin),
      accountAddress ? deps.marketData.getClearinghouseState(accountAddress, opts.fresh) : Promise.resolve(null),
    ]);
    if (ctxR.status === 'fulfilled') {
      const c = ctxR.value;
      if (c) {
        ctxBase.markPx = c.markPx;
        ctxBase.change24hPct = c.change24hPct;
        ctxBase.fundingRateBp = c.fundingRateBp;
        ctxBase.liveSource = true;
        ctxBase.tradable = !c.isDelisted;
        ctxBase.fetchedAt = c.fetchedAt;
      } else {
        ctxBase.tradable = false;
        ctxBase.error = `${coin} is not listed on Hyperliquid testnet`;
      }
    } else {
      ctxBase.error = `HL testnet market data unavailable: ${(ctxR.reason as Error).message}`;
    }
    if (typeof opts.markOverride === 'number' && opts.markOverride > 0) {
      ctxBase.markPx = opts.markOverride;
      ctxBase.liveSource = true;
    }
    if (sparkR.status === 'fulfilled' && sparkR.value.length) {
      ctxBase.sparklinePts = ctxBase.markPx > 0 ? [...sparkR.value.slice(-7), ctxBase.markPx] : sparkR.value;
    } else if (ctxBase.markPx > 0) {
      ctxBase.sparklinePts = [ctxBase.markPx];
    }
    if (stateR.status === 'fulfilled' && stateR.value) {
      const p = stateR.value.assetPositions.find((a) => a.position.coin === coin && Number(a.position.szi) !== 0)?.position;
      ctxBase.positionStatus = 'LIVE';
      if (p) {
        const szi = Number(p.szi);
        ctxBase.openPosition = {
          szi,
          entryPx: Number(p.entryPx),
          unrealizedPnl: Number(p.unrealizedPnl),
          leverage: p.leverage?.value ?? 0,
          side: szi > 0 ? 'LONG' : 'SHORT',
        };
        ctxBase.liquidationPx = p.liquidationPx === null ? null : Number(p.liquidationPx);
      }
    } else if (stateR.status === 'rejected') {
      ctxBase.positionStatus = 'UNAVAILABLE';
    }
    return ctxBase;
  }

  async function fetchPolymarket(query: string): Promise<PolymarketResult> {
    try {
      const r = await deps.polymarket(query);
      if (r.ok || r.error === 'NO_MARKET' || r.error === 'BAD_QUERY') polyStatus.lastOkAt = now();
      if (!r.ok && r.error !== 'NO_MARKET' && r.error !== 'BAD_QUERY') polyStatus.lastError = `${r.error}: ${r.message}`;
      return r;
    } catch (err) {
      polyStatus.lastError = (err as Error).message;
      return { ok: false, error: 'GAMMA_UNAVAILABLE', message: (err as Error).message, query };
    }
  }

  async function buildPolyContext(query: string): Promise<PolymarketContext> {
    const r = await fetchPolymarket(query);
    if (r.ok) {
      const o = r.odds;
      return {
        conditionId: o.conditionId,
        question: o.question,
        yesPriceCents: o.yesPriceCents,
        delta1hCents: o.delta1hCents ?? 0,
        delta1hAvailable: o.delta1hCents !== null,
        volumeUsd: o.volumeUsd,
        liveSource: true,
        endpointUrl: o.url,
        status: 'LIVE',
        bestBidCents: o.bestBidCents,
        bestAskCents: o.bestAskCents,
        priceSource: o.priceSource,
        url: o.url,
        fetchedAt: o.fetchedAt,
        error: null,
      };
    }
    return {
      conditionId: '',
      question: `Odds N/A (${r.error})`,
      yesPriceCents: 0,
      delta1hCents: 0,
      delta1hAvailable: false,
      volumeUsd: 0,
      liveSource: false,
      endpointUrl: WHITELISTED_ORIGINS.POLYMARKET_CLOB,
      status: r.error,
      priceSource: null,
      url: null,
      fetchedAt: null,
      error: r.message,
    };
  }

  function buildGramContext(signal: TelegramSignal, invoice: InvoiceRequest | null): GramWalletContext {
    const base: GramWalletContext = {
      recipientHandle: signal.senderHandle,
      suggestedUsdt: invoice?.amount ?? 0,
      deepLink: '',
      asset: invoice?.asset ?? 'USDT',
      tonUri: null,
      recipientAddress: null,
      linkStatus: invoice ? 'NO_RECIPIENT' : 'NO_INVOICE',
      hudLine: null,
      error: null,
    };
    if (!invoice) return base;
    // The operator's configured wallet wins. An address typed in the chat is only a fallback, and the
    // HUD line shows it (shortened) so the wearer sees who would be paid before signing.
    const recipient = tonRecipientEnv ?? findTonAddressInText(signal.rawText);
    if (!recipient) {
      base.error = 'No TON recipient: set GLINT_TON_RECIPIENT_ADDRESS or include a TON address in the message';
      base.hudLine = `No TON wallet address for ${invoice.amount} ${invoice.asset}`;
      return base;
    }
    const links = buildTonTransferLinks({ address: recipient, amount: invoice.amount, asset: invoice.asset, comment: `Glint ${signalIdOf(signal)}` });
    if (!links.ok) {
      base.error = links.error;
      return base;
    }
    return {
      ...base,
      deepLink: links.tonkeeperUrl,
      tonUri: links.tonUri,
      recipientAddress: links.address,
      linkStatus: 'READY',
      hudLine: links.hudLine,
    };
  }

  async function senderSummary(handle: string, demo: boolean): Promise<SenderTrackRecord | null> {
    if (!deps.trackRecord || demo) return null;
    try {
      return await deps.trackRecord.getSenderSummary(handle, { resolveFirst: false });
    } catch (err) {
      log(`[track-record] summary failed: ${(err as Error).message}`);
      return null;
    }
  }

  interface HydrateMeta {
    source: SignalSource;
    demo: boolean;
    noise: HydratedSignal['noise'];
    invoice: InvoiceRequest | null;
  }

  async function hydrate(signal: TelegramSignal, meta: HydrateMeta): Promise<HydratedSignal> {
    const [hl, poly, track] = await Promise.all([
      buildHlContext(signal.detectedTicker),
      buildPolyContext(signal.polymarketQuery || signal.detectedTicker),
      senderSummary(signal.senderHandle, meta.demo),
    ]);
    const gram = buildGramContext(signal, meta.invoice);
    return createHydratedSignal(
      {
        signal,
        hyperliquid: hl,
        polymarket: poly,
        gramWallet: gram,
        signalId: signalIdOf(signal),
        demo: meta.demo,
        source: meta.source,
        trackRecord: track,
        noise: meta.noise,
        invoice: meta.invoice ? { amount: meta.invoice.amount, asset: meta.invoice.asset, matched: meta.invoice.matched } : null,
        hydratedAt: now(),
      },
      draftOptions(),
    );
  }

  function metaOf(h: HydratedSignal): HydrateMeta {
    return {
      source: h.source ?? 'DEMO_SEED',
      demo: h.demo ?? true,
      noise: h.noise ?? null,
      invoice: h.invoice ? { amount: h.invoice.amount, amountText: String(h.invoice.amount), asset: h.invoice.asset, matched: h.invoice.matched } : null,
    };
  }

  function upsertSignal(h: HydratedSignal): void {
    signals = [h, ...signals.filter((s) => s.signalId !== h.signalId)].slice(0, MAX_SIGNALS);
  }

  /** Re-hydrates one signal (fresh position -> fresh drafts) and pushes it to the glasses. */
  async function refreshSignal(signalId: string): Promise<void> {
    const cur = signals.find((x) => x.signalId === signalId);
    if (!cur) return;
    try {
      const h = await hydrate(cur.signal, metaOf(cur));
      signals = signals.map((x) => (x.signalId === signalId ? h : x));
      broadcast('signal', h);
    } catch (err) {
      log(`[signals] refresh after execution failed: ${(err as Error).message}`);
    }
  }

  async function refreshAll(): Promise<void> {
    const refreshed = await Promise.all(signals.map((h) => hydrate(h.signal, metaOf(h)).catch(() => h)));
    const byId = new Map(refreshed.map((h) => [h.signalId, h]));
    signals = signals.map((s) => byId.get(s.signalId) ?? s);
  }

  async function seedDemo(): Promise<void> {
    if (!demoSeed) return;
    const seeds = getDemoSeedMessages(now());
    const hydrated = await Promise.all(
      seeds.map((s) => {
        const invoice = detectInvoiceRequest(s.rawText);
        return hydrate({ ...s, chatId: DEMO_CHAT_ID, polymarketQuery: s.detectedTicker }, { source: 'DEMO_SEED', demo: true, noise: null, invoice });
      }),
    );
    // keep seed order (newest first as defined)
    for (const h of hydrated.reverse()) upsertSignal(h);
  }

  /* ------------------------------ Telegram ingest ----------------------- */

  async function ingestTelegramMessage(m: IncomingTelegramMessage): Promise<'HUD' | 'DIGEST' | 'IGNORED'> {
    deps.settings.touchChat({ chatId: m.chatId, title: m.chatTitle, type: m.chatType, lastMessageAt: m.date * 1000 });
    if (!telegram || !telegram.isFollowing(m.chatId)) return 'IGNORED';

    const f = scoreMessage(m.text);
    const noiseOn = deps.settings.get().settings.noiseFilter.enabled;
    const ticker: GlintCoin | null = f.parsed.ticker ?? (f.invoice ? 'TON' : null);
    const toHud = ticker !== null && (noiseOn ? f.decision === 'HUD' : true);

    if (deps.trackRecord && f.parsed.ticker && f.parsed.direction !== 'NEUTRAL') {
      deps.trackRecord
        .recordCall({
          sender: m.senderHandle,
          chatId: m.chatId,
          coin: f.parsed.ticker,
          direction: f.parsed.direction,
          timestamp: m.date * 1000,
          messageId: m.messageId,
          source: 'LIVE_TELEGRAM',
        })
        .catch((err: Error) => log(`[track-record] recordCall failed: ${err.message}`));
    }

    if (!toHud || !ticker) {
      digest = appendDigest(digest, { chatId: m.chatId, chatTitle: m.chatTitle, text: m.text, timestamp: m.date * 1000, ticker: f.parsed.ticker });
      broadcast('digest', summarizeDigest(digest));
      return 'DIGEST';
    }

    const signal: TelegramSignal = {
      messageId: m.messageId,
      chatId: m.chatId,
      chatTitle: m.chatTitle,
      senderHandle: m.senderHandle,
      rawText: m.text,
      distilledText: f.parsed.distilled,
      timestamp: m.date * 1000,
      detectedTicker: ticker,
      detectedDirection: f.parsed.direction,
      polymarketQuery: ticker,
    };
    const hydrated = await hydrate(signal, {
      source: 'LIVE_TELEGRAM',
      demo: false,
      noise: { score: f.score, reasons: f.reasons },
      invoice: f.invoice,
    });
    upsertSignal(hydrated);
    broadcast('signal', hydrated);
    return 'HUD';
  }

  if (deps.createTelegram && botToken) {
    const t = deps.createTelegram({
      pairing: pairingMgr,
      onMessage: async (m) => {
        await ingestTelegramMessage(m);
      },
      onFollowChange: (ids) => deps.settings.setFollowed(ids),
      initialFollowedChatIds: deps.settings.get().followedChatIds,
    });
    if (t && 'error' in t) telegramError = t.error;
    else if (t) telegram = t;
  }

  /* ------------------------------ pairing ------------------------------- */

  function pairingMode(): 'TELEGRAM' | 'DEMO_BYPASS' | 'UNAVAILABLE' {
    if (botToken) return 'TELEGRAM';
    if (demoPairingBypass) return 'DEMO_BYPASS';
    return 'UNAVAILABLE';
  }

  function syncPairingFromManager(): void {
    const s = pairingMgr.getActiveSession();
    if (!s) return;
    if (pairingSession.source === 'TELEGRAM' && pairingSession.code === s.code && pairingSession.paired) return;
    pairingSession = {
      code: s.code,
      paired: true,
      telegramHandle: s.telegramHandle,
      telegramChatTitle: s.identity.chatTitle,
      hlTestnetAgentAddress: agentAddress,
      pairedAt: s.pairedAt,
      demo: false,
      source: 'TELEGRAM',
      telegramUserId: s.identity.userId,
      hlTestnetAccountAddress: accountAddress ?? '',
    };
  }

  function unpairedSession(): PairingSession {
    return { ...UNPAIRED_SESSION, hlTestnetAgentAddress: agentAddress, hlTestnetAccountAddress: accountAddress ?? '' };
  }

  function bearerOf(req: Request): string | null {
    const m = /^Bearer\s+([0-9a-f]{64})$/i.exec((req.get('authorization') ?? '').trim());
    return m ? m[1].toLowerCase() : null;
  }

  /** True when the caller presents the token issued by the last successful POST /api/pair. */
  function callerHasSession(req: Request): boolean {
    syncPairingFromManager();
    const t = bearerOf(req);
    if (!t || !sessionToken || !pairingSession.paired) return false;
    const a = Buffer.from(t);
    const b = Buffer.from(sessionToken);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** The pairing the safety gate sees for THIS caller: the session only if their token matches. */
  function gatePairingFor(req: Request): PairingSession {
    return callerHasSession(req) ? pairingSession : unpairedSession();
  }

  function requireSession(req: Request, res: Response, next: NextFunction): void {
    if (callerHasSession(req)) return next();
    const sent = Boolean(req.get('authorization'));
    sendError(
      res,
      apiError(
        401,
        sent ? 'SESSION_INVALID' : 'SESSION_REQUIRED',
        sent
          ? 'This device session is no longer valid (unpaired, re-paired elsewhere or server restarted). Pair again.'
          : 'Pair this device first (POST /api/pair) and send Authorization: Bearer <sessionToken>.',
      ),
    );
  }

  function resetPairing(): void {
    pairingMgr.clearSession();
    sessionToken = null;
    pairingSession = unpairedSession();
  }

  /* ------------------------------ execution ----------------------------- */

  interface ExecRequest {
    signalId?: unknown;
    messageId?: unknown;
    chatId?: unknown;
    draftId?: unknown;
    voiceTranscript?: unknown;
    /** draftFingerprint() of the draft the wearer confirmed (required by /api/execute). */
    draftFingerprint?: unknown;
  }

  interface Prepared {
    stored: HydratedSignal;
    rebuilt: HydratedSignal;
    draft: SmartDraft;
    serverMark: ServerMark | null;
    safety: ReturnType<typeof evaluateSafetyGate>;
    replayKey: string;
    hlCtx: HyperliquidContext;
    fingerprint: string;
  }

  function findSignal(body: ExecRequest): HydratedSignal | ApiError {
    if (typeof body.signalId === 'string' && body.signalId) {
      const s = signals.find((x) => x.signalId === body.signalId);
      return s ?? apiError(404, 'SIGNAL_NOT_FOUND', `No signal ${body.signalId} in the server store`);
    }
    const mid = Number(body.messageId);
    if (!Number.isInteger(mid)) return apiError(400, 'BAD_REQUEST', 'signalId or messageId is required');
    const matches = signals.filter(
      (x) => x.signal.messageId === mid && (body.chatId === undefined || String(body.chatId) === x.signal.chatId),
    );
    if (matches.length === 0) return apiError(404, 'SIGNAL_NOT_FOUND', `No signal with messageId ${mid} in the server store`);
    if (matches.length > 1) return apiError(409, 'SIGNAL_AMBIGUOUS', 'Several chats have this messageId; send signalId or chatId');
    return matches[0];
  }

  function serverReplayKey(signalId: string, d: SmartDraft): string {
    const o = d.orderSpec;
    const tail =
      d.actionType === 'HL_CLOSE_AND_TG_REPLY'
        ? `close:${o?.coin}:${o?.closeFraction}`
        : d.actionType === 'TG_REPLY_ONLY'
          ? `reply:${crypto.createHash('sha1').update(d.telegramReplyText).digest('hex').slice(0, 10)}`
          : `${o?.coin}:${o?.isBuy ? 'B' : 'S'}:${o?.notionalUsd}`;
    return `${signalId}:${d.source}:${d.actionType}:${d.id}:${tail}`;
  }

  async function pickDraft(
    rebuilt: HydratedSignal,
    draftId: 1 | 2 | 3 | 'voice',
    transcript: string,
    hlByCoin: Partial<Record<GlintCoin, HyperliquidContext>>,
  ): Promise<SmartDraft | null> {
    if (draftId === 'voice') {
      return compileVoiceCommand(transcript, rebuilt.signal, rebuilt.hyperliquid, rebuilt.polymarket, rebuilt.gramWallet, draftOptions({ hlByCoin }));
    }
    return rebuilt.smartDrafts.find((d) => d.id === draftId) ?? null;
  }

  async function prepare(body: ExecRequest, mode: 'preview' | 'execute', gatePairing: PairingSession): Promise<Prepared | ApiError> {
    const stored = findSignal(body);
    if (isApiError(stored)) return stored;
    const signalId = stored.signalId ?? signalIdOf(stored.signal);

    const rawDraftId = body.draftId;
    const draftId: 1 | 2 | 3 | 'voice' | null =
      rawDraftId === 'voice' ? 'voice' : [1, 2, 3].includes(Number(rawDraftId)) ? (Number(rawDraftId) as 1 | 2 | 3) : null;
    const transcript = typeof body.voiceTranscript === 'string' ? body.voiceTranscript.trim() : '';
    const useVoice = draftId === 'voice' || transcript.length > 0;
    if (!useVoice && draftId === null) return apiError(400, 'BAD_REQUEST', 'draftId must be 1, 2, 3 or "voice"');
    if (useVoice && (transcript.length < 2 || transcript.length > 160)) {
      return apiError(400, 'BAD_REQUEST', 'voiceTranscript (2-160 chars) is required for voice drafts');
    }
    const effectiveDraftId = useVoice ? 'voice' : (draftId as 1 | 2 | 3);

    // 1) Rebuild context from server data (fresh market data + position + odds).
    const signalCoin = stored.signal.detectedTicker;
    const targetCoin = useVoice ? (spokenCoin(transcript) ?? signalCoin) : signalCoin;
    const [hlSignal, poly] = await Promise.all([
      buildHlContext(signalCoin, { fresh: true }),
      buildPolyContext(stored.signal.polymarketQuery || signalCoin),
    ]);
    const hlByCoin: Partial<Record<GlintCoin, HyperliquidContext>> = {};
    if (targetCoin !== signalCoin) hlByCoin[targetCoin] = await buildHlContext(targetCoin, { fresh: true });
    const gram = buildGramContext(stored.signal, metaOf(stored).invoice);
    const opts = draftOptions();
    let rebuilt = createHydratedSignal({ ...stored, hyperliquid: hlSignal, polymarket: poly, gramWallet: gram, hydratedAt: now() }, opts);
    let draft = await pickDraft(rebuilt, effectiveDraftId, transcript, hlByCoin);
    if (!draft) return apiError(404, 'DRAFT_NOT_FOUND', `Draft ${String(rawDraftId)} not found`);

    // 2) For perp drafts, fetch the mark price ourselves and rebuild the draft from it.
    let serverMark: ServerMark | null = null;
    let hlCtx = hlSignal;
    const order = draft.orderSpec;
    if (order?.venue === 'HYPERLIQUID_TESTNET') {
      if (mode === 'execute' && !deps.hl.isConfigured()) {
        return apiError(503, 'HL_NOT_CONFIGURED', 'Hyperliquid testnet execution is not configured (HL_TESTNET_AGENT_PRIVATE_KEY + HL_TESTNET_ACCOUNT_ADDRESS). No order was sent.');
      }
      const m = await deps.hl.getMarkPrice(order.coin);
      if ('markPx' in m) {
        serverMark = { coin: m.coin, markPx: m.markPx, fetchedAt: now() };
        if (order.coin === signalCoin) {
          hlCtx = { ...hlSignal, markPx: m.markPx, liveSource: true };
          rebuilt = createHydratedSignal({ ...rebuilt, hyperliquid: hlCtx }, opts);
        } else {
          hlByCoin[order.coin] = { ...(hlByCoin[order.coin] ?? (await buildHlContext(order.coin))), markPx: m.markPx, liveSource: true };
          hlCtx = hlByCoin[order.coin]!;
        }
        const again = await pickDraft(rebuilt, effectiveDraftId, transcript, hlByCoin);
        if (!again || again.actionType !== draft.actionType) {
          return apiError(409, 'DRAFT_CHANGED', 'The draft changed with fresh server data (e.g. the position closed). Review it again.');
        }
        draft = again;
      } else if (mode === 'execute') {
        return apiError(502, 'HL_MARK_UNAVAILABLE', `Could not fetch the testnet mark price: ${m.error}${m.detail ? ` (${m.detail})` : ''}`);
      }
      if (hlCtx.tradable === false && !draft.orderSpec?.reduceOnly) {
        return apiError(409, 'HL_COIN_NOT_TRADABLE', `${draft.orderSpec?.coin} is not tradable on Hyperliquid testnet`);
      }
    }

    // 3) The wearer must have confirmed exactly this action (same id can mean a different action
    //    once a position opened or closed).
    const fingerprint = draftFingerprint(draft);
    if (mode === 'execute') {
      const expected = typeof body.draftFingerprint === 'string' ? body.draftFingerprint : '';
      if (!expected) {
        return apiError(400, 'DRAFT_FINGERPRINT_REQUIRED', 'Send draftFingerprint of the draft the wearer confirmed (returned by /api/execute/preview).', { draft, draftFingerprint: fingerprint });
      }
      if (expected !== fingerprint) {
        return apiError(409, 'DRAFT_CHANGED', `Draft ${String(effectiveDraftId)} is now "${draft.hudLine}", not what was confirmed. Review it again.`, { draft, draftFingerprint: fingerprint });
      }
    }

    // 4) TON-denominated payments are capped by their USD value (server-fetched TON mark).
    let gateDraft = draft;
    if (draft.actionType === 'GRAM_TRANSFER_AND_TG_REPLY' && draft.orderSpec && (rebuilt.gramWallet.asset ?? 'USDT') === 'TON') {
      const tonPx = await deps.marketData
        .getAssetContexts(true)
        .then((all) => all.TON?.markPx ?? 0)
        .catch(() => 0);
      if (!(tonPx > 0)) return apiError(502, 'TON_PRICE_UNAVAILABLE', 'Could not fetch a TON price to check the payment against the USD cap. Nothing was sent.');
      gateDraft = { ...draft, orderSpec: { ...draft.orderSpec, notionalUsd: Math.round(draft.orderSpec.notionalUsd * tonPx * 100) / 100, markPx: tonPx } };
    }

    const replayKey = serverReplayKey(signalId, draft);
    const isEntry = draft.actionType === 'HL_ORDER_AND_TG_REPLY';
    const safety = evaluateSafetyGate({
      hydrated: rebuilt,
      draft: gateDraft,
      pairing: gatePairing,
      recentExecutionKeys: replayKeys,
      bounds: effectiveBounds(),
      serverMark,
      requireServerMark: true,
      replayKey,
      now: now(),
      openPositionLeverage: isEntry && hlCtx.coin === draft.orderSpec?.coin && hlCtx.openPosition.side !== 'FLAT' ? hlCtx.openPosition.leverage : 0,
    });
    return { stored, rebuilt, draft, serverMark, safety, replayKey, hlCtx, fingerprint };
  }

  function canReplyTo(h: HydratedSignal): { ok: true } | { ok: false; reason: string } {
    if (h.source !== 'LIVE_TELEGRAM' || h.demo) return { ok: false, reason: h.source === 'MANUAL_INJECT' ? 'MANUAL_SIGNAL' : 'DEMO_SIGNAL' };
    if (!telegram) return { ok: false, reason: 'TELEGRAM_NOT_CONFIGURED' };
    return { ok: true };
  }

  function sideLabelOf(d: SmartDraft): ExecutionReceipt['sideLabel'] {
    switch (d.actionType) {
      case 'HL_ORDER_AND_TG_REPLY':
        return d.orderSpec?.isBuy ? 'LONG' : 'SHORT';
      case 'HL_CLOSE_AND_TG_REPLY':
        return 'CLOSE';
      case 'POLY_PAPER_AND_TG_REPLY':
        return d.orderSpec?.isBuy ? 'PAPER_YES' : 'PAPER_NO';
      case 'GRAM_TRANSFER_AND_TG_REPLY':
        return 'PAY';
      default:
        return 'REPLY';
    }
  }

  function recordMiniAppExecution(e: MiniAppExecution): void {
    miniappExecutions.unshift(e);
    if (miniappExecutions.length > MAX_EXECUTIONS) miniappExecutions.length = MAX_EXECUTIONS;
  }

  function newExecutionId(): string {
    return `exe_${now()}_${crypto.randomBytes(3).toString('hex')}`;
  }

  function hlReplyText(base: string, r: HlOrderResult | HlCloseResult, isClose: boolean, autoClosed = false): string {
    const lines = [base];
    if (r.status === 'filled') {
      lines.push(`${isClose ? 'Closed' : 'Filled'} ${r.totalSz ?? '?'} ${r.coin} @ $${fmtUsd(r.avgPx)} | oid ${r.oid ?? '?'}`);
    } else {
      lines.push(`Resting ${r.requestedSz ?? '?'} ${r.coin} @ $${r.limitPx ?? '?'} | oid ${r.oid ?? '?'}`);
    }
    if (!isClose && (r.takeProfitPx || r.stopLossPx)) {
      lines.push(
        r.ok
          ? `TP $${r.takeProfitPx ?? '-'} / SL $${r.stopLossPx ?? '-'}`
          : autoClosed
            ? 'TP/SL rejected - position closed again automatically'
            : 'TP/SL rejected - position is unprotected',
      );
    }
    if (r.explorerUrl) lines.push(r.explorerUrl);
    return lines.join('\n');
  }

  async function execute(body: ExecRequest, gatePairing: PairingSession): Promise<{ status: number; json: unknown }> {
    const prep = await prepare(body, 'execute', gatePairing);
    if (isApiError(prep)) return { status: prep.status, json: { ok: false, error: prep.error, message: prep.message, ...(prep.extra ?? {}) } };
    const { stored, rebuilt, draft, serverMark, safety, replayKey, hlCtx } = prep;
    const signalId = stored.signalId ?? signalIdOf(stored.signal);

    if (!safety.passed) {
      return { status: 400, json: { ok: false, error: safety.rejectCode, message: safety.hudSummaryLine, safety, draft } };
    }
    const reply = canReplyTo(stored);
    if (draft.actionType === 'TG_REPLY_ONLY' && !reply.ok) {
      return { status: 409, json: { ok: false, error: 'TELEGRAM_REPLY_UNAVAILABLE', message: `Cannot reply: ${reply.reason}`, safety, draft } };
    }
    if (inflight.has(signalId)) {
      return { status: 409, json: { ok: false, error: 'EXECUTION_IN_PROGRESS', message: 'Another action on this signal is still running' } };
    }
    inflight.add(signalId);
    replayKeys.add(replayKey);

    const executionId = newExecutionId();
    const order = draft.orderSpec;
    const warnings: string[] = [];
    let hl: HlExecutionDetail | null = null;
    let status: ExecutionReceipt['status'] = 'REPLY_SENT';
    let replyText = draft.telegramReplyText;
    let paper: ExecutionReceipt['paper'] = null;
    let ton: ExecutionReceipt['ton'] = null;
    let protectionClose: HlExecutionDetail | null = null;

    try {
      if (draft.actionType === 'HL_ORDER_AND_TG_REPLY' || draft.actionType === 'HL_CLOSE_AND_TG_REPLY') {
        const isClose = draft.actionType === 'HL_CLOSE_AND_TG_REPLY';
        const r: HlOrderResult | HlCloseResult = isClose
          ? await deps.hl.closePosition(order!.coin, order!.closeFraction ?? 1, { slippageBps: Math.min(order!.estimatedSlippageBps, effectiveBounds().maxSlippageBps) })
          : await deps.hl.placeOrder({
              coin: order!.coin,
              isBuy: order!.isBuy,
              notionalUsd: order!.notionalUsd,
              leverage: order!.leverage,
              slippageBps: order!.estimatedSlippageBps,
              takeProfitPct: order!.takeProfitPct,
              stopLossPct: order!.stopLossPct,
            });
        hl = hlDetail(r);
        const base: MiniAppExecution = {
          executionId,
          timestamp: now(),
          coin: order!.coin,
          side: isClose ? 'CLOSE' : order!.isBuy ? 'LONG' : 'SHORT',
          notionalUsd: order!.notionalUsd,
          fillPx: r.avgPx ?? null,
          status: 'ERROR',
          hlOrderId: r.oid ?? null,
          explorerUrl: r.explorerUrl ?? (accountAddress ? hlTestnetAddressUrl(accountAddress) : null),
          telegramReplied: false,
          error: null,
        };
        if (r.status === 'error') {
          // A definitive rejection may be retried; an unknown outcome (network) must not be.
          if (r.error !== 'HL_REQUEST_FAILED') replayKeys.delete(replayKey);
          recordMiniAppExecution({ ...base, status: r.error === 'HL_REQUEST_FAILED' ? 'ERROR' : 'REJECTED', error: `${r.error}${r.detail ? `: ${r.detail}` : ''}` });
          const code = r.error ?? 'HL_ORDER_REJECTED';
          return {
            status: HL_ERROR_STATUS[code] ?? 422,
            json: {
              ok: false,
              error: code,
              message: r.error === 'HL_REQUEST_FAILED' ? `Hyperliquid request failed, order outcome unknown: ${r.detail ?? ''}` : `Hyperliquid rejected the order: ${r.detail ?? code}`,
              hl,
              safety,
              draft,
            },
          };
        }
        status = r.status === 'resting' ? 'RESTING' : r.ok ? 'FILLED' : 'PROTECTION_FAILED';
        if (!r.ok && r.error) warnings.push(`${r.error}${r.detail ? `: ${r.detail}` : ''}`);
        warnings.push(...(r.warnings ?? []));
        if (status === 'PROTECTION_FAILED' && !isClose) {
          // Every entry must carry a stop-loss. If it could not be attached, take the new risk off
          // again, but only when we know the coin was flat before (so we close exactly this entry).
          const wasFlat = hlCtx.positionStatus === 'LIVE' && hlCtx.openPosition.side === 'FLAT';
          if (autoCloseUnprotected && wasFlat) {
            const c = await deps.hl.closePosition(order!.coin, 1, { slippageBps: Math.max(effectiveBounds().maxSlippageBps, 50) });
            protectionClose = hlDetail(c);
            if (c.status === 'filled') {
              status = 'PROTECTION_FAILED_CLOSED';
              warnings.unshift(`AUTO_CLOSED_UNPROTECTED: TP/SL was rejected, so the entry was closed again (oid ${c.oid ?? '?'})`);
            } else {
              warnings.unshift(`AUTO_CLOSE_FAILED: ${c.error ?? c.status}${c.detail ? `: ${c.detail}` : ''}. Position is unprotected: close it now.`);
            }
          } else {
            warnings.unshift(
              wasFlat
                ? 'UNPROTECTED_POSITION: TP/SL rejected and auto-close is off (GLINT_AUTO_CLOSE_UNPROTECTED=0). Close it now.'
                : 'UNPROTECTED_POSITION: TP/SL rejected on a coin that already had a position, so it was not auto-closed. Close it now.',
            );
          }
        }
        replyText = hlReplyText(draft.telegramReplyText, r, isClose, status === 'PROTECTION_FAILED_CLOSED');
        recordMiniAppExecution({
          ...base,
          status: r.status === 'resting' ? 'RESTING' : 'FILLED',
          error:
            status === 'PROTECTION_FAILED_CLOSED'
              ? 'Entry filled but TP/SL was rejected; closed again automatically'
              : status === 'PROTECTION_FAILED'
                ? 'Entry filled but TP/SL was rejected'
                : null,
        });
      } else if (draft.actionType === 'POLY_PAPER_AND_TG_REPLY') {
        const poly = rebuilt.polymarket;
        if (!poly.liveSource) {
          replayKeys.delete(replayKey);
          return { status: 409, json: { ok: false, error: 'POLYMARKET_UNAVAILABLE', message: `No live Polymarket odds (${poly.status})`, safety, draft } };
        }
        const side = order!.isBuy ? 'YES' : 'NO';
        const cents = Math.round(order!.limitPx * 1000) / 10;
        paper = {
          venue: 'POLYMARKET_PAPER',
          question: poly.question,
          side,
          priceCents: cents,
          notionalUsd: order!.notionalUsd,
          url: poly.url ?? null,
          oddsFetchedAt: poly.fetchedAt ?? null,
          note: 'PAPER ONLY: logged with real Polymarket odds; no order was sent to Polymarket.',
        };
        status = 'PAPER_LOGGED';
        if (poly.url) replyText = `${draft.telegramReplyText}\n${poly.url}`;
      } else if (draft.actionType === 'GRAM_TRANSFER_AND_TG_REPLY') {
        const gram = rebuilt.gramWallet;
        const recipient = gram.recipientAddress ?? tonRecipientEnv ?? findTonAddressInText(stored.signal.rawText);
        if (!recipient) {
          replayKeys.delete(replayKey);
          return {
            status: 409,
            json: { ok: false, error: 'TON_RECIPIENT_MISSING', message: 'No TON recipient address: set GLINT_TON_RECIPIENT_ADDRESS or include a TON address in the message', safety, draft },
          };
        }
        const asset = gram.asset ?? 'USDT';
        const links = buildTonTransferLinks({ address: recipient, amount: order!.notionalUsd, asset, comment: `Glint ${signalId}` });
        if (!links.ok) {
          replayKeys.delete(replayKey);
          return { status: 422, json: { ok: false, error: 'TON_LINK_INVALID', message: links.error, safety, draft } };
        }
        let dmDelivered = false;
        if (telegram && !pairingSession.demo && pairingSession.telegramUserId) {
          const dm = await telegram.sendReply(pairingSession.telegramUserId, `Glint payment link: ${links.hudLine}\n${links.tonkeeperUrl}`);
          dmDelivered = dm.ok;
          if (!dm.ok) warnings.push(`TON link DM failed: ${dm.error}`);
        }
        ton = {
          asset,
          amount: order!.notionalUsd,
          recipientAddress: links.address,
          tonUri: links.tonUri,
          tonkeeperUrl: links.tonkeeperUrl,
          hudLine: links.hudLine,
          dmDelivered,
          note: 'Non-custodial: the transfer only happens when you sign it in your own TON wallet.',
        };
        warnings.push(...links.warnings);
        if (!tonRecipientEnv) warnings.push(`RECIPIENT_FROM_MESSAGE: the address came from the Telegram message (${links.hudLine}); check it before signing.`);
        status = 'LINK_READY';
      }

      // Threaded Telegram reply, only after the action was accepted.
      const tg: TelegramDeliveryDetail = {
        attempted: false,
        delivered: false,
        messageId: null,
        replyToMessageId: stored.signal.messageId,
        chatId: stored.signal.chatId,
        error: null,
        skippedReason: null,
      };
      if (reply.ok && telegram) {
        tg.attempted = true;
        const r = await telegram.sendReply(stored.signal.chatId, replyText, stored.signal.messageId);
        if (r.ok) {
          tg.delivered = true;
          tg.messageId = r.messageId;
        } else {
          tg.error = r.error;
          warnings.push(`Telegram reply failed: ${r.error}`);
        }
      } else if (!reply.ok) {
        tg.skippedReason = reply.reason;
      }
      if (draft.actionType === 'TG_REPLY_ONLY' && !tg.delivered) {
        replayKeys.delete(replayKey);
        return { status: 502, json: { ok: false, error: 'TELEGRAM_REPLY_FAILED', message: tg.error ?? 'reply failed', telegram: tg } };
      }
      if (hl && miniappExecutions[0]?.executionId === executionId) miniappExecutions[0].telegramReplied = tg.delivered;

      const receipt: ExecutionReceipt = {
        executionId,
        timestamp: now(),
        signalId,
        signalMessageId: stored.signal.messageId,
        signalChatId: stored.signal.chatId,
        demoSignal: Boolean(stored.demo),
        draftId: draft.id,
        draftSource: draft.source,
        actionType: draft.actionType,
        venue: order?.venue ?? 'TELEGRAM_ONLY',
        coin: order?.coin ?? stored.signal.detectedTicker,
        sideLabel: sideLabelOf(draft),
        notionalUsd: order?.notionalUsd ?? 0,
        status,
        oid: hl?.oid !== null && hl?.oid !== undefined ? String(hl.oid) : null,
        explorerUrl: hl?.explorerUrl ?? null,
        txHash: hl?.txHash ?? null,
        fillPx: hl?.avgPx ?? null,
        serverMarkPx: serverMark?.markPx ?? null,
        hlExecutedLiveTestnet: Boolean(hl && (hl.status === 'filled' || hl.status === 'resting')),
        hl,
        protectionClose,
        paper,
        ton,
        telegram: tg,
        telegramDeliveredLive: tg.delivered,
        telegramReplySent: replyText,
        telegramChatTitle: stored.signal.chatTitle,
        telegramSenderHandle: stored.signal.senderHandle,
        safetySummary: safety.hudSummaryLine,
        safety,
        warnings,
      };
      executions.unshift(receipt);
      if (executions.length > MAX_EXECUTIONS) executions.length = MAX_EXECUTIONS;
      broadcast('execution', receipt);
      void refreshSignal(signalId);
      return { status: 200, json: { ok: true, receipt } };
    } finally {
      inflight.delete(signalId);
    }
  }

  /* ------------------------------ guardian ------------------------------ */

  function guardianThresholds() {
    const g = deps.settings.get().settings.guardian;
    return {
      liqDistancePct: g.liqDistancePct,
      pnlTakeProfitUsd: g.takeProfitUsd > 0 ? g.takeProfitUsd : undefined,
      pnlStopUsd: g.stopLossUsd > 0 ? g.stopLossUsd : undefined,
    };
  }

  async function runGuardianOnce(): Promise<GuardianAlert[]> {
    if (!accountAddress || !deps.settings.get().settings.guardian.enabled) return [];
    try {
      const [state, mids] = await Promise.all([
        deps.marketData.getClearinghouseState(accountAddress, true),
        deps.marketData.getMids().catch(() => ({}) as Record<string, number>),
      ]);
      const positions = positionsFromClearinghouseState(state, mids);
      const t = now();
      const { alerts, nextStateMap } = evaluatePositions(positions, guardianThresholds(), guardianStateMap, t);
      guardianStateMap = nextStateMap;
      guardianPositions = positions;
      guardianLastPollAt = t;
      guardianLastError = null;
      for (const a of alerts) {
        const withId = { ...a, alertId: `g_${t}_${a.suggestedAction.coin}_${a.kind}`, resolved: false };
        guardianAlerts.unshift(withId);
        broadcast('guardian', withId);
      }
      if (guardianAlerts.length > 50) guardianAlerts.length = 50;
      return alerts;
    } catch (err) {
      guardianLastError = (err as Error).message;
      guardianLastPollAt = now();
      return [];
    }
  }

  async function closeViaGate(coinRaw: unknown, fractionRaw: unknown, tag: string, gatePairing: PairingSession): Promise<{ status: number; json: unknown }> {
    if (!isGlintCoin(coinRaw) && !(typeof coinRaw === 'string' && /^[A-Z0-9]{1,12}$/i.test(coinRaw))) {
      return { status: 400, json: { ok: false, error: 'BAD_REQUEST', message: 'coin is required' } };
    }
    const coin = String(coinRaw).toUpperCase() as GlintCoin;
    const fraction = fractionRaw === undefined ? 1 : Number(fractionRaw);
    if (!(fraction > 0 && fraction <= 1)) return { status: 400, json: { ok: false, error: 'BAD_REQUEST', message: 'fraction must be in (0, 1]' } };
    if (!deps.hl.isConfigured()) {
      return { status: 503, json: { ok: false, error: 'HL_NOT_CONFIGURED', message: 'Hyperliquid testnet execution is not configured. Nothing was sent.' } };
    }
    // One close per coin at a time: a double tap must not close 75% or race two full closes.
    if (closeInflight.has(coin)) {
      return { status: 409, json: { ok: false, error: 'EXECUTION_IN_PROGRESS', message: `A ${coin} close is already running` } };
    }
    closeInflight.add(coin);
    try {
      return await closeViaGateLocked(coin, fraction, tag, gatePairing);
    } finally {
      closeInflight.delete(coin);
    }
  }

  async function closeViaGateLocked(coin: GlintCoin, fraction: number, tag: string, gatePairing: PairingSession): Promise<{ status: number; json: unknown }> {
    const m = await deps.hl.getMarkPrice(coin);
    if (!('markPx' in m)) return { status: 502, json: { ok: false, error: 'HL_MARK_UNAVAILABLE', message: `${m.error}${m.detail ? `: ${m.detail}` : ''}` } };
    const hlCtx = await buildHlContext(coin, { fresh: true, markOverride: m.markPx });
    if (hlCtx.openPosition.side === 'FLAT') return { status: 409, json: { ok: false, error: 'HL_NO_POSITION', message: `No open ${coin} position` } };
    const draft = buildCloseDraft(hlCtx, fraction, draftOptions());
    const pseudo: HydratedSignal = createHydratedSignal({
      signal: {
        messageId: 0,
        chatId: 'guardian',
        chatTitle: 'Position guardian',
        senderHandle: '@glint',
        rawText: `Close ${coin}`,
        distilledText: `Close ${coin}`,
        timestamp: now(),
        detectedTicker: coin,
        detectedDirection: 'NEUTRAL',
        polymarketQuery: coin,
      },
      hyperliquid: hlCtx,
      polymarket: await buildPolyContext(coin),
      gramWallet: buildGramContext({ rawText: '', senderHandle: '@glint' } as TelegramSignal, null),
      signalId: `guardian:${tag}`,
      demo: false,
      source: 'MANUAL_INJECT',
    });
    const replayKey = `guardian:${tag}:${coin}:${fraction}`;
    const safety = evaluateSafetyGate({
      hydrated: pseudo,
      draft,
      pairing: gatePairing,
      recentExecutionKeys: replayKeys,
      bounds: effectiveBounds(),
      serverMark: { coin, markPx: m.markPx, fetchedAt: now() },
      requireServerMark: true,
      replayKey,
      now: now(),
    });
    if (!safety.passed) return { status: 400, json: { ok: false, error: safety.rejectCode, message: safety.hudSummaryLine, safety } };
    replayKeys.add(replayKey);
    const r = await deps.hl.closePosition(coin, fraction, { slippageBps: effectiveBounds().maxSlippageBps });
    const detail = hlDetail(r);
    const executionId = newExecutionId();
    recordMiniAppExecution({
      executionId,
      timestamp: now(),
      coin,
      side: 'CLOSE',
      notionalUsd: draft.orderSpec?.notionalUsd ?? 0,
      fillPx: r.avgPx ?? null,
      status: r.status === 'error' ? (r.error === 'HL_REQUEST_FAILED' ? 'ERROR' : 'REJECTED') : r.status === 'resting' ? 'RESTING' : 'FILLED',
      hlOrderId: r.oid ?? null,
      explorerUrl: r.explorerUrl ?? null,
      telegramReplied: false,
      error: r.status === 'error' ? `${r.error}${r.detail ? `: ${r.detail}` : ''}` : null,
    });
    if (r.status === 'error') {
      if (r.error !== 'HL_REQUEST_FAILED') replayKeys.delete(replayKey);
      return { status: HL_ERROR_STATUS[r.error ?? ''] ?? 422, json: { ok: false, error: r.error, message: r.detail ?? r.error, hl: detail, safety } };
    }
    const result = { ok: true, executionId, coin, fraction, oid: r.oid !== undefined ? String(r.oid) : null, explorerUrl: r.explorerUrl ?? null, txHash: r.txHash ?? null, fillPx: r.avgPx ?? null, hl: detail, safety };
    broadcast('position_closed', result);
    for (const s of signals) if (s.signal.detectedTicker === coin) void refreshSignal(s.signalId ?? signalIdOf(s.signal));
    return { status: 200, json: result };
  }

  /* ------------------------------ Mini App ------------------------------ */

  function miniAppPairingFor(userId: number): MiniAppPairing {
    const s = pairingMgr.getActiveSession();
    if (s && s.identity.userId === userId) {
      return { status: 'PAIRED', code: null, codeExpiresAt: null, pairedAt: s.pairedAt, deviceLabel: 'Even G2 glasses' };
    }
    const pending = miniappCodes.get(userId);
    if (pending && pending.expiresAt > now() && !(s && s.code === pending.code)) {
      return { status: 'PENDING', code: pending.code, codeExpiresAt: pending.expiresAt, pairedAt: null, deviceLabel: null };
    }
    return { status: 'UNPAIRED', code: null, codeExpiresAt: null, pairedAt: null, deviceLabel: null };
  }

  function miniAppChats(): MiniAppChat[] {
    const followed = new Set(telegram?.getFollowedChatIds() ?? deps.settings.get().followedChatIds);
    const known = deps.settings.get().knownChats;
    const out: MiniAppChat[] = known.map((c) => ({ chatId: c.chatId, title: c.title, type: c.type, followed: followed.has(c.chatId), lastMessageAt: c.lastMessageAt }));
    for (const id of followed) {
      if (!out.some((c) => c.chatId === id)) out.push({ chatId: id, title: id, type: 'group', followed: true, lastMessageAt: null });
    }
    return out;
  }

  /* ------------------------------ app ----------------------------------- */

  const app = express();
  // Behind the Vite dev proxy (or a local tunnel) req.ip is the real client from X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  // CORS: only the local Vite origins by default (the glasses app calls /api through the Vite
  // proxy, which is same-origin and needs no CORS). Add the Even Hub / tunnel origin with
  // GLINT_CORS_ORIGINS; '*' must be set explicitly.
  const corsOrigins = [
    ...DEFAULT_CORS_ORIGINS,
    ...(env.GLINT_CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
  ];
  app.use(corsOrigins.includes('*') ? cors() : cors({ origin: corsOrigins }));
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', async (req, res) => {
    if (req.query.probe === '1') {
      await Promise.allSettled([deps.marketData.getAssetContexts(true), fetchPolymarket('ETH')]);
    }
    const md = deps.marketData.status();
    const tgStatus = telegram?.getStatus() ?? null;
    const t = now();
    res.json({
      ok: true,
      service: 'glint-g2-backend',
      demoMode: demoSeed,
      pairingMode: pairingMode(),
      integrations: {
        telegram: {
          configured: Boolean(botToken),
          running: tgStatus?.running ?? false,
          state: tgStatus?.state ?? 'disabled',
          live: Boolean(tgStatus && tgStatus.lastPollOkAt !== null && tgStatus.state !== 'unauthorized'),
          lastPollOkAt: tgStatus?.lastPollOkAt ?? null,
          botUsername: tgStatus?.bot?.username ?? null,
          canReadAllGroupMessages: tgStatus?.bot?.canReadAllGroupMessages ?? null,
          followedChatIds: tgStatus?.followedChatIds ?? [],
          ownerIdsConfigured: ownerIds.length > 0,
          lastError: tgStatus?.lastError ?? telegramError,
        },
        hyperliquid: {
          network: 'testnet',
          apiUrl: HL_TESTNET_API_URL,
          tradingConfigured: deps.hl.isConfigured(),
          accountConfigured: Boolean(accountAddress),
          accountAddress: accountAddress ?? null,
          agentAddress: agentAddress || null,
          marketDataLive: md.lastOkAt !== null && t - md.lastOkAt < 60_000,
          lastOkAt: md.lastOkAt,
          lastError: md.lastError,
        },
        polymarket: {
          configured: true,
          live: polyStatus.lastOkAt !== null && t - polyStatus.lastOkAt < 120_000,
          lastOkAt: polyStatus.lastOkAt,
          lastError: polyStatus.lastError,
          mode: 'read-only odds; trades are PAPER',
        },
        stt: {
          configured: configuredEngines(env).length > 0,
          engines: configuredEngines(env).map((e) => e.engine),
        },
        ton: { recipientConfigured: Boolean(tonRecipientEnv) },
        trackRecord: { enabled: Boolean(deps.trackRecord), filePath: deps.trackRecord?.filePath ?? null },
        guardian: {
          enabled: Boolean(accountAddress) && deps.settings.get().settings.guardian.enabled,
          pollMs: guardianPollMs,
          lastPollAt: guardianLastPollAt,
          lastError: guardianLastError,
        },
      },
      limits: { ceilings, effective: effectiveBounds(), orderProtection: deps.settings.get().orderProtection },
      pairing: pairingSession,
      sessionValid: callerHasSession(req),
      signalCount: signals.length,
      liveSignalCount: signals.filter((s) => s.source === 'LIVE_TELEGRAM').length,
      executionCount: executions.length,
    });
  });

  app.get('/api/stream', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: hello\nid: ${sseSeq}\ndata: ${JSON.stringify({ signalCount: signals.length, pairing: pairingSession, demoMode: demoSeed })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
  });

  app.get('/api/signals', async (req, res) => {
    if (req.query.refresh !== '0') await refreshAll();
    syncPairingFromManager();
    res.json({ ok: true, signals, pairing: pairingSession, executions, digest: summarizeDigest(digest), demoMode: demoSeed });
  });

  app.get('/api/digest', (_req, res) => {
    res.json({ ok: true, ...summarizeDigest(digest), items: digest.slice(-50).reverse() });
  });

  app.post('/api/signals/inject', requireSession, async (req, res) => {
    const body = (req.body ?? {}) as { rawText?: unknown; senderHandle?: unknown; chatTitle?: unknown; coin?: unknown; direction?: unknown };
    const rawText = typeof body.rawText === 'string' ? body.rawText.trim() : '';
    if (rawText.length < 2 || rawText.length > 1000) return sendError(res, apiError(400, 'BAD_REQUEST', 'rawText (2-1000 chars) is required'));
    const parsed = parseSignal(rawText);
    const invoice = detectInvoiceRequest(rawText);
    const ticker: GlintCoin | null = isGlintCoin(body.coin) ? (String(body.coin).toUpperCase() as GlintCoin) : (parsed.ticker ?? (invoice ? 'TON' : null));
    if (!ticker) return sendError(res, apiError(400, 'NO_TICKER', 'No ETH/SOL/BTC/TON ticker found; pass coin'));
    const direction = body.direction === 'LONG' || body.direction === 'SHORT' ? body.direction : parsed.direction;
    const signal: TelegramSignal = {
      messageId: 1_000_000 + ++manualSeq,
      chatId: 'manual',
      chatTitle: typeof body.chatTitle === 'string' && body.chatTitle.trim() ? `MANUAL ${body.chatTitle.trim().slice(0, 40)}` : 'MANUAL inject',
      senderHandle: typeof body.senderHandle === 'string' && body.senderHandle.trim() ? body.senderHandle.trim().slice(0, 40) : '@manual',
      rawText,
      distilledText: parsed.distilled,
      timestamp: now(),
      detectedTicker: ticker,
      detectedDirection: direction,
      polymarketQuery: ticker,
    };
    const f = scoreMessage(rawText, parsed);
    const hydrated = await hydrate(signal, { source: 'MANUAL_INJECT', demo: true, noise: { score: f.score, reasons: f.reasons }, invoice });
    upsertSignal(hydrated);
    broadcast('signal', hydrated);
    res.json({ ok: true, hydrated });
  });

  app.get('/api/polymarket', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const r = await fetchPolymarket(q);
    res.status(r.ok ? 200 : r.error === 'NO_MARKET' || r.error === 'BAD_QUERY' ? 404 : 502).json(r);
  });

  // ---- pairing ----
  app.get('/api/pair', (req, res) => {
    syncPairingFromManager();
    res.json({ ok: true, pairing: pairingSession, mode: pairingMode(), sessionValid: callerHasSession(req) });
  });

  app.post('/api/pair', (req, res) => {
    const code = (req.body as { code?: unknown } | undefined)?.code;
    const mode = pairingMode();
    if (mode === 'TELEGRAM') {
      const v = pairingMgr.verifyCode(code, req.ip ?? 'unknown');
      if (!v.ok) {
        const status = v.reason === 'rate_limited' ? 429 : 400;
        return res.status(status).json({ ok: false, error: `PAIRING_${v.reason.toUpperCase()}`, reason: v.reason, message: `Pairing failed: ${v.reason}`, retryAfterMs: v.retryAfterMs ?? null });
      }
      if (!ownerIds.includes(v.identity.userId)) {
        // Defense in depth: codes are only issued to owners, but never pair anyone else.
        resetPairing();
        broadcast('pairing', pairingSession);
        return res.status(403).json({ ok: false, error: 'PAIRING_USER_NOT_ALLOWED', reason: 'user_not_allowed', message: `Telegram user ${v.identity.userId} is not in GLINT_TELEGRAM_OWNER_IDS` });
      }
      pairingSession = {
        code: v.session.code,
        paired: true,
        telegramHandle: v.session.telegramHandle,
        telegramChatTitle: v.identity.chatTitle,
        hlTestnetAgentAddress: agentAddress,
        pairedAt: v.session.pairedAt,
        demo: false,
        source: 'TELEGRAM',
        telegramUserId: v.identity.userId,
        hlTestnetAccountAddress: accountAddress ?? '',
      };
      sessionToken = crypto.randomBytes(32).toString('hex');
      broadcast('pairing', pairingSession);
      return res.json({ ok: true, pairing: pairingSession, mode, sessionToken });
    }
    if (mode === 'DEMO_BYPASS') {
      const normalized = normalizePairingCode(code);
      if (!normalized) return res.status(400).json({ ok: false, error: 'PAIRING_INVALID_FORMAT', reason: 'invalid_format', message: 'Code must be 6 digits (NNN-NNN)' });
      const t = now();
      while (demoPairFailures.length && t - demoPairFailures[0] > 60_000) demoPairFailures.shift();
      if (demoPairFailures.length >= 5) {
        return res.status(429).json({ ok: false, error: 'PAIRING_RATE_LIMITED', reason: 'rate_limited', message: 'Too many wrong codes; wait a minute', retryAfterMs: 60_000 - (t - demoPairFailures[0]) });
      }
      if (normalized !== demoPairCode) {
        demoPairFailures.push(t);
        return res.status(400).json({ ok: false, error: 'PAIRING_UNKNOWN', reason: 'unknown', message: 'Wrong code. In DEMO mode (no Telegram bot) the code is printed in the server console at startup.' });
      }
      pairingSession = {
        code: normalized,
        paired: true,
        telegramHandle: '@demo (no Telegram bot)',
        telegramChatTitle: 'DEMO',
        hlTestnetAgentAddress: agentAddress,
        pairedAt: now(),
        demo: true,
        source: 'DEMO_BYPASS',
        telegramUserId: null,
        hlTestnetAccountAddress: accountAddress ?? '',
      };
      sessionToken = crypto.randomBytes(32).toString('hex');
      broadcast('pairing', pairingSession);
      return res.json({ ok: true, pairing: pairingSession, mode, sessionToken, warning: 'DEMO pairing: no Telegram bot configured; this session is not bound to a Telegram user.' });
    }
    return res.status(503).json({ ok: false, error: 'TELEGRAM_NOT_CONFIGURED', message: 'Pairing needs TELEGRAM_BOT_TOKEN (send /pair to the bot), or GLINT_DEMO_SEED=1 for the dev-only demo bypass.' });
  });

  app.delete('/api/pair', requireSession, (_req, res) => {
    resetPairing();
    broadcast('pairing', pairingSession);
    res.json({ ok: true, pairing: pairingSession });
  });

  // ---- voice ----
  app.post('/api/voice/transcribe', requireSession, async (req, res) => {
    const body = (req.body ?? {}) as { pcmBase64?: unknown; audio?: unknown; sampleRate?: unknown };
    const sampleRate = body.sampleRate === undefined ? 16_000 : Number(body.sampleRate);
    if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 48_000) {
      return res.status(400).json({ ok: false, error: 'AUDIO_INVALID', message: 'sampleRate must be an integer in 8000..48000' });
    }
    const audio = body.pcmBase64 ?? body.audio;
    const r = await deps.stt({ audio, format: { sampleRate, channels: 1, bitsPerSample: 16 }, env });
    const status = r.ok ? 200 : r.error === 'STT_NOT_CONFIGURED' ? 503 : r.error.startsWith('AUDIO_') ? 400 : r.error === 'STT_EMPTY_TRANSCRIPT' ? 422 : 502;
    res.status(status).json(r.ok ? { ...r, transcript: r.text } : r);
  });

  // ---- execution ----
  app.post('/api/execute/preview', async (req, res) => {
    const prep = await prepare((req.body ?? {}) as ExecRequest, 'preview', gatePairingFor(req));
    if (isApiError(prep)) return sendError(res, prep);
    const reply = canReplyTo(prep.stored);
    res.json({
      ok: true,
      signalId: prep.stored.signalId,
      draft: prep.draft,
      draftFingerprint: prep.fingerprint,
      safety: prep.safety,
      serverMarkPx: prep.serverMark?.markPx ?? null,
      hlConfigured: deps.hl.isConfigured(),
      telegramReply: reply.ok ? { available: true } : { available: false, reason: reply.reason },
    });
  });

  app.post('/api/execute', async (req, res) => {
    const r = await execute((req.body ?? {}) as ExecRequest, gatePairingFor(req));
    res.status(r.status).json(r.json);
  });

  app.get('/api/executions', (_req, res) => {
    res.json({ ok: true, executions });
  });

  // ---- positions / guardian ----
  app.get('/api/positions', async (_req, res) => {
    if (!accountAddress) return sendError(res, apiError(503, 'HL_NOT_CONFIGURED', 'HL_TESTNET_ACCOUNT_ADDRESS is not set'));
    try {
      const [state, mids] = await Promise.all([
        deps.marketData.getClearinghouseState(accountAddress, true),
        deps.marketData.getMids().catch(() => ({}) as Record<string, number>),
      ]);
      const positions = positionsFromClearinghouseState(state, mids);
      res.json({ ok: true, account: accountAddress, accountValue: Number(state.marginSummary.accountValue), positions, explorerUrl: hlTestnetAddressUrl(accountAddress) });
    } catch (err) {
      sendError(res, apiError(502, 'HL_REQUEST_FAILED', (err as Error).message));
    }
  });

  app.post('/api/positions/close', async (req, res) => {
    const body = (req.body ?? {}) as { coin?: unknown; fraction?: unknown };
    // 5 s replay window per coin+fraction: a repeated tap is refused by the replay guard.
    const r = await closeViaGate(body.coin, body.fraction, `manual_${Math.floor(now() / 5_000)}`, gatePairingFor(req));
    res.status(r.status).json(r.json);
  });

  app.get('/api/guardian', (_req, res) => {
    res.json({
      ok: true,
      enabled: Boolean(accountAddress) && deps.settings.get().settings.guardian.enabled,
      accountConfigured: Boolean(accountAddress),
      pollMs: guardianPollMs,
      lastPollAt: guardianLastPollAt,
      lastError: guardianLastError,
      thresholds: guardianThresholds(),
      positions: guardianPositions,
      alerts: guardianAlerts,
    });
  });

  app.post('/api/guardian/close', async (req, res) => {
    const alertId = (req.body as { alertId?: unknown } | undefined)?.alertId;
    const alert = guardianAlerts.find((a) => a.alertId === alertId);
    if (!alert) return sendError(res, apiError(404, 'ALERT_NOT_FOUND', 'Unknown alertId'));
    if (alert.resolved) return sendError(res, apiError(409, 'ALERT_ALREADY_HANDLED', 'This alert was already acted on'));
    const r = await closeViaGate(alert.suggestedAction.coin, alert.suggestedAction.fraction, String(alertId), gatePairingFor(req));
    if (r.status === 200) alert.resolved = true;
    res.status(r.status).json(r.json);
  });

  // ---- track record ----
  app.get('/api/track-record', async (req, res) => {
    if (!deps.trackRecord) return sendError(res, apiError(503, 'TRACK_RECORD_DISABLED', 'Track record store is disabled'));
    const days = numEnv(typeof req.query.days === 'string' ? req.query.days : undefined, 30);
    res.json({ ok: true, senders: await deps.trackRecord.getAllSummaries(days) });
  });

  app.get('/api/track-record/:sender', async (req, res) => {
    if (!deps.trackRecord) return sendError(res, apiError(503, 'TRACK_RECORD_DISABLED', 'Track record store is disabled'));
    res.json({ ok: true, summary: await deps.trackRecord.getSenderSummary(String(req.params.sender), { resolveFirst: false }) });
  });

  // ---- Telegram Mini App (all behind initData validation) ----
  // Deny by default: anyone can open a bot's Mini App, so only GLINT_TELEGRAM_OWNER_IDS may use it.
  const tmaAuth = requireTelegramInitData(() => env.TELEGRAM_BOT_TOKEN, {
    allowedUserIds: ownerIds,
    denyWhenEmpty: true,
  });
  app.use('/api/miniapp', tmaAuth);

  app.get('/api/miniapp/state', (_req, res) => {
    const user = getTelegramInitData(res).user;
    const st = deps.settings.get();
    const body: MiniAppStateResponse & { orderProtection: typeof st.orderProtection } = {
      ok: true,
      user: { id: user.id, firstName: user.first_name, username: user.username ?? null },
      pairing: miniAppPairingFor(user.id),
      chats: miniAppChats(),
      settings: st.settings,
      ceilings,
      integrations: {
        telegramBot: Boolean(telegram) && telegram!.getStatus().state !== 'unauthorized',
        hyperliquidAgent: deps.hl.isConfigured(),
        hyperliquidNetwork: 'testnet',
      },
      orderProtection: st.orderProtection,
    };
    res.json(body);
  });

  app.post('/api/miniapp/settings', (req, res) => {
    const body = (req.body ?? {}) as { settings?: unknown; orderProtection?: unknown };
    const r = deps.settings.saveSettings(body.settings, ceilings);
    const adjusted = [...r.adjusted];
    let orderProtection = deps.settings.get().orderProtection;
    if (body.orderProtection !== undefined) {
      const p = deps.settings.saveOrderProtection(body.orderProtection);
      orderProtection = p.orderProtection;
      adjusted.push(...p.adjusted);
    }
    res.json({ ok: true, settings: r.settings, adjusted, orderProtection });
  });

  app.post('/api/miniapp/follow', (req, res) => {
    const body = (req.body ?? {}) as { chatId?: unknown; follow?: unknown };
    if (!telegram) return res.status(503).json({ ok: false, code: 'TELEGRAM_NOT_CONFIGURED', error: 'Telegram bot is not running' });
    const chatId = typeof body.chatId === 'string' || typeof body.chatId === 'number' ? String(body.chatId) : '';
    if (!/^-?\d{1,20}$/.test(chatId) || typeof body.follow !== 'boolean') {
      return res.status(400).json({ ok: false, code: 'BAD_REQUEST', error: 'chatId (string) and follow (boolean) are required' });
    }
    const known = deps.settings.get().knownChats.some((c) => c.chatId === chatId) || telegram.isFollowing(chatId);
    if (!known) return res.status(404).json({ ok: false, code: 'CHAT_UNKNOWN', error: 'The bot has not seen this chat yet; add the bot and send a message there first' });
    if (body.follow) telegram.follow(chatId);
    else telegram.unfollow(chatId);
    res.json({ ok: true, chats: miniAppChats() });
  });

  app.post('/api/miniapp/pair', (_req, res) => {
    const user = getTelegramInitData(res).user;
    const issued = pairingMgr.issueCode({
      userId: user.id,
      username: user.username ?? null,
      displayName: [user.first_name, user.last_name].filter(Boolean).join(' ') || String(user.id),
      chatId: String(user.id),
      chatTitle: 'Glint Mini App',
      chatType: 'private',
    });
    if (!issued.ok) {
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', error: `Wait ${Math.ceil(issued.retryAfterMs / 1000)} s before requesting another code` });
    }
    miniappCodes.set(user.id, { code: issued.issued.code, expiresAt: issued.issued.expiresAt });
    res.json({ ok: true, pairing: miniAppPairingFor(user.id) });
  });

  app.get('/api/miniapp/executions', (req, res) => {
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 20));
    res.json({ ok: true, executions: miniappExecutions.slice(0, limit) });
  });

  // Unknown /api routes and body-parser errors answer with the documented JSON shape, never an
  // HTML page with a stack trace.
  app.use('/api', (_req, res) => sendError(res, apiError(404, 'NOT_FOUND', 'Unknown API route')));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { status?: number; statusCode?: number; type?: string; expose?: boolean; message?: string };
    const status = Number(e?.status ?? e?.statusCode) || 500;
    const code = e?.type === 'entity.parse.failed' ? 'BAD_JSON' : e?.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : status < 500 ? 'BAD_REQUEST' : 'INTERNAL';
    if (status >= 500) log(`[http] ${(err as Error)?.stack ?? String(err)}`);
    if (res.headersSent) return;
    sendError(res, apiError(status, code, status < 500 && e?.expose ? String(e.message) : status < 500 ? 'Bad request' : 'Internal error'));
  });

  /* ------------------------------ lifecycle ----------------------------- */

  const timers: Array<ReturnType<typeof setInterval>> = [];
  const ready = seedDemo().catch((err: Error) => log(`[demo] seed hydration failed: ${err.message}`));

  return {
    app,
    ready,
    start() {
      if (demoPairCode) log(`[glint] DEMO pairing (no Telegram bot): enter code ${demoPairCode} on the glasses`);
      if (botToken && ownerIds.length === 0) {
        log('[glint] GLINT_TELEGRAM_OWNER_IDS is empty: /pair and the Mini App refuse everyone. Send /pair to the bot to learn your user id.');
      }
      telegram?.start();
      if (telegramError && botToken) log(`[telegram] ${telegramError}`);
      if (accountAddress) {
        void runGuardianOnce();
        timers.push(setInterval(() => void runGuardianOnce(), guardianPollMs));
      }
      if (deps.trackRecord) {
        const tr = deps.trackRecord;
        const resolve = () => tr.resolvePending().catch((err: Error) => log(`[track-record] resolve failed: ${err.message}`));
        void resolve();
        timers.push(setInterval(resolve, 5 * 60_000));
      }
      timers.push(
        setInterval(() => {
          for (const c of sseClients) c.write(': ping\n\n');
        }, 20_000),
      );
    },
    async stop() {
      for (const t of timers) clearInterval(t);
      timers.length = 0;
      for (const c of sseClients) c.end();
      sseClients.clear();
      await telegram?.stop();
    },
    ingestTelegramMessage,
    runGuardianOnce,
    getPairing: () => {
      syncPairingFromManager();
      return pairingSession;
    },
    getSignals: () => signals,
  };
}
