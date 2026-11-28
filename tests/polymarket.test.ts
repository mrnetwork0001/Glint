import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type GammaEvent,
  type GammaMarket,
  type GammaSearchResponse,
  clearPolymarketCache,
  displayPrice,
  findMarketForQuery,
  mentionsAny,
  oldestHistoryPrice,
  parseBook,
  rankCandidates,
  resolveQuery,
  toCandidate,
} from '../server/venues/polymarket.ts';

const NOW = Date.parse('2026-11-24T18:00:00Z');

function market(over: Partial<GammaMarket> & { id: string }): GammaMarket {
  return {
    question: `Will Ethereum reach $${over.id} in November?`,
    conditionId: `0xcond${over.id}`,
    slug: `will-ethereum-reach-${over.id}`,
    endDate: '2026-12-01T05:00:00Z',
    outcomes: '["Yes", "No"]',
    outcomePrices: '["0.5", "0.5"]',
    clobTokenIds: `["yes${over.id}", "no${over.id}"]`,
    active: true,
    closed: false,
    archived: false,
    enableOrderBook: true,
    acceptingOrders: true,
    liquidityNum: 1000,
    volumeNum: 5000,
    volume24hr: 100,
    ...over,
  };
}

function event(markets: GammaMarket[], over: Partial<GammaEvent> = {}): GammaEvent {
  return {
    slug: 'what-price-will-ethereum-hit-in-november-2026',
    title: 'What price will Ethereum hit in November?',
    active: true,
    closed: false,
    markets,
    ...over,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Routes mocked fetch calls by URL prefix. */
function router(routes: Record<string, () => Response | Promise<Response>>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    for (const [prefix, handler] of Object.entries(routes)) if (url.startsWith(prefix)) return handler();
    throw new Error(`unexpected fetch ${url}`);
  });
}

beforeEach(() => clearPolymarketCache());

describe('query resolution', () => {
  it('maps tickers to search terms and relevance aliases', () => {
    expect(resolveQuery('$eth')).toMatchObject({ searchTerm: 'ethereum', ticker: 'ETH' });
    expect(resolveQuery('BTC')?.aliases).toContain('bitcoin');
    expect(resolveQuery('Solana')).toMatchObject({ ticker: 'SOL' });
    expect(resolveQuery('   ')).toBeNull();
    expect(resolveQuery('Fed rate cut')?.aliases).toEqual(['fed', 'rate', 'cut']);
  });

  it('matches whole words only (TON must not match Tony or Tondela)', () => {
    const ton = resolveQuery('TON')!.aliases;
    expect(mentionsAny('Tony Pollard rushing yards', ton)).toBe(false);
    expect(mentionsAny('GD Chaves vs. CD Tondela', ton)).toBe(false);
    expect(mentionsAny('Will Toncoin hit $10?', ton)).toBe(true);
    expect(mentionsAny('Will ETH flip BTC?', ['eth'])).toBe(true);
    expect(mentionsAny('Whether it rains', ['eth'])).toBe(false);
  });
});

describe('Gamma parsing', () => {
  it('extracts the YES token by outcome name, not position', () => {
    const c = toCandidate(event([]), market({ id: '1', outcomes: '["No", "Yes"]', outcomePrices: '["0.7", "0.3"]' }), NOW);
    expect(c).toMatchObject({ yesTokenId: 'no1', snapshotYesPrice: 0.3 });
  });

  it('rejects closed, archived, expired, non-binary and not-accepting markets', () => {
    const e = event([]);
    expect(toCandidate(e, market({ id: '1', closed: true }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', active: false }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', archived: true }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', acceptingOrders: false }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', enableOrderBook: false }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', endDate: '2026-11-01T00:00:00Z' }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', outcomes: '["A","B","C"]' }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1', outcomes: '["Trump","Harris"]' }), NOW)).toBeNull();
    expect(toCandidate(event([], { closed: true }), market({ id: '1' }), NOW)).toBeNull();
    expect(toCandidate(e, market({ id: '1' }), NOW)).not.toBeNull();
  });

  it('ranks contested markets first, then by liquidity + 24h volume, and drops irrelevant ones', () => {
    const response: GammaSearchResponse = {
      events: [
        event([
          market({ id: 'huge-but-certain', outcomePrices: '["0.002","0.998"]', liquidityNum: 900_000 }),
          market({ id: 'small-contested', outcomePrices: '["0.4","0.6"]', liquidityNum: 1_000, volume24hr: 10 }),
          market({ id: 'big-contested', outcomePrices: '["0.6","0.4"]', liquidityNum: 50_000, volume24hr: 5_000 }),
          market({ id: 'closed', closed: true, liquidityNum: 1e9 }),
        ]),
        event([market({ id: 'x', question: 'Will Tony Pollard rush 1000 yards?', liquidityNum: 1e7 })], {
          slug: 'nfl',
          title: 'NFL props',
        }),
      ],
    };
    const ranked = rankCandidates(response, resolveQuery('ETH')!.aliases, NOW);
    expect(ranked.map((c) => c.conditionId)).toEqual(['0xcondbig-contested', '0xcondsmall-contested', '0xcondhuge-but-certain']);
  });
});

