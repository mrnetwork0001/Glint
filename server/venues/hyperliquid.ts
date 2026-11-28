/**
 * Hyperliquid TESTNET execution venue for Glint.
 *
 * Real order placement through the official API using an *agent* (API wallet) key:
 *   - the agent key (HL_TESTNET_AGENT_PRIVATE_KEY) only SIGNS actions;
 *   - positions, open orders and fills live on the MASTER account (HL_TESTNET_ACCOUNT_ADDRESS),
 *     so every read is done for the master address.
 *
 * Safety properties enforced here (independent of the client):
 *   - Testnet only. The transport is hard-wired to https://api.hyperliquid-testnet.xyz with
 *     `isTestnet: true` (which also makes the SDK sign with the testnet `source: "b"` phantom
 *     agent). Any injected transport that is not testnet is refused with HL_MAINNET_REFUSED.
 *   - Every write returns `{ ok: false, error: 'HL_NOT_CONFIGURED' }` when secrets are missing.
 *   - Sizes are computed from the server-fetched mark price, never a client-provided price.
 *   - Isolated margin is always used when we set leverage (loss is bounded by the posted margin,
 *     and it is the only mode allowed on `strictIsolated` / `noCross` assets such as HYPE).
 *   - Nothing is fabricated: order IDs come from the exchange response, and a transaction hash is
 *     only reported when it is read back from the account's real fills (`userFillsByTime`).
 *
 * Explorer URLs (verified 2026-11-24): the testnet explorer is the SPA at
 * `https://app.hyperliquid-testnet.xyz/explorer`, with `/address/<0x…>` and `/tx/<0x…>` routes.
 * A fill's `hash` is the L1 transaction hash of the order action: looking one up through the
 * explorer RPC (`POST https://rpc.hyperliquid-testnet.xyz/explorer {type:"txDetails"}`) returns
 * the original `order` action, so `/explorer/tx/<fill.hash>` is the right deep link.
 *
 * @module
 */
import {
  ApiRequestError,
  ExchangeClient,
  HttpTransport,
  InfoClient,
  type IRequestTransport,
  type OrderParameters,
} from '@nktkas/hyperliquid';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Hyperliquid testnet REST API. Hard-coded on purpose: Glint never trades mainnet. */
export const HL_TESTNET_API_URL = 'https://api.hyperliquid-testnet.xyz';
/** Base of the testnet explorer web app. */
export const HL_TESTNET_EXPLORER_URL = 'https://app.hyperliquid-testnet.xyz/explorer';
/** Hard-coded network flag. */
export const HL_IS_TESTNET = true as const;
/** Hyperliquid rejects orders below $10 notional. */
export const HL_MIN_ORDER_NOTIONAL_USD = 10;
/** Slippage bound used as the limit price of TP/SL *market* trigger orders (10%, like the HL UI). */
export const HL_TPSL_SLIPPAGE_BPS = 1000;
/** Upper bound accepted for entry/close slippage, as a sanity check (10%). */
export const HL_MAX_SLIPPAGE_BPS = 1000;
/** Coins Glint's demo cards reference. */
export const GLINT_DEMO_COINS = ['ETH', 'SOL', 'BTC', 'TON'] as const;

const META_TTL_MS = 5 * 60_000;
const PLACEHOLDER_ADDRESSES = new Set([
  '0x0000000000000000000000000000000000000000',
  '0x000000000000000000000000000000000000dead',
]);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Machine-readable error codes returned in `{ ok: false, error }`. */
export type HlErrorCode =
  | 'HL_NOT_CONFIGURED'
  | 'HL_BAD_AGENT_KEY'
  | 'HL_BAD_ACCOUNT_ADDRESS'
  | 'HL_MAINNET_REFUSED'
  | 'HL_UNKNOWN_COIN'
  | 'HL_COIN_DELISTED'
  | 'HL_NO_MARK_PRICE'
  | 'HL_INVALID_PARAMS'
  | 'HL_MIN_NOTIONAL'
  | 'HL_LEVERAGE_FAILED'
  | 'HL_LEVERAGE_EXCEEDS_CAP'
  | 'HL_ORDER_REJECTED'
  | 'HL_TPSL_REJECTED'
  | 'HL_NO_POSITION'
  | 'HL_CANCEL_FAILED'
  | 'HL_REQUEST_FAILED';

/** Failure shape shared by every function in this module. */
export interface HlFailure {
  ok: false;
  error: HlErrorCode;
  /** Human-readable detail (exchange message, validation reason …). */
  detail?: string;
}

/** Environment variables read by this module (server-side only). */
export interface HlEnv {
  HL_TESTNET_AGENT_PRIVATE_KEY?: string;
  HL_TESTNET_ACCOUNT_ADDRESS?: string;
  [key: string]: string | undefined;
}

/** Per-coin perp metadata. */
export interface HlAssetMeta {
  coin: string;
  /** Asset ID used in order actions (index in the perp `universe`). */
  assetIndex: number;
  szDecimals: number;
  maxLeverage: number;
  isDelisted: boolean;
  /** True when only isolated margin is allowed. */
  onlyIsolated: boolean;
}

export interface HlMarketMeta {
  byCoin: Record<string, HlAssetMeta>;
  fetchedAt: number;
}

export interface HlMarkPrice {
  coin: string;
  markPx: number;
  midPx: number | null;
  oraclePx: number;
}

export interface HlCoinAvailability {
  coin: string;
  exists: boolean;
  tradable: boolean;
  assetIndex?: number;
  szDecimals?: number;
  maxLeverage?: number;
  reason?: string;
}

export interface HlPosition {
  coin: string;
  side: 'long' | 'short';
  /** Signed size (szi): positive long, negative short. */
  szi: number;
  /** Absolute size in coin units. */
  size: number;
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  returnOnEquity: number;
  leverage: { type: 'cross' | 'isolated'; value: number };
  liquidationPx: number | null;
  marginUsed: number;
}

