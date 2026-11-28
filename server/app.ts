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
 *   Assistant era (all read-only except where noted):
 *     - every hydrated signal carries a second opinion and a size derived from the sender's graded
 *       record (the entry draft uses that size; it can only be smaller than the default);
 *     - GET /api/wallet: Hyperliquid testnet account + liquidation meter + TON mainnet balance;
 *     - POST /api/ask and POST /api/assist/thread: the assistant answers from AssistantDataPort,
 *       which this file implements from its own stores. The port has no way to place, close or
 *       cancel anything, and no route turns a model's output into an action;
 *     - /api/alerts: voice price alerts, checked against real testnet mids on a timer;
 *     - /api/outcomes + the `call_outcome` event: once a call the wearer acted on has been graded
 *       by the track record, the wearer is told how the call went (the market move, not a PnL);
 *     - the bot's /record and /leaderboard read graded caller records of one chat through the
 *       read-only recordProvider built here.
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
import { PRICE_ALERT_LIMITS, inferDirection, parsePriceAlertCommand } from '../src/domain/price_alerts.ts';
import { sizeForRecord } from '../src/domain/record_sizing.ts';
import { buildSecondOpinion, secondOpinionForSignal } from '../src/domain/second_opinion.ts';
import { buildWalletView } from '../src/domain/wallet_view.ts';
import { appendDigest, scoreMessage, summarizeDigest, type DigestItem } from '../src/domain/noise_filter.ts';
import { amountToUnits, buildTonTransferLinks, detectInvoiceRequest, formatUnits as unitsText, validateTonAddress, type InvoiceRequest } from '../src/domain/ton_links.ts';
import {
  buildTrustSendLinks,
  detectTrustPayment,
  findEvmAddressInText,
  shortEvmAddress,
  TRUST_CHAINS,
  trustAsset,
  validateEvmAddress,
  type TrustPaymentRequest,
} from '../src/domain/trust_links.ts';
import { formatTokenAmount, receivedHudLine } from '../src/domain/wallet_view.ts';
import { isUrgentAlert } from '../src/domain/busy_mode.ts';
import {
  evaluatePositions,
  formatSignedUsd,
  formatUsdPx,
  positionsFromClearinghouseState,
  type GuardianAlert,
  type GuardianPosition,
  type GuardianStateMap,
} from '../src/domain/position_guardian.ts';
import { formatSignedPct, senderLabel, signedMovePct, type SenderSummary } from '../src/domain/track_record.ts';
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
import type {
  AlertDmResultEvent,
  AlertDmSkipReason,
  AlertTelegramDm,
  CallOutcomeEvent,
  PriceAlertDirection,
  PriceAlertEvent,
  RecordSizing,
  SecondOpinion,
  TrustAssetSymbol,
  TrustChainId,
  TrustWalletRead,
  WalletPaymentCheck,
  WalletReceivedEvent,
  WalletTon,
  WalletView,
} from '../src/types/glint_plus.ts';
import { createAssistant as createDefaultAssistant, type Assistant } from './assistant/index.ts';
import type { AssistantChatMessage, AssistantDataPort, AssistantSignalRow } from './assistant/ports.ts';
import { createActedCallsStore, type ActedCall, type ActedCallsStore } from './acted_calls_store.ts';
import { createSignalStore, type SignalStore, type StoredSignal } from './signal_store.ts';
import type { MarketData } from './market_data.ts';
import { createPriceAlertStore, type PriceAlertStore } from './price_alert_store.ts';
import type { SettingsStore } from './settings_store.ts';
import type { TrackRecordStore } from './track_record_store.ts';
import type { BotStatus, ChatRecordProvider, IncomingTelegramMessage, SendResult } from './telegram/bot.ts';
import { getTelegramInitData, parseAllowedUserIds, requireTelegramInitData } from './telegram/init_data.ts';
import { normalizePairingCode, type PairingManager } from './telegram/pairing.ts';
import type { HlCloseResult, HlOrderResult, HyperliquidVenue } from './venues/hyperliquid.ts';
import { HL_TESTNET_API_URL } from './venues/hyperliquid.ts';
import type { PolymarketResult } from './venues/polymarket.ts';
import { createTonBalance, type TonBalance } from './venues/ton_balance.ts';
import { createTrustWallet, type TrustNativeMarks, type TrustWalletReader } from './venues/trust_wallet.ts';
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
  /**
   * Graded caller records of one chat for the bot's /record and /leaderboard (read-only; grades
   * that chat's open calls first, within a short timeout). Null when the track record is disabled.
   */
  recordProvider: ChatRecordProvider | null;
}

export interface GlintDeps {
  env: Record<string, string | undefined>;
  hl: HlPort;
  marketData: MarketData;
  /** `preferConditionId`: the market the card already shows; kept while it is active and priced. */
  polymarket: (query: string, opts?: { preferConditionId?: string | null }) => Promise<PolymarketResult>;
  stt: (req: TranscribePcmRequest) => Promise<TranscribePcmResult>;
  trackRecord: TrackRecordStore | null;
  pairing: PairingManager;
  settings: SettingsStore;
  /** Builds the Telegram bot (null / {error} when TELEGRAM_BOT_TOKEN is missing or invalid). */
  createTelegram?: (h: TelegramHandlers) => TelegramPort | { error: string } | null;
  /**
   * Builds the assistant over the read-only data port this server implements. Absent: an
   * assistant with an empty env, i.e. the deterministic RULES provider (no model, no network).
   */
  createAssistant?: (data: AssistantDataPort) => Assistant;
  /** Read-only TON mainnet balance of the wearer's own wallet. Absent: NOT_CONFIGURED. */
  tonBalance?: TonBalance;
  /** Read-only multi-chain balances of the wearer's Trust Wallet address. Absent: NOT_CONFIGURED. */
  trustWallet?: TrustWalletReader;
  /** Voice price alerts. Absent: an in-memory store (nothing is written to disk). */
  priceAlerts?: PriceAlertStore;
  /** Calls the wearer acted on, waiting for their grade. Absent: an in-memory store (nothing is written to disk). */
  actedCalls?: ActedCallsStore;
  /** Live Telegram cards and chat history kept across restarts. Absent: in memory only. */
  signalStore?: SignalStore;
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
  /** One price alert check (what the timer runs): fetches mids only when an alert is active. */
  runPriceAlertsOnce(): Promise<PriceAlertEvent[]>;
  /**
   * One "how did it go?" check (what the track-record timer runs after grading): emits a
   * `call_outcome` for every acted-on call that has been graded since the last check. It only
   * reads grades that already exist; it never fetches prices itself.
   */
  runCallOutcomesOnce(): Promise<CallOutcomeEvent[]>;
  /**
   * One incoming-payment check of the wearer's Trust Wallet address (what the guardian-cadence
   * timer runs): emits `wallet_received` for every stablecoin balance that went up since the
   * previous read of that chain. Never on the first read, an RPC error, a chain that was
   * UNAVAILABLE in either read, or a decrease.
   */
  runWalletWatchOnce(): Promise<WalletReceivedEvent[]>;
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
/** Messages kept per followed chat for the thread summary and the assistant. */
const CHAT_HISTORY_LIMIT = 40;
/** POST /api/ask: one question at a time, and at most this many per rolling minute. */
const ASK_LIMIT_PER_MINUTE = 20;
const ASK_QUESTION_MAX = 200;
/** Spoken / typed alert text (same bound as the question; the parser reads at most 400 chars). */
const ALERT_TEXT_MAX = 200;
/** Alert Telegram messages: at most this many per rolling window, whatever fires. */
export const ALERT_DM_LIMIT = { max: 6, windowMs: 10 * 60_000 } as const;
/** Alert ids remembered so one alert never produces two messages. */
const ALERT_DM_REMEMBERED_IDS = 500;
const ALERT_DM_CLOSE_HINT = 'The close action is on your glasses if you want it.';
/** /record and /leaderboard wait at most this long for open calls of the chat to be graded first. */
export const RECORD_RESOLVE_TIMEOUT_MS = 2_500;
/** Longest `hudLine` of a call outcome (G2 line budget). */
const CALL_OUTCOME_HUD_MAX = 50;
/** Incoming Trust Wallet notices kept for GET /api/wallet. */
const WALLET_RECEIVED_KEEP = 20;

/**
 * A payment request found in a message. Without `trust` it is a TON request (InvoiceRequest);
 * with `trust` (an EVM address or chain was named) it is paid through a Trust Wallet link.
 */
type PaymentRequest =
  | InvoiceRequest
  | {
      amount: number;
      amountText: string;
      asset: TrustAssetSymbol;
      matched: string;
      trust: { chain: TrustChainId; chainAssumed: boolean; address: string | null; amountText: string; addressError?: string | null };
    };

function trustPaymentRequest(t: TrustPaymentRequest): PaymentRequest {
  return {
    amount: t.amount,
    amountText: t.amountText,
    asset: t.asset,
    matched: t.matched,
    trust: { chain: t.chain, chainAssumed: t.chainAssumed, address: t.address, amountText: t.amountText, addressError: t.addressError },
  };
}

/** The Trust Wallet request when the text names an EVM address or chain, else the TON one (unchanged). */
function detectPaymentRequest(text: string): PaymentRequest | null {
  const t = detectTrustPayment(text);
  return t ? trustPaymentRequest(t) : detectInvoiceRequest(text);
}

/** Telegram text for an incoming Trust Wallet payment, e.g. "Glint: received 180 USDC on Arbitrum ...". */
function walletReceivedDmText(e: WalletReceivedEvent, address: string, blockNumber: number | null): string {
  return asciiLine(
    `Glint: your Trust Wallet ${shortEvmAddress(address)} received ${formatTokenAmount(e.amount)} ${e.asset} on ${e.chainLabel}` +
      `${blockNumber !== null ? ` (block ${blockNumber})` : ''}. New balance ${formatTokenAmount(e.newBalance)} ${e.asset}. Read from the chain; Glint never moves funds.`,
  );
}

/** One line of printable ASCII. */
function asciiLine(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim();
}

/*
 * "How did it go?" texts.
 *
 * HONESTY RULE: `movePct` is the price move of the MARKET over the grading horizon, measured from
 * the time the call was posted and adjusted for the call's direction, exactly as the track record
 * grades it (Hyperliquid mainnet candle closes). It is NOT the wearer's PnL: the wearer entered
 * later, at another price, on testnet, with their own size, and may have closed long before the
 * horizon. So every string below says that the call "moved", never that the wearer made or lost
 * anything, and the Telegram message says so in plain words.
 */

export interface CallOutcomeTextInput {
  coin: string;
  direction: 'LONG' | 'SHORT';
  sender: string;
  movePct: number;
  horizonHours: number;
  /** True only when the wearer opened a Hyperliquid position on the same coin and side as the call. */
  sameSide: boolean;
}

/**
 * Health state of an integration that is only used on demand: ERROR when the last request failed,
 * LIVE when the last request succeeded within `freshMs`, IDLE when nothing was asked lately (which
 * says nothing about the service being down).
 */
export function integrationState(lastOkAt: number | null, lastErrorAt: number | null, t: number, freshMs: number): 'LIVE' | 'IDLE' | 'ERROR' {
  if (lastErrorAt !== null && (lastOkAt === null || lastErrorAt > lastOkAt)) return 'ERROR';
  if (lastOkAt !== null && t - lastOkAt < freshMs) return 'LIVE';
  return 'IDLE';
}

/** One ASCII HUD line, <= 50 chars, e.g. "Your ETH long from @x moved +2.1% in 4h". */
export function callOutcomeHudLine(o: CallOutcomeTextInput): string {
  const side = o.direction === 'LONG' ? 'long' : 'short';
  const head = o.sameSide ? `Your ${o.coin} ${side} from ` : `${o.coin} ${side} call from `;
  const tail = ` moved ${formatSignedPct(o.movePct)} in ${o.horizonHours}h`;
  const handle = senderLabel(o.sender);
  const room = Math.max(2, CALL_OUTCOME_HUD_MAX - head.length - tail.length);
  const shown = handle.length <= room ? handle : `${handle.slice(0, room - 1)}~`;
  return asciiLine(`${head}${shown}${tail}`).slice(0, CALL_OUTCOME_HUD_MAX);
}

/**
 * Telegram text for a graded call the wearer acted on, e.g.
 * "Glint: your ETH long from @x moved +2.1% in 4 hours (green). @x is now 4 of 9 green. This is
 * the market move after the call, not your PnL."
 */
export function callOutcomeDmText(o: CallOutcomeTextInput & { outcome: 'GREEN' | 'RED' }, record: Pick<SenderSummary, 'green' | 'total'> | null): string {
  const side = o.direction === 'LONG' ? 'long' : 'short';
  const raw = senderLabel(o.sender);
  const handle = raw.length <= 33 ? raw : `${raw.slice(0, 32)}~`;
  const what = o.sameSide ? `your ${o.coin} ${side} from ${handle}` : `the ${o.coin} ${side} call from ${handle} that you acted on`;
  const hours = `${o.horizonHours} ${o.horizonHours === 1 ? 'hour' : 'hours'}`;
  const now = record && record.total > 0 ? ` ${handle} is now ${record.green} of ${record.total} green.` : '';
  return asciiLine(
    `Glint: ${what} moved ${formatSignedPct(o.movePct)} in ${hours} (${o.outcome === 'GREEN' ? 'green' : 'red'}).${now} This is the market move after the call, not your PnL.`,
  );
}

/**
 * Telegram text for an urgent guardian alert, e.g.
 * "Glint: ETH LONG is 4.2% from liquidation ($3,120). The close action is on your glasses if you want it."
 * `position` is the position the alert was raised for (side and liquidation price come from it).
 */
export function guardianAlertDmText(a: GuardianAlert, position: GuardianPosition | null | undefined): string {
  const coin = a.suggestedAction.coin;
  const head = position ? `${coin} ${position.side}` : coin;
  let body: string;
  if (a.kind === 'LIQ_NEAR') {
    const liq = position && position.liquidationPx !== null && position.liquidationPx > 0 ? ` (${formatUsdPx(position.liquidationPx)})` : '';
    body = Number.isFinite(a.value) ? `${head} is ${Math.max(0, a.value).toFixed(1)}% from liquidation${liq}.` : `${head} is near liquidation${liq}.`;
  } else {
    const level = a.kind === 'PNL_STOP' ? 'stop level' : 'profit level';
    body = Number.isFinite(a.value) ? `${head} hit your ${level} (${formatSignedUsd(a.value)}).` : `${head} hit your ${level}.`;
  }
  return asciiLine(`Glint: ${body} ${ALERT_DM_CLOSE_HINT}`);
}

/** Telegram text for a fired price alert, e.g. "Glint: ETH crossed above $1,700, now $1,702." */
export function priceAlertDmText(e: PriceAlertEvent): string {
  const line =
    asciiLine(e.hudLine || '').replace(' | ', ', ') ||
    `${e.alert.coin} crossed ${e.alert.direction === 'ABOVE' ? 'above' : 'below'} ${formatUsdPx(e.alert.targetPx)}`;
  return asciiLine(`Glint: ${line}.`);
}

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


/**
 * What clients never receive. A sender's numeric Telegram id (`senderId`, "id:123...") keys the
 * track record on the server; the glasses, the console and the Mini App only ever show handles.
 * On a public deployment the read routes are open, so the id is dropped from every JSON response
 * and every SSE event instead of route by route.
 */
export function clientJsonReplacer(key: string, value: unknown): unknown {
  return key === 'senderId' ? undefined : value;
}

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
  /**
   * Trust Wallet payee (GLINT_TRUST_RECIPIENT_ADDRESS). Like the TON rule: a configured address wins
   * over one typed in the chat. A set but invalid value (bad EIP-55 checksum, zero address) is never
   * used: the server says why in /api/health and the payment card.
   */
  const trustRecipientCheck = (() => {
    const a = env.GLINT_TRUST_RECIPIENT_ADDRESS?.trim();
    if (!a) return { address: null as string | null, error: null as string | null };
    const v = validateEvmAddress(a);
    return v.valid ? { address: v.address as string, error: null } : { address: null, error: `GLINT_TRUST_RECIPIENT_ADDRESS is invalid: ${v.reason}` };
  })();
  const trustRecipientEnv = trustRecipientCheck.address;
  // Payments are PAPER by default (hackathon rule: testnet, paper or read-only only). A payment
  // draft is checked and logged like a Polymarket paper trade, and no wallet link is built, shown
  // or sent. GLINT_PAYMENT_LINKS=live restores real, wearer-signed Trust Wallet / TON links.
  const paperPayments = (env.GLINT_PAYMENT_LINKS ?? '').trim().toLowerCase() !== 'live';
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
  /** Operator switch for sizing by record: on unless GLINT_SIZE_BY_RECORD is 0 / false / no / off. */
  const sizeByRecordOperator = !/^(0|false|no|off)$/i.test((env.GLINT_SIZE_BY_RECORD ?? '').trim());
  /** Operator switch for alert Telegram messages: on unless GLINT_ALERT_TELEGRAM_DM is 0 / false / no / off. */
  const alertDmOperator = !/^(0|false|no|off)$/i.test((env.GLINT_ALERT_TELEGRAM_DM ?? '').trim());
  const tonBalance: TonBalance = deps.tonBalance ?? createTonBalance({ address: null });
  const trustWallet: TrustWalletReader = deps.trustWallet ?? createTrustWallet({ address: null });
  /** The last multi-chain read (for /api/health), whoever asked for it. */
  let trustLastRead: (TrustWalletRead & { at: number }) | null = null;
  /** Incoming stablecoin notices since start, newest first (at most WALLET_RECEIVED_KEEP). */
  const walletReceived: WalletReceivedEvent[] = [];
  /** Per chain: the stablecoin balances of the previous read, only for chains that were LIVE in it. */
  let walletWatchPrev: Map<TrustChainId, { blockNumber: number | null; units: Partial<Record<'USDC' | 'USDT', { units: bigint; decimals: number }>> }> | null = null;
  let walletWatchRunning = false;
  let walletWatchLastAt: number | null = null;
  let walletWatchLastError: string | null = null;
  const priceAlerts: PriceAlertStore = deps.priceAlerts ?? createPriceAlertStore({ persist: false, now });
  const actedCalls: ActedCallsStore = deps.actedCalls ?? createActedCallsStore({ persist: false });
  const signalStore: SignalStore = deps.signalStore ?? createSignalStore({ persist: false });
  let callOutcomesRunning = false;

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
  /** Coins with a Hyperliquid order from /api/execute in flight. */
  const hlCoinInflight = new Set<string>();
  const miniappCodes = new Map<number, { code: string; expiresAt: number }>();
  let manualSeq = 0;

