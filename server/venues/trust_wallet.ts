/**
 * Read-only multi-chain balances of the wearer's own Trust Wallet address (`GLINT_TRUST_WALLET_ADDRESS`).
 *
 * Trust Wallet is self-custody and has no account API: the balances ARE the chains' state, so
 * Glint asks the chains. One JSON-RPC `eth_call` per chain, to Multicall3 `aggregate3`
 * (0xcA11bde05977b3631167028862bE2a173976CA11, the same address on every chain here; its code
 * was checked with eth_getCode on Ethereum, Arbitrum One, Base and BNB Smart Chain), carrying:
 *
 *   getChainId()            the RPC really serves the chain we think it does
 *   getBlockNumber()        the block every number below comes from (one call = one block);
 *                           on Arbitrum ArbSys(0x64).arbBlockNumber() instead, because there
 *                           block.number is the L1 (Ethereum) block, not the Arbitrum block
 *   getEthBalance(address)  native ETH / BNB
 *   USDC.balanceOf(address), USDC.decimals()
 *   USDT.balanceOf(address), USDT.decimals()
 *
 * Every sub-call has allowFailure = true, so one bad token leaves the others standing (it is
 * listed in `missing`). Balances are converted with the decimals the contract returned; only when
 * that one call fails is the value from Trust Wallet's token list used, and the chain says so in
 * `notes` and the holding says `decimalsSource: 'KNOWN'`.
 *
 * Chains are read in parallel with a timeout each, so one dead RPC only blanks its own chain:
 *   all chains LIVE -> LIVE; some -> PARTIAL; none -> UNAVAILABLE; no address -> NOT_CONFIGURED.
 * A chain's raw read is cached for `cacheTtlMs` (30 s) and concurrent callers share one request.
 * Failures are not cached, and an expired read is never served in place of a failed refresh.
 *
 * USD values: USDC / USDT at 1; ETH and BNB at the marks the caller passes in (the Hyperliquid
 * testnet marks the server already fetched); without a positive mark the value is null.
 *
 * This module holds no key and cannot sign or send anything.
 */
import { decodeFunctionResult, encodeFunctionData, erc20Abi, formatUnits, parseAbi, type Hex } from 'viem';
import { TRUST_CHAIN_IDS, TRUST_CHAINS, validateEvmAddress } from '../../src/domain/trust_links.ts';
import type { TrustAssetSymbol, TrustChainBalances, TrustChainId, TrustHolding, TrustWalletRead } from '../../src/types/glint_plus.ts';
import type { FetchLike } from '../market_data.ts';

/** Multicall3, deployed at the same address on every chain Glint reads (checked with eth_getCode). */
export const MULTICALL3_ADDRESS = '0xcA11bde05977b3631167028862bE2a173976CA11' as const;
export const DEFAULT_TIMEOUT_MS = 3_000;
export const DEFAULT_CACHE_TTL_MS = 30_000;

/** Public, keyless RPC endpoints. Each can be replaced with its env variable. */
export const DEFAULT_RPC_URLS: Readonly<Record<TrustChainId, string>> = {
  ethereum: 'https://ethereum-rpc.publicnode.com',
  arbitrum: 'https://arb1.arbitrum.io/rpc',
  base: 'https://mainnet.base.org',
  bsc: 'https://bsc-dataseed.bnbchain.org',
};

export const RPC_ENV_KEYS: Readonly<Record<TrustChainId, string>> = {
  ethereum: 'GLINT_RPC_ETHEREUM',
  arbitrum: 'GLINT_RPC_ARBITRUM',
  base: 'GLINT_RPC_BASE',
  bsc: 'GLINT_RPC_BSC',
};

export const MULTICALL3_ABI = parseAbi([
  'struct Call3 { address target; bool allowFailure; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3(Call3[] calls) payable returns (Result[] returnData)',
  'function getBlockNumber() view returns (uint256 blockNumber)',
  'function getChainId() view returns (uint256 chainid)',
  'function getEthBalance(address addr) view returns (uint256 balance)',
]);

