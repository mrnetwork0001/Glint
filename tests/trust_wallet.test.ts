import { decodeFunctionData, encodeFunctionResult, erc20Abi, getAddress, type Hex } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import type { FetchLike } from '../server/market_data.ts';
import {
  ARBSYS_ADDRESS,
  createTrustWallet,
  decodeChainResult,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_RPC_URLS,
  encodeChainCalls,
  holdingUsdValue,
  MULTICALL3_ABI,
  MULTICALL3_ADDRESS,
  rpcUrlsFromEnv,
  type TrustWalletOptions,
} from '../server/venues/trust_wallet.ts';
import { TRUST_CHAINS } from '../src/domain/trust_links.ts';
import type { TrustChainId } from '../src/types/glint_plus.ts';

const T0 = 1_800_000_000_000;
const WALLET = getAddress('0x650b5e446edabad7eba7fa7bb2f6119b2630bfbb');
const CHAIN_OF_URL = new Map<string, TrustChainId>(Object.entries(DEFAULT_RPC_URLS).map(([c, u]) => [u, c as TrustChainId]));

interface ChainState {
  chainId?: number;
  block?: number;
  native?: bigint;
  usdc?: bigint;
  usdt?: bigint;
  usdcDecimals?: number;
  usdtDecimals?: number;
  /** Sub-calls that report success = false. */
  fail?: Array<'chainId' | 'block' | 'native' | 'usdcBal' | 'usdcDec' | 'usdtBal' | 'usdtDec'>;
}

function uint(fn: 'getChainId' | 'getBlockNumber' | 'getEthBalance', v: bigint): Hex {
  return encodeFunctionResult({ abi: MULTICALL3_ABI, functionName: fn, result: v });
}

/** The aggregate3 reply for `state`, in the order encodeChainCalls lays the calls out. */
function aggregateReply(chain: TrustChainId, state: ChainState): Hex {
  const info = TRUST_CHAINS[chain];
  const f = new Set(state.fail ?? []);
  const ok = (key: NonNullable<ChainState['fail']>[number], data: Hex) => (f.has(key) ? { success: false, returnData: '0x' as Hex } : { success: true, returnData: data });
  const results = [
    ok('chainId', uint('getChainId', BigInt(state.chainId ?? info.chainId))),
    ok('block', uint('getBlockNumber', BigInt(state.block ?? 100))),
    ok('native', uint('getEthBalance', state.native ?? 0n)),
    ok('usdcBal', encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: state.usdc ?? 0n })),
    ok('usdcDec', encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: state.usdcDecimals ?? info.tokens.USDC.decimals })),
    ok('usdtBal', encodeFunctionResult({ abi: erc20Abi, functionName: 'balanceOf', result: state.usdt ?? 0n })),
    ok('usdtDec', encodeFunctionResult({ abi: erc20Abi, functionName: 'decimals', result: state.usdtDecimals ?? info.tokens.USDT.decimals })),
  ];
  return encodeFunctionResult({ abi: MULTICALL3_ABI, functionName: 'aggregate3', result: results });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

type ChainBehaviour = ChainState | (() => Response | Promise<Response>);

/** A fake set of RPCs: one behaviour per chain (default: an empty wallet). Checks every request. */
function rpcs(behaviour: Partial<Record<TrustChainId, ChainBehaviour>> = {}) {
  return vi.fn<FetchLike>(async (url, init) => {
    const chain = CHAIN_OF_URL.get(url);
    if (!chain) throw new Error(`unexpected URL ${url}`);
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ jsonrpc: '2.0', method: 'eth_call', params: [{ to: MULTICALL3_ADDRESS }, 'latest'] });
    const b = behaviour[chain] ?? {};
    if (typeof b === 'function') return b();
    return json({ jsonrpc: '2.0', id: body.id, result: aggregateReply(chain, b) });
  });
}

function reader(fetchImpl: FetchLike, over: Partial<TrustWalletOptions> = {}) {
  const clock = { t: T0 };
  const trust = createTrustWallet({ address: WALLET, fetchImpl, now: () => clock.t, ...over });
  return { trust, clock };
}

const NO_MARKS = { ETH: null, BNB: null };

