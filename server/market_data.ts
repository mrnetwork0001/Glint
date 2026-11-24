/**
 * Read-only Hyperliquid TESTNET market data for signal hydration and the position guardian.
 *
 * Uses the public info endpoint (no keys): metaAndAssetCtxs (mark, prevDay, funding),
 * candleSnapshot (sparkline) and clearinghouseState (positions of the configured master account).
 * Trading lives in ./venues/hyperliquid.ts; this module never signs anything.
 */
import { HL_TESTNET_API_URL } from './venues/hyperliquid.ts';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface CoinMarketContext {
  coin: string;
  markPx: number;
  midPx: number | null;
  prevDayPx: number | null;
  change24hPct: number;
  /** Hourly funding rate in basis points. */
  fundingRateBp: number;
  isDelisted: boolean;
  fetchedAt: number;
}

export interface ClearinghousePosition {
  coin: string;
  szi: string;
  entryPx: string;
  positionValue: string;
  unrealizedPnl: string;
  liquidationPx: string | null;
  leverage: { type: string; value: number };
}

export interface ClearinghouseState {
  marginSummary: { accountValue: string; totalMarginUsed?: string };
  assetPositions: Array<{ position: ClearinghousePosition }>;
  time?: number;
}

export interface MarketDataStatus {
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
}

export interface MarketData {
  readonly infoUrl: string;
  getAssetContexts(force?: boolean): Promise<Record<string, CoinMarketContext>>;
  getCoinContext(coin: string): Promise<CoinMarketContext | null>;
  getSparkline(coin: string, points?: number): Promise<number[]>;
  getClearinghouseState(user: string, force?: boolean): Promise<ClearinghouseState>;
  getMids(): Promise<Record<string, number>>;
  status(): MarketDataStatus;
}

export interface MarketDataOptions {
  fetchImpl?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  ctxTtlMs?: number;
  sparkTtlMs?: number;
  stateTtlMs?: number;
}

const INFO_URL = `${HL_TESTNET_API_URL}/info`;

export function createMarketData(opts: MarketDataOptions = {}): MarketData {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? 3_000;
  const ctxTtl = opts.ctxTtlMs ?? 4_000;
  const sparkTtl = opts.sparkTtlMs ?? 60_000;
  const stateTtl = opts.stateTtlMs ?? 3_000;
  const st: MarketDataStatus = { lastOkAt: null, lastError: null, lastErrorAt: null };

  let ctxCache: { at: number; data: Record<string, CoinMarketContext> } | null = null;
  let ctxInflight: Promise<Record<string, CoinMarketContext>> | null = null;
  const sparkCache = new Map<string, { at: number; pts: number[] }>();
  const stateCache = new Map<string, { at: number; state: ClearinghouseState }>();

  async function post<T>(body: unknown): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HL testnet info HTTP ${res.status}`);
      const json = (await res.json()) as T;
      st.lastOkAt = now();
      return json;
    } catch (err) {
      const msg = controller.signal.aborted ? 'HL testnet info timeout' : (err as Error).message;
      st.lastError = msg;
      st.lastErrorAt = now();
      throw new Error(msg);
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadContexts(): Promise<Record<string, CoinMarketContext>> {
    type Universe = { universe: Array<{ name: string; isDelisted?: boolean }> };
    type Ctx = { markPx?: string; midPx?: string | null; prevDayPx?: string; funding?: string };
    const raw = await post<[Universe, Ctx[]]>({ type: 'metaAndAssetCtxs' });
    if (!Array.isArray(raw) || !raw[0]?.universe || !Array.isArray(raw[1])) throw new Error('unexpected metaAndAssetCtxs shape');
    const at = now();
    const out: Record<string, CoinMarketContext> = {};
    raw[0].universe.forEach((u, i) => {
      const c = raw[1][i];
      const markPx = Number(c?.markPx);
      if (!c || !(markPx > 0)) return;
      const prev = Number(c.prevDayPx);
      out[u.name] = {
        coin: u.name,
        markPx,
        midPx: c.midPx ? Number(c.midPx) : null,
        prevDayPx: prev > 0 ? prev : null,
        change24hPct: prev > 0 ? Math.round(((markPx - prev) / prev) * 10_000) / 100 : 0,
        fundingRateBp: Number.isFinite(Number(c.funding)) ? Math.round(Number(c.funding) * 10_000 * 1000) / 1000 : 0,
        isDelisted: u.isDelisted === true,
        fetchedAt: at,
      };
    });
    return out;
  }

  async function getAssetContexts(force = false): Promise<Record<string, CoinMarketContext>> {
    if (!force && ctxCache && now() - ctxCache.at < ctxTtl) return ctxCache.data;
    if (ctxInflight) return ctxInflight;
    ctxInflight = loadContexts()
      .then((data) => {
        ctxCache = { at: now(), data };
        return data;
      })
      .finally(() => {
        ctxInflight = null;
      });
    return ctxInflight;
  }

  async function getCoinContext(coin: string): Promise<CoinMarketContext | null> {
    const all = await getAssetContexts();
    return all[coin.toUpperCase()] ?? null;
  }

  async function getSparkline(coin: string, points = 8): Promise<number[]> {
    const c = coin.toUpperCase();
    const hit = sparkCache.get(c);
    if (hit && now() - hit.at < sparkTtl) return hit.pts;
    const end = now();
    const start = end - (points + 1) * 3_600_000;
    const candles = await post<Array<{ c: string }>>({
      type: 'candleSnapshot',
      req: { coin: c, interval: '1h', startTime: start, endTime: end },
    });
    const pts = (Array.isArray(candles) ? candles : [])
      .map((k) => Number(k.c))
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(-points);
    sparkCache.set(c, { at: now(), pts });
    return pts;
  }

  async function getClearinghouseState(user: string, force = false): Promise<ClearinghouseState> {
    const key = user.toLowerCase();
    const hit = stateCache.get(key);
    if (!force && hit && now() - hit.at < stateTtl) return hit.state;
    const state = await post<ClearinghouseState>({ type: 'clearinghouseState', user });
    if (!state || !Array.isArray(state.assetPositions) || !state.marginSummary) throw new Error('unexpected clearinghouseState shape');
    stateCache.set(key, { at: now(), state });
    return state;
  }

  async function getMids(): Promise<Record<string, number>> {
    const raw = await post<Record<string, string>>({ type: 'allMids' });
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw ?? {})) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out[k] = n;
    }
    return out;
  }

  return {
    infoUrl: INFO_URL,
    getAssetContexts,
    getCoinContext,
    getSparkline,
    getClearinghouseState,
    getMids,
    status: () => ({ ...st }),
  };
}
