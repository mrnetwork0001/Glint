import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cancelPriceAlert,
  evaluatePriceAlerts,
  inferDirection,
  looksLikePriceAlert,
  parsePriceAlertCommand,
  PRICE_ALERT_LIMITS,
  priceAlertHudLine,
} from '../src/domain/price_alerts.ts';
import { createPriceAlertStore, PRICE_ALERT_HISTORY_LIMIT } from '../server/price_alert_store.ts';
import type { PriceAlert } from '../src/types/glint_plus.ts';

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const ASCII = /^[\x20-\x7E]*$/;

function alert(overrides: Partial<PriceAlert> = {}): PriceAlert {
  return {
    id: 'pa_test_0',
    coin: 'ETH',
    targetPx: 1700,
    direction: 'ABOVE',
    status: 'ACTIVE',
    createdAt: T0,
    createdPx: 1680,
    sourceText: 'tell me when ETH hits 1700',
    expiresAt: T0 + PRICE_ALERT_LIMITS.ttlMs,
    triggeredAt: null,
    triggeredPx: null,
    hudLine: 'ETH above $1,700 (now $1,680)',
    ...overrides,
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

describe('parsePriceAlertCommand', () => {
  it('parses the spoken forms from the contract', () => {
    expect(parsePriceAlertCommand('tell me when ETH hits 1700')).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
    expect(parsePriceAlertCommand('alert me if bitcoin drops below 60k')).toEqual({ coin: 'BTC', targetPx: 60_000, direction: 'BELOW' });
    expect(parsePriceAlertCommand('ping me when sol is above 150.5')).toEqual({ coin: 'SOL', targetPx: 150.5, direction: 'ABOVE' });
    expect(parsePriceAlertCommand('notify me at 1,700', 'ETH')).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
    expect(parsePriceAlertCommand('eth 1700 alert')).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
    expect(parsePriceAlertCommand('let me know when ton falls under 3.2')).toEqual({ coin: 'TON', targetPx: 3.2, direction: 'BELOW' });
    expect(parsePriceAlertCommand('alert me when btc breaks 100k')).toEqual({ coin: 'BTC', targetPx: 100_000, direction: 'ABOVE' });
    expect(parsePriceAlertCommand('tell me when ETH reaches $1,700')).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
  });

  it.each([
    ['alert me when eth is above 1700', 'ABOVE'],
    ['alert me when eth goes over 1700', 'ABOVE'],
    ['alert me when eth breaks 1700', 'ABOVE'],
    ['alert me if eth exceeds 1700 usd', 'ABOVE'],
    ['alert me when eth goes up to 1700', 'ABOVE'],
    ['alert me when eth rises to 1700', 'ABOVE'],
    ['alert me when eth is below 1700', 'BELOW'],
    ['alert me when eth is under 1700', 'BELOW'],
    ['alert me when eth drops to 1700', 'BELOW'],
    ['alert me when eth falls to 1700', 'BELOW'],
    ['alert me when eth dips to 1700', 'BELOW'],
    ['alert me when eth hits 1700', null],
    ['alert me when eth reaches 1700', null],
    ['alert me when eth touches 1700', null],
    ['alert me at 1700 on eth', null],
    ['alert me when eth gets to 1700', null],
  ])('reads the direction of "%s" as %s', (text, direction) => {
    expect(parsePriceAlertCommand(text)).toEqual({ coin: 'ETH', targetPx: 1700, direction });
  });

  it('lets an explicit above / below beat the verb, and ignores words of the request itself', () => {
    expect(parsePriceAlertCommand('alert me when btc breaks below 60k')?.direction).toBe('BELOW');
    expect(parsePriceAlertCommand('alert me when btc drops under 60k')?.direction).toBe('BELOW');
    expect(parsePriceAlertCommand('alert me when btc climbs above 60k')?.direction).toBe('ABOVE');
    // "up" belongs to "wake me up", not to the price condition.
    expect(parsePriceAlertCommand('wake me up when btc hits 100k')).toEqual({ coin: 'BTC', targetPx: 100_000, direction: null });
  });

  it('reads commas, k, decimals, "$" and mixed case', () => {
    expect(parsePriceAlertCommand('Tell me when ETH hits $1,700.50.')?.targetPx).toBe(1700.5);
    expect(parsePriceAlertCommand('ALERT ME WHEN SOL GOES UP TO 1.5K')).toEqual({ coin: 'SOL', targetPx: 1500, direction: 'ABOVE' });
    expect(parsePriceAlertCommand('alert me when eth hits 1.15k')?.targetPx).toBe(1150);
    expect(parsePriceAlertCommand('alert me when btc hits 100 thousand')?.targetPx).toBe(100_000);
    expect(parsePriceAlertCommand('alert me when btc hits 60 k')?.targetPx).toBe(60_000);
    expect(parsePriceAlertCommand('alert me when eth is over 1,234,567.89')?.targetPx).toBe(1_234_567.89);
    expect(parsePriceAlertCommand('let me know if ton gets to .5')?.targetPx).toBe(0.5);
    expect(parsePriceAlertCommand('Notify me when Ethereum hits 1700!')?.coin).toBe('ETH');
    expect(parsePriceAlertCommand('ping me when solana reaches 200?')).toEqual({ coin: 'SOL', targetPx: 200, direction: null });
    expect(parsePriceAlertCommand('price alert btc 60k')).toEqual({ coin: 'BTC', targetPx: 60_000, direction: null });
    expect(parsePriceAlertCommand('  tell   me when\tETH hits 1700  ')?.targetPx).toBe(1700);
  });

  it('skips numbers that are not prices', () => {
    expect(parsePriceAlertCommand('alert me in 10 minutes if eth is above 1700')).toEqual({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE' });
    expect(parsePriceAlertCommand('alert me when eth drops 5 percent')).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth drops 5%')).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth hits 5x')).toBeNull();
  });

  it('uses the spoken coin before the default coin', () => {
    expect(parsePriceAlertCommand('tell me when it hits 150', 'SOL')?.coin).toBe('SOL');
    expect(parsePriceAlertCommand('tell me when btc hits 150', 'SOL')?.coin).toBe('BTC');
  });

  it('returns null without a price, with a price <= 0, or without any coin', () => {
    expect(parsePriceAlertCommand('tell me when eth moons')).toBeNull();
    expect(parsePriceAlertCommand('alert me')).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth hits 0')).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth hits -5')).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth hits $-5')).toBeNull();
    expect(parsePriceAlertCommand('notify me at 1,700')).toBeNull();
    expect(parsePriceAlertCommand('notify me at 1,700', null)).toBeNull();
    expect(parsePriceAlertCommand('alert me when eth hits 1e999')).toBeNull();
    expect(parsePriceAlertCommand(`alert me when eth hits ${'9'.repeat(350)}`)).toBeNull();
  });

  it('never reads a trade or reply command as an alert', () => {
    for (const text of [
      'long eth 250',
      'short sol 200',
      'close half',
      'bet 100 yes',
      'buy 300',
      'send 100 usdt',
      'tell him I am in',
      'tell them eth 1700 alert is set',
      'reply 1700 is the level',
      'reply alert me when eth hits 1700',
      'say eth 1700 alert',
      'message alert at 1700',
    ]) {
      expect(parsePriceAlertCommand(text, 'ETH'), text).toBeNull();
      expect(looksLikePriceAlert(text), text).toBe(false);
    }
  });

  it('does not create an alert from a request to cancel or list alerts', () => {
    for (const text of ['cancel my 1700 alert', "don't alert me when eth hits 1700", 'show alerts above 1700', 'close the eth 1700 alert']) {
      expect(parsePriceAlertCommand(text, 'ETH'), text).toBeNull();
    }
  });

  it('survives empty, odd and very long input', () => {
    expect(parsePriceAlertCommand('')).toBeNull();
    expect(parsePriceAlertCommand('   ')).toBeNull();
    expect(parsePriceAlertCommand(undefined as unknown as string)).toBeNull();
    expect(parsePriceAlertCommand('alert me when constructor hits 5', 'ETH')).toEqual({ coin: 'ETH', targetPx: 5, direction: null });
    expect(parsePriceAlertCommand('alert me when eth __proto__ 1700 toString')).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
    const long = `${'blah '.repeat(20_000)}alert me when eth hits 1700`;
    expect(parsePriceAlertCommand(long)).toBeNull(); // the command is past the part that is read
    expect(parsePriceAlertCommand(`alert me when eth hits 1700 ${'blah '.repeat(20_000)}`)).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
  });
});

