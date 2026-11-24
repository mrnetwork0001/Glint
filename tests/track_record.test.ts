import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  detectCoin,
  detectDirection,
  evaluateCall,
  formatTrackRecordLabel,
  normalizeSenderHandle,
  parseCallFromText,
  signedMovePct,
  summarizeSender,
  type GradedCallInput,
  type TrackedCall,
} from '../src/domain/track_record.ts';
import {
  CandleCache,
  candleOpenTime,
  createTrackRecordStore,
  fetchCandles,
  HYPERLIQUID_MAINNET_INFO_URL,
  pickInterval,
  type FetchLike,
} from '../server/track_record_store.ts';
import {
  exportMessageTimestamp,
  extractCallsFromExport,
  flattenExportText,
  parseCliArgs,
  type TelegramExport,
} from '../scripts/import_telegram_export.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN15 = 15 * 60_000;
const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);

function call(overrides: Partial<GradedCallInput> = {}): GradedCallInput {
  return {
    sender: '@MacroDesk',
    chatId: '-100123',
    coin: 'ETH',
    direction: 'LONG',
    timestamp: NOW - 2 * DAY,
    entryPx: 3000,
    messageId: 1,
    ...overrides,
  };
}

describe('evaluateCall', () => {
  const base: TrackedCall = call();

  it('grades LONG green when price rises and red when it falls', () => {
    expect(evaluateCall(base, 3100)).toBe('GREEN');
    expect(evaluateCall(base, 2900)).toBe('RED');
  });

  it('inverts the grade for SHORT calls', () => {
    const short = { ...base, direction: 'SHORT' as const };
    expect(evaluateCall(short, 2900)).toBe('GREEN');
    expect(evaluateCall(short, 3100)).toBe('RED');
  });

  it('treats an unchanged price as RED (a call must be right, not flat)', () => {
    expect(evaluateCall(base, 3000)).toBe('RED');
  });

  it('applies minMovePct', () => {
    expect(evaluateCall(base, 3010, { minMovePct: 0.5 })).toBe('RED'); // +0.33%
    expect(evaluateCall(base, 3030, { minMovePct: 0.5 })).toBe('GREEN'); // +1%
  });

  it('is PENDING when a price is missing or invalid', () => {
    expect(evaluateCall(base, null)).toBe('PENDING');
    expect(evaluateCall(base, undefined)).toBe('PENDING');
    expect(evaluateCall(base, Number.NaN)).toBe('PENDING');
    expect(evaluateCall(base, 0)).toBe('PENDING');
    expect(evaluateCall({ ...base, entryPx: null }, 3100)).toBe('PENDING');
  });

  it('is PENDING before the horizon when now is given', () => {
    const fresh = { ...base, timestamp: NOW - 3 * HOUR };
    expect(evaluateCall(fresh, 3100, { now: NOW })).toBe('PENDING');
    expect(evaluateCall(fresh, 3100, { now: NOW, horizonHours: 2 })).toBe('GREEN');
  });

  it('computes signed move percent', () => {
    expect(signedMovePct('LONG', 100, 110)).toBeCloseTo(10);
    expect(signedMovePct('SHORT', 100, 110)).toBeCloseTo(-10);
    expect(signedMovePct('LONG', null, 110)).toBeNull();
  });
});

