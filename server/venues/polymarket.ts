/**
 * Real Polymarket odds for the Glint glance card.
 *
 * Flow (all public, read-only, no API key):
 *   1. Gamma search   GET https://gamma-api.polymarket.com/public-search?q=<term>
 *      -> events, each with its binary (Yes/No) markets.
 *   2. Filter to tradable markets (active, not closed/archived, order book on,
 *      accepting orders, not expired) whose text mentions the asset, then rank.
 *   3. CLOB order book GET https://clob.polymarket.com/book?token_id=<YES token>
 *      -> best bid / best ask / last trade. Displayed price follows Polymarket's
 *      own rule: midpoint, unless the spread is wider than 10c, then last trade.
 *   4. CLOB history   GET https://clob.polymarket.com/prices-history?market=<YES token>&interval=1h&fidelity=1
 *      -> 1h delta = displayed price now minus the oldest point in the last hour.
 *
 * Nothing here ever invents a price. If Gamma fails, or no market matches, the
 * caller gets `{ ok: false, error }`. If the order book call fails, we fall back
 * to the Gamma market snapshot price and label it `priceSource: 'gamma_snapshot'`;
 * if that is also missing we return an error.
 */

export const GAMMA_BASE_URL = 'https://gamma-api.polymarket.com';
export const CLOB_BASE_URL = 'https://clob.polymarket.com';
export const POLYMARKET_SITE_URL = 'https://polymarket.com';

export const DEFAULT_TIMEOUT_MS = 2_500;
export const DEFAULT_CACHE_TTL_MS = 30_000;
/** Polymarket shows the last trade instead of the midpoint when the spread is wider than this. */
export const WIDE_SPREAD_THRESHOLD = 0.1;
/** Markets priced inside [min, max] are "contested" and rank above near-certain ones. */
export const CONTESTED_MIN_PRICE = 0.1;
export const CONTESTED_MAX_PRICE = 0.9;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type PolymarketPriceSource = 'clob_midpoint' | 'clob_last_trade' | 'gamma_snapshot';

/** Live odds for the best-matching binary market. All prices are for the YES outcome. */
export interface PolymarketOdds {
  conditionId: string;
  question: string;
  /** Event slug (used in the public URL). */
  slug: string;
  /** Market slug inside the event. */
  marketSlug: string;
  eventTitle: string;
  yesTokenId: string;
  /** YES price in cents (0-100), rounded to 0.1c. */
  yesPriceCents: number;
  /** Change over the last hour in cents (rounded to 0.1c); null when the CLOB has no 1h history. */
  delta1hCents: number | null;
  bestBidCents: number | null;
  bestAskCents: number | null;
  /** Lifetime traded volume of this market in USD. */
  volumeUsd: number;
  volume24hUsd: number;
  liquidityUsd: number;
  endDate: string | null;
  priceSource: PolymarketPriceSource;
  /** https://polymarket.com/event/<slug> */
  url: string;
  /** https://polymarket.com/event/<slug>/<marketSlug> (deep link to this exact market). */
  marketUrl: string;
  /** ISO timestamp of when the price was fetched from Polymarket. */
  fetchedAt: string;
  /** Always true: the value came from Polymarket's live APIs. Never set on fabricated data. */
  liveSource: true;
  /** True when served from the in-memory cache (still <= cache TTL old). */
  cached: boolean;
}

export type PolymarketErrorCode =
  | 'BAD_QUERY'
  | 'NO_MARKET'
  | 'GAMMA_UNAVAILABLE'
  | 'CLOB_UNAVAILABLE'
  | 'TIMEOUT';

export type PolymarketResult =
  | { ok: true; odds: PolymarketOdds }
  | { ok: false; error: PolymarketErrorCode; message: string; query: string };

export interface PolymarketOptions {
  fetchImpl?: typeof fetch;
  /** Per-request timeout. Default 2500 ms. */
  timeoutMs?: number;
  /** Cache TTL for successful lookups. Default 30 s. Set 0 to disable. */
  cacheTtlMs?: number;
  now?: () => number;
  /**
   * The market a signal was already shown with. findMarketForQuery keeps it while it is still
   * listed as active and has a price, so re-ranking never swaps the question (and the YES / NO
   * side) under a card; a new market is picked only when that one closed or disappeared.
   */
  preferConditionId?: string | null;
}

// ---------------------------------------------------------------------------
// Raw API shapes (only the fields we read)
// ---------------------------------------------------------------------------