describe('Multicall3 encoding', () => {
  it('one aggregate3 call per chain: chain id, block, native balance, then balanceOf + decimals per token', () => {
    const { data, layout } = encodeChainCalls('base', WALLET);
    expect(layout.map((k) => ('asset' in k ? `${k.kind}:${k.asset}` : k.kind))).toEqual([
      'chainId',
      'block',
      'native',
      'balance:USDC',
      'decimals:USDC',
      'balance:USDT',
      'decimals:USDT',
    ]);
    const decoded = decodeFunctionData({ abi: MULTICALL3_ABI, data });
    expect(decoded.functionName).toBe('aggregate3');
    const calls = decoded.args![0] as ReadonlyArray<{ target: string; allowFailure: boolean; callData: Hex }>;
    expect(calls.map((c) => c.target)).toEqual([
      MULTICALL3_ADDRESS,
      MULTICALL3_ADDRESS,
      MULTICALL3_ADDRESS,
      TRUST_CHAINS.base.tokens.USDC.address,
      TRUST_CHAINS.base.tokens.USDC.address,
      TRUST_CHAINS.base.tokens.USDT.address,
      TRUST_CHAINS.base.tokens.USDT.address,
    ]);
    expect(calls.every((c) => c.allowFailure)).toBe(true);
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[3].callData })).toMatchObject({ functionName: 'balanceOf', args: [WALLET] });
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[4].callData }).functionName).toBe('decimals');
    expect(decodeFunctionData({ abi: MULTICALL3_ABI, data: calls[2].callData })).toMatchObject({ functionName: 'getEthBalance', args: [WALLET] });
  });

  it('reads the Arbitrum block from ArbSys (block.number there is the L1 block)', () => {
    const calls = decodeFunctionData({ abi: MULTICALL3_ABI, data: encodeChainCalls('arbitrum', WALLET).data }).args![0] as ReadonlyArray<{ target: string }>;
    expect(calls[1].target).toBe(ARBSYS_ADDRESS);
  });
});

describe('decodeChainResult', () => {
  const layout = encodeChainCalls('bsc', WALLET).layout;

  it('converts with the decimals the contract returned (18 on BNB Chain), exactly', () => {
    const raw = decodeChainResult('bsc', layout, aggregateReply('bsc', { native: 10n ** 17n, usdt: 123456789012345678901234567n, block: 4242 }));
    expect(raw.blockNumber).toBe(4242n);
    expect(raw.balances.BNB).toEqual({ units: 10n ** 17n, decimals: 18, decimalsSource: 'KNOWN' });
    expect(raw.balances.USDT).toEqual({ units: 123456789012345678901234567n, decimals: 18, decimalsSource: 'CONTRACT' });
    expect(raw.missing).toEqual([]);
    expect(raw.notes).toEqual([]);
  });

  it('uses the contract value when it disagrees with the token list, and says so', () => {
    const raw = decodeChainResult('bsc', layout, aggregateReply('bsc', { usdc: 5n, usdcDecimals: 6 }));
    expect(raw.balances.USDC).toMatchObject({ decimals: 6, decimalsSource: 'CONTRACT' });
    expect(raw.notes.join()).toMatch(/USDC decimals\(\) returned 6/);
  });

  it('falls back to the known decimals only when decimals() fails, and says so', () => {
    const raw = decodeChainResult('bsc', layout, aggregateReply('bsc', { usdc: 7n * 10n ** 18n, fail: ['usdcDec'] }));
    expect(raw.balances.USDC).toEqual({ units: 7n * 10n ** 18n, decimals: 18, decimalsSource: 'KNOWN' });
    expect(raw.notes.join()).toMatch(/could not be read: using 18/);
  });

  it('a failed balanceOf / getEthBalance is missing, never zero', () => {
    const raw = decodeChainResult('bsc', layout, aggregateReply('bsc', { fail: ['usdtBal', 'native'] }));
    expect(raw.missing.sort()).toEqual(['BNB', 'USDT']);
    expect(raw.balances.USDT).toBeUndefined();
    expect(raw.balances.BNB).toBeUndefined();
  });

  it('throws on a wrong chain id, an unreadable block or junk', () => {
    expect(() => decodeChainResult('bsc', layout, aggregateReply('bsc', { chainId: 1 }))).toThrow(/chain id 1, expected 56/);
    expect(() => decodeChainResult('bsc', layout, aggregateReply('bsc', { fail: ['block'] }))).toThrow(/block number/);
    expect(() => decodeChainResult('bsc', layout, '0x1234')).toThrow(/decode/);
  });
});