describe('CLOB parsing', () => {
  it('finds best bid/ask regardless of level order', () => {
    const q = parseBook({
      bids: [{ price: '0.01', size: '5' }, { price: '0.39', size: '5' }, { price: '0.2', size: '1' }],
      asks: [{ price: '0.9', size: '5' }, { price: '0.41', size: '5' }],
      last_trade_price: '0.42',
    });
    expect(q).toEqual({ bestBid: 0.39, bestAsk: 0.41, lastTrade: 0.42 });
    expect(displayPrice(q)).toEqual({ price: 0.4, source: 'clob_midpoint' });
  });

  it('uses last trade when the spread is wider than 10c (Polymarket display rule)', () => {
    expect(displayPrice({ bestBid: 0.2, bestAsk: 0.5, lastTrade: 0.33 })).toEqual({ price: 0.33, source: 'clob_last_trade' });
    expect(displayPrice({ bestBid: null, bestAsk: 0.5, lastTrade: 0.33 })).toEqual({ price: 0.33, source: 'clob_last_trade' });
    expect(displayPrice({ bestBid: null, bestAsk: null, lastTrade: null })).toBeNull();
  });

  it('takes the oldest point of the 1h history', () => {
    expect(oldestHistoryPrice({ history: [{ t: 3, p: 0.5 }, { t: 1, p: 0.42 }, { t: 2, p: 0.45 }] })).toBe(0.42);
    expect(oldestHistoryPrice({ history: [] })).toBeNull();
  });
});