/** Arbitrum's ArbSys precompile: `arbBlockNumber()` is the L2 block (block.number there is L1's). */
export const ARBSYS_ADDRESS = '0x0000000000000000000000000000000000000064' as const;
export const ARBSYS_ABI = parseAbi(['function arbBlockNumber() view returns (uint256)']);

/** Prices of the native coins in USD; null when the caller has none. */
export interface TrustNativeMarks {
  ETH: number | null;
  BNB: number | null;
}

export interface TrustWalletOptions {
  /** The wearer's public EVM address. Empty / missing -> NOT_CONFIGURED. */
  address: string | null | undefined;
  /** Per-chain RPC override; a missing entry uses DEFAULT_RPC_URLS. */
  rpcUrls?: Partial<Record<TrustChainId, string>>;
  fetchImpl?: FetchLike;
  now?: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export interface TrustWalletReader {
  /** True when an address was supplied (even an invalid one: that is a setup error, not "off"). */
  readonly configured: boolean;
  /** The EIP-55 address that is read, or null (not configured / invalid). */
  readonly address: string | null;
  read(marks: TrustNativeMarks): Promise<TrustWalletRead>;
}

/** RPC overrides from the environment (only the ones that are set). */
export function rpcUrlsFromEnv(env: Record<string, string | undefined>): Partial<Record<TrustChainId, string>> {
  const out: Partial<Record<TrustChainId, string>> = {};
  for (const c of TRUST_CHAIN_IDS) {
    const v = env[RPC_ENV_KEYS[c]]?.trim();
    if (v) out[c] = v;
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Encoding / decoding (pure, exported for tests)                           */
/* ------------------------------------------------------------------------ */

/** What each sub-call of one chain's aggregate3 is, in order. */
export type TrustCallKind =
  | { kind: 'chainId' }
  | { kind: 'block' }
  | { kind: 'native' }
  | { kind: 'balance'; asset: 'USDC' | 'USDT' }
  | { kind: 'decimals'; asset: 'USDC' | 'USDT' };

export interface TrustChainCalls {
  /** Calldata of `aggregate3(calls)`, sent to MULTICALL3_ADDRESS. */
  data: Hex;
  layout: TrustCallKind[];
}

/** Builds the one Multicall3 call that reads everything Glint shows for `address` on `chain`. */
export function encodeChainCalls(chain: TrustChainId, address: `0x${string}`): TrustChainCalls {
  const info = TRUST_CHAINS[chain];
  const mc = (functionName: 'getChainId' | 'getBlockNumber') => encodeFunctionData({ abi: MULTICALL3_ABI, functionName });
  const layout: TrustCallKind[] = [];
  const calls: Array<{ target: `0x${string}`; allowFailure: boolean; callData: Hex }> = [];
  const push = (kind: TrustCallKind, target: `0x${string}`, callData: Hex) => {
    layout.push(kind);
    calls.push({ target, allowFailure: true, callData });
  };
  push({ kind: 'chainId' }, MULTICALL3_ADDRESS, mc('getChainId'));
  if (chain === 'arbitrum') push({ kind: 'block' }, ARBSYS_ADDRESS, encodeFunctionData({ abi: ARBSYS_ABI, functionName: 'arbBlockNumber' }));
  else push({ kind: 'block' }, MULTICALL3_ADDRESS, mc('getBlockNumber'));
  push({ kind: 'native' }, MULTICALL3_ADDRESS, encodeFunctionData({ abi: MULTICALL3_ABI, functionName: 'getEthBalance', args: [address] }));
  for (const asset of ['USDC', 'USDT'] as const) {
    const token = info.tokens[asset].address;
    push({ kind: 'balance', asset }, token, encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [address] }));
    push({ kind: 'decimals', asset }, token, encodeFunctionData({ abi: erc20Abi, functionName: 'decimals' }));
  }
  return { data: encodeFunctionData({ abi: MULTICALL3_ABI, functionName: 'aggregate3', args: [calls] }), layout };
}

/** One chain's raw numbers, before any USD value (this is what is cached). */
export interface RawChainRead {
  chainIdOnChain: bigint;
  blockNumber: bigint;
  /** Per asset: base units, decimals and where the decimals came from. Absent = could not be read. */
  balances: Partial<Record<TrustAssetSymbol, { units: bigint; decimals: number; decimalsSource: 'CONTRACT' | 'KNOWN' }>>;
  missing: TrustAssetSymbol[];
  notes: string[];
}

function decodeUint(functionName: 'getChainId' | 'getBlockNumber' | 'getEthBalance', data: Hex): bigint | null {
  try {
    return decodeFunctionResult({ abi: MULTICALL3_ABI, functionName, data }) as bigint;
  } catch {
    return null;
  }
}

function decodeErc20(functionName: 'balanceOf' | 'decimals', data: Hex): bigint | number | null {
  try {
    return decodeFunctionResult({ abi: erc20Abi, functionName, data }) as bigint | number;
  } catch {
    return null;
  }
}

/**
 * Decodes the `aggregate3` return data of {@link encodeChainCalls}. Throws when the chain id or
 * the block number cannot be read (then nothing on this chain can be trusted); a token that fails
 * is listed in `missing`.
 */
export function decodeChainResult(chain: TrustChainId, layout: TrustCallKind[], data: Hex): RawChainRead {
  const info = TRUST_CHAINS[chain];
  let results: ReadonlyArray<{ success: boolean; returnData: Hex }>;
  try {
    results = decodeFunctionResult({ abi: MULTICALL3_ABI, functionName: 'aggregate3', data }) as ReadonlyArray<{ success: boolean; returnData: Hex }>;
  } catch {
    throw new Error('could not decode the Multicall3 reply');
  }
  if (!Array.isArray(results) || results.length !== layout.length) throw new Error('unexpected Multicall3 reply length');

  const at = (pred: (k: TrustCallKind) => boolean) => {
    const i = layout.findIndex(pred);
    const r = i >= 0 ? results[i] : null;
    return r && r.success && r.returnData && r.returnData !== '0x' ? r.returnData : null;
  };
  const chainIdData = at((k) => k.kind === 'chainId');
  const chainIdOnChain = chainIdData ? decodeUint('getChainId', chainIdData) : null;
  if (chainIdOnChain === null) throw new Error('chain id could not be read');
  if (chainIdOnChain !== BigInt(info.chainId)) throw new Error(`RPC serves chain id ${chainIdOnChain}, expected ${info.chainId} (${info.label})`);
  const blockData = at((k) => k.kind === 'block');
  // getBlockNumber() and arbBlockNumber() both return one uint256.
  const blockNumber = blockData ? decodeUint('getBlockNumber', blockData) : null;
  if (blockNumber === null) throw new Error('block number could not be read');

  const balances: RawChainRead['balances'] = {};
  const missing: TrustAssetSymbol[] = [];
  const notes: string[] = [];

  const nativeData = at((k) => k.kind === 'native');
  const native = nativeData ? decodeUint('getEthBalance', nativeData) : null;
  if (native === null) missing.push(info.native.symbol);
  else balances[info.native.symbol] = { units: native, decimals: info.native.decimals, decimalsSource: 'KNOWN' };

  for (const asset of ['USDC', 'USDT'] as const) {
    const balData = at((k) => k.kind === 'balance' && k.asset === asset);
    const units = balData ? decodeErc20('balanceOf', balData) : null;
    if (typeof units !== 'bigint') {
      missing.push(asset);
      continue;
    }
    const decData = at((k) => k.kind === 'decimals' && k.asset === asset);
    const dec = decData ? decodeErc20('decimals', decData) : null;
    const decNum = typeof dec === 'number' ? dec : typeof dec === 'bigint' ? Number(dec) : null;
    if (decNum !== null && Number.isInteger(decNum) && decNum >= 0 && decNum <= 36) {
      balances[asset] = { units, decimals: decNum, decimalsSource: 'CONTRACT' };
      if (decNum !== info.tokens[asset].decimals) {
        notes.push(`${asset} decimals() returned ${decNum}, Trust Wallet's token list says ${info.tokens[asset].decimals}: the contract's value is used`);
      }
    } else {
      const known = info.tokens[asset].decimals;
      balances[asset] = { units, decimals: known, decimalsSource: 'KNOWN' };
      notes.push(`${asset} decimals() could not be read: using ${known} from Trust Wallet's token list`);
    }
  }
  return { chainIdOnChain, blockNumber, balances, missing, notes };
}

/* ------------------------------------------------------------------------ */
/* Values                                                                   */
/* ------------------------------------------------------------------------ */

function usableMark(px: number | null | undefined): number | null {
  return typeof px === 'number' && Number.isFinite(px) && px > 0 ? px : null;
}

/** USD value rounded to cents: stablecoins at 1, natives at their mark, null without one. */
export function holdingUsdValue(asset: TrustAssetSymbol, balance: number, marks: TrustNativeMarks): number | null {
  const px = asset === 'USDC' || asset === 'USDT' ? 1 : usableMark(marks[asset]);
  if (px === null || !Number.isFinite(balance)) return null;
  return Math.round(balance * px * 100) / 100;
}

const ASSET_ORDER: readonly TrustAssetSymbol[] = ['ETH', 'BNB', 'USDC', 'USDT'];

function holdingsOf(chain: TrustChainId, raw: RawChainRead, marks: TrustNativeMarks): TrustHolding[] {
  const info = TRUST_CHAINS[chain];
  const out: TrustHolding[] = [];
  for (const asset of ASSET_ORDER) {
    const b = raw.balances[asset];
    if (!b) continue;
    const native = asset === 'ETH' || asset === 'BNB';
    const balance = Number(formatUnits(b.units, b.decimals));
    out.push({
      chain,
      asset,
      native,
      contract: native ? null : info.tokens[asset as 'USDC' | 'USDT'].address,
      decimals: b.decimals,
      decimalsSource: b.decimalsSource,
      balanceUnits: b.units.toString(),
      balance,
      usdValue: holdingUsdValue(asset, balance, marks),
    });
  }
  return out;
}

function cleanError(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

/** Host only: an RPC URL with a key in its path or query must never end up in a response. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------ */
/* Reader                                                                   */
/* ------------------------------------------------------------------------ */

interface JsonRpcReply {
  result?: unknown;
  error?: { code?: unknown; message?: unknown } | unknown;
}

export function createTrustWallet(opts: TrustWalletOptions): TrustWalletReader {
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((i, init) => fetch(i, init));
  const now = opts.now ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;

  const input = typeof opts.address === 'string' ? opts.address.trim() : '';
  const configured = input.length > 0;
  const parsed = configured ? validateEvmAddress(input) : null;
  const address = parsed && parsed.valid ? parsed.address : null;

  const rpcUrl: Record<TrustChainId, string> = { ...DEFAULT_RPC_URLS };
  const rpcError: Partial<Record<TrustChainId, string>> = {};
  for (const c of TRUST_CHAIN_IDS) {
    const o = opts.rpcUrls?.[c]?.trim();
    if (!o) continue;
    let ok = false;
    try {
      const u = new URL(o);
      ok = u.protocol === 'https:' || u.protocol === 'http:';
    } catch {
      ok = false;
    }
    if (ok) rpcUrl[c] = o;
    else rpcError[c] = `${RPC_ENV_KEYS[c]} is not an http(s) URL`;
  }

  const cache = new Map<TrustChainId, { at: number; raw: RawChainRead }>();
  const inflight = new Map<TrustChainId, Promise<{ at: number; raw: RawChainRead }>>();

  async function load(chain: TrustChainId, addr: `0x${string}`): Promise<RawChainRead> {
    const { data, layout } = encodeChainCalls(chain, addr);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(rpcUrl[chain], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: MULTICALL3_ADDRESS, data }, 'latest'] }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = (await res.json().catch(() => null)) as JsonRpcReply | null;
      if (!body || typeof body !== 'object') throw new Error('unexpected RPC response');
      if (body.error !== undefined && body.error !== null) {
        const e = body.error as { message?: unknown };
        throw new Error(`RPC error: ${typeof e.message === 'string' ? e.message : 'request failed'}`);
      }
      if (typeof body.result !== 'string' || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new Error('unexpected RPC response');
      return decodeChainResult(chain, layout, body.result as Hex);
    } catch (err) {
      throw new Error(controller.signal.aborted ? `timeout after ${timeoutMs} ms` : cleanError((err as Error).message) || 'RPC request failed');
    } finally {
      clearTimeout(timer);
    }
  }