describe('summarizeSender', () => {
  it('counts 7/10 green and builds the HUD label', () => {
    const calls: GradedCallInput[] = [];
    for (let i = 0; i < 10; i += 1) {
      calls.push(call({ messageId: i, horizonPx: i < 7 ? 3030 : 2970 }));
    }
    const s = summarizeSender(calls, NOW);
    expect(s).toMatchObject({ sender: '@MacroDesk', green: 7, red: 3, total: 10, pending: 0, winRatePct: 70 });
    // (7 * 1% + 3 * -1%) / 10 = 0.4%
    expect(s.avgMovePct).toBeCloseTo(0.4);
    expect(s.hudLabel).toBe('@MacroDesk 7/10 green 30d');
  });

  it('ignores other senders (case-insensitive match) and calls outside the window', () => {
    const calls = [
      call({ sender: 'macrodesk', horizonPx: 3100, messageId: 1 }),
      call({ sender: '@Other', horizonPx: 3100, messageId: 2 }),
      call({ timestamp: NOW - 31 * DAY, horizonPx: 3100, messageId: 3 }),
      call({ timestamp: NOW + HOUR, horizonPx: 3100, messageId: 4 }),
    ];
    const s = summarizeSender(calls, NOW, 30, { sender: '@MacroDesk' });
    expect(s.total).toBe(1);
    expect(s.green).toBe(1);
  });

  it('labels a sender with only pending calls as new', () => {
    const s = summarizeSender([call({ horizonPx: null }), call({ timestamp: NOW - HOUR, horizonPx: 3100 })], NOW);
    expect(s.total).toBe(0);
    expect(s.pending).toBe(2);
    expect(s.winRatePct).toBeNull();
    expect(s.avgMovePct).toBeNull();
    expect(s.hudLabel).toBe('@MacroDesk new sender');
  });

  it('handles an empty list with an explicit sender', () => {
    expect(summarizeSender([], NOW, 30, { sender: 'x' }).hudLabel).toBe('@x new sender');
  });

  it('keeps the label ASCII and short', () => {
    expect(normalizeSenderHandle('@@Macro Désk 🚀')).toBe('@MacroDesk');
    expect(formatTrackRecordLabel('@AVeryLongTelegramHandleName', 3, 4, 7)).toBe('@AVeryLongTelegr~ 3/4 green 7d');
    const s = summarizeSender([call({ sender: '🚀', horizonPx: 3100 })], NOW);
    expect(s.hudLabel).toMatch(/^[\x20-\x7E]+$/);
  });
});

