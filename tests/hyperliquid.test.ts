import { HttpTransport } from '@nktkas/hyperliquid';
import { formatPrice, formatSize } from '@nktkas/hyperliquid/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HL_TESTNET_API_URL,
  assertTestnetTransport,
  buildOrderAction,
  computeLimitPrice,
  computeOrderSize,
  computeTpSlPrices,
  createHyperliquidVenue,
  explorerAddressUrl,
  explorerTxUrl,
  parseOrderStatuses,
  priceDecimals,
  roundPrice,
  roundSize,
} from '../server/venues/hyperliquid.ts';

// Throwaway, publicly known test key (Hardhat account #1). Never funded on any network.
const TEST_AGENT_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const MASTER = '0x1111111111111111111111111111111111111111';
const CONFIGURED_ENV = { HL_TESTNET_AGENT_PRIVATE_KEY: TEST_AGENT_KEY, HL_TESTNET_ACCOUNT_ADDRESS: MASTER };
const FILL_HASH = '0x0b3a3749f83e747c0cb3042ee99f2a0101004f2f9331934eaf02e29cb7324e66';

// ---------------------------------------------------------------------------
// Fake testnet transport: records every request, answers from a handler table.
// Exchange requests still go through the SDK's real signing path.
// ---------------------------------------------------------------------------

type Call = { endpoint: string; payload: any };
type Handler = (payload: any) => unknown;

const UNIVERSE = [
  { name: 'SOL', szDecimals: 2, maxLeverage: 10, marginTableId: 10 },
  { name: 'APT', szDecimals: 2, maxLeverage: 10, marginTableId: 10 },
  { name: 'ATOM', szDecimals: 2, maxLeverage: 10, marginTableId: 10 },
  { name: 'BTC', szDecimals: 5, maxLeverage: 40, marginTableId: 54 },
  { name: 'ETH', szDecimals: 4, maxLeverage: 25, marginTableId: 53 },
  { name: 'TON', szDecimals: 1, maxLeverage: 10, marginTableId: 52, isDelisted: true },
];
const CTXS = [
  { markPx: '69.2215', midPx: '69.214', oraclePx: '69.695' },
  { markPx: '5.1', midPx: '5.1', oraclePx: '5.1' },
  { markPx: '4.2', midPx: '4.2', oraclePx: '4.2' },
  { markPx: '59692.1', midPx: '59666.5', oraclePx: '60096.0' },
  { markPx: '2500', midPx: '2500.5', oraclePx: '2501' },
  { markPx: '1.8014', midPx: null, oraclePx: '1.7995' },
];

function emptyState(positions: any[] = []) {
  return {
    marginSummary: { accountValue: '1000.5', totalNtlPos: '0', totalRawUsd: '1000.5', totalMarginUsed: '12.5' },
    crossMarginSummary: { accountValue: '1000.5', totalNtlPos: '0', totalRawUsd: '1000.5', totalMarginUsed: '0' },
    crossMaintenanceMarginUsed: '0',
    withdrawable: '988',
    assetPositions: positions,
    time: 1795544615974,
  };
}

function ethLong(szi = '0.05') {
  return {
    type: 'oneWay',
    position: {
      coin: 'ETH',
      szi,
      leverage: { type: 'isolated', value: 3, rawUsd: '-80' },
      entryPx: '2490.0',
      positionValue: '125.0',
      unrealizedPnl: '0.5',
      returnOnEquity: '0.012',
      liquidationPx: '1700.5',
      marginUsed: '41.6',
      maxLeverage: 25,
      cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
    },
  };
}