describe('createTrustWallet', () => {
  it('NOT_CONFIGURED without an address (no request); UNAVAILABLE for an invalid one', async () => {
    const f = rpcs();
    expect(await createTrustWallet({ address: '', fetchImpl: f }).read(NO_MARKS)).toEqual({ status: 'NOT_CONFIGURED', address: null, chains: [], error: null });
    const bad = createTrustWallet({ address: '0x650B5e446edabad7eba7fa7bb2f6119b2630bfbb', fetchImpl: f });
    expect(bad.configured).toBe(true);
    const r = await bad.read(NO_MARKS);
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.error).toMatch(/invalid GLINT_TRUST_WALLET_ADDRESS: EIP-55 checksum/);
    expect(f).not.toHaveBeenCalled();
  });

  it('LIVE: one call per chain, block per chain, balances with real decimals, USD at 1 / the mark / null', async () => {
    const f = rpcs({
      ethereum: { block: 21_000_000, native: 2n * 10n ** 16n, usdc: 12_500_000n },
      arbitrum: { block: 300_000_000, usdc: 310_000_000n },
      base: { block: 25_000_000, native: 4n * 10n ** 16n },
      bsc: { block: 45_000_000, native: 5n * 10n ** 17n, usdt: 3n * 10n ** 18n },
    });
    const { trust } = reader(f);
    const r = await trust.read({ ETH: 2000, BNB: null });
    expect(f).toHaveBeenCalledTimes(4);
    expect(r.status).toBe('LIVE');
    expect(r.address).toBe(WALLET);
    expect(r.chains.map((c) => [c.chain, c.status, c.blockNumber])).toEqual([
      ['ethereum', 'LIVE', 21_000_000],
      ['arbitrum', 'LIVE', 300_000_000],
      ['base', 'LIVE', 25_000_000],
      ['bsc', 'LIVE', 45_000_000],
    ]);
    const eth = r.chains[0];
    expect(eth.rpcHost).toBe('ethereum-rpc.publicnode.com');
    expect(eth.holdings.find((h) => h.asset === 'USDC')).toMatchObject({ balance: 12.5, balanceUnits: '12500000', decimals: 6, usdValue: 12.5, contract: TRUST_CHAINS.ethereum.tokens.USDC.address });
    expect(eth.holdings.find((h) => h.asset === 'ETH')).toMatchObject({ balance: 0.02, usdValue: 40, native: true, contract: null });
    const bsc = r.chains[3];
    expect(bsc.holdings.find((h) => h.asset === 'BNB')).toMatchObject({ balance: 0.5, usdValue: null });
    expect(bsc.holdings.find((h) => h.asset === 'USDT')).toMatchObject({ balance: 3, decimals: 18, usdValue: 3 });
  });

  it('one dead RPC only blanks its own chain: PARTIAL with the reason', async () => {
    const f = rpcs({ base: () => json({ error: 'rate limited' }, 429), bsc: () => json({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'execution reverted' } }) });
    const r = await reader(f).trust.read(NO_MARKS);
    expect(r.status).toBe('PARTIAL');
    expect(r.chains.find((c) => c.chain === 'base')).toMatchObject({ status: 'UNAVAILABLE', blockNumber: null, holdings: [], error: 'RPC HTTP 429' });
    expect(r.chains.find((c) => c.chain === 'bsc')).toMatchObject({ status: 'UNAVAILABLE', error: 'RPC error: execution reverted' });
    expect(r.chains.filter((c) => c.status === 'LIVE')).toHaveLength(2);
    expect(r.error).toMatch(/Base: RPC HTTP 429; BNB Chain: RPC error/);
  });

  it('UNAVAILABLE when no chain answers; a network error is reported, not thrown', async () => {
    const f = vi.fn<FetchLike>(async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    const r = await reader(f).trust.read(NO_MARKS);
    expect(r.status).toBe('UNAVAILABLE');
    expect(r.chains.every((c) => c.status === 'UNAVAILABLE' && c.error === 'getaddrinfo ENOTFOUND')).toBe(true);
  });

  it('a chain that does not answer within the timeout is UNAVAILABLE (timeout), the others are not held up', async () => {
    const hang = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const base = rpcs();
    const f = vi.fn<FetchLike>((u, init) => (CHAIN_OF_URL.get(u) === 'arbitrum' ? hang(u, init) : base(u, init)));
    const r = await reader(f, { timeoutMs: 20 }).trust.read(NO_MARKS);
    expect(r.status).toBe('PARTIAL');
    expect(r.chains.find((c) => c.chain === 'arbitrum')).toMatchObject({ status: 'UNAVAILABLE', error: 'timeout after 20 ms' });
  });

  it('a wrong chain behind an RPC override is refused', async () => {
    const others = rpcs();
    // The override points at an Ethereum node by mistake: it answers with chain id 1.
    const f = vi.fn<FetchLike>(async (u, init) =>
      u === 'https://my-node.example/key123' ? json({ jsonrpc: '2.0', id: 1, result: aggregateReply('base', { chainId: 1 }) }) : others(u, init),
    );
    const r = await createTrustWallet({ address: WALLET, fetchImpl: f, rpcUrls: { base: 'https://my-node.example/key123' } }).read(NO_MARKS);
    const base = r.chains.find((c) => c.chain === 'base')!;
    expect(base).toMatchObject({ status: 'UNAVAILABLE', rpcHost: 'my-node.example' });
    expect(base.error).toMatch(/chain id 1, expected 8453/);
    // The key in the override's path is never echoed.
    expect(JSON.stringify(r)).not.toContain('key123');
  });

  it('an override that is not an http(s) URL makes that chain UNAVAILABLE without a request', async () => {
    const f = rpcs();
    const r = await createTrustWallet({ address: WALLET, fetchImpl: f, rpcUrls: { bsc: 'ws://nope' } }).read(NO_MARKS);
    expect(r.chains.find((c) => c.chain === 'bsc')).toMatchObject({ status: 'UNAVAILABLE', error: 'GLINT_RPC_BSC is not an http(s) URL' });
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('caches a chain for 30 s, shares one request between concurrent callers, and never caches a failure', async () => {
    let failBase = true;
    const ok = rpcs();
    const f = vi.fn<FetchLike>(async (u, init) => (CHAIN_OF_URL.get(u) === 'base' && failBase ? json({}, 503) : ok(u, init)));
    const { trust, clock } = reader(f);
    const [a, b] = await Promise.all([trust.read(NO_MARKS), trust.read(NO_MARKS)]);
    expect(f).toHaveBeenCalledTimes(4); // in-flight de-dup: 4 chains, not 8
    expect(a).toEqual(b);
    expect(a.status).toBe('PARTIAL');
    failBase = false;
    clock.t += 5_000;
    const c = await trust.read(NO_MARKS);
    expect(f).toHaveBeenCalledTimes(5); // only the failed chain is asked again
    expect(c.status).toBe('LIVE');
    clock.t += DEFAULT_CACHE_TTL_MS;
    await trust.read(NO_MARKS);
    expect(f).toHaveBeenCalledTimes(9);
  });

  it('the cached raw read is re-valued with the marks of each call', async () => {
    const { trust } = reader(rpcs({ ethereum: { native: 10n ** 18n } }));
    expect((await trust.read({ ETH: null, BNB: null })).chains[0].holdings[0].usdValue).toBeNull();
    expect((await trust.read({ ETH: 1800.5, BNB: null })).chains[0].holdings[0].usdValue).toBe(1800.5);
  });
});

describe('helpers', () => {
  it('values stablecoins at 1 and natives only with a positive mark', () => {
    expect(holdingUsdValue('USDC', 12.345, NO_MARKS)).toBe(12.35);
    expect(holdingUsdValue('ETH', 2, { ETH: 0, BNB: null })).toBeNull();
    expect(holdingUsdValue('BNB', 2, { ETH: null, BNB: 600 })).toBe(1200);
  });

  it('reads only the RPC overrides that are set', () => {
    expect(rpcUrlsFromEnv({ GLINT_RPC_BASE: ' https://x.example ', GLINT_RPC_BSC: '' })).toEqual({ base: 'https://x.example' });
  });
});