describe('parseCallFromText', () => {
  it('extracts coin and direction', () => {
    expect(parseCallFromText('Long ETH here, target 3400')).toEqual({ coin: 'ETH', direction: 'LONG' });
    expect(parseCallFromText('$SOL looks heavy, shorting')).toEqual({ coin: 'SOL', direction: 'SHORT' });
    expect(parseCallFromText('bitcoin breakout incoming')).toEqual({ coin: 'BTC', direction: 'LONG' });
  });

  it('rejects messages without a clear single direction', () => {
    expect(parseCallFromText('ETH is interesting today')).toBeNull();
    expect(parseCallFromText('long ETH, short BTC')).toBeNull();
    expect(parseCallFromText('how long until ETH merges again?')).toBeNull();
    expect(parseCallFromText('just went long')).toBeNull();
  });

  it('does not treat English words as tickers', () => {
    expect(detectCoin('I bought a ton of stuff')).toBeNull();
    expect(detectCoin('buy TON now')).toBe('TON');
    expect(detectCoin('link in bio')).toBeNull();
  });

  it('picks the first-mentioned coin', () => {
    expect(detectCoin('SOL over ETH this week')).toBe('SOL');
    expect(detectDirection('sell-side liquidity')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Candle helpers + store with mocked fetch
// ---------------------------------------------------------------------------

interface MockCandleSpec {
  /** close price for the candle with this open time */
  closeAt: (openTime: number) => number;
}

/** Fake Hyperliquid info endpoint: returns 15m/1h candles from a price function. */
function mockInfoFetch(spec: MockCandleSpec, now: number) {
  const requests: Array<{ url: string; body: any }> = [];
  const impl: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push({ url, body });
    const { interval, startTime, endTime } = body.req;
    const step = interval === '15m' ? MIN15 : interval === '1h' ? HOUR : 4 * HOUR;
    const out = [];
    for (let t = Math.floor(startTime / step) * step; t <= endTime && t <= now; t += step) {
      const c = spec.closeAt(t);
      out.push({ t, T: t + step - 1, s: body.req.coin, i: interval, o: String(c), c: String(c), h: String(c), l: String(c), v: '1', n: 1 });
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { impl, requests };
}

describe('candle lookup', () => {
  it('picks the finest interval that still has history and fits the horizon', () => {
    expect(pickInterval(NOW - 2 * DAY, NOW, 4)).toBe('15m');
    expect(pickInterval(NOW - 120 * DAY, NOW, 4)).toBe('1h');
    expect(pickInterval(NOW - 400 * DAY, NOW, 4)).toBe('4h');
    expect(pickInterval(NOW - 900 * DAY, NOW, 4)).toBeNull();
    expect(pickInterval(NOW - 400 * DAY, NOW, 1)).toBeNull(); // 4h candles too coarse for a 1h horizon
  });

  it('floors timestamps to candle open times', () => {
    const t = Date.UTC(2026, 10, 24, 10, 7, 30);
    expect(candleOpenTime(t, '15m')).toBe(Date.UTC(2026, 10, 24, 10, 0, 0));
    expect(candleOpenTime(t, '1h')).toBe(Date.UTC(2026, 10, 24, 10, 0, 0));
    expect(candleOpenTime(Date.UTC(2026, 10, 24, 10, 15, 0), '15m')).toBe(Date.UTC(2026, 10, 24, 10, 15, 0));
  });

  it('sends the exact candleSnapshot request shape to mainnet and parses string prices', async () => {
    const { impl, requests } = mockInfoFetch({ closeAt: () => 3000.5 }, NOW);
    const candles = await fetchCandles('ETH', '1h', NOW - 3 * HOUR, NOW - 1, impl);
    expect(requests[0].url).toBe(HYPERLIQUID_MAINNET_INFO_URL);
    expect(requests[0].body).toEqual({
      type: 'candleSnapshot',
      req: { coin: 'ETH', interval: '1h', startTime: NOW - 3 * HOUR, endTime: NOW - 1 },
    });
    expect(candles).toHaveLength(3);
    expect(candles[0].c).toBe(3000.5);
  });

  it('throws on HTTP errors instead of inventing prices', async () => {
    const impl: FetchLike = async () => new Response('null', { status: 500 });
    await expect(fetchCandles('NOPE', '1h', 0, 1, impl)).rejects.toThrow(/HTTP 500/);
  });

  it('caches only closed candles', () => {
    const cache = new CandleCache();
    cache.putClosed('ETH', '15m', [
      { t: 0, T: MIN15 - 1, o: 1, h: 1, l: 1, c: 1 },
      { t: MIN15, T: 2 * MIN15 - 1, o: 2, h: 2, l: 2, c: 2 },
    ], MIN15 + 10);
    expect(cache.get('ETH', '15m', 0)?.c).toBe(1);
    expect(cache.get('ETH', '15m', MIN15)).toBeUndefined();
  });
});

describe('track record store (mocked Hyperliquid)', () => {
  let dir: string;
  let filePath: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'glint-track-'));
    filePath = path.join(dir, 'nested', 'track_record.json');
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  // Price rises 1 per 15 minutes from 3000 at NOW - 10 days.
  const origin = NOW - 10 * DAY;
  const rising = (t: number) => 3000 + (t - origin) / MIN15;

  it('records calls, grades them with entry/exit candle closes, and persists', async () => {
    const { impl, requests } = mockInfoFetch({ closeAt: rising }, NOW);
    const store = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => NOW });
    const ts = origin + 5 * HOUR + 7 * 60_000; // mid-candle
    expect(await store.recordCall({ sender: '@MacroDesk', chatId: -100, coin: 'eth', direction: 'LONG', timestamp: ts, messageId: 10 })).not.toBeNull();
    await store.recordCall({ sender: '@MacroDesk', chatId: -100, coin: 'ETH', direction: 'SHORT', timestamp: ts + HOUR, messageId: 11 });
    // ignored: neutral, duplicate, fresh (horizon not reached)
    expect(await store.recordCall({ sender: '@MacroDesk', chatId: -100, coin: 'ETH', direction: 'NEUTRAL', timestamp: ts, messageId: 12 })).toBeNull();
    expect(await store.recordCall({ sender: '@MacroDesk', chatId: -100, coin: 'ETH', direction: 'LONG', timestamp: ts, messageId: 10 })).toBeNull();
    await store.recordCall({ sender: '@MacroDesk', chatId: -100, coin: 'ETH', direction: 'LONG', timestamp: NOW - HOUR, messageId: 13 });

    const report = await store.resolvePending();
    expect(report).toMatchObject({ resolved: 2, unresolvable: 0, stillOpen: 1, errors: [] });
    expect(requests).toHaveLength(1); // one 15m range for both ETH calls
    expect(requests[0].body.req.interval).toBe('15m');

    const calls = await store.listCalls();
    const long = calls.find((c) => c.messageId === 10)!;
    const entryOpen = candleOpenTime(ts, '15m');
    expect(long.entryPx).toBe(rising(entryOpen));
    expect(long.horizonPx).toBe(rising(candleOpenTime(ts + 4 * HOUR, '15m')));
    expect(long.outcome).toBe('GREEN');
    expect(calls.find((c) => c.messageId === 11)!.outcome).toBe('RED');

    const summary = await store.getSenderSummary('macrodesk', { resolveFirst: false });
    expect(summary).toMatchObject({ green: 1, red: 1, total: 2, pending: 1, hudLabel: '@MacroDesk 1/2 green 30d' });

    // Persisted to disk (directory auto-created) and reloadable.
    const onDisk = JSON.parse(await fs.readFile(filePath, 'utf8'));
    expect(onDisk.version).toBe(1);
    expect(onDisk.calls).toHaveLength(3);
    const reopened = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => NOW });
    expect((await reopened.getSenderSummary('@MacroDesk', { resolveFirst: false })).total).toBe(2);
  });

  it('reuses cached candles on later resolves', async () => {
    const { impl, requests } = mockInfoFetch({ closeAt: rising }, NOW);
    let now = NOW - 5 * DAY;
    const store = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => now });
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'ETH', direction: 'LONG', timestamp: now - DAY, messageId: 1 });
    await store.resolvePending();
    expect(requests).toHaveLength(1);
    // Same entry candle and same horizon candle as the first call.
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'ETH', direction: 'LONG', timestamp: now - DAY + 5 * 60_000, messageId: 2 });
    now += 1;
    await store.resolvePending();
    expect(requests).toHaveLength(1); // fully served from cache
    expect((await store.listCalls()).every((c) => c.status === 'RESOLVED')).toBe(true);
  });

  it('waits for the horizon candle to close before grading', async () => {
    const { impl, requests } = mockInfoFetch({ closeAt: rising }, NOW);
    // Clock at 12:05; horizon at 12:02 falls in the 12:00-12:15 candle, still open.
    const store = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => NOW + 5 * 60_000 });
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'ETH', direction: 'LONG', timestamp: NOW - 4 * HOUR + 2 * 60_000, messageId: 1 });
    expect(await store.resolvePending()).toMatchObject({ resolved: 0, stillOpen: 1 });
    expect(requests).toHaveLength(0);
  });

  it('keeps calls open on fetch errors and reports them, then gives up after max attempts', async () => {
    const impl: FetchLike = async () => new Response('null', { status: 500 });
    const store = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => NOW, maxResolveAttempts: 2 });
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'NOPE', direction: 'LONG', timestamp: NOW - DAY, messageId: 1 });
    const first = await store.resolvePending();
    expect(first.errors[0]).toMatch(/HTTP 500/);
    expect(first.stillOpen).toBe(1);
    const second = await store.resolvePending();
    expect(second.unresolvable).toBe(1);
    const [c] = await store.listCalls();
    expect(c.status).toBe('UNRESOLVABLE');
    expect(c.entryPx).toBeNull();
    // Unresolvable calls never count as wins, losses, or pending.
    expect(await store.getSenderSummary('@a', { resolveFirst: false })).toMatchObject({ total: 0, pending: 0 });
  });

  it('marks coins with no candles (e.g. not listed on mainnet) as unresolvable', async () => {
    const impl: FetchLike = async () => new Response('[]', { status: 200 });
    const store = createTrackRecordStore({ filePath, fetchImpl: impl, now: () => NOW });
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'TON', direction: 'LONG', timestamp: NOW - DAY, messageId: 1 });
    expect(await store.resolvePending()).toMatchObject({ unresolvable: 1 });
    expect((await store.listCalls())[0].lastError).toBe('NO_CANDLES');
  });

  it('getSenderSummary resolves first by default and survives pricing outages', async () => {
    const failing: FetchLike = async () => {
      throw new Error('network down');
    };
    const store = createTrackRecordStore({ filePath, fetchImpl: failing, now: () => NOW });
    await store.recordCall({ sender: '@a', chatId: 1, coin: 'ETH', direction: 'LONG', timestamp: NOW - DAY, messageId: 1 });
    const s = await store.getSenderSummary('@a');
    expect(s).toMatchObject({ total: 0, pending: 1, hudLabel: '@a new sender' });
  });
});