class FakeTransport {
  readonly isTestnet = true;
  readonly apiUrl = HL_TESTNET_API_URL;
  calls: Call[] = [];
  info: Record<string, Handler> = {
    meta: () => ({ universe: UNIVERSE, marginTables: [], collateralToken: 0 }),
    metaAndAssetCtxs: () => [{ universe: UNIVERSE, marginTables: [], collateralToken: 0 }, CTXS],
    allMids: () => ({ ETH: '2500.5', BTC: '59666.5' }),
    clearinghouseState: () => emptyState(),
    frontendOpenOrders: () => [],
    userFillsByTime: () => [],
  };
  exchange: Record<string, Handler> = {
    updateLeverage: () => ({ status: 'ok', response: { type: 'default' } }),
    order: () => ({ status: 'ok', response: { type: 'order', data: { statuses: [] } } }),
    cancel: () => ({ status: 'ok', response: { type: 'cancel', data: { statuses: ['success'] } } }),
  };
  async request<T>(endpoint: string, payload: any): Promise<T> {
    this.calls.push({ endpoint, payload });
    const table = endpoint === 'exchange' ? this.exchange : this.info;
    const key = endpoint === 'exchange' ? payload.action.type : payload.type;
    const h = table[key];
    if (!h) throw new Error(`no fake handler for ${endpoint}:${key}`);
    return h(payload) as T;
  }
  exchangeCalls(type?: string): Call[] {
    return this.calls.filter((c) => c.endpoint === 'exchange' && (!type || c.payload.action.type === type));
  }
}