export interface GammaMarket {
  id?: string;
  question?: string;
  conditionId?: string;
  slug?: string;
  endDate?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  clobTokenIds?: string | string[];
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  enableOrderBook?: boolean;
  acceptingOrders?: boolean;
  liquidityNum?: number;
  liquidity?: string | number;
  volumeNum?: number;
  volume?: string | number;
  volume24hr?: number;
  lastTradePrice?: number;
  groupItemTitle?: string;
}

export interface GammaEvent {
  id?: string;
  slug?: string;
  title?: string;
  active?: boolean;
  closed?: boolean;
  archived?: boolean;
  markets?: GammaMarket[];
}

export interface GammaSearchResponse {
  events?: GammaEvent[] | null;
}

export interface ClobBookLevel {
  price: string;
  size: string;
}

export interface ClobBook {
  bids?: ClobBookLevel[];
  asks?: ClobBookLevel[];
  last_trade_price?: string;
}

export interface ClobPriceHistory {
  history?: Array<{ t: number; p: number }>;
}

/** A tradable binary market that matched the query, before CLOB pricing. */
export interface MarketCandidate {
  conditionId: string;
  question: string;
  marketSlug: string;
  eventSlug: string;
  eventTitle: string;
  yesTokenId: string;
  /** Gamma's snapshot YES price (0-1), or null if not reported. */
  snapshotYesPrice: number | null;
  liquidityUsd: number;
  volumeUsd: number;
  volume24hUsd: number;
  endDate: string | null;
}

// ---------------------------------------------------------------------------
// Query resolution
// ---------------------------------------------------------------------------

interface AssetAliases {
  /** Term sent to Gamma search. */
  searchTerm: string;
  /** Whole-word patterns; a market must mention one of them to count as relevant. */
  aliases: string[];
}

/** Known tickers -> search term and relevance aliases. */
export const ASSET_ALIASES: Record<string, AssetAliases> = {
  ETH: { searchTerm: 'ethereum', aliases: ['ethereum', 'eth', 'ether'] },
  BTC: { searchTerm: 'bitcoin', aliases: ['bitcoin', 'btc'] },
  SOL: { searchTerm: 'solana', aliases: ['solana', 'sol'] },
  // "ton" alone matches sports names (Tony, Tondela), so only accept explicit forms.
  TON: { searchTerm: 'toncoin', aliases: ['toncoin', 'the open network'] },
};

const STOPWORDS = new Set([
  'will', 'the', 'a', 'an', 'of', 'in', 'on', 'by', 'to', 'be', 'is', 'at', 'for', 'and', 'or',
  'what', 'price', 'hit', 'reach', 'above', 'below',
]);

export interface ResolvedQuery {
  searchTerm: string;
  /** Lower-case tokens; a market is relevant if its text contains any of them as a whole word. */
  aliases: string[];
  ticker: string | null;
}

/** Turns "ETH", "$eth", "Ethereum" or free text into a search term plus relevance words. */
export function resolveQuery(query: string): ResolvedQuery | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const bare = trimmed.replace(/^\$/, '').toUpperCase();
  const known = ASSET_ALIASES[bare];
  if (known) return { searchTerm: known.searchTerm, aliases: known.aliases, ticker: bare };
  for (const [ticker, entry] of Object.entries(ASSET_ALIASES)) {
    if (entry.searchTerm === trimmed.toLowerCase()) {
      return { searchTerm: entry.searchTerm, aliases: entry.aliases, ticker };
    }
  }
  const tokens = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9$ ]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^\$/, ''))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  if (tokens.length === 0) return null;
  return { searchTerm: trimmed, aliases: [...new Set(tokens)], ticker: null };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word, case-insensitive match of any alias in `text`. */
export function mentionsAny(text: string, aliases: string[]): boolean {
  return aliases.some((alias) => new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i').test(text));
}

// ---------------------------------------------------------------------------
// Gamma parsing and ranking (pure)
// ---------------------------------------------------------------------------

/** Gamma encodes arrays as JSON strings ("[\"Yes\", \"No\"]"); accept both forms. */
export function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value !== 'string' || !value.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function toNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : 0;
}

/**
 * Converts one Gamma market into a candidate, or null if it is not a live,
 * tradable Yes/No market.
 */