  // Guardian state
  let guardianStateMap: GuardianStateMap = {};
  const guardianAlerts: Array<GuardianAlert & { alertId: string; resolved: boolean; telegramDm?: AlertTelegramDm }> = [];
  let guardianPositions: GuardianPosition[] = [];
  let guardianLastPollAt: number | null = null;
  let guardianLastError: string | null = null;

  // Polymarket health
  const polyStatus = { lastOkAt: null as number | null, lastError: null as string | null, lastErrorAt: null as number | null };

  // Last CHAT_HISTORY_LIMIT messages per followed chat (plus the demo seeds), oldest first.
  const chatHistory = new Map<string, AssistantChatMessage[]>();

  // POST /api/ask budget: one question in flight, ASK_LIMIT_PER_MINUTE per rolling minute.
  let askInFlight = false;
  const askTimes: number[] = [];

  // Price alert loop health
  let priceAlertsLastCheckAt: number | null = null;
  let priceAlertsLastError: string | null = null;

  // Alert Telegram messages: attempts in the rolling window (the cap counts these), the alert
  // ids already messaged, and what the cap held back since the server started.
  const alertDmLog: Array<{ at: number; delivered: boolean | null }> = [];
  const alertDmSentIds = new Set<string>();
  let alertDmSuppressed = 0;
  let alertDmLastError: string | null = null;

  // Telegram
  let telegram: TelegramPort | null = null;
  let telegramError: string | null = botToken ? null : 'TELEGRAM_BOT_TOKEN is not set';

  /* ------------------------------ realtime ------------------------------ */