  /** Cached read while fresh; otherwise one shared request per chain for all concurrent callers. */
  function freshRead(chain: TrustChainId, addr: `0x${string}`): Promise<{ at: number; raw: RawChainRead }> {
    const hit = cache.get(chain);
    if (hit && now() - hit.at < cacheTtlMs) return Promise.resolve(hit);
    let p = inflight.get(chain);
    if (!p) {
      p = load(chain, addr)
        .then((raw) => {
          const entry = { at: now(), raw };
          cache.set(chain, entry);
          return entry;
        })
        .finally(() => {
          inflight.delete(chain);
        });
      inflight.set(chain, p);
    }
    return p;
  }

  function unavailableChain(chain: TrustChainId, error: string): TrustChainBalances {
    const info = TRUST_CHAINS[chain];
    return {
      chain,
      label: info.label,
      chainId: info.chainId,
      status: 'UNAVAILABLE',
      blockNumber: null,
      holdings: [],
      missing: [],
      notes: [],
      rpcHost: hostOf(rpcUrl[chain]),
      fetchedAt: null,
      error,
    };
  }

  async function readChain(chain: TrustChainId, addr: `0x${string}`, marks: TrustNativeMarks): Promise<TrustChainBalances> {
    const info = TRUST_CHAINS[chain];
    const bad = rpcError[chain];
    if (bad) return unavailableChain(chain, bad);
    try {
      const { at, raw } = await freshRead(chain, addr);
      return {
        chain,
        label: info.label,
        chainId: info.chainId,
        status: 'LIVE',
        blockNumber: Number(raw.blockNumber),
        holdings: holdingsOf(chain, raw, marks),
        missing: [...raw.missing],
        notes: [...raw.notes],
        rpcHost: hostOf(rpcUrl[chain]),
        fetchedAt: at,
        error: null,
      };
    } catch (err) {
      return unavailableChain(chain, (err as Error).message);
    }
  }

  async function read(marks: TrustNativeMarks): Promise<TrustWalletRead> {
    if (!parsed) return { status: 'NOT_CONFIGURED', address: null, chains: [], error: null };
    if (!parsed.valid) return { status: 'UNAVAILABLE', address: null, chains: [], error: `invalid GLINT_TRUST_WALLET_ADDRESS: ${parsed.reason}` };
    const addr = parsed.address;
    const chains = await Promise.all(TRUST_CHAIN_IDS.map((c) => readChain(c, addr, marks)));
    const live = chains.filter((c) => c.status === 'LIVE').length;
    const status = live === chains.length ? 'LIVE' : live > 0 ? 'PARTIAL' : 'UNAVAILABLE';
    const down = chains.filter((c) => c.status !== 'LIVE').map((c) => `${c.label}: ${c.error}`);
    return { status, address: addr, chains, error: down.length > 0 ? cleanError(down.join('; ')) : null };
  }

  return { configured, address, read };
}