export function toCandidate(event: GammaEvent, market: GammaMarket, nowMs: number): MarketCandidate | null {
  if (event.active === false || event.closed === true || event.archived === true) return null;
  if (market.active !== true || market.closed === true || market.archived === true) return null;
  if (market.enableOrderBook === false || market.acceptingOrders === false) return null;
  if (!market.conditionId || !market.question || !event.slug) return null;
  if (market.endDate) {
    const end = Date.parse(market.endDate);
    if (Number.isFinite(end) && end <= nowMs) return null;
  }
  const outcomes = parseJsonArray(market.outcomes).map((o) => o.trim().toLowerCase());
  const tokens = parseJsonArray(market.clobTokenIds);
  if (outcomes.length !== 2 || tokens.length !== 2) return null;
  const yesIdx = outcomes.indexOf('yes');
  if (yesIdx === -1 || !outcomes.includes('no')) return null;
  const yesTokenId = tokens[yesIdx];
  if (!yesTokenId) return null;

  const prices = parseJsonArray(market.outcomePrices).map(Number);
  const snap = prices[yesIdx];
  const snapshotYesPrice = Number.isFinite(snap) && snap >= 0 && snap <= 1 ? snap : null;

  return {
    conditionId: market.conditionId,
    question: market.question,
    marketSlug: market.slug ?? '',
    eventSlug: event.slug,
    eventTitle: event.title ?? '',
    yesTokenId,
    snapshotYesPrice,
    liquidityUsd: toNumber(market.liquidityNum ?? market.liquidity),
    volumeUsd: toNumber(market.volumeNum ?? market.volume),
    volume24hUsd: toNumber(market.volume24hr),
    endDate: market.endDate ?? null,
  };
}

export function isContested(c: MarketCandidate): boolean {
  return (
    c.snapshotYesPrice !== null &&
    c.snapshotYesPrice >= CONTESTED_MIN_PRICE &&
    c.snapshotYesPrice <= CONTESTED_MAX_PRICE
  );
}

/**
 * Ranking: contested markets (10c-90c) first (a 0.1c or 99.9c market says
 * nothing on a glance card), then by liquidity + 24h volume, then lifetime volume.
 */
export function compareCandidates(a: MarketCandidate, b: MarketCandidate): number {
  const tier = Number(isContested(b)) - Number(isContested(a));
  if (tier !== 0) return tier;
  const activity = b.liquidityUsd + b.volume24hUsd - (a.liquidityUsd + a.volume24hUsd);
  if (activity !== 0) return activity;
  return b.volumeUsd - a.volumeUsd;
}

/** Extracts, filters (tradable + relevant) and ranks candidates from a Gamma search response. */
export function rankCandidates(
  response: GammaSearchResponse,
  aliases: string[],
  nowMs: number,
): MarketCandidate[] {
  const seen = new Set<string>();
  const out: MarketCandidate[] = [];
  for (const event of response.events ?? []) {
    for (const market of event.markets ?? []) {
      const c = toCandidate(event, market, nowMs);
      if (!c || seen.has(c.conditionId)) continue;
      if (!mentionsAny(`${c.eventTitle} ${c.question}`, aliases)) continue;
      seen.add(c.conditionId);
      out.push(c);
    }
  }
  return out.sort(compareCandidates);
}

// ---------------------------------------------------------------------------
// CLOB parsing (pure)
// ---------------------------------------------------------------------------

export interface BookQuote {
  bestBid: number | null;
  bestAsk: number | null;
  lastTrade: number | null;
}

/** Best bid = highest bid, best ask = lowest ask (order of levels in the response is not relied on). */
export function parseBook(book: ClobBook): BookQuote {
  const levels = (side: ClobBookLevel[] | undefined) =>
    (side ?? []).map((l) => Number(l.price)).filter((p) => Number.isFinite(p) && p >= 0 && p <= 1);
  const bids = levels(book.bids);
  const asks = levels(book.asks);
  const last = Number(book.last_trade_price);
  return {
    bestBid: bids.length ? Math.max(...bids) : null,
    bestAsk: asks.length ? Math.min(...asks) : null,
    lastTrade: book.last_trade_price !== undefined && Number.isFinite(last) && last > 0 ? last : null,
  };
}

/**
 * Polymarket's display rule: midpoint of the book, unless the spread is wider
 * than 10c (or one side is empty), in which case the last trade price.
 */