export interface HlPositionSnapshot {
  ok: true;
  account: `0x${string}`;
  /** Total account value (USD) from marginSummary. */
  accountValue: number;
  withdrawable: number;
  totalMarginUsed: number;
  /** null when flat in this coin. */
  position: HlPosition | null;
  explorerUrl: string;
  time: number;
}

export interface HlOpenOrder {
  coin: string;
  oid: number;
  side: 'buy' | 'sell';
  limitPx: number;
  sz: number;
  isTrigger: boolean;
  triggerPx: number | null;
  orderType: string;
  reduceOnly: boolean;
  timestamp: number;
}

export interface PlaceOrderParams {
  coin: string;
  isBuy: boolean;
  /** Desired notional in USD (size = notional / server-fetched mark, truncated to szDecimals). */
  notionalUsd: number;
  /** Desired leverage. Floored to an integer and clamped to the asset's maxLeverage. Isolated margin. */
  leverage?: number;
  /** Max distance of the IOC limit price from mark, in basis points (1..1000). */
  slippageBps: number;
  /** Take-profit distance from the reference (mark) price, in percent of price (e.g. 3 = +3% for a long). */
  takeProfitPct?: number;
  /** Stop-loss distance from the reference (mark) price, in percent of price (e.g. 1.5 = -1.5% for a long). */
  stopLossPct?: number;
  reduceOnly?: boolean;
}

export type HlLegRole = 'entry' | 'tp' | 'sl' | 'close';
export type HlLegStatus = 'filled' | 'resting' | 'waitingForFill' | 'waitingForTrigger' | 'error';

/** Result of a single order inside a (possibly grouped) order action. */
export interface HlLegResult {
  role: HlLegRole;
  status: HlLegStatus;
  oid?: number;
  avgPx?: number;
  totalSz?: number;
  /** Exchange-provided error message for this leg. */
  error?: string;
  /** Where the oid came from: the order response itself, or a follow-up open-orders read. */
  oidSource?: 'response' | 'openOrders';
}

export interface HlOrderResult {
  /** True only if the entry was accepted AND every protective leg was accepted. */
  ok: boolean;
  /** Entry leg status. `filled` means a real position change happened, even if `ok` is false. */
  status: 'filled' | 'resting' | 'error';
  error?: HlErrorCode;
  detail?: string;
  coin: string;
  isBuy: boolean;
  /** Entry order ID from the exchange. */
  oid?: number;
  /** All known order IDs (entry, TP, SL). */
  oids: number[];
  avgPx?: number;
  totalSz?: number;
  requestedSz?: string;
  limitPx?: string;
  /** Server-fetched mark price used for sizing and protection levels. */
  markPx?: number;
  takeProfitPx?: string;
  stopLossPx?: string;
  leverage?: { type: 'isolated'; value: number; applied: boolean };
  legs: HlLegResult[];
  warnings: string[];
  /** Real L1 transaction hash read back from the account's fills, when found. */
  txHash?: `0x${string}`;
  /** Best explorer link: the tx page when the hash is known, else the account page. */
  explorerUrl?: string;
  accountExplorerUrl?: string;
}

export interface HlCancelResult {
  ok: boolean;
  error?: HlErrorCode;
  detail?: string;
  coin: string;
  oid: number;
}

export interface ClosePositionOptions {
  /** Slippage bound for the reduce-only IOC close (default 50 bps). */
  slippageBps?: number;
  /** On a full close, also cancel resting reduce-only TP/SL trigger orders for the coin (default true). */
  cancelTriggers?: boolean;
  /**
   * Close exactly this size (coin units, capped at the open position) instead of a fraction, e.g.
   * the size an entry just filled. Triggers are then only cancelled when `cancelTriggers` is true.
   */
  size?: number;
}

export interface HlCloseResult extends HlOrderResult {
  fraction: number;
  /** Trigger orders cancelled after a full close. */
  cancelledTriggerOids: number[];
}

/** Injectable dependencies (tests / custom wiring). */
export interface HyperliquidVenueOptions {
  /** Defaults to `process.env`, read on every call. */
  env?: HlEnv;
  /** Defaults to a testnet `HttpTransport`. Must have `isTestnet === true`. */
  transport?: IRequestTransport;
  /** Defaults to `setTimeout`-based sleep; used between tx-hash lookups. */
  sleep?: (ms: number) => Promise<void>;
  /** Clock, defaults to `Date.now`. */
  now?: () => number;
  /** Attempts to resolve a fill's tx hash after a fill (default 3; 0 disables). */
  txHashLookupAttempts?: number;
}

export interface HyperliquidVenue {
  readonly isTestnet: true;
  isConfigured(): boolean;
  getMarketMeta(force?: boolean): Promise<HlMarketMeta>;
  getDemoCoinAvailability(coins?: readonly string[]): Promise<HlCoinAvailability[]>;
  getMids(): Promise<Record<string, number>>;
  getMarkPrice(coin: string): Promise<HlMarkPrice | HlFailure>;
  getPosition(coin: string): Promise<HlPositionSnapshot | HlFailure>;
  getOpenOrders(coin?: string): Promise<{ ok: true; orders: HlOpenOrder[] } | HlFailure>;
  placeOrder(params: PlaceOrderParams): Promise<HlOrderResult>;
  cancelOrder(coin: string, oid: number): Promise<HlCancelResult>;
  closePosition(coin: string, fraction?: number, opts?: ClosePositionOptions): Promise<HlCloseResult>;
  explorerAddressUrl(address?: string): string | undefined;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests and for the server safety gate)
// ---------------------------------------------------------------------------

/** Explorer page of an account address. */
export function explorerAddressUrl(address: string): string {
  return `${HL_TESTNET_EXPLORER_URL}/address/${address}`;
}

/** Explorer page of an L1 transaction hash (e.g. a fill's `hash`). */
export function explorerTxUrl(hash: string): string {
  return `${HL_TESTNET_EXPLORER_URL}/tx/${hash}`;
}

