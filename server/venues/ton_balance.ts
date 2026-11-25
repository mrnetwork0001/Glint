/**
 * Read-only TON MAINNET balance of the wearer's own wallet (`GLINT_TON_WALLET_ADDRESS`).
 *
 * One public call, no key required:
 *   GET https://toncenter.com/api/v2/getAddressBalance?address=<address>
 *   -> { "ok": true, "result": "<nanotons as a decimal string>" }
 * An optional `TONCENTER_API_KEY` is sent as the `X-API-Key` header (higher rate limit).
 *
 * This module holds no key and cannot sign or send anything. It never invents a balance either:
 *   - no address                      -> NOT_CONFIGURED
 *   - address fails validation        -> UNAVAILABLE "invalid TON address" (no request is made)
 *   - HTTP error, `ok: false`, timeout, unexpected body -> UNAVAILABLE with the reason
 * A balance is only LIVE when toncenter returned it within the last `cacheTtlMs` (30 s). Failures
 * are not cached, and an expired balance is never served in place of a failed refresh.
 *
 * The USD value is the balance times the TON mark the caller passes in (the Hyperliquid mark the
 * server already fetched); without a positive price it is null, not a guess.
 */
import { ASSET_DECIMALS, formatUnits, validateTonAddress } from '../../src/domain/ton_links.ts';
import type { WalletTon } from '../../src/types/glint_plus.ts';
import type { FetchLike } from '../market_data.ts';

export const TONCENTER_BALANCE_URL = 'https://toncenter.com/api/v2/getAddressBalance';
export const DEFAULT_TIMEOUT_MS = 3_000;
export const DEFAULT_CACHE_TTL_MS = 30_000;

export interface TonBalanceOptions {
  /** The wearer's wallet (friendly or raw form). Empty / missing -> NOT_CONFIGURED. */
  address: string | null | undefined;
  /** Optional toncenter API key. */
  apiKey?: string;
  fetchImpl?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export interface TonBalance {
  /** `tonUsdPx`: current TON price in USD, or null when the caller has none. */
  getBalance(tonUsdPx: number | null): Promise<WalletTon>;
  /** True when an address was supplied (even an invalid one: that is a setup error, not "off"). */
  readonly configured: boolean;
}

/** toncenter v2 envelope: `result` on success, `error` (+ `code`) on failure. */
interface ToncenterReply {
  ok?: unknown;
  result?: unknown;
  error?: unknown;
}

/**
 * Nanotons as sent by toncenter -> TON. The division is done on a BigInt, so no precision is lost
 * before the final display number. Null when the value is not a whole non-negative amount.
 */
export function nanotonsToTon(nanotons: unknown): number | null {
  const text = typeof nanotons === 'number' && Number.isSafeInteger(nanotons) ? String(nanotons) : nanotons;
  if (typeof text !== 'string' || !/^\d{1,30}$/.test(text)) return null;
  return Number(formatUnits(BigInt(text), ASSET_DECIMALS.TON));
}

/** Balance x price, rounded to cents; null without a usable positive price. */
export function tonUsdValue(balanceTon: number, tonUsdPx: number | null): number | null {
  if (typeof tonUsdPx !== 'number' || !Number.isFinite(tonUsdPx) || tonUsdPx <= 0) return null;
  return Math.round(balanceTon * tonUsdPx * 100) / 100;
}

function cleanError(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** The reason toncenter gave, if any ("Incorrect address", "Ratelimit exceed", ...). */
function upstreamReason(body: ToncenterReply | null): string | null {
  if (!body) return null;
  if (typeof body.error === 'string' && body.error.trim()) return body.error;
  if (body.ok === false && typeof body.result === 'string' && body.result.trim()) return body.result;
  return null;
}

export function createTonBalance(opts: TonBalanceOptions): TonBalance {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const apiKey = opts.apiKey?.trim() || null;

  const input = typeof opts.address === 'string' ? opts.address.trim() : '';
  const configured = input.length > 0;
  const parsed = configured ? validateTonAddress(input) : null;

  let cache: { at: number; balanceTon: number } | null = null;
  let inflight: Promise<number> | null = null;

  async function load(address: string): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (apiKey) headers['X-API-Key'] = apiKey;
      const res = await fetchImpl(`${TONCENTER_BALANCE_URL}?address=${encodeURIComponent(address)}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => null)) as ToncenterReply | null;
      const reason = body && typeof body === 'object' ? upstreamReason(body) : null;
      if (!res.ok) throw new Error(`toncenter HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
      if (!body || typeof body !== 'object' || typeof body.ok !== 'boolean') throw new Error('unexpected toncenter response');
      if (!body.ok) throw new Error(`toncenter error: ${reason ?? 'request failed'}`);
      const balanceTon = nanotonsToTon(body.result);
      if (balanceTon === null) throw new Error('unexpected toncenter response');
      return balanceTon;
    } catch (err) {
      throw new Error(controller.signal.aborted ? 'toncenter timeout' : cleanError((err as Error).message) || 'toncenter request failed');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Cached balance while fresh; otherwise one shared request for all concurrent callers. */
  function freshBalance(address: string): Promise<number> {
    if (cache && now() - cache.at < cacheTtlMs) return Promise.resolve(cache.balanceTon);
    if (!inflight) {
      inflight = load(address)
        .then((balanceTon) => {
          cache = { at: now(), balanceTon };
          return balanceTon;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  function unavailable(address: string, error: string): WalletTon {
    return { status: 'UNAVAILABLE', address, balanceTon: null, usdValue: null, error };
  }

  async function getBalance(tonUsdPx: number | null): Promise<WalletTon> {
    if (!parsed) return { status: 'NOT_CONFIGURED', address: null, balanceTon: null, usdValue: null, error: null };
    if (!parsed.valid) return unavailable(input, 'invalid TON address');
    const address = parsed.friendlyUrlSafe;
    // A testnet-flagged address has no meaningful mainnet balance: say so instead of showing 0.
    if (parsed.testOnly) return unavailable(address, 'testnet-only TON address (Glint reads mainnet)');
    try {
      const balanceTon = await freshBalance(address);
      return { status: 'LIVE', address, balanceTon, usdValue: tonUsdValue(balanceTon, tonUsdPx), error: null };
    } catch (err) {
      return unavailable(address, (err as Error).message);
    }
  }

  return { getBalance, configured };
}