export function displayPrice(q: BookQuote): { price: number; source: PolymarketPriceSource } | null {
  if (q.bestBid !== null && q.bestAsk !== null && q.bestAsk - q.bestBid <= WIDE_SPREAD_THRESHOLD + 1e-9) {
    return { price: (q.bestBid + q.bestAsk) / 2, source: 'clob_midpoint' };
  }
  if (q.lastTrade !== null) return { price: q.lastTrade, source: 'clob_last_trade' };
  if (q.bestBid !== null && q.bestAsk !== null) {
    return { price: (q.bestBid + q.bestAsk) / 2, source: 'clob_midpoint' };
  }
  return null;
}

/** Oldest price in the history window, or null if there is none. */
export function oldestHistoryPrice(h: ClobPriceHistory): number | null {
  const points = (h.history ?? []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.p));
  if (points.length === 0) return null;
  return points.reduce((oldest, p) => (p.t < oldest.t ? p : oldest)).p;
}

/** 0-1 price -> cents rounded to 0.1c. */
export function toCents(price: number): number {
  return Math.round(price * 1000) / 10;
}

export function eventUrl(eventSlug: string): string {
  return `${POLYMARKET_SITE_URL}/event/${encodeURIComponent(eventSlug)}`;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

class HttpError extends Error {
  constructor(
    message: string,
    readonly timeout: boolean,
  ) {
    super(message);
  }
}

async function getJson<T>(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const isTimeout = name === 'TimeoutError' || name === 'AbortError';
    throw new HttpError(
      isTimeout ? `timed out after ${timeoutMs} ms: ${url}` : `network error: ${(err as Error)?.message ?? err}`,
      isTimeout,
    );
  }
  if (!res.ok) throw new HttpError(`HTTP ${res.status} from ${url}`, false);
  try {
    return (await res.json()) as T;
  } catch {
    throw new HttpError(`invalid JSON from ${url}`, false);
  }
}

export function gammaSearchUrl(searchTerm: string): string {
  const params = new URLSearchParams({
    q: searchTerm,
    limit_per_type: '10',
    events_status: 'active',
    keep_closed_markets: '0',
    search_profiles: 'false',
    search_tags: 'false',
  });
  return `${GAMMA_BASE_URL}/public-search?${params.toString()}`;
}

export function clobBookUrl(tokenId: string): string {
  return `${CLOB_BASE_URL}/book?token_id=${encodeURIComponent(tokenId)}`;
}

export function clobHistoryUrl(tokenId: string): string {
  return `${CLOB_BASE_URL}/prices-history?market=${encodeURIComponent(tokenId)}&interval=1h&fidelity=1`;
}

// ---------------------------------------------------------------------------
// Cache
// ---------------------------------------------------------------------------