/** Throws unless the transport targets testnet. */
export function assertTestnetTransport(transport: IRequestTransport): void {
  const apiUrl = String((transport as { apiUrl?: unknown }).apiUrl ?? '');
  if (transport.isTestnet !== true || /\/\/api\.hyperliquid\.xyz/.test(apiUrl)) {
    throw new Error('HL_MAINNET_REFUSED: Glint only trades on Hyperliquid testnet');
  }
}

/** Removes float noise such as 25001.000000000004 before floor/ceil. */
function clean(x: number): number {
  return Number(x.toPrecision(12));
}

function stripZeros(fixed: string): string {
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
}

/**
 * Number of decimals allowed for a perp price under Hyperliquid's rules:
 * max 5 significant figures, max (6 - szDecimals) decimals; integers are always allowed.
 */
export function priceDecimals(px: number, szDecimals: number): number {
  const maxDecimals = Math.max(6 - szDecimals, 0);
  const magnitude = Math.floor(Math.log10(px));
  const sigFigDecimals = 5 - (magnitude + 1);
  return Math.max(0, Math.min(maxDecimals, sigFigDecimals));
}

/**
 * Round a perp price to a valid Hyperliquid tick.
 * @param mode `down` (toward zero), `up`, or `nearest`.
 * @throws if the price is not positive/finite or rounds to zero.
 */
export function roundPrice(px: number, szDecimals: number, mode: 'down' | 'up' | 'nearest' = 'nearest'): string {
  if (!Number.isFinite(px) || px <= 0) throw new Error(`Invalid price: ${px}`);
  const decimals = priceDecimals(px, szDecimals);
  const scale = 10 ** decimals;
  const scaled = clean(px * scale);
  const units = mode === 'down' ? Math.floor(scaled) : mode === 'up' ? Math.ceil(scaled) : Math.round(scaled);
  if (units <= 0) throw new Error(`Price ${px} rounds to zero`);
  // A round-up can carry into a new magnitude (e.g. 9.99999 -> 10); re-validate sig figs there.
  const rounded = units / scale;
  const finalDecimals = Math.min(decimals, priceDecimals(rounded, szDecimals));
  return stripZeros(rounded.toFixed(finalDecimals));
}

/** Truncate a size to szDecimals (never rounds up, so notional never exceeds the request). */
export function roundSize(sz: number, szDecimals: number): string {
  if (!Number.isFinite(sz) || sz <= 0) throw new Error(`Invalid size: ${sz}`);
  const scale = 10 ** szDecimals;
  const units = Math.floor(clean(sz * scale));
  if (units <= 0) throw new Error(`Size ${sz} is below the minimum lot (szDecimals=${szDecimals})`);
  return stripZeros((units / scale).toFixed(szDecimals));
}

/** size = notional / mark, truncated to szDecimals. */
export function computeOrderSize(notionalUsd: number, markPx: number, szDecimals: number): string {
  if (!(notionalUsd > 0) || !(markPx > 0)) throw new Error('notionalUsd and markPx must be > 0');
  return roundSize(notionalUsd / markPx, szDecimals);
}

/**
 * Aggressive IOC limit price: mark ± slippage, rounded *toward mark* so the effective
 * slippage bound never exceeds `slippageBps`.
 */
export function computeLimitPrice(markPx: number, isBuy: boolean, slippageBps: number, szDecimals: number): string {
  const factor = slippageBps / 10_000;
  const raw = isBuy ? markPx * (1 + factor) : markPx * (1 - factor);
  return roundPrice(raw, szDecimals, isBuy ? 'down' : 'up');
}

export interface TpSlPrices {
  takeProfitPx?: string;
  stopLossPx?: string;
}

/**
 * TP/SL trigger prices from a reference price. Percentages are price moves:
 * long  -> TP = ref*(1+tp%), SL = ref*(1-sl%); short -> mirrored.
 */
export function computeTpSlPrices(
  refPx: number,
  isBuy: boolean,
  szDecimals: number,
  takeProfitPct?: number,
  stopLossPct?: number,
): TpSlPrices {
  const out: TpSlPrices = {};
  if (takeProfitPct !== undefined) {
    const k = takeProfitPct / 100;
    out.takeProfitPx = roundPrice(isBuy ? refPx * (1 + k) : refPx * (1 - k), szDecimals);
  }
  if (stopLossPct !== undefined) {
    const k = stopLossPct / 100;
    out.stopLossPx = roundPrice(isBuy ? refPx * (1 - k) : refPx * (1 + k), szDecimals);
  }
  return out;
}

/** Validates user-facing order params; returns an error detail or null. */
export function validateOrderParams(p: PlaceOrderParams): string | null {
  if (!p.coin || typeof p.coin !== 'string') return 'coin is required';
  if (typeof p.isBuy !== 'boolean') return 'isBuy must be boolean';
  if (!Number.isFinite(p.notionalUsd) || p.notionalUsd <= 0) return 'notionalUsd must be > 0';
  if (!Number.isFinite(p.slippageBps) || p.slippageBps <= 0 || p.slippageBps > HL_MAX_SLIPPAGE_BPS) {
    return `slippageBps must be in (0, ${HL_MAX_SLIPPAGE_BPS}]`;
  }
  if (p.leverage !== undefined && (!Number.isFinite(p.leverage) || p.leverage < 1)) return 'leverage must be >= 1';
  if (p.takeProfitPct !== undefined && (!Number.isFinite(p.takeProfitPct) || p.takeProfitPct <= 0 || p.takeProfitPct >= 1000)) {
    return 'takeProfitPct must be in (0, 1000)';
  }
  if (p.stopLossPct !== undefined && (!Number.isFinite(p.stopLossPct) || p.stopLossPct <= 0 || p.stopLossPct >= 100)) {
    return 'stopLossPct must be in (0, 100)';
  }
  if (p.reduceOnly && (p.takeProfitPct !== undefined || p.stopLossPct !== undefined)) {
    return 'TP/SL cannot be attached to a reduce-only order';
  }
  return null;
}