describe('findMarketForQuery (mocked HTTP)', () => {
  const gamma: GammaSearchResponse = {
    events: [
      event([
        market({ id: '3000', outcomePrices: '["0.55","0.45"]', liquidityNum: 20_000, volumeNum: 123_456.7 }),
        market({ id: '9000', outcomePrices: '["0.001","0.999"]', liquidityNum: 500_000 }),
      ]),
    ],
  };

  it('returns live odds from the order book with a 1h delta and a polymarket.com URL', async () => {
    const fetchImpl = router({
      'https://gamma-api.polymarket.com/public-search?': () => json(gamma),
      'https://clob.polymarket.com/book?token_id=yes3000': () =>
        json({ bids: [{ price: '0.53', size: '10' }], asks: [{ price: '0.55', size: '10' }], last_trade_price: '0.54' }),
      'https://clob.polymarket.com/prices-history?market=yes3000&interval=1h': () =>
        json({ history: [{ t: 1, p: 0.5 }, { t: 2, p: 0.52 }] }),
    });
    const r = await findMarketForQuery('ETH', { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => NOW });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.odds).toMatchObject({
      conditionId: '0xcond3000',
      question: 'Will Ethereum reach $3000 in November?',
      slug: 'what-price-will-ethereum-hit-in-november-2026',
      yesTokenId: 'yes3000',
      yesPriceCents: 54,
      delta1hCents: 4,
      bestBidCents: 53,
      bestAskCents: 55,
      volumeUsd: 123_457,
      priceSource: 'clob_midpoint',
      url: 'https://polymarket.com/event/what-price-will-ethereum-hit-in-november-2026',
      marketUrl: 'https://polymarket.com/event/what-price-will-ethereum-hit-in-november-2026/will-ethereum-reach-3000',
      fetchedAt: new Date(NOW).toISOString(),
      liveSource: true,
      cached: false,
    });
    const searchUrl = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(searchUrl.searchParams.get('q')).toBe('ethereum');
    expect(searchUrl.searchParams.get('events_status')).toBe('active');
  });

  it('serves repeat lookups from the 30 s cache and refetches after expiry', async () => {
    let t = NOW;
    const fetchImpl = router({
      'https://gamma-api.polymarket.com/': () => json(gamma),
      'https://clob.polymarket.com/book': () => json({ bids: [{ price: '0.5', size: '1' }], asks: [{ price: '0.52', size: '1' }] }),
      'https://clob.polymarket.com/prices-history': () => json({ history: [] }),
    });
    const opts = { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => t };
    const first = await findMarketForQuery('ETH', opts);
    expect(first.ok && first.odds.delta1hCents).toBeNull();
    const second = await findMarketForQuery('$eth', opts);
    expect(second.ok && second.odds.cached).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    t += 31_000;
    await findMarketForQuery('ETH', opts);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });

  it('returns NO_MARKET instead of fabricating odds when nothing relevant is tradable', async () => {
    const fetchImpl = router({ 'https://gamma-api.polymarket.com/': () => json({ events: [] }) });
    const r = await findMarketForQuery('TON', { fetchImpl: fetchImpl as unknown as typeof fetch, now: () => NOW });
    expect(r).toMatchObject({ ok: false, error: 'NO_MARKET', query: 'TON' });
  });

  it('returns GAMMA_UNAVAILABLE on HTTP errors and TIMEOUT on slow responses', async () => {
    const down = router({ 'https://gamma-api.polymarket.com/': () => new Response('oops', { status: 503 }) });
    expect(await findMarketForQuery('BTC', { fetchImpl: down as unknown as typeof fetch })).toMatchObject({
      ok: false,
      error: 'GAMMA_UNAVAILABLE',
    });
    const slow = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))),
    );
    expect(await findMarketForQuery('SOL', { fetchImpl: slow as unknown as typeof fetch, timeoutMs: 20 })).toMatchObject({
      ok: false,
      error: 'TIMEOUT',
    });
  });

  it('falls back to the labelled Gamma snapshot when the order book is down, and errors if no price at all', async () => {
    const bookDown = router({
      'https://gamma-api.polymarket.com/': () => json(gamma),
      'https://clob.polymarket.com/': () => new Response('down', { status: 500 }),
    });
    const r = await findMarketForQuery('ETH', { fetchImpl: bookDown as unknown as typeof fetch, now: () => NOW });
    expect(r).toMatchObject({ ok: true, odds: { yesPriceCents: 55, priceSource: 'gamma_snapshot', delta1hCents: null } });

    clearPolymarketCache();
    const noSnapshot: GammaSearchResponse = { events: [event([market({ id: '1', outcomePrices: undefined })])] };
    const nothing = router({
      'https://gamma-api.polymarket.com/': () => json(noSnapshot),
      'https://clob.polymarket.com/': () => new Response('down', { status: 500 }),
    });
    expect(await findMarketForQuery('ETH', { fetchImpl: nothing as unknown as typeof fetch, now: () => NOW })).toMatchObject({
      ok: false,
      error: 'CLOB_UNAVAILABLE',
    });
  });
});

describe('audit: a hydrated signal keeps its market', () => {
  beforeEach(() => clearPolymarketCache());
  const book = () => json({ bids: [{ price: '0.5', size: '1' }], asks: [{ price: '0.52', size: '1' }] });
  const routes = (gamma: GammaSearchResponse) =>
    router({
      'https://gamma-api.polymarket.com/': () => json(gamma),
      'https://clob.polymarket.com/book': book,
      'https://clob.polymarket.com/prices-history': () => json({ history: [] }),
    });

  it('keeps the preferred conditionId while it is active, even when another market now ranks first', async () => {
    const gamma: GammaSearchResponse = { events: [event([market({ id: '3000', liquidityNum: 1_000 }), market({ id: '3500', liquidityNum: 90_000 })])] };
    const fetchImpl = routes(gamma) as unknown as typeof fetch;
    const fresh = await findMarketForQuery('ETH', { fetchImpl, now: () => NOW });
    expect(fresh.ok && fresh.odds.conditionId).toBe('0xcond3500');
    const pinned = await findMarketForQuery('ETH', { fetchImpl, now: () => NOW, preferConditionId: '0xcond3000' });
    expect(pinned.ok && pinned.odds.conditionId).toBe('0xcond3000');
  });

  it('picks a new market when the preferred one closed or disappeared', async () => {
    const gamma: GammaSearchResponse = { events: [event([market({ id: '3000', closed: true }), market({ id: '3500' })])] };
    const r = await findMarketForQuery('ETH', { fetchImpl: routes(gamma) as unknown as typeof fetch, now: () => NOW, preferConditionId: '0xcond3000', cacheTtlMs: 0 });
    expect(r.ok && r.odds.conditionId).toBe('0xcond3500');
  });
});