function makeVenue(env: Record<string, string | undefined> = CONFIGURED_ENV) {
  const transport = new FakeTransport();
  const venue = createHyperliquidVenue({ env, transport, sleep: async () => {}, txHashLookupAttempts: 2 });
  return { venue, transport };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('Hyperliquid price/size rounding', () => {
  it('applies 5 significant figures and (6 - szDecimals) max decimals for perps', () => {
    expect(priceDecimals(2500.123, 4)).toBe(1); // 2500.1
    expect(priceDecimals(59692.1, 5)).toBe(0); // integer
    expect(priceDecimals(69.2215, 2)).toBe(3); // 69.221 (5 sf)
    expect(priceDecimals(1.80149, 1)).toBe(4); // 1.8014
    expect(priceDecimals(0.0123456, 0)).toBe(6); // 6-decimal cap
    expect(priceDecimals(0.0123456, 2)).toBe(4); // (6 - 2) cap beats 5 sf
    expect(roundPrice(2500.15, 4, 'down')).toBe('2500.1');
    expect(roundPrice(2500.15, 4, 'up')).toBe('2500.2');
    expect(roundPrice(123456.78, 5, 'down')).toBe('123456'); // integers always allowed
    expect(roundPrice(9.99999, 2, 'up')).toBe('10');
    expect(roundPrice(2500, 4)).toBe('2500');
    expect(() => roundPrice(0, 4)).toThrow();
  });

  it('matches the SDK formatPrice/formatSize (round-down) on many values', () => {
    const rng = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const r = rng(42);
    for (let i = 0; i < 500; i++) {
      const px = 10 ** (r() * 8 - 3); // 0.001 .. 100000
      const szDec = Math.floor(r() * 6);
      let sdk: string | null;
      try {
        sdk = formatPrice(px.toPrecision(15), szDec);
      } catch {
        sdk = null;
      }
      if (sdk !== null) expect(roundPrice(Number(px.toPrecision(15)), szDec, 'down')).toBe(sdk);
      const sz = Number((r() * 100).toPrecision(15));
      const sdkSize = (() => {
        try {
          return formatSize(String(sz), szDec);
        } catch {
          return 'THROWS';
        }
      })();
      if (sdkSize === 'THROWS') expect(() => roundSize(sz, szDec)).toThrow();
      else expect(roundSize(sz, szDec)).toBe(sdkSize);
    }
  });

  it('truncates size (never rounds up) and computes size from notional / mark', () => {
    expect(roundSize(0.123456, 4)).toBe('0.1234');
    expect(roundSize(100, 0)).toBe('100');
    expect(() => roundSize(0.00001, 4)).toThrow();
    expect(computeOrderSize(250, 2500, 4)).toBe('0.1');
    expect(computeOrderSize(100, 59692.1, 5)).toBe('0.00167'); // 0.0016752… truncated
    expect(computeOrderSize(25, 69.2215, 2)).toBe('0.36');
  });

  it('puts the IOC limit on the aggressive side of mark, rounded toward mark', () => {
    expect(computeLimitPrice(2500, true, 35, 4)).toBe('2508.7'); // 2508.75 rounded down
    expect(computeLimitPrice(2500, false, 35, 4)).toBe('2491.3'); // 2491.25 rounded up
    const buy = Number(computeLimitPrice(59692.1, true, 50, 5));
    expect(buy).toBeGreaterThan(59692.1);
    expect(buy).toBeLessThanOrEqual(59692.1 * 1.005);
  });

  it('computes TP/SL trigger prices on the correct side for longs and shorts', () => {
    expect(computeTpSlPrices(2500, true, 4, 3, 1.5)).toEqual({ takeProfitPx: '2575', stopLossPx: '2462.5' });
    expect(computeTpSlPrices(2500, false, 4, 3, 1.5)).toEqual({ takeProfitPx: '2425', stopLossPx: '2537.5' });
    expect(computeTpSlPrices(2500, true, 4)).toEqual({});
  });

  it('builds explorer URLs on the testnet explorer', () => {
    expect(explorerAddressUrl(MASTER)).toBe(`https://app.hyperliquid-testnet.xyz/explorer/address/${MASTER}`);
    expect(explorerTxUrl(FILL_HASH)).toBe(`https://app.hyperliquid-testnet.xyz/explorer/tx/${FILL_HASH}`);
  });
});

describe('order action payload', () => {
  it('uses grouping "na" for a plain IOC order', () => {
    const { params, roles } = buildOrderAction({ assetIndex: 4, szDecimals: 4, isBuy: true, size: '0.1', limitPx: '2508.7', reduceOnly: false });
    expect(roles).toEqual(['entry']);
    expect(params).toEqual({
      orders: [{ a: 4, b: true, p: '2508.7', s: '0.1', r: false, t: { limit: { tif: 'Ioc' } } }],
      grouping: 'na',
    });
  });

  it('groups entry + reduce-only TP/SL market triggers with "normalTpsl"', () => {
    const { params, roles } = buildOrderAction({
      assetIndex: 4,
      szDecimals: 4,
      isBuy: true,
      size: '0.1',
      limitPx: '2508.7',
      reduceOnly: false,
      takeProfitPx: '2575',
      stopLossPx: '2462.5',
    });
    expect(roles).toEqual(['entry', 'tp', 'sl']);
    expect(params.grouping).toBe('normalTpsl');
    const [, tp, sl] = params.orders;
    expect(tp).toMatchObject({ a: 4, b: false, s: '0.1', r: true, t: { trigger: { isMarket: true, triggerPx: '2575', tpsl: 'tp' } } });
    expect(sl).toMatchObject({ a: 4, b: false, s: '0.1', r: true, t: { trigger: { isMarket: true, triggerPx: '2462.5', tpsl: 'sl' } } });
    // closing a long = selling: the market-trigger limit sits 10% below the trigger
    expect(Number(tp.p)).toBeCloseTo(2575 * 0.9, 0);
    expect(Number(sl.p)).toBeCloseTo(2462.5 * 0.9, 0);
  });
});

describe('per-order status parsing', () => {
  it('maps filled / resting / waiting / error statuses to legs', () => {
    const legs = parseOrderStatuses(
      [{ filled: { totalSz: '0.1', avgPx: '2501.2', oid: 77 } }, { resting: { oid: 78 } }, 'waitingForTrigger'],
      ['entry', 'tp', 'sl'],
    );
    expect(legs).toEqual([
      { role: 'entry', status: 'filled', oid: 77, avgPx: 2501.2, totalSz: 0.1, oidSource: 'response' },
      { role: 'tp', status: 'resting', oid: 78, oidSource: 'response' },
      { role: 'sl', status: 'waitingForTrigger' },
    ]);
    const errs = parseOrderStatuses([{ error: 'Order could not immediately match' }], ['entry', 'tp']);
    expect(errs[0]).toEqual({ role: 'entry', status: 'error', error: 'Order could not immediately match' });
    expect(errs[1].status).toBe('error'); // missing status is never treated as success
  });
});

// ---------------------------------------------------------------------------
// Safety: testnet only, not-configured path
// ---------------------------------------------------------------------------

describe('network & configuration safety', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('refuses mainnet transports', () => {
    expect(() => assertTestnetTransport(new HttpTransport())).toThrow(/HL_MAINNET_REFUSED/);
    expect(() => createHyperliquidVenue({ transport: new HttpTransport({ isTestnet: false }) })).toThrow(/HL_MAINNET_REFUSED/);
    const sneaky = { isTestnet: true, apiUrl: 'https://api.hyperliquid.xyz', request: async () => ({}) };
    expect(() => createHyperliquidVenue({ transport: sneaky as any })).toThrow(/HL_MAINNET_REFUSED/);
    expect(() => assertTestnetTransport(new HttpTransport({ isTestnet: true }))).not.toThrow();
  });

  it('default venue talks only to api.hyperliquid-testnet.xyz', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ETH: '2500.5' }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const venue = createHyperliquidVenue({ env: {} });
    expect(venue.isTestnet).toBe(true);
    expect(await venue.getMids()).toEqual({ ETH: 2500.5 });
    const url = String((fetchMock.mock.calls[0] as unknown[])[0]);
    expect(url).toBe('https://api.hyperliquid-testnet.xyz/info');
  });

  it('returns HL_NOT_CONFIGURED from every write when secrets are missing, without sending anything', async () => {
    for (const env of [{}, { HL_TESTNET_ACCOUNT_ADDRESS: MASTER }, { HL_TESTNET_AGENT_PRIVATE_KEY: TEST_AGENT_KEY }, { ...CONFIGURED_ENV, HL_TESTNET_ACCOUNT_ADDRESS: '0x000000000000000000000000000000000000dEaD' }]) {
      const { venue, transport } = makeVenue(env);
      expect(venue.isConfigured()).toBe(false);
      const order = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 50, slippageBps: 30 });
      expect(order).toMatchObject({ ok: false, error: 'HL_NOT_CONFIGURED', status: 'error', oids: [] });
      expect(await venue.cancelOrder('ETH', 1)).toMatchObject({ ok: false, error: 'HL_NOT_CONFIGURED' });
      expect(await venue.closePosition('ETH', 1)).toMatchObject({ ok: false, error: 'HL_NOT_CONFIGURED' });
      expect(transport.exchangeCalls()).toHaveLength(0);
    }
    const { venue } = makeVenue({});
    expect(await venue.getPosition('ETH')).toMatchObject({ ok: false, error: 'HL_NOT_CONFIGURED' });
  });

  it('rejects malformed secrets with specific codes', async () => {
    const bad = makeVenue({ HL_TESTNET_AGENT_PRIVATE_KEY: '0x1234', HL_TESTNET_ACCOUNT_ADDRESS: MASTER }).venue;
    expect(await bad.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 50, slippageBps: 30 })).toMatchObject({ error: 'HL_BAD_AGENT_KEY' });
    const badAddr = makeVenue({ HL_TESTNET_AGENT_PRIVATE_KEY: TEST_AGENT_KEY, HL_TESTNET_ACCOUNT_ADDRESS: 'alice' }).venue;
    expect(await badAddr.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 50, slippageBps: 30 })).toMatchObject({ error: 'HL_BAD_ACCOUNT_ADDRESS' });
    expect(makeVenue().venue.isConfigured()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

describe('reads', () => {
  it('caches meta and reports demo coin availability (TON delisted)', async () => {
    const { venue, transport } = makeVenue();
    const meta = await venue.getMarketMeta();
    expect(meta.byCoin.ETH).toMatchObject({ assetIndex: 4, szDecimals: 4, maxLeverage: 25, isDelisted: false });
    await venue.getMarketMeta();
    expect(transport.calls.filter((c) => c.payload.type === 'meta')).toHaveLength(1);
    const avail = await venue.getDemoCoinAvailability();
    expect(avail.map((a) => [a.coin, a.exists, a.tradable])).toEqual([
      ['ETH', true, true],
      ['SOL', true, true],
      ['BTC', true, true],
      ['TON', true, false],
    ]);
  });

  it('reads the position for the MASTER address, not the agent', async () => {
    const { venue, transport } = makeVenue();
    transport.info.clearinghouseState = () => emptyState([ethLong('-0.05')]);
    const snap = await venue.getPosition('eth');
    expect(transport.calls.find((c) => c.payload.type === 'clearinghouseState')!.payload.user).toBe(MASTER);
    expect(snap).toMatchObject({
      ok: true,
      account: MASTER,
      accountValue: 1000.5,
      position: { coin: 'ETH', side: 'short', szi: -0.05, size: 0.05, entryPx: 2490, unrealizedPnl: 0.5, liquidationPx: 1700.5, marginUsed: 41.6, leverage: { type: 'isolated', value: 3 } },
    });
    transport.info.clearinghouseState = () => emptyState();
    expect(await venue.getPosition('ETH')).toMatchObject({ ok: true, position: null });
  });
});

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

describe('placeOrder', () => {
  it('sets isolated leverage, sends a signed normalTpsl order, and returns real oids + tx link', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({
      status: 'ok',
      response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.1', avgPx: '2501.3', oid: 9001 } }, 'waitingForTrigger', 'waitingForTrigger'] } },
    });
    transport.info.frontendOpenOrders = () => [
      { coin: 'ETH', side: 'A', limitPx: '2317.5', sz: '0.1', oid: 9002, timestamp: 2, origSz: '0.1', triggerCondition: '', isTrigger: true, triggerPx: '2575', children: [], isPositionTpsl: false, reduceOnly: true, orderType: 'Take Profit Market', tif: null, cloid: null },
      { coin: 'ETH', side: 'A', limitPx: '2216.2', sz: '0.1', oid: 9003, timestamp: 2, origSz: '0.1', triggerCondition: '', isTrigger: true, triggerPx: '2462.5', children: [], isPositionTpsl: false, reduceOnly: true, orderType: 'Stop Market', tif: null, cloid: null },
    ];
    let fillReads = 0;
    transport.info.userFillsByTime = (p) => {
      expect(p.user).toBe(MASTER);
      return ++fillReads < 2 ? [] : [{ coin: 'ETH', oid: 9001, hash: FILL_HASH, px: '2501.3', sz: '0.1' }];
    };

    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 3, slippageBps: 35, takeProfitPct: 3, stopLossPct: 1.5 });

    const [lev] = transport.exchangeCalls('updateLeverage');
    expect(lev.payload.action).toMatchObject({ type: 'updateLeverage', asset: 4, isCross: false, leverage: 3 });
    const [order] = transport.exchangeCalls('order');
    expect(order.payload.action.grouping).toBe('normalTpsl');
    expect(order.payload.action.orders).toHaveLength(3);
    expect(order.payload.action.orders[0]).toEqual({ a: 4, b: true, p: '2508.7', s: '0.1', r: false, t: { limit: { tif: 'Ioc' } } });
    expect(order.payload.action.orders[1].t.trigger).toEqual({ isMarket: true, triggerPx: '2575', tpsl: 'tp' });
    expect(order.payload.action.orders[2].t.trigger).toEqual({ isMarket: true, triggerPx: '2462.5', tpsl: 'sl' });
    expect(order.payload.signature.r).toMatch(/^0x[0-9a-f]{64}$/);
    expect(typeof order.payload.nonce).toBe('number');
    expect(order.payload.vaultAddress).toBeUndefined();

    expect(res).toMatchObject({
      ok: true,
      status: 'filled',
      oid: 9001,
      oids: [9001, 9002, 9003],
      avgPx: 2501.3,
      totalSz: 0.1,
      requestedSz: '0.1',
      markPx: 2500,
      takeProfitPx: '2575',
      stopLossPx: '2462.5',
      leverage: { type: 'isolated', value: 3, applied: true },
      txHash: FILL_HASH,
      explorerUrl: explorerTxUrl(FILL_HASH),
      accountExplorerUrl: explorerAddressUrl(MASTER),
    });
    expect(res.legs.map((l) => [l.role, l.status, l.oid, l.oidSource])).toEqual([
      ['entry', 'filled', 9001, 'response'],
      ['tp', 'waitingForTrigger', 9002, 'openOrders'],
      ['sl', 'waitingForTrigger', 9003, 'openOrders'],
    ]);
  });

  it('falls back to the account explorer link when no fill hash is found (never invents one)', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.1', avgPx: '2501', oid: 5 } }] } } });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, slippageBps: 35 });
    expect(res.ok).toBe(true);
    expect(res.txHash).toBeUndefined();
    expect(res.explorerUrl).toBe(explorerAddressUrl(MASTER));
    expect(transport.exchangeCalls('updateLeverage')).toHaveLength(0);
    expect(transport.exchangeCalls('order')[0].payload.action.grouping).toBe('na');
  });

  it('surfaces a per-order error even though the HTTP call succeeded', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({
      status: 'ok',
      response: { type: 'order', data: { statuses: [{ error: 'Order could not immediately match against any resting orders. asset=4' }] } },
    });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: false, notionalUsd: 250, slippageBps: 10 });
    expect(res).toMatchObject({ ok: false, status: 'error', error: 'HL_ORDER_REJECTED', oids: [] });
    expect(res.detail).toMatch(/could not immediately match/);
    expect(res.txHash).toBeUndefined();
  });

  it('reports a filled entry whose stop-loss was rejected as NOT ok (position is unprotected)', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({
      status: 'ok',
      response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.1', avgPx: '2501', oid: 11 } }, { resting: { oid: 12 } }, { error: 'Invalid TP/SL price.' }] } },
    });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, slippageBps: 35, takeProfitPct: 3, stopLossPct: 1.5 });
    expect(res).toMatchObject({ ok: false, status: 'filled', error: 'HL_TPSL_REJECTED', oid: 11, oids: [11, 12] });
    expect(res.detail).toMatch(/sl: Invalid TP\/SL price/);
  });

  it('maps a top-level exchange rejection (e.g. unknown agent wallet)', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({ status: 'err', response: 'User or API Wallet 0xabc does not exist.' });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, slippageBps: 35 });
    expect(res).toMatchObject({ ok: false, status: 'error', error: 'HL_ORDER_REJECTED', detail: 'User or API Wallet 0xabc does not exist.' });
  });

  it('does not place the order if updateLeverage fails', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.updateLeverage = () => ({ status: 'err', response: 'Leverage too high' });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 3, slippageBps: 35 });
    expect(res).toMatchObject({ ok: false, error: 'HL_LEVERAGE_FAILED', detail: 'Leverage too high' });
    expect(transport.exchangeCalls('order')).toHaveLength(0);
  });

  it('clamps leverage to an integer <= maxLeverage and skips it with an open position', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.1', avgPx: '2501', oid: 1 } }] } } });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 99.7, slippageBps: 35 });
    expect(transport.exchangeCalls('updateLeverage')[0].payload.action.leverage).toBe(25);
    expect(res.warnings.join()).toMatch(/LEVERAGE_ADJUSTED/);

    transport.info.clearinghouseState = () => emptyState([ethLong()]);
    const res2 = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 3, slippageBps: 35 });
    expect(transport.exchangeCalls('updateLeverage')).toHaveLength(1);
    expect(res2.leverage).toEqual({ type: 'isolated', value: 3, applied: false });
    expect(res2.warnings.join()).toMatch(/LEVERAGE_UNCHANGED_OPEN_POSITION/);
  });

  it('refuses to add to an open position whose leverage is above the cap (e.g. 20x cross set in the HL UI)', async () => {
    const { venue, transport } = makeVenue();
    const cross20 = ethLong();
    cross20.position.leverage = { type: 'cross', value: 20 } as never;
    transport.info.clearinghouseState = () => emptyState([cross20]);
    transport.exchange.updateLeverage = () => ({ status: 'err', response: 'Cannot switch leverage type with open position.' });
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 2, slippageBps: 35 });
    expect(res).toMatchObject({ ok: false, status: 'error', error: 'HL_LEVERAGE_EXCEEDS_CAP' });
    expect(res.detail).toMatch(/cross 20x/);
    expect(transport.exchangeCalls('order')).toHaveLength(0);

    // When the exchange accepts lowering it to the cap, the order goes through at the cap.
    transport.exchange.updateLeverage = () => ({ status: 'ok', response: { type: 'default' } });
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.1', avgPx: '2501', oid: 7 } }] } } });
    const ok = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 2, slippageBps: 35 });
    expect(ok.leverage).toEqual({ type: 'isolated', value: 2, applied: true });
    expect(ok.warnings.join()).toMatch(/LEVERAGE_REDUCED_OPEN_POSITION/);
    expect(transport.exchangeCalls('order')).toHaveLength(1);
  });

  it('refuses an entry when the open position cannot be read (unknown leverage)', async () => {
    const { venue, transport } = makeVenue();
    transport.info.clearinghouseState = () => {
      throw new Error('socket hang up');
    };
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, leverage: 2, slippageBps: 35 });
    expect(res).toMatchObject({ ok: false, error: 'HL_LEVERAGE_FAILED' });
    expect(transport.exchangeCalls('order')).toHaveLength(0);
  });

  it('validates params, min notional, unknown and delisted coins before sending', async () => {
    const { venue, transport } = makeVenue();
    expect(await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 5, slippageBps: 35 })).toMatchObject({ error: 'HL_MIN_NOTIONAL' });
    expect(await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 50, slippageBps: 0 })).toMatchObject({ error: 'HL_INVALID_PARAMS' });
    expect(await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 50, slippageBps: 30, stopLossPct: 150 })).toMatchObject({ error: 'HL_INVALID_PARAMS' });
    expect(await venue.placeOrder({ coin: 'DOGEX', isBuy: true, notionalUsd: 50, slippageBps: 30 })).toMatchObject({ error: 'HL_UNKNOWN_COIN' });
    expect(await venue.placeOrder({ coin: 'TON', isBuy: true, notionalUsd: 50, slippageBps: 30 })).toMatchObject({ error: 'HL_COIN_DELISTED' });
    expect(transport.exchangeCalls()).toHaveLength(0);
  });

  it('reports an unknown outcome on transport failure instead of guessing', async () => {
    const { venue, transport } = makeVenue();
    transport.exchange.order = () => {
      throw new Error('socket hang up');
    };
    const res = await venue.placeOrder({ coin: 'ETH', isBuy: true, notionalUsd: 250, slippageBps: 35 });
    expect(res).toMatchObject({ ok: false, status: 'error', error: 'HL_REQUEST_FAILED' });
    expect(res.detail).toMatch(/outcome unknown/);
  });
});