export interface BuildOrderInput {
  assetIndex: number;
  szDecimals: number;
  isBuy: boolean;
  size: string;
  limitPx: string;
  reduceOnly: boolean;
  takeProfitPx?: string;
  stopLossPx?: string;
}

/** Limit price for a market trigger order: trigger ± HL_TPSL_SLIPPAGE_BPS in the closing direction. */
function triggerLimitPx(triggerPx: string, closeIsBuy: boolean, szDecimals: number): string {
  return computeLimitPrice(Number(triggerPx), closeIsBuy, HL_TPSL_SLIPPAGE_BPS, szDecimals);
}

/**
 * Builds the `order` action. Without TP/SL: one IOC order, grouping `na`.
 * With TP/SL: [entry IOC, TP trigger, SL trigger] in grouping `normalTpsl`, where the triggers are
 * reduce-only *market* triggers on the opposite side with the same size.
 */
export function buildOrderAction(input: BuildOrderInput): { params: OrderParameters; roles: HlLegRole[] } {
  const entry = {
    a: input.assetIndex,
    b: input.isBuy,
    p: input.limitPx,
    s: input.size,
    r: input.reduceOnly,
    t: { limit: { tif: 'Ioc' as const } },
  };
  const orders: OrderParameters['orders'] = [entry];
  const roles: HlLegRole[] = [input.reduceOnly ? 'close' : 'entry'];
  const closeIsBuy = !input.isBuy;
  const addTrigger = (tpsl: 'tp' | 'sl', triggerPx: string) => {
    orders.push({
      a: input.assetIndex,
      b: closeIsBuy,
      p: triggerLimitPx(triggerPx, closeIsBuy, input.szDecimals),
      s: input.size,
      r: true,
      t: { trigger: { isMarket: true, triggerPx, tpsl } },
    });
    roles.push(tpsl);
  };
  if (input.takeProfitPx) addTrigger('tp', input.takeProfitPx);
  if (input.stopLossPx) addTrigger('sl', input.stopLossPx);
  const grouping = orders.length > 1 ? 'normalTpsl' : 'na';
  return { params: { orders, grouping }, roles };
}

/** Parses `response.data.statuses` of an order action into per-leg results. */
export function parseOrderStatuses(statuses: unknown, roles: HlLegRole[]): HlLegResult[] {
  const list = Array.isArray(statuses) ? statuses : [];
  return roles.map((role, i): HlLegResult => {
    const s: unknown = list[i];
    if (s === 'waitingForFill' || s === 'waitingForTrigger') return { role, status: s };
    if (s && typeof s === 'object') {
      const o = s as Record<string, unknown>;
      if (typeof o.error === 'string') return { role, status: 'error', error: o.error };
      if (o.filled && typeof o.filled === 'object') {
        const f = o.filled as { oid: number; avgPx: string; totalSz: string };
        return { role, status: 'filled', oid: f.oid, avgPx: Number(f.avgPx), totalSz: Number(f.totalSz), oidSource: 'response' };
      }
      if (o.resting && typeof o.resting === 'object') {
        return { role, status: 'resting', oid: (o.resting as { oid: number }).oid, oidSource: 'response' };
      }
    }
    return { role, status: 'error', error: s === undefined ? 'missing status in response' : `unrecognised status: ${JSON.stringify(s)}` };
  });
}

/** Pulls statuses out of an ApiRequestError (the SDK throws when ANY status has an error). */
export function statusesFromError(err: unknown): unknown[] | null {
  if (!(err instanceof ApiRequestError)) return null;
  const statuses = (err.response as { response?: { data?: { statuses?: unknown } } })?.response?.data?.statuses;
  return Array.isArray(statuses) ? statuses : null;
}