// ---------------------------------------------------------------------------
// Telegram export importer (pure parts)
// ---------------------------------------------------------------------------

describe('Telegram export import', () => {
  const exportData: TelegramExport = {
    id: 4242,
    name: 'Alpha Desk',
    messages: [
      { id: 1, type: 'service', date_unixtime: '1795000000', from: 'Macro Desk', text: 'joined' },
      { id: 2, type: 'message', date_unixtime: '1795000100', from: 'Macro Desk', text: 'Long ETH here' },
      {
        id: 3,
        type: 'message',
        date_unixtime: '1795000200',
        from: 'Macro Desk',
        text: ['Shorting ', { type: 'cashtag', text: '$SOL' }, ' into resistance'],
      },
      { id: 4, type: 'message', date_unixtime: '1795000300', from: 'Bob', text: 'gm' },
      { id: 5, type: 'message', date_unixtime: '1795000400', from: 'Bob', forwarded_from: 'X', text: 'long BTC' },
      { id: 6, type: 'message', date: '2026-11-20T10:00:00', from: 'Bob', text: 'BTC bullish' },
    ],
  };

  it('flattens string and entity-array text', () => {
    expect(flattenExportText('a')).toBe('a');
    expect(flattenExportText(['a ', { type: 'bold', text: 'b' }])).toBe('a b');
    expect(flattenExportText(undefined)).toBe('');
  });

  it('prefers date_unixtime and falls back to date as UTC', () => {
    expect(exportMessageTimestamp({ id: 1, date_unixtime: '1795000100' })).toBe(1795000100 * 1000);
    expect(exportMessageTimestamp({ id: 1, date: '2026-11-20T10:00:00' })).toBe(Date.UTC(2026, 10, 20, 10));
  });

  it('extracts directional calls with aliases, skipping service and forwarded messages', () => {
    const calls = extractCallsFromExport(exportData, { aliases: { 'macro desk': '@MacroDesk' } });
    expect(calls.map((c) => [c.messageId, c.sender, c.coin, c.direction, c.chatId])).toEqual([
      [2, '@MacroDesk', 'ETH', 'LONG', '4242'],
      [3, '@MacroDesk', 'SOL', 'SHORT', '4242'],
      [6, 'Bob', 'BTC', 'LONG', '4242'],
    ]);
    expect(calls[0].timestamp).toBe(1795000100 * 1000);
    expect(calls.every((c) => c.source === 'TELEGRAM_EXPORT')).toBe(true);
    expect(extractCallsFromExport(exportData, { includeForwarded: true })).toHaveLength(4);
    expect(extractCallsFromExport(exportData, { sinceMs: 1795000150 * 1000 })).toHaveLength(2);
  });

  it('parses CLI args', () => {
    expect(parseCliArgs(['r.json', '--alias', 'Macro Desk=@MacroDesk', '--chat-id', '-100', '--no-resolve'])).toMatchObject({
      file: 'r.json',
      aliases: { 'Macro Desk': '@MacroDesk' },
      chatId: '-100',
      resolve: false,
    });
    expect(() => parseCliArgs([])).toThrow(/Usage/);
    expect(() => parseCliArgs(['r.json', '--bogus'])).toThrow(/Unknown option/);
  });
});