describe('cancelOrder & closePosition', () => {
  it('cancels by asset index + oid and surfaces per-cancel errors', async () => {
    const { venue, transport } = makeVenue();
    expect(await venue.cancelOrder('ETH', 42)).toEqual({ ok: true, coin: 'ETH', oid: 42 });
    expect(transport.exchangeCalls('cancel')[0].payload.action).toEqual({ type: 'cancel', cancels: [{ a: 4, o: 42 }] });
    transport.exchange.cancel = () => ({ status: 'ok', response: { type: 'cancel', data: { statuses: [{ error: 'Order was never placed, already canceled, or filled. asset=4' }] } } });
    expect(await venue.cancelOrder('ETH', 43)).toMatchObject({ ok: false, error: 'HL_CANCEL_FAILED', detail: expect.stringMatching(/already canceled/) });
  });

  it('closes a fraction with a reduce-only IOC on the opposite side', async () => {
    const { venue, transport } = makeVenue();
    transport.info.clearinghouseState = () => emptyState([ethLong('0.05')]);
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.025', avgPx: '2499', oid: 70 } }] } } });
    const res = await venue.closePosition('ETH', 0.5);
    const action = transport.exchangeCalls('order')[0].payload.action;
    expect(action.grouping).toBe('na');
    expect(action.orders[0]).toEqual({ a: 4, b: false, p: '2487.5', s: '0.025', r: true, t: { limit: { tif: 'Ioc' } } });
    expect(res).toMatchObject({ ok: true, status: 'filled', fraction: 0.5, oid: 70, cancelledTriggerOids: [] });
    expect(transport.exchangeCalls('cancel')).toHaveLength(0);
  });

  it('full close also cancels resting reduce-only TP/SL triggers', async () => {
    const { venue, transport } = makeVenue();
    transport.info.clearinghouseState = () => emptyState([ethLong('-0.05')]);
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.05', avgPx: '2501', oid: 80 } }] } } });
    transport.info.frontendOpenOrders = () => [
      { coin: 'ETH', side: 'B', limitPx: '2700', sz: '0.05', oid: 81, timestamp: 1, isTrigger: true, triggerPx: '2550', reduceOnly: true, orderType: 'Stop Market' },
      { coin: 'ETH', side: 'B', limitPx: '2000', sz: '0.05', oid: 82, timestamp: 1, isTrigger: false, triggerPx: '0', reduceOnly: false, orderType: 'Limit' },
    ];
    const res = await venue.closePosition('ETH');
    expect(transport.exchangeCalls('order')[0].payload.action.orders[0]).toMatchObject({ b: true, s: '0.05', r: true });
    expect(res.cancelledTriggerOids).toEqual([81]);
  });

  it('closes an exact size (the fill of an unprotected entry) and leaves other triggers alone', async () => {
    const { venue, transport } = makeVenue();
    transport.info.clearinghouseState = () => emptyState([ethLong('0.08')]);
    transport.exchange.order = () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '0.03', avgPx: '2499', oid: 90 } }] } } });
    transport.info.frontendOpenOrders = () => [
      { coin: 'ETH', side: 'A', limitPx: '2300', sz: '0.05', oid: 91, timestamp: 1, isTrigger: true, triggerPx: '2350', reduceOnly: true, orderType: 'Stop Market' },
    ];
    const res = await venue.closePosition('ETH', 1, { size: 0.03, cancelTriggers: false });
    expect(transport.exchangeCalls('order')[0].payload.action.orders[0]).toMatchObject({ b: false, s: '0.03', r: true });
    expect(res.cancelledTriggerOids).toEqual([]);
    expect(transport.exchangeCalls('cancel')).toHaveLength(0);
  });

  it('returns HL_NO_POSITION when flat and rejects bad fractions', async () => {
    const { venue, transport } = makeVenue();
    expect(await venue.closePosition('ETH', 1)).toMatchObject({ ok: false, error: 'HL_NO_POSITION' });
    expect(await venue.closePosition('ETH', 1.5)).toMatchObject({ ok: false, error: 'HL_INVALID_PARAMS' });
    expect(transport.exchangeCalls()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Optional live read-only check (no secrets, no writes): HL_LIVE=1 npx vitest run tests/hyperliquid.test.ts
// ---------------------------------------------------------------------------

describe.skipIf(!process.env.HL_LIVE)('live testnet read-only', () => {
  it('reads meta, mids and mark prices from api.hyperliquid-testnet.xyz', async () => {
    const venue = createHyperliquidVenue({ env: {} });
    const avail = await venue.getDemoCoinAvailability();
    console.log('testnet demo coins', avail);
    expect(avail.find((a) => a.coin === 'ETH')?.tradable).toBe(true);
    const mids = await venue.getMids();
    expect(mids.ETH).toBeGreaterThan(0);
    const mark = await venue.getMarkPrice('ETH');
    console.log('ETH mark', mark);
    expect(mark).toMatchObject({ coin: 'ETH' });
  }, 20_000);
});