function errorDetail(err: unknown): string {
  if (err instanceof ApiRequestError) {
    const r = err.response as { status?: string; response?: unknown };
    if (r?.status === 'err' && typeof r.response === 'string') return r.response;
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

function fail(error: HlErrorCode, detail?: string): HlFailure {
  return detail === undefined ? { ok: false, error } : { ok: false, error, detail };
}

function isFailure(x: unknown): x is HlFailure {
  return typeof x === 'object' && x !== null && (x as HlFailure).ok === false;
}

function normaliseCoin(coin: string): string {
  return coin.trim().toUpperCase().replace(/-PERP$/, '').replace(/^\$/, '');
}

function isHexAddress(s: string): s is `0x${string}` {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

// ---------------------------------------------------------------------------
// Venue factory
// ---------------------------------------------------------------------------

interface ResolvedConfig {
  account: `0x${string}`;
  wallet: PrivateKeyAccount;
}

/**
 * Creates a testnet venue. Throws `HL_MAINNET_REFUSED` if given a non-testnet transport.
 */
export function createHyperliquidVenue(options: HyperliquidVenueOptions = {}): HyperliquidVenue {
  const transport =
    options.transport ?? new HttpTransport({ isTestnet: HL_IS_TESTNET, apiUrl: HL_TESTNET_API_URL, timeout: 10_000 });
  assertTestnetTransport(transport);

  const getEnv = (): HlEnv => options.env ?? (process.env as HlEnv);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const txLookupAttempts = options.txHashLookupAttempts ?? 3;
  const info = new InfoClient({ transport });

  let metaCache: HlMarketMeta | null = null;
  let exchangeCache: { key: string; client: ExchangeClient; wallet: PrivateKeyAccount } | null = null;

  function readAccount(): `0x${string}` | HlFailure {
    const raw = getEnv().HL_TESTNET_ACCOUNT_ADDRESS?.trim();
    if (!raw || PLACEHOLDER_ADDRESSES.has(raw.toLowerCase())) return fail('HL_NOT_CONFIGURED', 'HL_TESTNET_ACCOUNT_ADDRESS is not set');
    if (!isHexAddress(raw)) return fail('HL_BAD_ACCOUNT_ADDRESS', 'HL_TESTNET_ACCOUNT_ADDRESS must be a 0x-prefixed 20-byte hex address');
    return raw;
  }

  function resolveConfig(): ResolvedConfig | HlFailure {
    const account = readAccount();
    if (isFailure(account)) return account;
    const rawKey = getEnv().HL_TESTNET_AGENT_PRIVATE_KEY?.trim();
    if (!rawKey) return fail('HL_NOT_CONFIGURED', 'HL_TESTNET_AGENT_PRIVATE_KEY is not set');
    const key = rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return fail('HL_BAD_AGENT_KEY', 'HL_TESTNET_AGENT_PRIVATE_KEY must be a 32-byte hex key');
    if (exchangeCache?.key !== key) {
      try {
        const wallet = privateKeyToAccount(key as `0x${string}`);
        exchangeCache = { key, wallet, client: new ExchangeClient({ transport, wallet }) };
      } catch (err) {
        return fail('HL_BAD_AGENT_KEY', errorDetail(err));
      }
    }
    return { account, wallet: exchangeCache.wallet };
  }

  function exchange(): ExchangeClient {
    if (!exchangeCache) throw new Error('exchange client not initialised');
    return exchangeCache.client;
  }

  function isConfigured(): boolean {
    return !isFailure(resolveConfig());
  }

  function toMeta(universe: { name: string; szDecimals: number; maxLeverage: number; isDelisted?: true; onlyIsolated?: true; marginMode?: string }[]): HlMarketMeta {
    const byCoin: Record<string, HlAssetMeta> = {};
    universe.forEach((u, assetIndex) => {
      byCoin[u.name] = {
        coin: u.name,
        assetIndex,
        szDecimals: u.szDecimals,
        maxLeverage: u.maxLeverage,
        isDelisted: u.isDelisted === true,
        onlyIsolated: u.onlyIsolated === true || u.marginMode === 'strictIsolated' || u.marginMode === 'noCross',
      };
    });
    return { byCoin, fetchedAt: now() };
  }

  async function getMarketMeta(force = false): Promise<HlMarketMeta> {
    if (!force && metaCache && now() - metaCache.fetchedAt < META_TTL_MS) return metaCache;
    const meta = await info.meta();
    metaCache = toMeta(meta.universe);
    return metaCache;
  }

  async function assetFor(coin: string): Promise<HlAssetMeta | HlFailure> {
    const c = normaliseCoin(coin);
    let meta: HlMarketMeta;
    try {
      meta = await getMarketMeta();
    } catch (err) {
      return fail('HL_REQUEST_FAILED', errorDetail(err));
    }
    const asset = meta.byCoin[c];
    if (!asset) return fail('HL_UNKNOWN_COIN', `${c} is not a Hyperliquid testnet perp`);
    return asset;
  }

  async function getDemoCoinAvailability(coins: readonly string[] = GLINT_DEMO_COINS): Promise<HlCoinAvailability[]> {
    const meta = await getMarketMeta();
    return coins.map((raw) => {
      const coin = normaliseCoin(raw);
      const a = meta.byCoin[coin];
      if (!a) return { coin, exists: false, tradable: false, reason: 'not listed on testnet' };
      return {
        coin,
        exists: true,
        tradable: !a.isDelisted,
        assetIndex: a.assetIndex,
        szDecimals: a.szDecimals,
        maxLeverage: a.maxLeverage,
        ...(a.isDelisted ? { reason: 'delisted on testnet' } : {}),
      };
    });
  }

  async function getMids(): Promise<Record<string, number>> {
    const mids = await info.allMids();
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(mids)) out[k] = Number(v);
    return out;
  }

  async function getMarkPrice(coin: string): Promise<HlMarkPrice | HlFailure> {
    const c = normaliseCoin(coin);
    try {
      const [meta, ctxs] = await info.metaAndAssetCtxs();
      metaCache = toMeta(meta.universe);
      const asset = metaCache.byCoin[c];
      if (!asset) return fail('HL_UNKNOWN_COIN', `${c} is not a Hyperliquid testnet perp`);
      const ctx = ctxs[asset.assetIndex];
      const markPx = Number(ctx?.markPx);
      if (!ctx || !(markPx > 0)) return fail('HL_NO_MARK_PRICE', `no mark price for ${c}`);
      return { coin: c, markPx, midPx: ctx.midPx ? Number(ctx.midPx) : null, oraclePx: Number(ctx.oraclePx) };
    } catch (err) {
      return fail('HL_REQUEST_FAILED', errorDetail(err));
    }
  }

  async function getPosition(coin: string): Promise<HlPositionSnapshot | HlFailure> {
    const account = readAccount();
    if (isFailure(account)) return account;
    const c = normaliseCoin(coin);
    try {
      const state = await info.clearinghouseState({ user: account });
      const ap = state.assetPositions.find((p) => p.position.coin === c && Number(p.position.szi) !== 0);
      let position: HlPosition | null = null;
      if (ap) {
        const p = ap.position;
        const szi = Number(p.szi);
        position = {
          coin: p.coin,
          side: szi > 0 ? 'long' : 'short',
          szi,
          size: Math.abs(szi),
          entryPx: Number(p.entryPx),
          positionValue: Number(p.positionValue),
          unrealizedPnl: Number(p.unrealizedPnl),
          returnOnEquity: Number(p.returnOnEquity),
          leverage: { type: p.leverage.type, value: p.leverage.value },
          liquidationPx: p.liquidationPx === null ? null : Number(p.liquidationPx),
          marginUsed: Number(p.marginUsed),
        };
      }
      return {
        ok: true,
        account,
        accountValue: Number(state.marginSummary.accountValue),
        withdrawable: Number(state.withdrawable),
        totalMarginUsed: Number(state.marginSummary.totalMarginUsed),
        position,
        explorerUrl: explorerAddressUrl(account),
        time: state.time,
      };
    } catch (err) {
      return fail('HL_REQUEST_FAILED', errorDetail(err));
    }
  }

  async function getOpenOrders(coin?: string): Promise<{ ok: true; orders: HlOpenOrder[] } | HlFailure> {
    const account = readAccount();
    if (isFailure(account)) return account;
    try {
      const raw = await info.frontendOpenOrders({ user: account });
      const c = coin ? normaliseCoin(coin) : undefined;
      const orders = raw
        .filter((o) => !c || o.coin === c)
        .map((o): HlOpenOrder => ({
          coin: o.coin,
          oid: o.oid,
          side: o.side === 'B' ? 'buy' : 'sell',
          limitPx: Number(o.limitPx),
          sz: Number(o.sz),
          isTrigger: o.isTrigger,
          triggerPx: o.isTrigger ? Number(o.triggerPx) : null,
          orderType: o.orderType,
          reduceOnly: o.reduceOnly,
          timestamp: o.timestamp,
        }));
      return { ok: true, orders };
    } catch (err) {
      return fail('HL_REQUEST_FAILED', errorDetail(err));
    }
  }

  /** Reads the account's recent fills to find the real L1 tx hash of an order. */
  async function lookupTxHash(account: `0x${string}`, oid: number, since: number): Promise<`0x${string}` | undefined> {
    for (let attempt = 0; attempt < txLookupAttempts; attempt++) {
      if (attempt > 0) await sleep(400);
      try {
        const fills = await info.userFillsByTime({ user: account, startTime: Math.max(0, since - 60_000) });
        const hit = fills.find((f) => f.oid === oid);
        if (hit?.hash) return hit.hash;
      } catch {
        // best effort only: the order result is already known
      }
    }
    return undefined;
  }

  /** Fills in missing TP/SL oids from open orders (normalTpsl children may report only "waitingFor…"). */
  async function discoverTriggerOids(coin: string, legs: HlLegResult[], prices: TpSlPrices): Promise<void> {
    const missing = legs.filter((l) => (l.role === 'tp' || l.role === 'sl') && l.oid === undefined && l.status !== 'error');
    if (missing.length === 0) return;
    const open = await getOpenOrders(coin);
    if (isFailure(open)) return;
    for (const leg of missing) {
      const px = Number(leg.role === 'tp' ? prices.takeProfitPx : prices.stopLossPx);
      const match = open.orders
        .filter((o) => o.isTrigger && o.reduceOnly && o.triggerPx === px)
        .sort((a, b) => b.timestamp - a.timestamp)[0];
      if (match) {
        leg.oid = match.oid;
        leg.oidSource = 'openOrders';
      }
    }
  }

  async function submitOrder(
    cfg: ResolvedConfig,
    asset: HlAssetMeta,
    markPx: number,
    input: Omit<BuildOrderInput, 'assetIndex' | 'szDecimals'>,
    base: Pick<HlOrderResult, 'coin' | 'isBuy' | 'warnings' | 'leverage'>,
  ): Promise<HlOrderResult> {
    const { params, roles } = buildOrderAction({ ...input, assetIndex: asset.assetIndex, szDecimals: asset.szDecimals });
    const accountExplorerUrl = explorerAddressUrl(cfg.account);
    const sentAt = now();
    let statuses: unknown[];
    let transportFailure: string | undefined;
    let topLevelRejection: string | undefined;
    try {
      const res = await exchange().order(params);
      statuses = res.response.data.statuses;
    } catch (err) {
      const fromErr = statusesFromError(err);
      statuses = fromErr ?? [];
      if (!fromErr) {
        // ApiRequestError without statuses = the exchange rejected the whole action
        // (e.g. `{status:"err", response:"User or API Wallet … does not exist."}`).
        if (err instanceof ApiRequestError) topLevelRejection = errorDetail(err);
        else transportFailure = errorDetail(err);
      }
    }

    const common = {
      ...base,
      requestedSz: input.size,
      limitPx: input.limitPx,
      markPx,
      ...(input.takeProfitPx ? { takeProfitPx: input.takeProfitPx } : {}),
      ...(input.stopLossPx ? { stopLossPx: input.stopLossPx } : {}),
      accountExplorerUrl,
    };

    if (transportFailure !== undefined) {
      // Unknown outcome (e.g. a timeout after sending) — say so instead of guessing.
      return {
        ...common,
        ok: false,
        status: 'error',
        error: 'HL_REQUEST_FAILED',
        detail: `${transportFailure} (order outcome unknown: check the account on the explorer)`,
        oids: [],
        legs: [],
        explorerUrl: accountExplorerUrl,
      };
    }
    if (topLevelRejection !== undefined) {
      return {
        ...common,
        ok: false,
        status: 'error',
        error: 'HL_ORDER_REJECTED',
        detail: topLevelRejection,
        oids: [],
        legs: roles.map((role) => ({ role, status: 'error' as const, error: topLevelRejection })),
        explorerUrl: accountExplorerUrl,
      };
    }

    const legs = parseOrderStatuses(statuses, roles);
    const entry = legs[0];
    if (entry.status === 'filled' || entry.status === 'resting') {
      await discoverTriggerOids(base.coin, legs, { takeProfitPx: input.takeProfitPx, stopLossPx: input.stopLossPx });
    }
    const oids = legs.flatMap((l) => (l.oid !== undefined ? [l.oid] : []));
    const entryOk = entry.status === 'filled' || entry.status === 'resting';
    const protectiveErrors = legs.slice(1).filter((l) => l.status === 'error');

    let txHash: `0x${string}` | undefined;
    if (entry.status === 'filled' && entry.oid !== undefined) {
      txHash = await lookupTxHash(cfg.account, entry.oid, sentAt);
    }

    const result: HlOrderResult = {
      ...common,
      ok: entryOk && protectiveErrors.length === 0,
      status: entry.status === 'filled' ? 'filled' : entry.status === 'resting' ? 'resting' : 'error',
      oids,
      legs,
      ...(entry.oid !== undefined ? { oid: entry.oid } : {}),
      ...(entry.avgPx !== undefined ? { avgPx: entry.avgPx } : {}),
      ...(entry.totalSz !== undefined ? { totalSz: entry.totalSz } : {}),
      ...(txHash ? { txHash } : {}),
      explorerUrl: txHash ? explorerTxUrl(txHash) : accountExplorerUrl,
    };
    if (!entryOk) {
      result.error = 'HL_ORDER_REJECTED';
      result.detail = entry.error ?? `entry status ${entry.status}`;
    } else if (protectiveErrors.length > 0) {
      result.error = 'HL_TPSL_REJECTED';
      result.detail = `entry ${entry.status} but protection failed: ${protectiveErrors.map((l) => `${l.role}: ${l.error}`).join('; ')}`;
    }
    if (entry.status === 'filled' && entry.totalSz !== undefined && entry.totalSz < Number(input.size)) {
      result.warnings.push(`PARTIAL_FILL: ${entry.totalSz} of ${input.size}`);
    }
    return result;
  }

  function failedOrder(coin: string, isBuy: boolean, f: HlFailure, extra: Partial<HlOrderResult> = {}): HlOrderResult {
    return { ok: false, status: 'error', error: f.error, ...(f.detail ? { detail: f.detail } : {}), coin, isBuy, oids: [], legs: [], warnings: [], ...extra };
  }

  async function placeOrder(params: PlaceOrderParams): Promise<HlOrderResult> {
    const coin = normaliseCoin(params.coin ?? '');
    const cfg = resolveConfig();
    if (isFailure(cfg)) return failedOrder(coin, params.isBuy, cfg);
    const invalid = validateOrderParams(params);
    if (invalid) return failedOrder(coin, params.isBuy, fail('HL_INVALID_PARAMS', invalid));

    const asset = await assetFor(coin);
    if (isFailure(asset)) return failedOrder(coin, params.isBuy, asset);
    if (asset.isDelisted && !params.reduceOnly) return failedOrder(coin, params.isBuy, fail('HL_COIN_DELISTED', `${coin} is delisted on testnet`));

    const mark = await getMarkPrice(coin);
    if (isFailure(mark)) return failedOrder(coin, params.isBuy, mark);
    const markPx = mark.markPx;

    let size: string;
    let limitPx: string;
    let prices: TpSlPrices;
    try {
      size = computeOrderSize(params.notionalUsd, markPx, asset.szDecimals);
      limitPx = computeLimitPrice(markPx, params.isBuy, params.slippageBps, asset.szDecimals);
      prices = computeTpSlPrices(markPx, params.isBuy, asset.szDecimals, params.takeProfitPct, params.stopLossPct);
    } catch (err) {
      return failedOrder(coin, params.isBuy, fail('HL_INVALID_PARAMS', errorDetail(err)), { markPx });
    }
    if (!params.reduceOnly && Number(size) * markPx < HL_MIN_ORDER_NOTIONAL_USD) {
      return failedOrder(coin, params.isBuy, fail('HL_MIN_NOTIONAL', `size ${size} ${coin} ≈ $${(Number(size) * markPx).toFixed(2)} < $${HL_MIN_ORDER_NOTIONAL_USD} minimum`), { markPx });
    }

    const warnings: string[] = [];
    let leverage: HlOrderResult['leverage'];
    if (params.leverage !== undefined && !params.reduceOnly) {
      const lev = Math.max(1, Math.min(asset.maxLeverage, Math.floor(params.leverage)));
      if (lev !== params.leverage) warnings.push(`LEVERAGE_ADJUSTED: ${params.leverage} -> ${lev}x (integer, max ${asset.maxLeverage}x)`);
      const pos = await getPosition(coin);
      if (isFailure(pos)) {
        // Without the current position we cannot know which leverage the new size would join.
        return failedOrder(coin, params.isBuy, fail('HL_LEVERAGE_FAILED', `could not read the open ${coin} position: ${pos.detail ?? pos.error}`), { markPx, warnings });
      }
      if (pos.position) {
        const cur = pos.position.leverage;
        if (cur.type === 'isolated' && cur.value <= lev) {
          // The new size joins the existing isolated position at its (lower or equal) leverage.
          warnings.push(`LEVERAGE_UNCHANGED_OPEN_POSITION: keeping isolated ${cur.value}x (<= ${lev}x)`);
          leverage = { type: 'isolated', value: cur.value, applied: false };
        } else {
          // Cross margin, or isolated above the cap: the order would add size above the cap.
          // Try to bring the position down to the cap; refuse the entry if the exchange says no.
          try {
            await exchange().updateLeverage({ asset: asset.assetIndex, isCross: false, leverage: lev });
            warnings.push(`LEVERAGE_REDUCED_OPEN_POSITION: ${cur.type} ${cur.value}x -> isolated ${lev}x`);
            leverage = { type: 'isolated', value: lev, applied: true };
          } catch (err) {
            return failedOrder(
              coin,
              params.isBuy,
              fail('HL_LEVERAGE_EXCEEDS_CAP', `open ${coin} position is ${cur.type} ${cur.value}x and could not be set to isolated ${lev}x: ${errorDetail(err)}`),
              { markPx, warnings },
            );
          }
        }
      } else {
        try {
          await exchange().updateLeverage({ asset: asset.assetIndex, isCross: false, leverage: lev });
          leverage = { type: 'isolated', value: lev, applied: true };
        } catch (err) {
          return failedOrder(coin, params.isBuy, fail('HL_LEVERAGE_FAILED', errorDetail(err)), { markPx, warnings });
        }
      }
    }

    return submitOrder(
      cfg,
      asset,
      markPx,
      { isBuy: params.isBuy, size, limitPx, reduceOnly: params.reduceOnly === true, ...prices },
      { coin, isBuy: params.isBuy, warnings, ...(leverage ? { leverage } : {}) },
    );
  }

  async function cancelOrder(coin: string, oid: number): Promise<HlCancelResult> {
    const c = normaliseCoin(coin);
    const cfg = resolveConfig();
    if (isFailure(cfg)) return { ...cfg, coin: c, oid };
    if (!Number.isSafeInteger(oid) || oid < 0) return { ok: false, error: 'HL_INVALID_PARAMS', detail: 'oid must be a non-negative integer', coin: c, oid };
    const asset = await assetFor(c);
    if (isFailure(asset)) return { ...asset, coin: c, oid };
    try {
      const res = await exchange().cancel({ cancels: [{ a: asset.assetIndex, o: oid }] });
      const s = res.response.data.statuses[0];
      if (s === 'success') return { ok: true, coin: c, oid };
      return { ok: false, error: 'HL_CANCEL_FAILED', detail: `unexpected status ${JSON.stringify(s)}`, coin: c, oid };
    } catch (err) {
      const s = statusesFromError(err)?.[0] as { error?: string } | undefined;
      return { ok: false, error: 'HL_CANCEL_FAILED', detail: s?.error ?? errorDetail(err), coin: c, oid };
    }
  }

  async function closePosition(coin: string, fraction = 1, opts: ClosePositionOptions = {}): Promise<HlCloseResult> {
    const c = normaliseCoin(coin);
    const extra = { fraction, cancelledTriggerOids: [] as number[] };
    const cfg = resolveConfig();
    if (isFailure(cfg)) return { ...failedOrder(c, false, cfg), ...extra };
    if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) {
      return { ...failedOrder(c, false, fail('HL_INVALID_PARAMS', 'fraction must be in (0, 1]')), ...extra };
    }
    const slippageBps = opts.slippageBps ?? 50;
    if (!(slippageBps > 0 && slippageBps <= HL_MAX_SLIPPAGE_BPS)) {
      return { ...failedOrder(c, false, fail('HL_INVALID_PARAMS', `slippageBps must be in (0, ${HL_MAX_SLIPPAGE_BPS}]`)), ...extra };
    }
    const asset = await assetFor(c);
    if (isFailure(asset)) return { ...failedOrder(c, false, asset), ...extra };
    const pos = await getPosition(c);
    if (isFailure(pos)) return { ...failedOrder(c, false, pos), ...extra };
    if (!pos.position) return { ...failedOrder(c, false, fail('HL_NO_POSITION', `no open ${c} position`)), ...extra };

    const isBuy = pos.position.szi < 0; // buy back a short, sell a long
    const mark = await getMarkPrice(c);
    if (isFailure(mark)) return { ...failedOrder(c, isBuy, mark), ...extra };

    let size: string;
    let limitPx: string;
    try {
      size =
        opts.size !== undefined
          ? roundSize(Math.min(opts.size, pos.position.size), asset.szDecimals)
          : fraction === 1
            ? roundSize(pos.position.size, asset.szDecimals)
            : roundSize(pos.position.size * fraction, asset.szDecimals);
      limitPx = computeLimitPrice(mark.markPx, isBuy, slippageBps, asset.szDecimals);
    } catch (err) {
      return { ...failedOrder(c, isBuy, fail('HL_INVALID_PARAMS', errorDetail(err)), { markPx: mark.markPx }), ...extra };
    }

    const result = await submitOrder(cfg, asset, mark.markPx, { isBuy, size, limitPx, reduceOnly: true }, { coin: c, isBuy, warnings: [] });
    const out: HlCloseResult = { ...result, ...extra };
    const cancelTriggers = opts.size !== undefined ? opts.cancelTriggers === true : opts.cancelTriggers !== false;
    if (fraction === 1 && result.status === 'filled' && cancelTriggers) {
      const open = await getOpenOrders(c);
      if (!isFailure(open)) {
        for (const o of open.orders.filter((x) => x.isTrigger && x.reduceOnly)) {
          const cancelled = await cancelOrder(c, o.oid);
          if (cancelled.ok) out.cancelledTriggerOids.push(o.oid);
          else out.warnings.push(`TRIGGER_CANCEL_FAILED: ${o.oid} ${cancelled.detail ?? ''}`.trim());
        }
      }
    }
    return out;
  }

  return {
    isTestnet: HL_IS_TESTNET,
    isConfigured,
    getMarketMeta,
    getDemoCoinAvailability,
    getMids,
    getMarkPrice,
    getPosition,
    getOpenOrders,
    placeOrder,
    cancelOrder,
    closePosition,
    explorerAddressUrl: (address?: string) => {
      const a = address ?? readAccount();
      return typeof a === 'string' ? explorerAddressUrl(a) : undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// Default (process.env-backed) singleton + convenience functions
// ---------------------------------------------------------------------------

let defaultVenue: HyperliquidVenue | null = null;

/** Lazily created venue reading `process.env` on every call. */
export function getHyperliquidVenue(): HyperliquidVenue {
  defaultVenue ??= createHyperliquidVenue();
  return defaultVenue;
}

export const isConfigured = (): boolean => getHyperliquidVenue().isConfigured();
export const getMarketMeta = (force?: boolean): Promise<HlMarketMeta> => getHyperliquidVenue().getMarketMeta(force);
export const getDemoCoinAvailability = (coins?: readonly string[]): Promise<HlCoinAvailability[]> =>
  getHyperliquidVenue().getDemoCoinAvailability(coins);
export const getMids = (): Promise<Record<string, number>> => getHyperliquidVenue().getMids();
export const getMarkPrice = (coin: string): Promise<HlMarkPrice | HlFailure> => getHyperliquidVenue().getMarkPrice(coin);
export const getPosition = (coin: string): Promise<HlPositionSnapshot | HlFailure> => getHyperliquidVenue().getPosition(coin);
export const getOpenOrders = (coin?: string): Promise<{ ok: true; orders: HlOpenOrder[] } | HlFailure> =>
  getHyperliquidVenue().getOpenOrders(coin);
export const placeOrder = (params: PlaceOrderParams): Promise<HlOrderResult> => getHyperliquidVenue().placeOrder(params);
export const cancelOrder = (coin: string, oid: number): Promise<HlCancelResult> => getHyperliquidVenue().cancelOrder(coin, oid);
export const closePosition = (coin: string, fraction?: number, opts?: ClosePositionOptions): Promise<HlCloseResult> =>
  getHyperliquidVenue().closePosition(coin, fraction, opts);