interface CacheEntry {
  expiresAt: number;
  odds: PolymarketOdds;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<PolymarketResult>>();

export function clearPolymarketCache(): void {
  cache.clear();
  inflight.clear();
}

// ---------------------------------------------------------------------------
// Main entry points
// ---------------------------------------------------------------------------

/** Fetches live CLOB pricing for one candidate. Exposed for pinned markets / tests. */
export async function priceCandidate(
  candidate: MarketCandidate,
  options: PolymarketOptions = {},
): Promise<{ ok: true; odds: PolymarketOdds } | { ok: false; error: PolymarketErrorCode; message: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;

  const [bookRes, historyRes] = await Promise.allSettled([
    getJson<ClobBook>(clobBookUrl(candidate.yesTokenId), fetchImpl, timeoutMs),
    getJson<ClobPriceHistory>(clobHistoryUrl(candidate.yesTokenId), fetchImpl, timeoutMs),
  ]);

  let quote: BookQuote = { bestBid: null, bestAsk: null, lastTrade: null };
  let priced: { price: number; source: PolymarketPriceSource } | null = null;
  if (bookRes.status === 'fulfilled') {
    quote = parseBook(bookRes.value);
    priced = displayPrice(quote);
  }
  if (!priced && candidate.snapshotYesPrice !== null) {
    priced = { price: candidate.snapshotYesPrice, source: 'gamma_snapshot' };
  }
  if (!priced) {
    const reason = bookRes.status === 'rejected' ? (bookRes.reason as Error).message : 'empty order book';
    const timeout = bookRes.status === 'rejected' && (bookRes.reason as HttpError).timeout === true;
    return {
      ok: false,
      error: timeout ? 'TIMEOUT' : 'CLOB_UNAVAILABLE',
      message: `No live price for "${candidate.question}": ${reason}`,
    };
  }

  const oldest = historyRes.status === 'fulfilled' ? oldestHistoryPrice(historyRes.value) : null;
  const yesPriceCents = toCents(priced.price);
  const delta1hCents = oldest === null ? null : Math.round((yesPriceCents - toCents(oldest)) * 10) / 10;

  return {
    ok: true,
    odds: {
      conditionId: candidate.conditionId,
      question: candidate.question,
      slug: candidate.eventSlug,
      marketSlug: candidate.marketSlug,
      eventTitle: candidate.eventTitle,
      yesTokenId: candidate.yesTokenId,
      yesPriceCents,
      delta1hCents,
      bestBidCents: quote.bestBid === null ? null : toCents(quote.bestBid),
      bestAskCents: quote.bestAsk === null ? null : toCents(quote.bestAsk),
      volumeUsd: Math.round(candidate.volumeUsd),
      volume24hUsd: Math.round(candidate.volume24hUsd),
      liquidityUsd: Math.round(candidate.liquidityUsd),
      endDate: candidate.endDate,
      priceSource: priced.source,
      url: eventUrl(candidate.eventSlug),
      marketUrl: candidate.marketSlug
        ? `${eventUrl(candidate.eventSlug)}/${encodeURIComponent(candidate.marketSlug)}`
        : eventUrl(candidate.eventSlug),
      fetchedAt: new Date(now()).toISOString(),
      liveSource: true,
      cached: false,
    },
  };
}

/** Searches Gamma and returns ranked, tradable, relevant candidates (no CLOB calls). */
export async function searchMarkets(
  query: string,
  options: PolymarketOptions = {},
): Promise<{ ok: true; candidates: MarketCandidate[] } | { ok: false; error: PolymarketErrorCode; message: string }> {
  const resolved = resolveQuery(query);
  if (!resolved) return { ok: false, error: 'BAD_QUERY', message: 'Query is empty.' };
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  let response: GammaSearchResponse;
  try {
    response = await getJson<GammaSearchResponse>(gammaSearchUrl(resolved.searchTerm), fetchImpl, timeoutMs);
  } catch (err) {
    const e = err as HttpError;
    return { ok: false, error: e.timeout ? 'TIMEOUT' : 'GAMMA_UNAVAILABLE', message: `Gamma search failed: ${e.message}` };
  }
  return { ok: true, candidates: rankCandidates(response, resolved.aliases, now()) };
}

/**
 * Finds the best live binary Polymarket market for a ticker ("ETH", "$sol") or
 * free-text query ("fed rate cut") and returns its live YES odds.
 * Successful results are cached in memory for `cacheTtlMs` (default 30 s).
 */
export async function findMarketForQuery(query: string, options: PolymarketOptions = {}): Promise<PolymarketResult> {
  const queryKey = query.trim().toLowerCase().replace(/^\$/, '');
  const prefer = options.preferConditionId || null;
  const key = prefer ? `${queryKey}#${prefer}` : queryKey;
  const now = options.now ?? Date.now;
  const ttl = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  const hit = cache.get(key) ?? (prefer ? cache.get(queryKey) : undefined);
  if (ttl > 0 && hit && hit.expiresAt > now() && (!prefer || hit.odds.conditionId === prefer)) {
    return { ok: true, odds: { ...hit.odds, cached: true } };
  }

  const pending = inflight.get(key);
  if (pending) return pending;

  const run = (async (): Promise<PolymarketResult> => {
    const search = await searchMarkets(query, options);
    if (!search.ok) return { ...search, query };
    // The market the card already shows, while it is still listed (active, tradable) and priced.
    const pinned = prefer ? search.candidates.find((c) => c.conditionId === prefer) : undefined;
    if (pinned) {
      const kept = await priceCandidate(pinned, options);
      if (kept.ok) {
        if (ttl > 0) cache.set(key, { expiresAt: now() + ttl, odds: kept.odds });
        return kept;
      }
    }
    const best = search.candidates.find((c) => c !== pinned) ?? null;
    if (!best) {
      return { ok: false, error: 'NO_MARKET', message: `No active Polymarket market matches "${query}".`, query };
    }
    const priced = await priceCandidate(best, options);
    if (!priced.ok) return { ...priced, query };
    if (ttl > 0) cache.set(prefer ? key : queryKey, { expiresAt: now() + ttl, odds: priced.odds });
    return priced;
  })();

  inflight.set(key, run);
  try {
    return await run;
  } finally {
    inflight.delete(key);
  }
}