  const sseClients = new Set<Response>();
  let sseSeq = 0;
  function broadcast(event: string, data: unknown): void {
    const payload = `event: ${event}\nid: ${++sseSeq}\ndata: ${JSON.stringify(data, clientJsonReplacer)}\n\n`;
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

  /** Sizing by record is on only when the operator allows it AND the wearer left it on. */
  function sizingEnabled(): boolean {
    return sizeByRecordOperator && deps.settings.get().settings.sizing?.byRecord !== false;
  }

  /**
   * The one-tap default notional after the wearer's cap, in the whole dollars the draft builder
   * uses. Sizing by record scales DOWN from this number; nothing ever sizes above it.
   */
  function baseNotionalUsd(): number {
    const capped = Math.min(defaultNotionalUsd, effectiveBounds().maxNotionalUsd);
    return capped >= 1 ? Math.floor(capped) : capped;
  }

  function sizingFor(record: SenderTrackRecord | null | undefined): RecordSizing {
    return sizeForRecord({ baseNotionalUsd: baseNotionalUsd(), record, enabled: sizingEnabled() });
  }

  /** Draft options whose default notional is the sized one (never above the unsized default). */
  function sizedDraftOptions(sizing: RecordSizing, extra: Partial<DraftOptions> = {}): DraftOptions {
    const opts = draftOptions(extra);
    return { ...opts, notionalUsd: Math.min(sizing.notionalUsd, opts.notionalUsd ?? sizing.notionalUsd) };
  }

  /**
   * A Hyperliquid context as evidence for a second opinion. A delisted market (e.g. TON on the
   * testnet) keeps a frozen mark, funding and 24h change; those are not live evidence, so they are
   * passed as not live and the funding and momentum factors read "n/a" instead of "flat".
   */
  function opinionHl(hl: HyperliquidContext): HyperliquidContext {
    return hl.tradable === false ? { ...hl, liveSource: false } : hl;
  }

  /** Second opinion for a signal's own direction, or for `direction` when a draft takes another. */
  function opinionForSignal(h: HydratedSignal, direction?: 'LONG' | 'SHORT'): SecondOpinion | null {
    return secondOpinionForSignal({ ...h, hyperliquid: opinionHl(h.hyperliquid) }, direction);
  }

  /* ------------------------------ chat history -------------------------- */

  function rememberChatMessage(chatId: string, message: AssistantChatMessage): void {
    const list = chatHistory.get(chatId) ?? [];
    list.push(message);
    if (list.length > CHAT_HISTORY_LIMIT) list.splice(0, list.length - CHAT_HISTORY_LIMIT);
    chatHistory.set(chatId, list);
    if (chatId !== DEMO_CHAT_ID) persistSignals();
  }

  /** Writes the live cards (raw signal + meta, no market data) and the live chat history. */
  function persistSignals(): void {
    const live: StoredSignal[] = signals
      .filter((h) => h.source === 'LIVE_TELEGRAM' && !h.demo)
      .map((h) => ({ signal: h.signal, meta: { source: 'LIVE_TELEGRAM', noise: h.noise ?? null, invoice: invoiceOf(h) } }));
    const history = new Map([...chatHistory].filter(([id]) => id !== DEMO_CHAT_ID));
    signalStore.save(live, history);
  }

  /** Hydrates the cards stored before the last restart again, with fresh market data. */
  async function restoreSignals(): Promise<void> {
    for (const [chatId, list] of Object.entries(signalStore.chatHistory())) {
      if (!chatHistory.has(chatId)) chatHistory.set(chatId, list.slice(-CHAT_HISTORY_LIMIT));
    }
    const stored = signalStore.signals();
    if (stored.length === 0) return;
    const hydrated = await Promise.all(
      stored.map((s) =>
        hydrate(s.signal, { source: 'LIVE_TELEGRAM', demo: false, noise: s.meta.noise, invoice: (s.meta.invoice as PaymentRequest | null) ?? null }).catch(
          (err: Error) => {
            log(`[signals] could not restore ${signalIdOf(s.signal)}: ${err.message}`);
            return null;
          },
        ),
      ),
    );
    // Oldest first, so the newest ends up on top; a card that arrived meanwhile is not replaced.
    for (const h of hydrated.reverse()) if (h && !signals.some((x) => x.signalId === h.signalId)) upsertSignal(h, false);
    log(`[signals] restored ${hydrated.filter(Boolean).length} card(s) from ${signalStore.filePath}`);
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

  async function fetchPolymarket(query: string, preferConditionId?: string | null): Promise<PolymarketResult> {
    try {
      const r = preferConditionId ? await deps.polymarket(query, { preferConditionId }) : await deps.polymarket(query);
      if (r.ok || r.error === 'NO_MARKET' || r.error === 'BAD_QUERY') {
        // A later success clears the error text; lastErrorAt still says when it last failed.
        polyStatus.lastOkAt = now();
        polyStatus.lastError = null;
      } else {
        polyStatus.lastError = `${r.error}: ${r.message}`;
        polyStatus.lastErrorAt = now();
      }
      return r;
    } catch (err) {
      polyStatus.lastError = (err as Error).message;
      polyStatus.lastErrorAt = now();
      return { ok: false, error: 'GAMMA_UNAVAILABLE', message: (err as Error).message, query };
    }
  }

  async function buildPolyContext(query: string, preferConditionId?: string | null): Promise<PolymarketContext> {
    const r = await fetchPolymarket(query, preferConditionId);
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

  /**
   * Trust Wallet payment context: the documented send link for the named chain and token. The
   * configured payee (GLINT_TRUST_RECIPIENT_ADDRESS) wins over an address typed in the chat, which
   * is only a fallback and is flagged (recipientSource MESSAGE) on the card, the gate and the receipt.
   */
  function buildTrustContext(signal: TelegramSignal, invoice: Extract<PaymentRequest, { trust: object }>): GramWalletContext {
    const t = invoice.trust;
    const info = TRUST_CHAINS[t.chain];
    const asset = invoice.asset;
    const a = trustAsset(t.chain, asset);
    const base: GramWalletContext = {
      recipientHandle: signal.senderHandle,
      suggestedUsdt: invoice.amount,
      deepLink: '',
      tonUri: null,
      recipientAddress: null,
      linkStatus: 'NO_RECIPIENT',
      hudLine: null,
      paper: paperPayments,
      error: null,
      trust: {
        chain: t.chain,
        chainLabel: info.label,
        chainShort: info.short,
        amount: t.amountText,
        asset,
        assetId: a?.assetId ?? '',
        recipientAddress: null,
        recipientSource: null,
        chainAssumed: t.chainAssumed,
        trustUri: null,
      },
    };
    if (!a) {
      base.error = `${asset} is not available on ${info.label} in Glint`;
      base.hudLine = `No Trust link: ${asset} not on ${info.label}`;
      return base;
    }
    const recipient = trustRecipientEnv ?? t.address;
    if (!recipient) {
      const why = trustRecipientCheck.error ?? t.addressError ?? null;
      base.error = `No EVM recipient: set GLINT_TRUST_RECIPIENT_ADDRESS or include a 0x address in the message${why ? ` (${why})` : ''}`;
      base.hudLine = `No EVM wallet address for ${t.amountText} ${asset}`;
      return base;
    }
    const links = buildTrustSendLinks({ chain: t.chain, asset, address: recipient, amount: t.amountText });
    if (!links.ok) {
      base.error = links.error;
      return base;
    }
    return {
      ...base,
      suggestedUsdt: Number(links.amount),
      deepLink: paperPayments ? '' : links.trustLink,
      recipientAddress: links.address,
      linkStatus: 'READY',
      hudLine: links.hudLine,
      trust: {
        ...base.trust!,
        amount: links.amount,
        recipientAddress: links.address,
        recipientSource: trustRecipientEnv ? 'CONFIG' : 'MESSAGE',
        trustUri: paperPayments ? '' : links.trustUri,
      },
    };
  }

  function buildGramContext(signal: TelegramSignal, invoice: PaymentRequest | null): GramWalletContext {
    if (invoice && 'trust' in invoice) return buildTrustContext(signal, invoice);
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
      paper: paperPayments,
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
      deepLink: paperPayments ? '' : links.tonkeeperUrl,
      tonUri: paperPayments ? '' : links.tonUri,
      recipientAddress: links.address,
      linkStatus: 'READY',
      hudLine: links.hudLine,
    };
  }

  async function senderSummary(handle: string, senderId: string | undefined, demo: boolean): Promise<SenderTrackRecord | null> {
    if (!deps.trackRecord || demo) return null;
    try {
      // Keyed by Telegram id when the card has one; the handle is only the label then.
      return await deps.trackRecord.getSenderSummary(handle, { resolveFirst: false, senderId });
    } catch (err) {
      log(`[track-record] summary failed: ${(err as Error).message}`);
      return null;
    }
  }

  interface HydrateMeta {
    source: SignalSource;
    demo: boolean;
    noise: HydratedSignal['noise'];
    invoice: PaymentRequest | null;
  }

  /** The live market a stored card was hydrated with, so later lookups keep that same market. */
  function shownMarketOf(signalId: string): string | null {
    const cur = signals.find((x) => x.signalId === signalId);
    return cur?.polymarket.liveSource && cur.polymarket.conditionId ? cur.polymarket.conditionId : null;
  }

  async function hydrate(signal: TelegramSignal, meta: HydrateMeta): Promise<HydratedSignal> {
    const [hl, poly, track] = await Promise.all([
      buildHlContext(signal.detectedTicker),
      buildPolyContext(signal.polymarketQuery || signal.detectedTicker, shownMarketOf(signalIdOf(signal))),
      senderSummary(signal.senderHandle, signal.senderId, meta.demo),
    ]);
    const gram = buildGramContext(signal, meta.invoice);
    // Demo and manual signals have no graded record (track is null): they size as UNPROVEN.
    const sizing = sizingFor(track);
    const h = createHydratedSignal(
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
        invoice: meta.invoice
          ? {
              amount: meta.invoice.amount,
              asset: meta.invoice.asset,
              matched: meta.invoice.matched,
              ...('trust' in meta.invoice ? { trust: { ...meta.invoice.trust } } : {}),
            }
          : null,
        hydratedAt: now(),
        sizing,
      },
      sizedDraftOptions(sizing),
    );
    return { ...h, secondOpinion: opinionForSignal(h) };
  }

  /** The payment request stored on a signal, as hydrate() needs it again. */
  function invoiceOf(h: HydratedSignal): PaymentRequest | null {
    const inv = h.invoice;
    if (!inv) return null;
    if (inv.trust && inv.asset !== 'TON') {
      return { amount: inv.amount, amountText: inv.trust.amountText, asset: inv.asset, matched: inv.matched, trust: { ...inv.trust } };
    }
    if (inv.asset !== 'TON' && inv.asset !== 'USDT') return null;
    return { amount: inv.amount, amountText: String(inv.amount), asset: inv.asset, matched: inv.matched };
  }

  function metaOf(h: HydratedSignal): HydrateMeta {
    return {
      source: h.source ?? 'DEMO_SEED',
      demo: h.demo ?? true,
      noise: h.noise ?? null,
      invoice: invoiceOf(h),
    };
  }

  function upsertSignal(h: HydratedSignal, persist = true): void {
    signals = [h, ...signals.filter((s) => s.signalId !== h.signalId)].slice(0, MAX_SIGNALS);
    if (persist && h.source === 'LIVE_TELEGRAM' && !h.demo) persistSignals();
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

  /** Re-hydrates every stored signal and pushes them all (oldest first, so the newest lands last). */
  async function refreshAllAndBroadcast(): Promise<void> {
    await refreshAll();
    for (const h of [...signals].reverse()) broadcast('signal', h);
  }

  async function seedDemo(): Promise<void> {
    if (!demoSeed) return;
    const seeds = getDemoSeedMessages(now());
    const hydrated = await Promise.all(
      seeds.map((s) => {
        const invoice = detectPaymentRequest(s.rawText);
        // A payment request card carries no trade direction (and so no verdict).
        const detectedDirection = invoice ? 'NEUTRAL' : s.detectedDirection;
        return hydrate({ ...s, chatId: DEMO_CHAT_ID, polymarketQuery: s.detectedTicker, detectedDirection }, { source: 'DEMO_SEED', demo: true, noise: null, invoice });
      }),
    );
    // keep seed order (newest first as defined)
    for (const h of hydrated.reverse()) upsertSignal(h);
    // The demo chat's history is exactly the seed messages (oldest first), labelled as they are.
    for (const s of [...seeds].sort((a, b) => a.timestamp - b.timestamp)) {
      rememberChatMessage(DEMO_CHAT_ID, { sender: s.senderHandle, text: s.rawText, at: s.timestamp });
    }
  }

  /* ------------------------------ Telegram ingest ----------------------- */

  async function ingestTelegramMessage(m: IncomingTelegramMessage): Promise<'HUD' | 'DIGEST' | 'IGNORED'> {
    deps.settings.touchChat({ chatId: m.chatId, title: m.chatTitle, type: m.chatType, lastMessageAt: m.date * 1000 });
    if (!telegram || !telegram.isFollowing(m.chatId)) return 'IGNORED';
    // Every message of a followed chat is kept for the thread summary, digest-bound ones included.
    rememberChatMessage(m.chatId, { sender: m.senderHandle, text: m.text, at: m.date * 1000 });

    const f = scoreMessage(m.text);
    const noiseOn = deps.settings.get().settings.noiseFilter.enabled;
    // An EVM payment request has no ticker of its own: its card uses the ETH market context.
    const ticker: GlintCoin | null = f.parsed.ticker ?? (f.trustPayment ? 'ETH' : f.invoice ? 'TON' : null);
    const toHud = ticker !== null && (noiseOn ? f.decision === 'HUD' : true);
    // A payment request is not a trade call: no direction, no verdict, nothing recorded.
    const isPayment = Boolean(f.trustPayment || f.invoice);
    const direction = isPayment ? 'NEUTRAL' : f.parsed.direction;

    if (!toHud || !ticker) {
      digest = appendDigest(digest, { chatId: m.chatId, chatTitle: m.chatTitle, text: m.text, timestamp: m.date * 1000, ticker: f.parsed.ticker });
      broadcast('digest', summarizeDigest(digest));
      return 'DIGEST';
    }

    // Only a message that reaches the glasses is recorded as a call, so the record grades exactly
    // what the wearer was shown.
    if (deps.trackRecord && f.parsed.ticker && direction !== 'NEUTRAL') {
      deps.trackRecord
        .recordCall({
          sender: m.senderHandle,
          senderId: m.senderId,
          chatId: m.chatId,
          coin: f.parsed.ticker,
          direction,
          timestamp: m.date * 1000,
          messageId: m.messageId,
          source: 'LIVE_TELEGRAM',
        })
        .catch((err: Error) => log(`[track-record] recordCall failed: ${err.message}`));
    }

    const signal: TelegramSignal = {
      messageId: m.messageId,
      chatId: m.chatId,
      chatTitle: m.chatTitle,
      senderHandle: m.senderHandle,
      ...(m.senderId ? { senderId: m.senderId } : {}),
      rawText: m.text,
      distilledText: f.parsed.distilled,
      timestamp: m.date * 1000,
      detectedTicker: ticker,
      detectedDirection: direction,
      polymarketQuery: ticker,
    };
    const hydrated = await hydrate(signal, {
      source: 'LIVE_TELEGRAM',
      demo: false,
      noise: { score: f.score, reasons: f.reasons },
      invoice: f.trustPayment ? trustPaymentRequest(f.trustPayment) : f.invoice,
    });
    upsertSignal(hydrated);
    broadcast('signal', hydrated);
    return 'HUD';
  }

  /**
   * What the bot's /record and /leaderboard read. Strictly read-only towards Glint (it can grade
   * open calls, nothing else) and strictly per chat: both store calls take the chat id.
   */
  const recordProvider: ChatRecordProvider | null = deps.trackRecord
    ? (() => {
        const tr = deps.trackRecord;
        return {
          async getChatRecords(chatId: string) {
            // Grade this chat's open calls first when candles exist, but never keep the group
            // waiting: after the timeout the reply uses what is graded so far.
            let timer: ReturnType<typeof setTimeout> | null = null;
            const timeout = new Promise<void>((resolve) => {
              timer = setTimeout(resolve, RECORD_RESOLVE_TIMEOUT_MS);
            });
            const grading = tr
              .resolvePending({ chatId, bestEffort: true })
              .then(() => undefined)
              .catch((err: Error) => log(`[track-record] resolve for chat failed: ${err.message}`));
            await Promise.race([grading, timeout]);
            if (timer) clearTimeout(timer);
            return tr.getChatRecords(chatId);
          },
        };
      })()
    : null;

  if (deps.createTelegram && botToken) {
    const t = deps.createTelegram({
      recordProvider,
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

  /**
   * The pairing as shown to a caller. With a real Telegram pairing, a caller without the session
   * token (any visitor of a public deployment) does not see the owner's Telegram user id or the
   * used code; DEMO pairing is unchanged. `req` omitted = a broadcast to every SSE client.
   */
  function pairingView(req?: Request): PairingSession {
    if (pairingMode() !== 'TELEGRAM' || (req && callerHasSession(req))) return pairingSession;
    return { ...pairingSession, code: '', telegramUserId: null, telegramChatTitle: '' };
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
    /** How the default entry size was derived (a spoken amount overrides it in the draft). */
    sizing: RecordSizing;
    /** Second opinion for the direction this draft actually takes; null unless it is an entry. */
    secondOpinion: SecondOpinion | null;
    /** Trust Wallet payments only: the USD value the cap was checked against, and the balance evidence. */
    trustPay: { usdValue: number; usdPx: number; walletPayment: WalletPaymentCheck } | null;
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
    opts: DraftOptions,
  ): Promise<SmartDraft | null> {
    if (draftId === 'voice') {
      // `opts.notionalUsd` (the sized default) only applies when no amount was spoken.
      return compileVoiceCommand(transcript, rebuilt.signal, rebuilt.hyperliquid, rebuilt.polymarket, rebuilt.gramWallet, { ...opts, hlByCoin });
    }
    return rebuilt.smartDrafts.find((d) => d.id === draftId) ?? null;
  }

  /**
   * Second opinion for the direction an entry draft actually takes (a spoken "short eth" on a
   * LONG call fades the caller). Null for closes, paper bets, payments and replies.
   */
  function opinionForDraft(
    rebuilt: HydratedSignal,
    draft: SmartDraft,
    hlByCoin: Partial<Record<GlintCoin, HyperliquidContext>>,
  ): SecondOpinion | null {
    const o = draft.orderSpec;
    if (draft.actionType !== 'HL_ORDER_AND_TG_REPLY' || !o) return null;
    const direction = o.isBuy ? 'LONG' : 'SHORT';
    const signalCoin = rebuilt.signal.detectedTicker;
    if (o.coin === signalCoin) return opinionForSignal(rebuilt, direction);
    // Voice entry on another coin than the card ("long sol 200" on an ETH call): only that coin's
    // own market data and position are evidence. The caller made no call on it and the card's
    // Polymarket market is about the card's coin, so both are reported as not applicable.
    const otherHl = hlByCoin[o.coin];
    const opinion = buildSecondOpinion({
      coin: o.coin,
      direction,
      trackRecord: null,
      hl: otherHl
        ? opinionHl(otherHl)
        : {
            liveSource: false,
            fundingRateBp: 0,
            change24hPct: 0,
            openPosition: { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 0, side: 'FLAT' },
            positionStatus: 'UNAVAILABLE',
          },
      poly: { liveSource: false, yesPriceCents: 0, question: '' },
      callerDirection: 'NEUTRAL',
    });
    return {
      ...opinion,
      factors: opinion.factors.map((f) =>
        f.id === 'CALLER'
          ? { ...f, short: `no ${o.coin} call`, detail: `The caller's message was about ${signalCoin}, so their record says nothing about a ${o.coin} ${direction}.` }
          : f.id === 'ODDS'
            ? { ...f, detail: `The Polymarket market on this card is about ${signalCoin}, not ${o.coin}.` }
            : f,
      ),
    };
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
    const meta = metaOf(stored);
    const [hlSignal, poly, track] = await Promise.all([
      buildHlContext(signalCoin, { fresh: true }),
      buildPolyContext(stored.signal.polymarketQuery || signalCoin, shownMarketOf(stored.signalId ?? signalIdOf(stored.signal))),
      senderSummary(stored.signal.senderHandle, stored.signal.senderId, meta.demo),
    ]);
    const hlByCoin: Partial<Record<GlintCoin, HyperliquidContext>> = {};
    if (targetCoin !== signalCoin) hlByCoin[targetCoin] = await buildHlContext(targetCoin, { fresh: true });
    const gram = buildGramContext(stored.signal, meta.invoice);
    // Same sizing rule as hydration, applied to the record as it is now, so the rebuilt entry
    // carries the size the card shows. Preview and execute both come through here, so the
    // fingerprint the wearer confirmed only stops matching when the size really changed.
    const sizing = sizingFor(track);
    const opts = sizedDraftOptions(sizing);
    let rebuilt = createHydratedSignal(
      { ...stored, hyperliquid: hlSignal, polymarket: poly, gramWallet: gram, trackRecord: track, sizing, hydratedAt: now() },
      opts,
    );
    let draft = await pickDraft(rebuilt, effectiveDraftId, transcript, hlByCoin, opts);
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
        const again = await pickDraft(rebuilt, effectiveDraftId, transcript, hlByCoin, opts);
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

    // 4) TON-denominated payments are capped by their USD value (server-fetched TON mark). A
    //    delisted market's mark is frozen, so it counts as no price, as for ETH / BNB below.
    let gateDraft = draft;
    if (draft.actionType === 'GRAM_TRANSFER_AND_TG_REPLY' && draft.orderSpec && (rebuilt.gramWallet.asset ?? 'USDT') === 'TON') {
      const tonPx = await deps.marketData
        .getAssetContexts(true)
        .then((all) => (all.TON && !all.TON.isDelisted ? all.TON.markPx : 0))
        .catch(() => 0);
      if (!(tonPx > 0)) return apiError(502, 'TON_PRICE_UNAVAILABLE', 'Could not fetch a TON price to check the payment against the USD cap. Nothing was sent.');
      gateDraft = { ...draft, orderSpec: { ...draft.orderSpec, notionalUsd: Math.round(draft.orderSpec.notionalUsd * tonPx * 100) / 100, markPx: tonPx } };
    }

    // 4b) Trust Wallet payments: the USD cap uses 1 for USDC / USDT and the server's own Hyperliquid
    //     testnet mark for ETH / BNB (no mark = refused, never guessed), and the gate gets the
    //     wearer's balance of that token on that chain, read from the chain by this server.
    let trustPay: Prepared['trustPay'] = null;
    if (draft.actionType === 'GRAM_TRANSFER_AND_TG_REPLY' && draft.orderSpec?.venue === 'TRUST_WALLET') {
      const pay = draft.orderSpec.payment;
      if (!pay || !rebuilt.gramWallet.trust) {
        return apiError(409, 'DRAFT_CHANGED', 'This card has no Trust Wallet payment any more. Review it again.');
      }
      const amount = Number(pay.amount);
      if (!(amount > 0) || !Number.isFinite(amount)) return apiError(400, 'BAD_REQUEST', `Invalid payment amount ${pay.amount}`);
      let usdPx = 1;
      if (pay.asset === 'ETH' || pay.asset === 'BNB') {
        const coin = pay.asset;
        usdPx = await deps.marketData
          .getAssetContexts(true)
          .then((all) => (all[coin] && !all[coin].isDelisted ? all[coin].markPx : 0))
          .catch(() => 0);
        if (!(usdPx > 0)) {
          return apiError(502, 'TRUST_PRICE_UNAVAILABLE', `No ${coin} price from Hyperliquid testnet to check the payment against the USD cap. Nothing was sent.`);
        }
      }
      const usdValue = Math.round(amount * usdPx * 100) / 100;
      gateDraft = { ...draft, orderSpec: { ...draft.orderSpec, notionalUsd: usdValue, markPx: usdPx } };
      trustPay = { usdValue, usdPx, walletPayment: await trustPaymentCheck(pay.chain, pay.asset, pay.amount) };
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
      walletPayment: trustPay?.walletPayment ?? null,
    });
    return { stored, rebuilt, draft, serverMark, safety, replayKey, hlCtx, fingerprint, sizing, secondOpinion: opinionForDraft(rebuilt, draft, hlByCoin), trustPay };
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
    const { stored, rebuilt, draft, serverMark, safety, replayKey, hlCtx, trustPay } = prep;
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
    // The gate checked the replay key before prepare's awaits; a twin request may have run since.
    if (replayKeys.has(replayKey)) {
      return { status: 409, json: { ok: false, error: 'DUPLICATE_REPLAY_GUARD', message: 'This exact action was already sent', safety, draft } };
    }
    // One Hyperliquid order per coin at a time: two entries on one coin must never interleave
    // (the auto-close after a rejected TP/SL reads that coin's position).
    const hlCoin = draft.actionType === 'HL_ORDER_AND_TG_REPLY' || draft.actionType === 'HL_CLOSE_AND_TG_REPLY' ? (draft.orderSpec?.coin ?? null) : null;
    if (hlCoin && (hlCoinInflight.has(hlCoin) || closeInflight.has(hlCoin))) {
      return { status: 409, json: { ok: false, error: 'EXECUTION_IN_PROGRESS', message: `A ${hlCoin} order is already running` } };
    }
    inflight.add(signalId);
    if (hlCoin) hlCoinInflight.add(hlCoin);
    replayKeys.add(replayKey);

    const executionId = newExecutionId();
    const order = draft.orderSpec;
    const warnings: string[] = [];
    let hl: HlExecutionDetail | null = null;
    let status: ExecutionReceipt['status'] = 'REPLY_SENT';
    let replyText = draft.telegramReplyText;
    let paper: ExecutionReceipt['paper'] = null;
    let ton: ExecutionReceipt['ton'] = null;
    let trust: ExecutionReceipt['trust'] = null;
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
          const filledSz = 'totalSz' in r && typeof r.totalSz === 'number' && r.totalSz > 0 ? r.totalSz : null;
          if (autoCloseUnprotected && wasFlat && filledSz !== null) {
            // Exactly the filled size, reduce-only, and no other trigger on the coin is cancelled.
            const c = await deps.hl.closePosition(order!.coin, 1, { slippageBps: Math.max(effectiveBounds().maxSlippageBps, 50), size: filledSz, cancelTriggers: false });
            protectionClose = hlDetail(c);
            if (c.status === 'filled') {
              status = 'PROTECTION_FAILED_CLOSED';
              warnings.unshift(`AUTO_CLOSED_UNPROTECTED: TP/SL was rejected, so the entry was closed again (oid ${c.oid ?? '?'})`);
            } else {
              warnings.unshift(`AUTO_CLOSE_FAILED: ${c.error ?? c.status}${c.detail ? `: ${c.detail}` : ''}. Position is unprotected: close it now.`);
            }
          } else {
            warnings.unshift(
              wasFlat && autoCloseUnprotected
                ? 'UNPROTECTED_POSITION: TP/SL rejected and the filled size is unknown, so it was not auto-closed. Close it now.'
                : wasFlat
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
      } else if (draft.actionType === 'GRAM_TRANSFER_AND_TG_REPLY' && order?.venue === 'TRUST_WALLET') {
        // Trust Wallet: build the documented send link again from the confirmed payment. Nothing
        // is sent from here; the transfer only happens if the wearer signs it in Trust Wallet.
        const pay = order.payment!;
        const tctx = rebuilt.gramWallet.trust!;
        const fromMessage = trustRecipientEnv ? null : findEvmAddressInText(stored.signal.rawText).address;
        const recipient = trustRecipientEnv ?? fromMessage;
        if (!recipient) {
          replayKeys.delete(replayKey);
          return {
            status: 409,
            json: { ok: false, error: 'TRUST_RECIPIENT_MISSING', message: 'No EVM recipient address: set GLINT_TRUST_RECIPIENT_ADDRESS or include a 0x address in the message', safety, draft },
          };
        }
        const links = buildTrustSendLinks({ chain: pay.chain, asset: pay.asset, address: recipient, amount: pay.amount });
        if (!links.ok) {
          replayKeys.delete(replayKey);
          return { status: 422, json: { ok: false, error: 'TRUST_LINK_INVALID', message: links.error, safety, draft } };
        }
        let dmDelivered = false;
        if (!paperPayments && telegram && !pairingSession.demo && pairingSession.telegramUserId) {
          const dm = await telegram.sendReply(pairingSession.telegramUserId, `Glint payment link (Trust Wallet): ${links.hudLine}\n${links.trustLink}`);
          dmDelivered = dm.ok;
          if (!dm.ok) warnings.push(`Trust Wallet link DM failed: ${dm.error}`);
        }
        const check = trustPay?.walletPayment ?? null;
        trust = {
          chain: links.chain,
          chainLabel: links.chainLabel,
          asset: links.asset,
          assetId: links.assetId,
          amount: links.amount,
          usdValue: trustPay?.usdValue ?? 0,
          recipientAddress: links.address,
          recipientSource: trustRecipientEnv ? 'CONFIG' : 'MESSAGE',
          chainAssumed: tctx.chainAssumed,
          trustLink: paperPayments ? '' : links.trustLink,
          trustUri: paperPayments ? '' : links.trustUri,
          hudLine: links.hudLine,
          balanceChecked: check && check.balanceText !== null ? `${check.balanceText} ${check.asset}` : null,
          dmDelivered,
          note: paperPayments
            ? 'PAPER ONLY: the payment was checked and logged; no wallet link was built or sent and nothing moved on any chain.'
            : 'Non-custodial: the transfer only happens when you sign it in Trust Wallet. Glint never holds a key or sends a transaction.',
        };
        warnings.push(...links.warnings);
        if (!trustRecipientEnv) warnings.push(`RECIPIENT_FROM_MESSAGE: the address came from the Telegram message (${shortEvmAddress(links.address)})${paperPayments ? '.' : '; check it before signing.'}`);
        if (tctx.chainAssumed) {
          warnings.push(
            paperPayments
              ? `CHAIN_ASSUMED: the message named no chain, so the paper payment was logged on ${links.chainLabel}.`
              : `CHAIN_ASSUMED: the message named no chain, so the link pays on ${links.chainLabel}; check it before signing.`
          );
        }
        if (check && check.balanceUnits === null) warnings.push(`BALANCE_NOT_CHECKED: ${check.unknownReason ?? 'balance unavailable'}`);
        status = paperPayments ? 'PAPER_LOGGED' : 'LINK_READY';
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
        if (!paperPayments && telegram && !pairingSession.demo && pairingSession.telegramUserId) {
          const dm = await telegram.sendReply(pairingSession.telegramUserId, `Glint payment link: ${links.hudLine}\n${links.tonkeeperUrl}`);
          dmDelivered = dm.ok;
          if (!dm.ok) warnings.push(`TON link DM failed: ${dm.error}`);
        }
        ton = {
          asset,
          amount: order!.notionalUsd,
          recipientAddress: links.address,
          tonUri: paperPayments ? '' : links.tonUri,
          tonkeeperUrl: paperPayments ? '' : links.tonkeeperUrl,
          hudLine: links.hudLine,
          dmDelivered,
          note: paperPayments
            ? 'PAPER ONLY: the payment was checked and logged; no wallet link was built or sent and nothing moved on any chain.'
            : 'Non-custodial: the transfer only happens when you sign it in your own TON wallet.',
        };
        warnings.push(...links.warnings);
        if (!tonRecipientEnv) warnings.push(`RECIPIENT_FROM_MESSAGE: the address came from the Telegram message (${links.hudLine})${paperPayments ? '.' : '; check it before signing.'}`);
        status = paperPayments ? 'PAPER_LOGGED' : 'LINK_READY';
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
        ...(trust ? { trust } : {}),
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
      rememberActedCall(stored, draft, receipt);
      void refreshSignal(signalId);
      return { status: 200, json: { ok: true, receipt } };
    } finally {
      inflight.delete(signalId);
      if (hlCoin) hlCoinInflight.delete(hlCoin);
    }
  }

  /* ------------------------------ acted calls --------------------------- */

  /**
   * Remembers an execution so the wearer can be told how the call went once it is graded. Only a
   * real Telegram call (never a demo or manual signal) with a direction, and only when something
   * was actually taken: a filled or resting Hyperliquid entry on the call's coin that is still
   * there (not one the server closed again), or a Polymarket paper trade.
   */
  function rememberActedCall(stored: HydratedSignal, draft: SmartDraft, receipt: ExecutionReceipt): void {
    try {
      if (!deps.trackRecord) return;
      if (stored.source !== 'LIVE_TELEGRAM' || stored.demo) return;
      const direction = stored.signal.detectedDirection;
      const coin = stored.signal.detectedTicker;
      if ((direction !== 'LONG' && direction !== 'SHORT') || !coin) return;
      const order = draft.orderSpec;
      const hlEntry =
        draft.actionType === 'HL_ORDER_AND_TG_REPLY' &&
        receipt.hlExecutedLiveTestnet &&
        receipt.status !== 'PROTECTION_FAILED_CLOSED' &&
        order?.coin === coin;
      const paperTrade = draft.actionType === 'POLY_PAPER_AND_TG_REPLY' && receipt.status === 'PAPER_LOGGED';
      if (!hlEntry && !paperTrade) return;
      actedCalls.add({
        executionId: receipt.executionId,
        signalId: receipt.signalId,
        chatId: String(stored.signal.chatId),
        messageId: stored.signal.messageId,
        sender: stored.signal.senderHandle,
        coin,
        direction,
        sameSide: hlEntry && order?.isBuy === (direction === 'LONG'),
        actedAt: receipt.timestamp,
      });
    } catch (err) {
      log(`[call-outcome] could not remember execution: ${(err as Error).message}`);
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

  /* ------------------------------ alert DMs ------------------------------ */

  function alertDmAttemptsInWindow(): number {
    const cutoff = now() - ALERT_DM_LIMIT.windowMs;
    while (alertDmLog.length && alertDmLog[0].at <= cutoff) alertDmLog.shift();
    return alertDmLog.length;
  }

  /**
   * Can an alert message be sent right now, and to whom? Only to the Telegram user who paired the
   * glasses: never in demo pairing (there is no Telegram user), never to any other chat.
   */
  function alertDmGate(): { enabled: boolean; chatId: number | null; reason: AlertDmSkipReason | null } {
    const settingOn = deps.settings.get().settings.alerts?.telegramDm !== false;
    const enabled = alertDmOperator && settingOn;
    const blocked = (reason: AlertDmSkipReason) => ({ enabled, chatId: null, reason });
    if (!alertDmOperator) return blocked('OPERATOR_OFF');
    if (!settingOn) return blocked('SETTING_OFF');
    if (!telegram) return blocked('NO_TELEGRAM_BOT');
    if (telegram.getStatus().state === 'unauthorized') return blocked('BOT_UNAUTHORIZED');
    if (!pairingSession.paired) return blocked('NOT_PAIRED');
    if (pairingSession.demo || pairingSession.source !== 'TELEGRAM') return blocked('DEMO_PAIRING');
    const userId = pairingSession.telegramUserId;
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) return blocked('NO_TELEGRAM_USER');
    if (!ownerIds.includes(userId)) return blocked('NOT_OWNER');
    if (alertDmAttemptsInWindow() >= ALERT_DM_LIMIT.max) return blocked('RATE_LIMITED');
    return { enabled, chatId: userId, reason: null };
  }

  /**
   * Decides (synchronously, so the realtime event can carry it) whether one alert gets a Telegram
   * message. When it does, the slot in the rate window and the alert id are taken here.
   */
  function planAlertDm(key: string, urgent: boolean): { dm: AlertTelegramDm; chatId: number | null; slot: { at: number; delivered: boolean | null } | null } {
    const skip = (skippedReason: AlertDmSkipReason) => ({ dm: { attempted: false, delivered: null, error: null, skippedReason }, chatId: null, slot: null });
    if (!urgent) return skip('NOT_URGENT');
    if (alertDmSentIds.has(key)) return skip('DUPLICATE');
    const gate = alertDmGate();
    if (gate.chatId === null) {
      if (gate.reason === 'RATE_LIMITED') alertDmSuppressed += 1;
      return skip(gate.reason ?? 'NO_TELEGRAM_BOT');
    }
    alertDmSentIds.add(key);
    if (alertDmSentIds.size > ALERT_DM_REMEMBERED_IDS) alertDmSentIds.delete(alertDmSentIds.values().next().value as string);
    const slot = { at: now(), delivered: null as boolean | null };
    alertDmLog.push(slot);
    return { dm: { attempted: true, delivered: null, error: null, skippedReason: null }, chatId: gate.chatId, slot };
  }

  /**
   * Sends one planned message to the paired owner and returns what happened. Never throws: a
   * Telegram failure is a reported outcome. Null when the plan holds no slot (nothing to send).
   */
  async function sendPlannedDm(label: string, id: string, plan: ReturnType<typeof planAlertDm>, text: string): Promise<AlertTelegramDm | null> {
    if (plan.chatId === null || !plan.slot) return null;
    let delivered = false;
    let error: string | null = null;
    try {
      const r = await telegram!.sendReply(plan.chatId, text);
      delivered = r.ok;
      if (!r.ok) error = r.error;
    } catch (err) {
      error = (err as Error)?.message || 'Telegram send failed';
    }
    try {
      if (error !== null) {
        // Never the bot token, whatever the transport put in its message.
        error = asciiLine(botToken ? error.split(botToken).join('[token]') : error).slice(0, 200) || 'Telegram send failed';
        alertDmLastError = error;
        log(`[alert-dm] ${label} ${id}: send failed: ${error}`);
      }
      plan.slot.delivered = delivered;
    } catch {
      /* reporting must not break the loop either */
    }
    return { attempted: true, delivered, error, skippedReason: null };
  }

  /**
   * Sends one planned alert message and records the outcome on `holder` (the object already pushed
   * to the glasses) and in an `alert_dm` event. Never throws: a Telegram failure is a reported
   * outcome, not an error of the alert loop.
   */
  async function deliverAlertDm(
    source: AlertDmResultEvent['source'],
    alertId: string,
    holder: { telegramDm?: AlertTelegramDm },
    plan: ReturnType<typeof planAlertDm>,
    text: string,
  ): Promise<void> {
    const dm = await sendPlannedDm(source, alertId, plan, text);
    if (!dm) return;
    try {
      holder.telegramDm = dm;
      const result: AlertDmResultEvent = { source, alertId, telegramDm: holder.telegramDm };
      broadcast('alert_dm', result);
    } catch {
      /* reporting must not break the loop either */
    }
  }

  /* ------------------------------ call outcomes ------------------------- */

  /**
   * "How did it go?": for every acted-on call the track record has graded since the last check,
   * push one `call_outcome` event and, through the alert-message gate (same on/off settings, same
   * owner check, same rate cap), one Telegram message to the paired owner. Exactly once per
   * execution: the entry leaves the waiting list in the same write that stores its outcome.
   *
   * movePct is the market's move over the horizon from the call time (see the honesty rule above
   * callOutcomeHudLine). It is not the wearer's PnL and no text here presents it as one.
   */
  async function runCallOutcomesOnce(): Promise<CallOutcomeEvent[]> {
    if (callOutcomesRunning) return [];
    callOutcomesRunning = true;
    const emitted: CallOutcomeEvent[] = [];
    const dmSends: Array<Promise<unknown>> = [];
    try {
      const dropped = actedCalls.prune(now());
      if (dropped > 0) log(`[call-outcome] dropped ${dropped} acted call(s) that were not graded within 48 hours`);
      const tr = deps.trackRecord;
      if (!tr) return emitted;
      for (const acted of actedCalls.pending()) {
        const call = await tr.getCall(acted.chatId, acted.messageId);
        if (!call) continue; // not recorded (yet): wait, the 48-hour limit cleans up
        if (call.status === 'UNRESOLVABLE') {
          // No candles for this call: there will never be a grade, so there is nothing to report.
          actedCalls.remove(acted.executionId);
          continue;
        }
        if (call.status !== 'RESOLVED' || (call.outcome !== 'GREEN' && call.outcome !== 'RED')) continue;
        const move = signedMovePct(call.direction, call.entryPx, call.horizonPx);
        if (move === null) continue;
        const record = await tr.getSenderSummary(call.sender, { resolveFirst: false, senderId: call.senderId });
        const texts = {
          coin: call.coin,
          direction: call.direction,
          sender: record.sender,
          movePct: Math.round(move * 100) / 100,
          horizonHours: call.horizonHours,
          // The stored grade decides the side wording too: it must describe the graded call.
          sameSide: acted.sameSide && acted.direction === call.direction && acted.coin === call.coin,
        };
        const event: CallOutcomeEvent = {
          executionId: acted.executionId,
          signalId: acted.signalId,
          sender: record.sender,
          coin: call.coin,
          direction: call.direction,
          movePct: texts.movePct,
          outcome: call.outcome,
          horizonHours: call.horizonHours,
          callerLabel: record.hudLabel,
          hudLine: callOutcomeHudLine(texts),
          at: now(),
        };
        if (!actedCalls.complete(event)) continue;
        emitted.push(event);
        broadcast('call_outcome', event);
        // A result is not urgent; `true` only says "this one is meant to be messaged". Every other
        // gate applies: operator switch, the wearer's setting, Telegram pairing, owner, rate cap.
        const plan = planAlertDm(`call_outcome:${acted.executionId}`, true);
        if (plan.chatId === null) {
          log(`[call-outcome] ${acted.executionId}: no Telegram message (${plan.dm.skippedReason ?? 'not available'})`);
        } else {
          dmSends.push(sendPlannedDm('call_outcome', acted.executionId, plan, callOutcomeDmText({ ...texts, outcome: call.outcome }, record)));
        }
      }
    } catch (err) {
      log(`[call-outcome] check failed: ${(err as Error).message}`);
    } finally {
      await Promise.all(dmSends);
      callOutcomesRunning = false;
    }
    return emitted;
  }

  async function runGuardianOnce(): Promise<GuardianAlert[]> {
    if (!accountAddress || !deps.settings.get().settings.guardian.enabled) return [];
    const dmSends: Array<Promise<void>> = [];
    let emitted: GuardianAlert[] = [];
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
        const alertId = `g_${t}_${a.suggestedAction.coin}_${a.kind}`;
        // One message per emitted alert: the guardian's own cooldown / hysteresis decides how often.
        const plan = planAlertDm(`guardian:${alertId}`, isUrgentAlert(a));
        const withId = { ...a, alertId, resolved: false, telegramDm: plan.dm };
        guardianAlerts.unshift(withId);
        // The glasses first; the Telegram message is sent after and can never hold this up.
        broadcast('guardian', withId);
        if (plan.chatId !== null) {
          const position = positions.find((p) => p.coin === a.suggestedAction.coin);
          dmSends.push(deliverAlertDm('guardian', alertId, withId, plan, guardianAlertDmText(a, position)));
        }
      }
      if (guardianAlerts.length > 50) guardianAlerts.length = 50;
      emitted = alerts;
    } catch (err) {
      guardianLastError = (err as Error).message;
      guardianLastPollAt = now();
      return [];
    }
    await Promise.allSettled(dmSends);
    return emitted;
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
    // An unpaired caller is refused before the per-coin lock, so an anonymous request can never
    // hold the lock while the owner's own close or entry waits. (The gate checks pairing again.)
    if (!gatePairing.paired) {
      return { status: 400, json: { ok: false, error: 'PAIRING_SESSION_ACTIVE', message: 'RISK BLOCK: PAIRING_SESSION_ACTIVE (Unpaired; complete 6-digit Telegram pairing first)' } };
    }
    // One close per coin at a time: a double tap must not close 75% or race two full closes.
    if (closeInflight.has(coin) || hlCoinInflight.has(coin)) {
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

  /* ------------------------------ wallet -------------------------------- */

  /** TON balance of the wearer's own wallet. The USD value uses the HL testnet TON mark, or stays null. */
  async function readTonBalance(): Promise<WalletTon> {
    try {
      const tonPx = tonBalance.configured
        ? await deps.marketData
            .getAssetContexts()
            .then((all) => all.TON?.markPx ?? 0)
            .catch(() => 0)
        : 0;
      return await tonBalance.getBalance(tonPx > 0 ? tonPx : null);
    } catch (err) {
      // The reader reports its own failures as UNAVAILABLE; this only guards an injected one.
      return { status: 'UNAVAILABLE', address: null, balanceTon: null, usdValue: null, error: (err as Error).message };
    }
  }

  /** ETH / BNB marks for the Trust Wallet USD values: the Hyperliquid testnet marks, or null. */
  async function trustMarks(): Promise<TrustNativeMarks> {
    const all = await deps.marketData.getAssetContexts().catch(() => ({}) as Record<string, { markPx: number; isDelisted?: boolean }>);
    const px = (coin: string) => {
      const c = all[coin];
      return c && !c.isDelisted && c.markPx > 0 ? c.markPx : null;
    };
    return { ETH: px('ETH'), BNB: px('BNB') };
  }

  /** The wearer's Trust Wallet read (cached 30 s by the reader). Never throws. */
  async function readTrust(marks?: TrustNativeMarks): Promise<TrustWalletRead> {
    let r: TrustWalletRead;
    try {
      r = await trustWallet.read(marks ?? (trustWallet.configured ? await trustMarks() : { ETH: null, BNB: null }));
    } catch (err) {
      // The reader reports its own failures per chain; this only guards an injected one.
      r = { status: 'UNAVAILABLE', address: trustWallet.address, chains: [], error: (err as Error).message };
    }
    trustLastRead = { ...r, at: now() };
    return r;
  }

  /**
   * Balance evidence for the payment-only safety check: the wearer's LIVE balance of `asset` on
   * `chain`, compared in base units with the decimals the contract returned. Unknown = null + why.
   */
  async function trustPaymentCheck(chain: TrustChainId, asset: TrustAssetSymbol, amountText: string): Promise<WalletPaymentCheck> {
    const info = TRUST_CHAINS[chain];
    const known = trustAsset(chain, asset);
    const unknown = (reason: string): WalletPaymentCheck => {
      let amountUnits = 0n;
      try {
        amountUnits = amountToUnits(amountText, known?.decimals ?? 18);
      } catch {
        /* the link build reports a bad amount itself */
      }
      return { asset, chainLabel: info.label, amountText, amountUnits, balanceUnits: null, balanceText: null, unknownReason: reason };
    };
    if (!trustWallet.configured) return unknown('GLINT_TRUST_WALLET_ADDRESS not set');
    const read = await readTrust({ ETH: null, BNB: null });
    if (read.status === 'UNAVAILABLE' && read.chains.length === 0) return unknown(read.error ?? 'Trust Wallet read unavailable');
    const c = read.chains.find((x) => x.chain === chain);
    if (!c || c.status !== 'LIVE') return unknown(`${info.label} RPC unavailable${c?.error ? `: ${c.error}` : ''}`);
    const h = c.holdings.find((x) => x.asset === asset);
    if (!h) return unknown(`${asset} balance could not be read on ${info.label}`);
    let amountUnits: bigint;
    try {
      amountUnits = amountToUnits(amountText, h.decimals);
    } catch (err) {
      return unknown((err as Error).message);
    }
    const balanceUnits = BigInt(h.balanceUnits);
    return {
      asset,
      chainLabel: info.label,
      amountText,
      amountUnits,
      balanceUnits,
      balanceText: unitsText(balanceUnits, h.decimals),
      unknownReason: null,
    };
  }

  /**
   * One incoming-payment check: per chain that was LIVE in this read AND the previous one, every
   * stablecoin whose base-unit balance went up is one `wallet_received` (glasses first, then the
   * alert Telegram message through the usual gate and cap). The first read after start only sets
   * the baseline; an UNAVAILABLE chain drops out of the baseline, so it never fires on recovery.
   */
  async function runWalletWatchOnce(): Promise<WalletReceivedEvent[]> {
    if (!trustWallet.configured || !trustWallet.address || walletWatchRunning) return [];
    walletWatchRunning = true;
    const dmSends: Array<Promise<void>> = [];
    const emitted: WalletReceivedEvent[] = [];
    try {
      const read = await readTrust({ ETH: null, BNB: null });
      walletWatchLastAt = now();
      walletWatchLastError = read.error;
      const next: NonNullable<typeof walletWatchPrev> = new Map();
      for (const c of read.chains) {
        if (c.status !== 'LIVE') continue;
        const units: Partial<Record<'USDC' | 'USDT', { units: bigint; decimals: number }>> = {};
        for (const h of c.holdings) {
          if (h.asset === 'USDC' || h.asset === 'USDT') units[h.asset] = { units: BigInt(h.balanceUnits), decimals: h.decimals };
        }
        const prev = walletWatchPrev?.get(c.chain);
        // A lagging RPC node can answer from an older block: skip that read and keep the newer
        // baseline, or a spend would come back as a "received" payment.
        if (prev && prev.blockNumber != null && c.blockNumber != null && c.blockNumber < prev.blockNumber) {
          next.set(c.chain, prev);
          continue;
        }
        next.set(c.chain, { blockNumber: c.blockNumber, units });
        if (!prev) continue;
        for (const asset of ['USDC', 'USDT'] as const) {
          const a = prev.units[asset];
          const b = units[asset];
          if (!a || !b || a.decimals !== b.decimals || b.units <= a.units) continue;
          const amount = Number(unitsText(b.units - a.units, b.decimals));
          const newBalance = Number(unitsText(b.units, b.decimals));
          const ev: WalletReceivedEvent = {
            id: `wr_${c.chain}_${asset}_${b.units.toString()}`,
            chain: c.chain,
            chainLabel: c.label,
            asset,
            amount,
            newBalance,
            at: now(),
            hudLine: receivedHudLine(amount, asset, c.chain),
          };
          const plan = planAlertDm(`wallet:${ev.id}`, true);
          ev.telegramDm = plan.dm;
          walletReceived.unshift(ev);
          if (walletReceived.length > WALLET_RECEIVED_KEEP) walletReceived.length = WALLET_RECEIVED_KEEP;
          emitted.push(ev);
          // The glasses first; the Telegram message is sent after and can never hold this up.
          broadcast('wallet_received', ev);
          if (plan.chatId !== null) dmSends.push(deliverAlertDm('wallet_received', ev.id, ev, plan, walletReceivedDmText(ev, trustWallet.address, c.blockNumber)));
        }
      }
      walletWatchPrev = next;
    } catch (err) {
      walletWatchLastError = (err as Error).message;
    } finally {
      walletWatchRunning = false;
    }
    await Promise.allSettled(dmSends);
    return emitted;
  }

  /**
   * Wallet glance: the account's clearinghouseState + mids, read on this request, and the TON
   * balance. Never throws: a failed upstream is a status inside the view (UNAVAILABLE), not a 5xx.
   */
  async function walletView(): Promise<WalletView> {
    const dangerPct = deps.settings.get().settings.guardian.liqDistancePct;
    if (!accountAddress) {
      const [ton, trust] = await Promise.all([readTonBalance(), readTrust()]);
      return buildWalletView({ account: null, state: null, mids: {}, ton, trust, received: walletReceived, dangerPct, now: now() });
    }
    const [stateR, midsR, ton, trust] = await Promise.all([
      deps.marketData.getClearinghouseState(accountAddress, true).then(
        (state) => ({ state, error: null as string | null }),
        (err: Error) => ({ state: null, error: err.message }),
      ),
      deps.marketData.getMids().then(
        (mids) => ({ mids, error: null as string | null }),
        (err: Error) => ({ mids: {} as Record<string, number>, error: err.message }),
      ),
      readTonBalance(),
      readTrust(),
    ]);
    return buildWalletView({
      account: accountAddress,
      state: stateR.state,
      mids: midsR.mids,
      ton,
      trust,
      received: walletReceived,
      dangerPct,
      now: now(),
      // Without the state there is no view (UNAVAILABLE). Without mids the view stays LIVE and the
      // marks fall back to positionValue / size, which the error text says.
      error: stateR.error ?? (midsR.error ? `Live marks unavailable (${midsR.error}): marks derived from position value` : null),
    });
  }

  /* ------------------------------ assistant ----------------------------- */

  function assistantSignalRow(h: HydratedSignal): AssistantSignalRow {
    const live = h.hyperliquid.liveSource && h.hyperliquid.markPx > 0;
    return {
      signalId: h.signalId ?? signalIdOf(h.signal),
      sender: h.signal.senderHandle,
      chatTitle: h.signal.chatTitle,
      text: h.signal.distilledText,
      coin: h.signal.detectedTicker,
      direction: h.signal.detectedDirection,
      ageMinutes: Math.max(0, Math.round((now() - h.signal.timestamp) / 60_000)),
      demo: Boolean(h.demo),
      callerRecord: h.trackRecord?.hudLabel ?? null,
      secondOpinion: h.secondOpinion?.hudLine ?? null,
      markPx: live ? h.hyperliquid.markPx : null,
      change24hPct: live ? h.hyperliquid.change24hPct : null,
    };
  }

  function rowLimit(limit: number, max: number): number {
    const n = Math.floor(Number(limit));
    return Number.isFinite(n) ? Math.max(1, Math.min(max, n)) : 1;
  }

  /**
   * Everything the assistant can see. Every method only READS this server's stores or a public
   * read API; there is deliberately no method that places, closes, cancels or sends anything.
   */
  const assistantData: AssistantDataPort = {
    getWallet: () => walletView(),
    async getSignals(limit) {
      return signals.slice(0, rowLimit(limit, MAX_SIGNALS)).map(assistantSignalRow);
    },
    async getSignalCounts() {
      const demo = signals.filter((h) => Boolean(h.demo)).length;
      return { total: signals.length, live: signals.length - demo, demo };
    },
    async getSenderRecord(handle) {
      if (!deps.trackRecord) return null;
      const summary = await deps.trackRecord.getSenderSummary(handle, { resolveFirst: false });
      // A sender the store has never seen has no record: null, not a row of zeros.
      return summary.total + summary.pending > 0 ? summary : null;
    },
    async getMarket(coin) {
      const c = await deps.marketData.getCoinContext(coin).catch(() => null);
      return c ? { coin, markPx: c.markPx, change24hPct: c.change24hPct, fundingRateBp: c.fundingRateBp, network: 'HYPERLIQUID_TESTNET' } : null;
    },
    async getPolymarket(query) {
      const r = await fetchPolymarket(query);
      return r.ok ? { question: r.odds.question, yesPriceCents: r.odds.yesPriceCents, delta1hCents: r.odds.delta1hCents, url: r.odds.url } : null;
    },
    async getDigest() {
      const d = summarizeDigest(digest);
      return { totalCount: d.totalCount, chats: d.chats.map((c) => ({ chatTitle: c.chatTitle, count: c.count, hudLine: c.hudLine })) };
    },
    async getPriceAlerts() {
      return priceAlerts.list();
    },
    async getExecutions(limit) {
      return executions.slice(0, rowLimit(limit, MAX_EXECUTIONS)).map((r) => ({
        at: r.timestamp,
        coin: r.coin,
        side: r.sideLabel,
        notionalUsd: r.notionalUsd,
        status: r.status,
        fillPx: r.fillPx,
      }));
    },
    async getChatMessages(chatId, limit) {
      return (chatHistory.get(String(chatId)) ?? []).slice(-rowLimit(limit, CHAT_HISTORY_LIMIT)).map((m) => ({ ...m }));
    },
  };

  /** Without an injected factory: an empty env, i.e. the deterministic RULES provider. */
  const assistant: Assistant = deps.createAssistant
    ? deps.createAssistant(assistantData)
    : createDefaultAssistant({ env: {}, data: assistantData, now, log });

  /* ------------------------------ price alerts -------------------------- */

  function broadcastAlerts(): void {
    broadcast('alerts', { alerts: priceAlerts.list() });
  }

  /**
   * One check of the wearer's price alerts against the testnet mids fetched right now. Does
   * nothing (and fetches nothing) while no alert is active. If the mids call fails, nothing can
   * trigger on this tick, but expiry is still applied.
   */
  async function runPriceAlertsOnce(): Promise<PriceAlertEvent[]> {
    if (priceAlerts.active().length === 0) return [];
    let mids: Record<string, number> = {};
    try {
      mids = await deps.marketData.getMids();
      priceAlertsLastError = null;
    } catch (err) {
      priceAlertsLastError = (err as Error).message;
    }
    priceAlertsLastCheckAt = now();
    const activeBefore = priceAlerts.active().length;
    const dmSends: Array<Promise<void>> = [];
    const events = priceAlerts.tick(mids).map((e): PriceAlertEvent => {
      // A price alert fires once, so its id is the message id: one message per alert.
      const plan = planAlertDm(`price:${e.alert.id}`, true);
      const out: PriceAlertEvent = { ...e, telegramDm: plan.dm };
      // The glasses first; the Telegram message is sent after and can never hold this up.
      broadcast('price_alert', out);
      if (plan.chatId !== null) dmSends.push(deliverAlertDm('price_alert', e.alert.id, out, plan, priceAlertDmText(e)));
      return out;
    });
    if (events.length > 0 || priceAlerts.active().length !== activeBefore) broadcastAlerts();
    await Promise.allSettled(dmSends);
    return events;
  }

  /** Optional signalId in a request body: null when absent, undefined when present but unusable. */
  function optionalSignalId(raw: unknown): string | null | undefined {
    if (raw === undefined || raw === null || raw === '') return null;
    return typeof raw === 'string' && raw.length <= 80 ? raw : undefined;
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
  app.disable('x-powered-by');
  // Numeric Telegram user ids stay on the server (see clientJsonReplacer): every res.json and
  // every SSE event drops them.
  app.set('json replacer', clientJsonReplacer);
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
    // `configured` = a language model is selected; RULES means answers are deterministic.
    const assistantHealth = { provider: assistant.provider, model: assistant.model, configured: assistant.provider !== 'RULES' };
    const tonWalletHealth = { configured: tonBalance.configured };
    if (req.query.probe === '1' && trustWallet.configured) await readTrust();
    const trustChains: Record<string, string> = {};
    for (const c of trustLastRead?.chains ?? []) trustChains[c.chain] = c.status;
    const trustWalletHealth = {
      configured: trustWallet.configured,
      // The last read's status; NOT_READ until the wallet, the watch or ?probe=1 has read it.
      status: !trustWallet.configured ? 'NOT_CONFIGURED' : (trustLastRead?.status ?? 'NOT_READ'),
      chains: trustChains,
      lastReadAt: trustLastRead?.at ?? null,
      lastError: trustLastRead?.error ?? null,
      recipientConfigured: Boolean(trustRecipientEnv),
      recipientError: trustRecipientCheck.error,
      watch: { lastCheckAt: walletWatchLastAt, lastError: walletWatchLastError, received: walletReceived.length },
    };
    const priceAlertsHealth = {
      active: priceAlerts.active().length,
      pollMs: guardianPollMs,
      lastCheckAt: priceAlertsLastCheckAt,
      lastError: priceAlertsLastError,
    };
    const dmGate = alertDmGate();
    const dmAttempts = alertDmAttemptsInWindow();
    const alertDmHealth = {
      // Operator switch AND the wearer's setting.
      enabled: dmGate.enabled,
      // True only when an alert firing right now would be sent as a Telegram message.
      available: dmGate.chatId !== null,
      reason: dmGate.reason,
      // Messages Telegram accepted / handed to Telegram in the rolling window (the cap counts attempts).
      sentLast10Min: alertDmLog.filter((s) => s.delivered === true).length,
      attemptedLast10Min: dmAttempts,
      maxPer10Min: ALERT_DM_LIMIT.max,
      // Alerts that got no message because the cap was reached, since the server started.
      suppressed: alertDmSuppressed,
      lastError: alertDmLastError,
    };
    res.json({
      ok: true,
      service: 'glint-g2-backend',
      demoMode: demoSeed,
      pairingMode: pairingMode(),
      alertDm: alertDmHealth,
      assistant: assistantHealth,
      tonWallet: tonWalletHealth,
      trustWallet: trustWalletHealth,
      priceAlerts: priceAlertsHealth,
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
          state: integrationState(md.lastOkAt, md.lastErrorAt, t, 60_000),
          lastOkAt: md.lastOkAt,
          // An error a later request recovered from is history: only lastErrorAt keeps it.
          lastError: integrationState(md.lastOkAt, md.lastErrorAt, t, Infinity) === 'ERROR' ? md.lastError : null,
          lastErrorAt: md.lastErrorAt,
        },
        polymarket: {
          configured: true,
          // LIVE / IDLE / ERROR: IDLE only means no lookup in the last 120 s.
          state: integrationState(polyStatus.lastOkAt, polyStatus.lastErrorAt, t, 120_000),
          // Kept for older clients: true when the last request succeeded.
          live: polyStatus.lastOkAt !== null && (polyStatus.lastErrorAt === null || polyStatus.lastOkAt >= polyStatus.lastErrorAt),
          lastOkAt: polyStatus.lastOkAt,
          lastError: polyStatus.lastError,
          lastErrorAt: polyStatus.lastErrorAt,
          mode: 'read-only odds; trades are PAPER',
        },
        stt: {
          configured: configuredEngines(env).length > 0,
          engines: configuredEngines(env).map((e) => e.engine),
        },
        ton: { recipientConfigured: Boolean(tonRecipientEnv) },
        // Same objects as the top-level keys, listed with the other integrations too.
        assistant: assistantHealth,
        tonWallet: tonWalletHealth,
        trustWallet: trustWalletHealth,
        priceAlerts: priceAlertsHealth,
        trackRecord: { enabled: Boolean(deps.trackRecord), filePath: deps.trackRecord?.filePath ?? null },
        guardian: {
          enabled: Boolean(accountAddress) && deps.settings.get().settings.guardian.enabled,
          pollMs: guardianPollMs,
          lastPollAt: guardianLastPollAt,
          lastError: guardianLastError,
        },
      },
      limits: { ceilings, effective: effectiveBounds(), orderProtection: deps.settings.get().orderProtection },
      sizing: { byRecord: sizingEnabled(), operatorEnabled: sizeByRecordOperator, baseNotionalUsd: baseNotionalUsd() },
      pairing: pairingView(req),
      sessionValid: callerHasSession(req),
      signalCount: signals.length,
      liveSignalCount: signals.filter((s) => s.source === 'LIVE_TELEGRAM').length,
      executionCount: executions.length,
      // Graded calls the wearer acted on (GET /api/outcomes), and executions still waiting for a grade.
      outcomeCount: actedCalls.outcomes().length,
      actedCallsPending: actedCalls.pending().length,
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
    res.write(`event: hello\nid: ${sseSeq}\ndata: ${JSON.stringify({ signalCount: signals.length, pairing: pairingView(req), demoMode: demoSeed })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
  });

  app.get('/api/signals', async (req, res) => {
    if (req.query.refresh !== '0') await refreshAll();
    syncPairingFromManager();
    res.json({ ok: true, signals, pairing: pairingView(req), executions, digest: summarizeDigest(digest), demoMode: demoSeed });
  });

  // Counts and per-chat totals only: the held-back messages themselves are chat content that never
  // reached the glasses, and this route is public on a hosted deployment.
  app.get('/api/digest', (_req, res) => {
    res.json({ ok: true, ...summarizeDigest(digest) });
  });

  app.post('/api/signals/inject', requireSession, async (req, res) => {
    const body = (req.body ?? {}) as { rawText?: unknown; senderHandle?: unknown; chatTitle?: unknown; coin?: unknown; direction?: unknown };
    const rawText = typeof body.rawText === 'string' ? body.rawText.trim() : '';
    if (rawText.length < 2 || rawText.length > 1000) return sendError(res, apiError(400, 'BAD_REQUEST', 'rawText (2-1000 chars) is required'));
    const parsed = parseSignal(rawText);
    const invoice = detectPaymentRequest(rawText);
    const ticker: GlintCoin | null = isGlintCoin(body.coin)
      ? (String(body.coin).toUpperCase() as GlintCoin)
      : (parsed.ticker ?? (invoice ? ('trust' in invoice ? 'ETH' : 'TON') : null));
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
    res.json({ ok: true, pairing: pairingView(req), mode: pairingMode(), sessionValid: callerHasSession(req) });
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
        broadcast('pairing', pairingView());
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
      broadcast('pairing', pairingView());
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
      broadcast('pairing', pairingView());
      return res.json({ ok: true, pairing: pairingSession, mode, sessionToken, warning: 'DEMO pairing: no Telegram bot configured; this session is not bound to a Telegram user.' });
    }
    return res.status(503).json({ ok: false, error: 'TELEGRAM_NOT_CONFIGURED', message: 'Pairing needs TELEGRAM_BOT_TOKEN (send /pair to the bot), or GLINT_DEMO_SEED=1 for the dev-only demo bypass.' });
  });

  app.delete('/api/pair', requireSession, (_req, res) => {
    resetPairing();
    broadcast('pairing', pairingView());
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
      secondOpinion: prep.secondOpinion,
      sizing: prep.sizing,
    });
  });

  app.post('/api/execute', async (req, res) => {
    const r = await execute((req.body ?? {}) as ExecRequest, gatePairingFor(req));
    res.status(r.status).json(r.json);
  });

  app.get('/api/executions', (_req, res) => {
    res.json({ ok: true, executions });
  });

  // "How did it go?": the last graded calls the wearer acted on, newest first. Each movePct is the
  // market move after the call (as the track record grades it), not a PnL.
  app.get('/api/outcomes', (_req, res) => {
    res.json({ ok: true, outcomes: actedCalls.outcomes().slice(0, 20) });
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

  // ---- wallet glance ----
  app.get('/api/wallet', async (_req, res) => {
    res.json({ ok: true, wallet: await walletView() });
  });

  // ---- assistant (read-only: answers and suggestions, never an action) ----
  app.post('/api/ask', requireSession, async (req, res) => {
    const body = (req.body ?? {}) as { question?: unknown; signalId?: unknown };
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (question.length < 2 || question.length > ASK_QUESTION_MAX) {
      return sendError(res, apiError(400, 'BAD_REQUEST', `question (2-${ASK_QUESTION_MAX} chars) is required`));
    }
    const focusSignalId = optionalSignalId(body.signalId);
    if (focusSignalId === undefined) return sendError(res, apiError(400, 'BAD_REQUEST', 'signalId must be a string (max 80 chars)'));
    const t = now();
    while (askTimes.length && t - askTimes[0] >= 60_000) askTimes.shift();
    if (askInFlight) {
      return sendError(res, apiError(429, 'ASK_RATE_LIMITED', 'Glint is still answering the previous question. Try again in a moment.'));
    }
    if (askTimes.length >= ASK_LIMIT_PER_MINUTE) {
      return sendError(
        res,
        apiError(429, 'ASK_RATE_LIMITED', `Too many questions: at most ${ASK_LIMIT_PER_MINUTE} per minute. Try again shortly.`, { retryAfterMs: 60_000 - (t - askTimes[0]) }),
      );
    }
    askInFlight = true;
    askTimes.push(t);
    try {
      // Always resolves: without a model, or when the model fails, the answer is labelled RULES.
      const answer = await assistant.ask({ question, focusSignalId });
      res.json({ ok: true, answer });
    } finally {
      askInFlight = false;
    }
  });

  app.post('/api/assist/thread', requireSession, async (req, res) => {
    const signalId = ((req.body ?? {}) as { signalId?: unknown }).signalId;
    if (typeof signalId !== 'string' || !signalId || signalId.length > 80) {
      return sendError(res, apiError(400, 'BAD_REQUEST', 'signalId is required'));
    }
    const h = signals.find((x) => x.signalId === signalId);
    if (!h) return sendError(res, apiError(404, 'SIGNAL_NOT_FOUND', `No signal ${signalId} in the server store`));
    // Suggestions only: a picked reply still goes through /api/execute and the safety gate.
    const thread = await assistant.summarizeThread({
      signalId,
      chatId: h.signal.chatId,
      chatTitle: h.signal.chatTitle,
      focusText: h.signal.distilledText,
      direction: h.signal.detectedDirection,
      coin: h.signal.detectedTicker,
    });
    res.json({ ok: true, thread });
  });

  // ---- voice price alerts ----
  app.get('/api/alerts', (_req, res) => {
    res.json({ ok: true, alerts: priceAlerts.list() });
  });

  app.post('/api/alerts', requireSession, async (req, res) => {
    const body = (req.body ?? {}) as { text?: unknown; signalId?: unknown; coin?: unknown; targetPx?: unknown; direction?: unknown };
    let coin: GlintCoin;
    let targetPx: number;
    let direction: PriceAlertDirection | null;
    let sourceText: string;
    if (body.text !== undefined) {
      // Spoken / typed form: "tell me when ETH hits 1700" (the coin may come from the card on screen).
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (text.length < 2 || text.length > ALERT_TEXT_MAX) {
        return sendError(res, apiError(400, 'BAD_REQUEST', `text (2-${ALERT_TEXT_MAX} chars) is required`));
      }
      const focusSignalId = optionalSignalId(body.signalId);
      if (focusSignalId === undefined) return sendError(res, apiError(400, 'BAD_REQUEST', 'signalId must be a string (max 80 chars)'));
      const defaultCoin = focusSignalId ? (signals.find((x) => x.signalId === focusSignalId)?.signal.detectedTicker ?? null) : null;
      const parsed = parsePriceAlertCommand(text, defaultCoin);
      if (!parsed) {
        return sendError(res, apiError(400, 'ALERT_UNPARSEABLE', 'Could not read a price alert from that. Say for example: tell me when ETH hits 1700'));
      }
      ({ coin, targetPx, direction } = parsed);
      sourceText = text;
    } else {
      // Structured form: { coin, targetPx, direction? }.
      if (!isGlintCoin(body.coin)) {
        return sendError(res, apiError(400, 'BAD_REQUEST', `Send { text } or { coin, targetPx, direction? }; coin must be one of ${GLINT_COINS.join(', ')}`));
      }
      const px = typeof body.targetPx === 'number' ? body.targetPx : typeof body.targetPx === 'string' && body.targetPx.trim() ? Number(body.targetPx) : NaN;
      if (!Number.isFinite(px) || px <= 0) return sendError(res, apiError(400, 'BAD_REQUEST', 'targetPx must be a positive number'));
      if (body.direction !== undefined && body.direction !== null && body.direction !== 'ABOVE' && body.direction !== 'BELOW') {
        return sendError(res, apiError(400, 'BAD_REQUEST', 'direction must be ABOVE or BELOW (or omitted to infer it from the current price)'));
      }
      coin = body.coin.toUpperCase() as GlintCoin;
      targetPx = px;
      direction = body.direction ?? null;
      sourceText = `${coin} ${direction ? direction.toLowerCase() : 'hits'} ${px} (structured request)`;
    }

    // The current testnet mid: stored as the creation price, and needed to turn "hits" into a side.
    let mid: number | null = null;
    let midError: string | null = null;
    try {
      const m = (await deps.marketData.getMids())[coin];
      mid = typeof m === 'number' && m > 0 ? m : null;
    } catch (err) {
      midError = (err as Error).message;
    }
    if (direction === null) {
      if (mid === null) {
        return sendError(
          res,
          apiError(502, 'PRICE_UNAVAILABLE', `No Hyperliquid testnet price for ${coin} right now${midError ? ` (${midError})` : ''}, so "hits" cannot be read as above or below. Say above or below.`),
        );
      }
      direction = inferDirection(targetPx, mid);
    }
    const created = priceAlerts.create({ coin, targetPx, direction, createdPx: mid, sourceText });
    if ('error' in created) {
      return sendError(
        res,
        created.error === 'ALERT_LIMIT'
          ? apiError(409, 'ALERT_LIMIT', `You already have ${PRICE_ALERT_LIMITS.maxActive} active price alerts. Cancel one first.`)
          : apiError(400, 'BAD_REQUEST', 'The target price must be a positive number'),
      );
    }
    broadcastAlerts();
    res.json({ ok: true, alert: created });
  });

  app.delete('/api/alerts/:id', requireSession, (req, res) => {
    const cancelled = priceAlerts.cancel(String(req.params.id));
    if (!cancelled) return sendError(res, apiError(404, 'ALERT_NOT_FOUND', 'No active price alert with this id'));
    broadcastAlerts();
    res.json({ ok: true, alert: cancelled });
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
  /** Mini App errors: the API shape `{ ok:false, error: CODE, message }`, plus `code` for older clients. */
  const miniappError = (code: string, message: string) => ({ ok: false, error: code, message, code });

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
      sizingOperatorEnabled: sizeByRecordOperator,
      alertDmOperatorEnabled: alertDmOperator,
      orderProtection: st.orderProtection,
    };
    res.json(body);
  });

  app.post('/api/miniapp/settings', (req, res) => {
    const body = (req.body ?? {}) as { settings?: unknown; orderProtection?: unknown };
    const sizeKey = () => `${sizingEnabled()}:${baseNotionalUsd()}`;
    const sizeKeyBefore = sizeKey();
    const r = deps.settings.saveSettings(body.settings, ceilings);
    const adjusted = [...r.adjusted];
    let orderProtection = deps.settings.get().orderProtection;
    if (body.orderProtection !== undefined) {
      const p = deps.settings.saveOrderProtection(body.orderProtection);
      orderProtection = p.orderProtection;
      adjusted.push(...p.adjusted);
    }
    res.json({ ok: true, settings: r.settings, adjusted, orderProtection });
    // The entry size on every card follows these settings (sizing toggle, max order size): push
    // re-hydrated cards so the glasses show the size an entry would really use.
    if (sizeKey() !== sizeKeyBefore) {
      void refreshAllAndBroadcast().catch((err: Error) => log(`[signals] refresh after settings change failed: ${err.message}`));
    }
  });

  app.post('/api/miniapp/follow', (req, res) => {
    const body = (req.body ?? {}) as { chatId?: unknown; follow?: unknown };
    if (!telegram) return res.status(503).json(miniappError('TELEGRAM_NOT_CONFIGURED', 'Telegram bot is not running'));
    const chatId = typeof body.chatId === 'string' || typeof body.chatId === 'number' ? String(body.chatId) : '';
    if (!/^-?\d{1,20}$/.test(chatId) || typeof body.follow !== 'boolean') {
      return res.status(400).json(miniappError('BAD_REQUEST', 'chatId (string) and follow (boolean) are required'));
    }
    const known = deps.settings.get().knownChats.some((c) => c.chatId === chatId) || telegram.isFollowing(chatId);
    if (!known) return res.status(404).json(miniappError('CHAT_UNKNOWN', 'The bot has not seen this chat yet; add the bot and send a message there first'));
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
      return res.status(429).json(miniappError('RATE_LIMITED', `Wait ${Math.ceil(issued.retryAfterMs / 1000)} s before requesting another code`));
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
  const ready = restoreSignals()
    .catch((err: Error) => log(`[signals] restore failed: ${err.message}`))
    .then(() => seedDemo())
    .catch((err: Error) => log(`[demo] seed hydration failed: ${err.message}`));

  return {
    app,
    ready,
    start() {
      if (demoPairCode) log(`[glint] DEMO pairing (no Telegram bot): enter code ${demoPairCode} on the glasses`);
      if (botToken && ownerIds.length === 0) {
        log('[glint] GLINT_TELEGRAM_OWNER_IDS is empty: /pair and the Mini App refuse everyone. Send /pair to the bot to learn your user id.');
      }
      // Never the keys: only which provider / model answers and whether a wallet address is set.
      log(
        `[glint] assistant=${assistant.provider}${assistant.model ? ` (${assistant.model})` : ' (no model: rule-based answers)'} ` +
          `ton-wallet=${tonBalance.configured ? 'configured' : 'not set'} trust-wallet=${trustWallet.configured ? 'configured' : 'not set'} size-by-record=${sizeByRecordOperator ? 'on' : 'off (GLINT_SIZE_BY_RECORD)'} ` +
          `alert-dm=${alertDmOperator ? 'on' : 'off (GLINT_ALERT_TELEGRAM_DM)'}`,
      );
      telegram?.start();
      if (telegramError && botToken) log(`[telegram] ${telegramError}`);
      if (accountAddress) {
        void runGuardianOnce();
        timers.push(setInterval(() => void runGuardianOnce(), guardianPollMs));
      }
      if (trustRecipientCheck.error) log(`[trust-wallet] ${trustRecipientCheck.error}: it is not used`);
      // Incoming Trust Wallet payments: same cadence as the guardian, only with an address set.
      if (trustWallet.configured && trustWallet.address) {
        const watch = () => runWalletWatchOnce().catch((err: Error) => log(`[trust-wallet] watch failed: ${err.message}`));
        void watch();
        timers.push(setInterval(watch, guardianPollMs));
      }
      // Price alerts only need public mids, so they run without a Hyperliquid account too.
      const checkAlerts = () => runPriceAlertsOnce().catch((err: Error) => log(`[price-alerts] check failed: ${err.message}`));
      void checkAlerts();
      timers.push(setInterval(checkAlerts, guardianPollMs));
      if (deps.trackRecord) {
        const tr = deps.trackRecord;
        // Grade what can be graded, then tell the wearer about acted-on calls that just got a grade.
        const resolve = () =>
          tr
            .resolvePending()
            .catch((err: Error) => log(`[track-record] resolve failed: ${err.message}`))
            .then(() => runCallOutcomesOnce());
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
      signalStore.flush();
    },
    ingestTelegramMessage,
    runGuardianOnce,
    runPriceAlertsOnce,
    runCallOutcomesOnce,
    runWalletWatchOnce,
    getPairing: () => {
      syncPairingFromManager();
      return pairingSession;
    },
    getSignals: () => signals,
  };
}