describe('looksLikePriceAlert', () => {
  it('is true for alert phrasing even when nothing can be parsed yet', () => {
    expect(looksLikePriceAlert('tell me when ETH hits 1700')).toBe(true);
    expect(looksLikePriceAlert('Alert me if BTC drops below 60k.')).toBe(true);
    expect(looksLikePriceAlert('let me know when eth moves')).toBe(true);
    expect(looksLikePriceAlert('eth 1700 alert')).toBe(true);
  });

  it('is false for the word "alert" without a number, and for other talk', () => {
    expect(looksLikePriceAlert('my alerts')).toBe(false);
    expect(looksLikePriceAlert('tell me about eth')).toBe(false);
    expect(looksLikePriceAlert('')).toBe(false);
  });
});

describe('inferDirection', () => {
  it('points at the side the target is on', () => {
    expect(inferDirection(1700, 1680)).toBe('ABOVE');
    expect(inferDirection(1700, 1720)).toBe('BELOW');
    expect(inferDirection(1700, 1700)).toBe('BELOW');
  });
});

describe('priceAlertHudLine', () => {
  it('shows the target and the current mark', () => {
    expect(priceAlertHudLine({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE' }, 1680)).toBe('ETH above $1,700 (now $1,680)');
    expect(priceAlertHudLine({ coin: 'SOL', targetPx: 150.5, direction: 'BELOW' }, 152.25)).toBe('SOL below $150.5 (now $152.25)');
  });

  it('never rounds the mark onto (or past) the target it has not reached', () => {
    const eth = { coin: 'ETH', targetPx: 1700, direction: 'ABOVE' } as const;
    expect(priceAlertHudLine(eth, 1699.99)).toBe('ETH above $1,700 (now $1,699.99)');
    expect(priceAlertHudLine(eth, 1699.9999)).toBe('ETH above $1,700 (now $1,699.9999)');
    expect(priceAlertHudLine(eth, 1699.4)).toBe('ETH above $1,700 (now $1,699)');
    expect(priceAlertHudLine(eth, 1700)).toBe('ETH above $1,700 (now $1,700)');
    expect(priceAlertHudLine({ coin: 'SOL', targetPx: 150.25, direction: 'BELOW' }, 150.2512)).toBe('SOL below $150.25 (now $150.2512)');
  });

  it('prints the target as it was set, decimals included', () => {
    expect(priceAlertHudLine({ coin: 'ETH', targetPx: 1700.5, direction: 'ABOVE' }, null)).toBe('ETH above $1,700.5');
    expect(priceAlertHudLine({ coin: 'TON', targetPx: 3.2, direction: 'BELOW' }, 3.31)).toBe('TON below $3.2 (now $3.31)');
    expect(priceAlertHudLine({ coin: 'BTC', targetPx: 100_000, direction: 'ABOVE' }, 97_250.4)).toBe('BTC above $100,000 (now $97,250)');
  });

  it('leaves the mark out when there is none', () => {
    expect(priceAlertHudLine({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE' }, null)).toBe('ETH above $1,700');
    expect(priceAlertHudLine({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE' }, Number.NaN)).toBe('ETH above $1,700');
    expect(priceAlertHudLine({ coin: 'ETH', targetPx: 1700, direction: 'ABOVE' }, 0)).toBe('ETH above $1,700');
  });

  it('stays within 50 ASCII characters for extreme prices', () => {
    for (const [target, mark] of [[1e15, 1e15], [1e30, 1e30], [0.000012, 0.000013], [97_250.5, 97_251.25]]) {
      const line = priceAlertHudLine({ coin: 'BTC', targetPx: target, direction: 'BELOW' }, mark);
      expect(line.length).toBeLessThanOrEqual(50);
      expect(line).toMatch(ASCII);
      expect(line.startsWith('BTC below $')).toBe(true);
    }
    expect(priceAlertHudLine({ coin: 'TON', targetPx: 0.000012, direction: 'BELOW' }, null)).not.toBe('TON below $0');
  });
});

describe('evaluatePriceAlerts', () => {
  it('triggers an ABOVE alert when the mid is above the target', () => {
    const r = evaluatePriceAlerts([alert()], { ETH: 1702 }, T0 + HOUR);
    expect(r.triggered).toHaveLength(1);
    expect(r.expired).toEqual([]);
    expect(r.next[0]).toMatchObject({ status: 'TRIGGERED', triggeredAt: T0 + HOUR, triggeredPx: 1702, hudLine: 'ETH above $1,700 (hit $1,702)' });
    expect(r.triggered[0]).toEqual({ alert: r.next[0], markPx: 1702, at: T0 + HOUR, hudLine: 'ETH crossed above $1,700 | now $1,702' });
    expect(r.triggered[0].hudLine.length).toBeLessThanOrEqual(50);
    expect(r.triggered[0].hudLine).toMatch(ASCII);
  });

  it('triggers a BELOW alert when the mid is below the target', () => {
    const a = alert({ direction: 'BELOW', coin: 'BTC', targetPx: 60_000, createdPx: 61_000 });
    const r = evaluatePriceAlerts([a], { BTC: 59_990.5 }, T0 + 1);
    expect(r.next[0]).toMatchObject({ status: 'TRIGGERED', triggeredPx: 59_990.5 });
    expect(r.triggered[0].hudLine).toBe('BTC crossed below $60,000 | now $59,991');
  });

  it('shows the decimals of a mark that is only just through the target', () => {
    const r = evaluatePriceAlerts([alert()], { ETH: 1700.3 }, T0 + 1);
    expect(r.triggered[0].hudLine).toBe('ETH crossed above $1,700 | now $1,700.30');
    expect(r.next[0].hudLine).toBe('ETH above $1,700 (hit $1,700.30)');
  });

  it('triggers on exact equality in both directions', () => {
    expect(evaluatePriceAlerts([alert()], { ETH: 1700 }, T0 + 1).triggered).toHaveLength(1);
    expect(evaluatePriceAlerts([alert({ direction: 'BELOW', createdPx: 1720 })], { ETH: 1700 }, T0 + 1).triggered).toHaveLength(1);
  });

  it('keeps an alert ACTIVE while the price is on the other side, with a fresh HUD line', () => {
    const r = evaluatePriceAlerts([alert()], { ETH: 1699.99 }, T0 + 1);
    expect(r.triggered).toEqual([]);
    expect(r.next[0]).toEqual({ ...alert(), hudLine: 'ETH above $1,700 (now $1,699.99)' });
    const below = evaluatePriceAlerts([alert({ direction: 'BELOW' })], { ETH: 1700.01 }, T0 + 1);
    expect(below.triggered).toEqual([]);
    expect(below.next[0].status).toBe('ACTIVE');
  });

  it('says "is", not "crossed", when the condition was already true at creation', () => {
    const r = evaluatePriceAlerts([alert({ createdPx: 1750 })], { ETH: 1751 }, T0 + 1);
    expect(r.triggered[0].hudLine).toBe('ETH is above $1,700 | now $1,751');
    const unknownStart = evaluatePriceAlerts([alert({ createdPx: null })], { ETH: 1751 }, T0 + 1);
    expect(unknownStart.triggered[0].hudLine).toBe('ETH crossed above $1,700 | now $1,751');
  });

  it('expires ACTIVE alerts at expiresAt, even when the price would trigger', () => {
    const a = alert({ expiresAt: T0 + HOUR });
    expect(evaluatePriceAlerts([a], { ETH: 1600 }, T0 + HOUR - 1).expired).toEqual([]);
    const r = evaluatePriceAlerts([a], { ETH: 1800 }, T0 + HOUR);
    expect(r.triggered).toEqual([]);
    expect(r.expired).toHaveLength(1);
    expect(r.next[0]).toMatchObject({ status: 'EXPIRED', triggeredAt: null, triggeredPx: null, hudLine: 'ETH above $1,700 (expired)' });
    expect(r.expired[0]).toEqual(r.next[0]);
  });

  it('leaves an alert ACTIVE and untouched when its coin has no usable mid', () => {
    const noUsableMid: Array<Record<string, number>> = [{}, { BTC: 99_000 }, { ETH: Number.NaN }, { ETH: 0 }, { ETH: -5 }, { ETH: Number.POSITIVE_INFINITY }];
    for (const mids of noUsableMid) {
      const r = evaluatePriceAlerts([alert()], mids, T0 + 1);
      expect(r.triggered).toEqual([]);
      expect(r.expired).toEqual([]);
      expect(r.next).toEqual([alert()]);
    }
  });

  it('passes non-ACTIVE alerts through unchanged', () => {
    const done = [
      alert({ id: 'a', status: 'TRIGGERED', triggeredAt: T0, triggeredPx: 1701 }),
      alert({ id: 'b', status: 'CANCELLED' }),
      alert({ id: 'c', status: 'EXPIRED', expiresAt: T0 - 1 }),
    ];
    const r = evaluatePriceAlerts(done, { ETH: 5000 }, T0 + 10 * PRICE_ALERT_LIMITS.ttlMs);
    expect(r.triggered).toEqual([]);
    expect(r.expired).toEqual([]);
    expect(r.next).toEqual(done);
  });

  it('evaluates each alert on its own coin and keeps the input order', () => {
    const list = [
      alert({ id: 'eth' }),
      alert({ id: 'btc', coin: 'BTC', targetPx: 60_000, direction: 'BELOW', createdPx: 61_000 }),
      alert({ id: 'sol', coin: 'SOL', targetPx: 150, direction: 'ABOVE', createdPx: 140 }),
    ];
    const r = evaluatePriceAlerts(list, { ETH: 1650, BTC: 59_000, SOL: 151 }, T0 + 1);
    expect(r.next.map((a) => [a.id, a.status])).toEqual([['eth', 'ACTIVE'], ['btc', 'TRIGGERED'], ['sol', 'TRIGGERED']]);
    expect(r.triggered.map((e) => e.alert.id)).toEqual(['btc', 'sol']);
  });

  it('never mutates its input and returns new objects', () => {
    const list = deepFreeze([alert({ id: 'hit' }), alert({ id: 'wait', targetPx: 5000 }), alert({ id: 'old', expiresAt: T0 }), alert({ id: 'done', status: 'CANCELLED' })]);
    const mids = deepFreeze({ ETH: 1702 });
    const before = JSON.stringify(list);
    const r = evaluatePriceAlerts(list, mids, T0 + 1);
    expect(JSON.stringify(list)).toBe(before);
    expect(r.next.map((a) => a.status)).toEqual(['TRIGGERED', 'ACTIVE', 'EXPIRED', 'CANCELLED']);
    r.next.forEach((a, i) => expect(a).not.toBe(list[i]));
  });

  it('handles an empty list', () => {
    expect(evaluatePriceAlerts([], { ETH: 1 }, T0)).toEqual({ triggered: [], expired: [], next: [] });
  });
});

describe('cancelPriceAlert', () => {
  it('returns a CANCELLED copy', () => {
    const a = deepFreeze(alert());
    expect(cancelPriceAlert(a)).toEqual({ ...a, status: 'CANCELLED', hudLine: 'ETH above $1,700 (cancelled)' });
  });
});

describe('price alert store', () => {
  const tmpDirs: string[] = [];
  function tmpFile(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glint-price-alerts-'));
    tmpDirs.push(dir);
    return path.join(dir, 'nested', 'price_alerts.json');
  }
  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function memoryStore(start = T0) {
    const clock = { now: start };
    const store = createPriceAlertStore({ persist: false, now: () => clock.now });
    return { store, clock };
  }
  const eth = (targetPx: number, direction: 'ABOVE' | 'BELOW' = 'ABOVE') => ({
    coin: 'ETH' as const,
    targetPx,
    direction,
    createdPx: 1680,
    sourceText: `tell me when ETH hits ${targetPx}`,
  });
  const created = (r: PriceAlert | { error: string }): PriceAlert => {
    if ('error' in r) throw new Error(`unexpected ${r.error}`);
    return r;
  };

  it('creates an ACTIVE alert with an id, a TTL and a HUD line', () => {
    const { store } = memoryStore();
    const a = created(store.create(eth(1700)));
    expect(a).toEqual({
      id: a.id,
      coin: 'ETH',
      targetPx: 1700,
      direction: 'ABOVE',
      status: 'ACTIVE',
      createdAt: T0,
      createdPx: 1680,
      sourceText: 'tell me when ETH hits 1700',
      expiresAt: T0 + PRICE_ALERT_LIMITS.ttlMs,
      triggeredAt: null,
      triggeredPx: null,
      hudLine: 'ETH above $1,700 (now $1,680)',
    });
    expect(a.id).toMatch(/^pa_[0-9a-z]+_[0-9a-z]+$/);
    expect(a.id.startsWith(`pa_${T0.toString(36)}_`)).toBe(true);
    expect(store.list()).toEqual([a]);
    expect(store.active()).toEqual([a]);
  });

  it('gives every alert its own id, also within one millisecond', () => {
    const { store } = memoryStore();
    const ids = [1700, 1710, 1720].map((px) => created(store.create(eth(px))).id);
    expect(new Set(ids).size).toBe(3);
  });

  it('stores an unknown mark as null and tidies the source text', () => {
    const { store } = memoryStore();
    const a = created(store.create({ ...eth(1700), createdPx: null, sourceText: `  tell me\n when   ${'x'.repeat(500)}` }));
    expect(a.createdPx).toBeNull();
    expect(a.hudLine).toBe('ETH above $1,700');
    expect(a.sourceText.startsWith('tell me when x')).toBe(true);
    expect(a.sourceText.length).toBe(200);
    expect(created(store.create({ ...eth(1700), createdPx: Number.NaN })).createdPx).toBeNull();
  });

  it('rejects a target that is not a positive finite number', () => {
    const { store } = memoryStore();
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '1700' as unknown as number, null as unknown as number]) {
      expect(store.create(eth(bad))).toEqual({ error: 'BAD_TARGET' });
    }
    expect(store.list()).toEqual([]);
  });

  it('refuses more than maxActive active alerts, and frees a slot on cancel', () => {
    const { store } = memoryStore();
    const first = created(store.create(eth(1000)));
    for (let i = 1; i < PRICE_ALERT_LIMITS.maxActive; i += 1) created(store.create(eth(1000 + i)));
    expect(store.active()).toHaveLength(PRICE_ALERT_LIMITS.maxActive);
    expect(store.create(eth(9999))).toEqual({ error: 'ALERT_LIMIT' });
    expect(store.create(eth(-1))).toEqual({ error: 'BAD_TARGET' }); // a bad target is reported as such, even when full
    expect(store.cancel(first.id)?.status).toBe('CANCELLED');
    expect(created(store.create(eth(9999))).targetPx).toBe(9999);
  });

  it('cancels an active alert once', () => {
    const { store } = memoryStore();
    const a = created(store.create(eth(1700)));
    expect(store.cancel(a.id)).toEqual({ ...a, status: 'CANCELLED', hudLine: 'ETH above $1,700 (cancelled)' });
    expect(store.active()).toEqual([]);
    expect(store.list().map((x) => x.status)).toEqual(['CANCELLED']);
    expect(store.cancel(a.id)).toBeNull();
    expect(store.cancel('pa_nope_0')).toBeNull();
    expect(store.tick({ ETH: 5000 })).toEqual([]); // a cancelled alert never fires
  });

  it('tick triggers on the mids it is given and returns the events', () => {
    const { store, clock } = memoryStore();
    const up = created(store.create(eth(1700)));
    const down = created(store.create(eth(1600, 'BELOW')));
    clock.now = T0 + HOUR;
    expect(store.tick({ ETH: 1650 })).toEqual([]);
    expect(store.active().map((a) => a.hudLine).sort()).toEqual(['ETH above $1,700 (now $1,650)', 'ETH below $1,600 (now $1,650)']);
    expect(store.tick({})).toEqual([]); // no mid for the coin: nothing changes
    expect(store.active()).toHaveLength(2);

    clock.now = T0 + 2 * HOUR;
    const events = store.tick({ ETH: 1702 });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ markPx: 1702, at: T0 + 2 * HOUR, hudLine: 'ETH crossed above $1,700 | now $1,702' });
    expect(events[0].alert).toMatchObject({ id: up.id, status: 'TRIGGERED', triggeredAt: T0 + 2 * HOUR, triggeredPx: 1702 });
    expect(store.active().map((a) => a.id)).toEqual([down.id]);
    expect(store.tick({ ETH: 1800 })).toEqual([]); // fires once
    expect(store.list().find((a) => a.id === up.id)?.status).toBe('TRIGGERED');
  });

  it('an alert whose condition is already true fires on the next tick', () => {
    const { store } = memoryStore();
    created(store.create({ ...eth(1700), createdPx: 1750 }));
    expect(store.tick({ ETH: 1750 }).map((e) => e.hudLine)).toEqual(['ETH is above $1,700 | now $1,750']);
  });

  it('tick expires alerts after the TTL without an event', () => {
    const { store, clock } = memoryStore();
    const a = created(store.create(eth(1700)));
    clock.now = T0 + PRICE_ALERT_LIMITS.ttlMs - 1;
    store.tick({ ETH: 1650 });
    expect(store.active()).toHaveLength(1);
    clock.now = T0 + PRICE_ALERT_LIMITS.ttlMs;
    expect(store.tick({ ETH: 1800 })).toEqual([]);
    expect(store.active()).toEqual([]);
    expect(store.list()).toEqual([{ ...a, status: 'EXPIRED', hudLine: 'ETH above $1,700 (expired)' }]);
  });

  it('lists newest first: by creation time, then by creation order', () => {
    const { store, clock } = memoryStore();
    const a = created(store.create(eth(1701)));
    const b = created(store.create(eth(1702)));
    clock.now = T0 + 5;
    const c = created(store.create(eth(1703)));
    store.cancel(b.id);
    expect(store.list().map((x) => x.id)).toEqual([c.id, b.id, a.id]);
    expect(store.active().map((x) => x.id)).toEqual([c.id, a.id]);
  });

  it('keeps every active alert plus only the last 20 closed ones', () => {
    const { store, clock } = memoryStore();
    const cancelled: string[] = [];
    for (let i = 0; i < PRICE_ALERT_HISTORY_LIMIT + 5; i += 1) {
      clock.now = T0 + i;
      const a = created(store.create(eth(2000 + i)));
      store.cancel(a.id);
      cancelled.push(a.id);
    }
    clock.now = T0 + 1000;
    const live = [3000, 3001, 3002].map((px) => created(store.create(eth(px))).id);

    const listed = store.list();
    expect(listed).toHaveLength(PRICE_ALERT_HISTORY_LIMIT + 3);
    expect(listed.slice(0, 3).map((a) => a.id)).toEqual([...live].reverse());
    expect(listed.slice(3).map((a) => a.id)).toEqual(cancelled.slice(5).reverse());
    for (let i = 1; i < listed.length; i += 1) expect(listed[i - 1].createdAt).toBeGreaterThanOrEqual(listed[i].createdAt);
  });

  it('trims history by when an alert closed, so an old alert that just triggered stays listed', () => {
    const { store, clock } = memoryStore();
    const old = created(store.create(eth(1700)));
    for (let i = 1; i <= PRICE_ALERT_HISTORY_LIMIT; i += 1) {
      clock.now = T0 + i;
      store.cancel(created(store.create(eth(5000 + i))).id);
    }
    clock.now = T0 + HOUR;
    expect(store.tick({ ETH: 1701 })).toHaveLength(1);
    const listed = store.list();
    expect(listed).toHaveLength(PRICE_ALERT_HISTORY_LIMIT);
    expect(listed[listed.length - 1]).toMatchObject({ id: old.id, status: 'TRIGGERED' });
    expect(listed.some((a) => a.targetPx === 5001)).toBe(false); // the oldest closed one made room
  });

  it('hands out copies: changing a returned alert does not change the store', () => {
    const { store } = memoryStore();
    const a = created(store.create(eth(1700)));
    a.status = 'CANCELLED';
    store.list()[0].targetPx = 1;
    store.active()[0].direction = 'BELOW';
    expect(store.active()).toMatchObject([{ status: 'ACTIVE', targetPx: 1700, direction: 'ABOVE' }]);
  });

  it('does not touch the disk with persist: false', () => {
    const filePath = tmpFile();
    const store = createPriceAlertStore({ filePath, persist: false, now: () => T0 });
    created(store.create(eth(1700)));
    store.tick({ ETH: 1800 });
    expect(fs.existsSync(path.dirname(filePath))).toBe(false);
  });

  it('round-trips through the JSON file', () => {
    const filePath = tmpFile();
    const clock = { now: T0 };
    const first = createPriceAlertStore({ filePath, now: () => clock.now });
    const kept = created(first.create(eth(1700)));
    const hit = created(first.create(eth(1650)));
    const dropped = created(first.create(eth(1900)));
    first.cancel(dropped.id);
    clock.now = T0 + HOUR;
    expect(first.tick({ ETH: 1660 })).toHaveLength(1);

    const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(onDisk.version).toBe(1);
    expect(onDisk.active.map((a: PriceAlert) => a.id)).toEqual([kept.id]);
    expect(onDisk.history.map((a: PriceAlert) => a.id)).toEqual([hit.id, dropped.id]);
    expect(fs.readdirSync(path.dirname(filePath))).toEqual(['price_alerts.json']); // no temp file left behind

    const second = createPriceAlertStore({ filePath, now: () => clock.now });
    expect(second.list()).toEqual(first.list());
    expect(second.active().map((a) => a.id)).toEqual([kept.id]);
    // The reloaded store keeps working: new ids do not collide and the active alert still fires.
    const again = created(second.create(eth(1800)));
    expect([kept.id, hit.id, dropped.id]).not.toContain(again.id);
    clock.now = T0 + 2 * HOUR;
    expect(second.tick({ ETH: 1750 }).map((e) => e.alert.id)).toEqual([kept.id]);
    expect(createPriceAlertStore({ filePath }).active().map((a) => a.id)).toEqual([again.id]);
  });

  it('starts empty on an unreadable file and drops broken records', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = tmpFile();
    fs.mkdirSync(path.dirname(broken), { recursive: true });
    fs.writeFileSync(broken, '{ not json');
    const store = createPriceAlertStore({ filePath: broken, now: () => T0 });
    expect(store.list()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(created(store.create(eth(1700))).status).toBe('ACTIVE');
    expect(JSON.parse(fs.readFileSync(broken, 'utf8')).active).toHaveLength(1);

    const mixed = tmpFile();
    fs.mkdirSync(path.dirname(mixed), { recursive: true });
    const good = alert({ id: 'pa_good_3' });
    fs.writeFileSync(
      mixed,
      JSON.stringify({
        version: 1,
        active: [good, { ...good }, null, 'x', { ...good, id: 'pa_bad_1', targetPx: -1 }, { ...good, id: 'pa_bad_2', coin: 'DOGE' }, { ...good, id: 'pa_done_4', status: 'CANCELLED' }],
        history: 'nope',
      }),
    );
    const revived = createPriceAlertStore({ filePath: mixed, now: () => T0 + 1 });
    expect(revived.active()).toEqual([good]);
    expect(revived.list().map((a) => [a.id, a.status])).toEqual([['pa_done_4', 'CANCELLED'], ['pa_good_3', 'ACTIVE']]);
    expect(created(revived.create(eth(1800))).id).toBe(`pa_${(T0 + 1).toString(36)}_5`);

    const wrongShape = tmpFile();
    fs.mkdirSync(path.dirname(wrongShape), { recursive: true });
    fs.writeFileSync(wrongShape, '[1, 2, 3]');
    expect(createPriceAlertStore({ filePath: wrongShape }).list()).toEqual([]);
  });
});
