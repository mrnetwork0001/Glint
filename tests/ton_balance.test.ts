import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../server/market_data.ts';
import {
  createTonBalance,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_TIMEOUT_MS,
  nanotonsToTon,
  TONCENTER_BALANCE_URL,
  tonUsdValue,
  type TonBalanceOptions,
} from '../server/venues/ton_balance.ts';
import { encodeFriendlyAddress, validateTonAddress } from '../src/domain/ton_links.ts';

const T0 = 1_800_000_000_000;
const HASH = 'ab'.repeat(32);
/** A valid non-bounceable mainnet wallet address (checksum computed, not a real account). */
const WALLET = encodeFriendlyAddress(0, HASH, { bounceable: false });

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Mocked toncenter that answers each call with the next reply (the last one repeats). */
function toncenter(...replies: Array<() => Response | Promise<Response>>) {
  let i = 0;
  return vi.fn<FetchLike>(async () => replies[Math.min(i++, replies.length - 1)]());
}

const balanceOf = (nanotons: string) => () => json({ ok: true, result: nanotons });

function reader(fetchImpl: FetchLike, over: Partial<TonBalanceOptions> = {}) {
  const clock = { t: T0 };
  const ton = createTonBalance({ address: WALLET, fetchImpl, now: () => clock.t, ...over });
  return { ton, clock };
}

describe('nanotonsToTon / tonUsdValue', () => {
  it('converts nanotons with BigInt math', () => {
    expect(nanotonsToTon('12340000000')).toBe(12.34);
    expect(nanotonsToTon('0')).toBe(0);
    expect(nanotonsToTon('1')).toBe(0.000000001);
    expect(nanotonsToTon('1000000000')).toBe(1);
    // Far beyond Number.MAX_SAFE_INTEGER nanotons: still the right magnitude and leading digits.
    expect(nanotonsToTon('5123456789123456789')).toBeCloseTo(5_123_456_789.123457, 5);
    expect(nanotonsToTon(2_500_000_000)).toBe(2.5);
  });

  it('rejects anything that is not a whole non-negative amount', () => {
    for (const bad of ['', '-5', '1.5', '1e9', 'abc', null, undefined, {}, 1.5, -1, Number.NaN]) {
      expect(nanotonsToTon(bad)).toBeNull();
    }
  });

  it('values the balance only with a positive price', () => {
    expect(tonUsdValue(12.34, 3.34)).toBe(41.22);
    expect(tonUsdValue(0, 3.34)).toBe(0);
    for (const px of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(tonUsdValue(12.34, px)).toBeNull();
  });
});

describe('createTonBalance: live balance', () => {
  it('reads the balance from toncenter and values it with the passed TON price', async () => {
    const fetchImpl = toncenter(balanceOf('12340000000'));
    const { ton } = reader(fetchImpl);
    expect(ton.configured).toBe(true);

    const res = await ton.getBalance(3.34);
    expect(res).toEqual({ status: 'LIVE', address: WALLET, balanceTon: 12.34, usdValue: 41.22, error: null });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(`${TONCENTER_BALANCE_URL}?address=${encodeURIComponent(WALLET)}`);
    expect(url.startsWith('https://toncenter.com/api/v2/getAddressBalance?address=')).toBe(true);
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    // No key configured -> no key header.
    expect(Object.keys(init?.headers as Record<string, string>)).not.toContain('X-API-Key');
  });

  it('sends the optional API key as X-API-Key', async () => {
    const fetchImpl = toncenter(balanceOf('1000000000'));
    const { ton } = reader(fetchImpl, { apiKey: '  secret-key  ' });
    await ton.getBalance(null);
    const headers = fetchImpl.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers['X-API-Key']).toBe('secret-key');
  });

  it('returns usdValue null without a usable price, never a guess', async () => {
    const { ton } = reader(toncenter(balanceOf('12340000000')));
    for (const px of [null, 0, -3, Number.NaN]) {
      const res = await ton.getBalance(px);
      expect(res.status).toBe('LIVE');
      expect(res.balanceTon).toBe(12.34);
      expect(res.usdValue).toBeNull();
    }
  });

  it('accepts a raw address and queries its friendly form', async () => {
    const fetchImpl = toncenter(balanceOf('5000000000'));
    const { ton } = reader(fetchImpl, { address: ` 0:${HASH} ` });
    const res = await ton.getBalance(2);
    const friendly = encodeFriendlyAddress(0, HASH);
    expect(res).toEqual({ status: 'LIVE', address: friendly, balanceTon: 5, usdValue: 10, error: null });
    expect(fetchImpl.mock.calls[0][0]).toBe(`${TONCENTER_BALANCE_URL}?address=${friendly}`);
  });

  it('uses the documented defaults: 30 s cache, 3 s timeout', () => {
    expect(DEFAULT_CACHE_TTL_MS).toBe(30_000);
    expect(DEFAULT_TIMEOUT_MS).toBe(3_000);
  });
});

describe('createTonBalance: cache', () => {
  it('serves two calls inside 30 s from one request and re-prices on every call', async () => {
    const fetchImpl = toncenter(balanceOf('10000000000'), balanceOf('99000000000'));
    const { ton, clock } = reader(fetchImpl);

    const first = await ton.getBalance(3);
    clock.t += 29_999;
    const second = await ton.getBalance(4);
    const third = await ton.getBalance(null);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ status: 'LIVE', balanceTon: 10, usdValue: 30 });
    expect(second).toMatchObject({ status: 'LIVE', balanceTon: 10, usdValue: 40 });
    expect(third).toMatchObject({ status: 'LIVE', balanceTon: 10, usdValue: null });
  });

  it('fetches again once the cache has expired', async () => {
    const fetchImpl = toncenter(balanceOf('10000000000'), balanceOf('7500000000'));
    const { ton, clock } = reader(fetchImpl);

    expect((await ton.getBalance(2)).balanceTon).toBe(10);
    clock.t += 30_000;
    const res = await ton.getBalance(2);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(res).toMatchObject({ status: 'LIVE', balanceTon: 7.5, usdValue: 15 });
  });

  it('honours a custom cache TTL', async () => {
    const fetchImpl = toncenter(balanceOf('1000000000'));
    const { ton, clock } = reader(fetchImpl, { cacheTtlMs: 1_000 });
    await ton.getBalance(null);
    clock.t += 999;
    await ton.getBalance(null);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    clock.t += 1;
    await ton.getBalance(null);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('shares one request between concurrent callers', async () => {
    const fetchImpl = toncenter(balanceOf('3000000000'));
    const { ton } = reader(fetchImpl);
    const [a, b, c] = await Promise.all([ton.getBalance(1), ton.getBalance(2), ton.getBalance(null)]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect([a.usdValue, b.usdValue, c.usdValue]).toEqual([3, 6, null]);
  });

  it('never serves an expired balance in place of a failed refresh', async () => {
    const fetchImpl = toncenter(balanceOf('10000000000'), () => json({ ok: false, error: 'boom' }, 500));
    const { ton, clock } = reader(fetchImpl);

    expect((await ton.getBalance(2)).status).toBe('LIVE');
    clock.t += 30_001;
    const res = await ton.getBalance(2);

    expect(res).toEqual({ status: 'UNAVAILABLE', address: WALLET, balanceTon: null, usdValue: null, error: 'toncenter HTTP 500: boom' });
  });

  it('does not cache failures: the next call retries and can succeed', async () => {
    const fetchImpl = toncenter(() => new Response('upstream down', { status: 500 }), balanceOf('2000000000'));
    const { ton } = reader(fetchImpl);

    expect((await ton.getBalance(1)).status).toBe('UNAVAILABLE');
    const res = await ton.getBalance(1);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(res).toMatchObject({ status: 'LIVE', balanceTon: 2, usdValue: 2 });
  });
});

describe('createTonBalance: honest failure states', () => {
  it('is NOT_CONFIGURED without an address and makes no request', async () => {
    for (const address of [null, undefined, '', '   ']) {
      const fetchImpl = toncenter(balanceOf('1'));
      const { ton } = reader(fetchImpl, { address });
      expect(ton.configured).toBe(false);
      expect(await ton.getBalance(3)).toEqual({ status: 'NOT_CONFIGURED', address: null, balanceTon: null, usdValue: null, error: null });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('is UNAVAILABLE "invalid TON address" for a bad address, configured, and makes no request', async () => {
    const badChecksum = `${WALLET.slice(0, -1)}${WALLET.endsWith('A') ? 'B' : 'A'}`;
    expect(validateTonAddress(badChecksum).valid).toBe(false);
    for (const address of ['not-an-address', badChecksum, '0x1111111111111111111111111111111111111111', `5:${HASH}`]) {
      const fetchImpl = toncenter(balanceOf('1'));
      const { ton } = reader(fetchImpl, { address });
      expect(ton.configured).toBe(true);
      expect(await ton.getBalance(3)).toEqual({ status: 'UNAVAILABLE', address, balanceTon: null, usdValue: null, error: 'invalid TON address' });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('does not report a mainnet balance for a testnet-only address', async () => {
    const testnet = encodeFriendlyAddress(0, HASH, { bounceable: false, testOnly: true });
    const fetchImpl = toncenter(balanceOf('1'));
    const { ton } = reader(fetchImpl, { address: testnet });
    const res = await ton.getBalance(3);
    expect(res.status).toBe('UNAVAILABLE');
    expect(res.balanceTon).toBeNull();
    expect(res.error).toBe('testnet-only TON address (Glint reads mainnet)');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is UNAVAILABLE on HTTP 500', async () => {
    const { ton } = reader(toncenter(() => new Response('Internal Server Error', { status: 500 })));
    expect(await ton.getBalance(3)).toEqual({ status: 'UNAVAILABLE', address: WALLET, balanceTon: null, usdValue: null, error: 'toncenter HTTP 500' });
  });

  it('includes the reason toncenter gives with an HTTP error (rate limit)', async () => {
    const { ton } = reader(toncenter(() => json({ ok: false, result: 'Ratelimit exceed', code: 429 }, 429)));
    const res = await ton.getBalance(3);
    expect(res.status).toBe('UNAVAILABLE');
    expect(res.error).toBe('toncenter HTTP 429: Ratelimit exceed');
  });

  it('is UNAVAILABLE on `ok: false` with the error text', async () => {
    const { ton } = reader(toncenter(() => json({ ok: false, error: 'Incorrect address', code: 416 })));
    const res = await ton.getBalance(3);
    expect(res).toEqual({ status: 'UNAVAILABLE', address: WALLET, balanceTon: null, usdValue: null, error: 'toncenter error: Incorrect address' });

    const bare = reader(toncenter(() => json({ ok: false })));
    expect((await bare.ton.getBalance(3)).error).toBe('toncenter error: request failed');
  });

  it('is UNAVAILABLE on a timeout and aborts the request', async () => {
    let aborted = false;
    const hanging = vi.fn<FetchLike>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
        }),
    );
    const { ton } = reader(hanging, { timeoutMs: 15 });
    const res = await ton.getBalance(3);
    expect(res).toEqual({ status: 'UNAVAILABLE', address: WALLET, balanceTon: null, usdValue: null, error: 'toncenter timeout' });
    expect(aborted).toBe(true);
  });

  it('is UNAVAILABLE with the network error text when fetch rejects', async () => {
    const { ton } = reader(vi.fn<FetchLike>(async () => Promise.reject(new TypeError('fetch failed'))));
    const res = await ton.getBalance(3);
    expect(res.status).toBe('UNAVAILABLE');
    expect(res.error).toBe('fetch failed');
  });

  it('is UNAVAILABLE for a body that is not a toncenter balance', async () => {
    const bodies: Array<() => Response> = [
      () => json({ ok: true, result: 'lots' }),
      () => json({ ok: true, result: '-5' }),
      () => json({ ok: true, result: '12.5' }),
      () => json({ ok: true }),
      () => json({ result: '1000000000' }),
      () => json(['1000000000']),
      () => new Response('<html>gateway</html>', { status: 200 }),
    ];
    for (const body of bodies) {
      const { ton } = reader(toncenter(body));
      const res = await ton.getBalance(3);
      expect(res).toEqual({ status: 'UNAVAILABLE', address: WALLET, balanceTon: null, usdValue: null, error: 'unexpected toncenter response' });
    }
  });

  it('keeps upstream error text short and ASCII', async () => {
    const { ton } = reader(toncenter(() => json({ ok: false, error: `bad \u2014 ${'x'.repeat(500)}` })));
    const res = await ton.getBalance(3);
    expect(res.error!.length).toBeLessThanOrEqual(120);
    expect(res.error).toMatch(/^toncenter error: bad x+$/);
  });
});
