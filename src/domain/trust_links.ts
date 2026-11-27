/**
 * Pure helpers for non-custodial payments through Trust Wallet (EVM chains).
 *
 * Trust Wallet is a self-custody wallet with no account API. Glint therefore only does two things:
 * it reads the wearer's public address from the chains (server/venues/trust_wallet.ts), and it
 * hands a payment to the Trust Wallet app through the documented deep link built here. The user
 * reviews and signs in Trust Wallet. Glint never sees a key and never broadcasts a transaction.
 *
 * VERIFIED FORMATS (checked 2026-11-27)
 *
 * 1. Deep links. Source: "Deep Linking", Trust Wallet developer docs,
 *    https://developer.trustwallet.com/developer/develop-for-trust/deeplinking
 *    (read through the Internet Archive snapshot of 2026-07-16, because the live site answered
 *    302 to trustwallet.com for non-browser clients on the day this was written).
 *      "All deeplink routes can be used with either https://link.trustwallet.com or trust://."
 *      The https form shows a download page when the app is missing; trust:// opens the app directly.
 *      Send Payment:  /send?asset=<UAI>&address=<recipient>[&amount=..][&memo=..][&data=..]
 *        docs example: https://link.trustwallet.com/send?asset=c60_t0x6B175474E89094C44Da98b954EedeAC495271d0F&address=0x650b5e446edabad7eba7fa7bb2f6119b2630bfbb&amount=1&memo=test
 *      Open coin:     /open_coin?asset=<UAI>      docs example: .../open_coin?asset=c60
 *    `amount` is in display units ("amount in display units": Trust Wallet's own agent skill
 *    reference, https://github.com/trustwallet/tw-agent-skills/blob/main/skills/sdk/references/trust-developer.md,
 *    whose example is trust://send?asset=c60&address=0xRecipient&amount=0.1&memo=optional).
 *    Glint uses only `asset`, `address` and `amount`. `memo` and `data` are documented but their
 *    effect on an EVM token transfer is not, so they are never set.
 *
 * 2. Universal Asset ID. Source: "Universal Asset ID",
 *    https://developer.trustwallet.com/developer/new-asset/universal_asset_id (Internet Archive
 *    snapshot of 2026-10-22).
 *      Template c{coin}_t{token_id}; coin = SLIP-44 index for most coins, "some exceptions that
 *      use coinId based on Wallet Core config"; token = the contract address.
 *      docs examples: Ethereum c60, BNB Chain (BSC) c20000714,
 *                     DAI (BSC) c20000714_t0x1af3f329e8be154074d8769d1ffa4ee058b1dbc3.
 *    Arbitrum and Base are such exceptions (both use SLIP-44 60 for derivation). Their coin ids
 *    come from Wallet Core's registry, https://github.com/trustwallet/wallet-core/blob/master/registry.json:
 *      ethereum coinId 60, smartchain 20000714, arbitrum 10042221, base 8453
 *    (the same numbers `CoinType.arbitrum.value` / `CoinType.base.value` return in
 *    @trustwallet/wallet-core 4.10.0, checked in a scratch install).
 *
 * 3. Token contracts and decimals. Source: Trust Wallet's assets repository (the token list the
 *    app itself uses), https://github.com/trustwallet/assets/tree/master/blockchains/<chain>/assets/<address>/info.json,
 *    all "status": "active"; the decimals are additionally read from each contract on every
 *    balance read (see server/venues/trust_wallet.ts):
 *      Ethereum  USDC 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 (6)   USDT 0xdAC17F958D2ee523a2206206994597C13D831ec7 (6)
 *      Arbitrum  USDC 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 (6)   USDT 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9 (6)
 *      Base      USDC 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 (6)   USDT 0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2 (6, bridged)
 *      BNB Chain USDC 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d (18)  USDT 0x55d398326f99059fF775485246999027B3197955 (18)
 *
 * NOT VERIFIED: how each Trust Wallet build renders the pre-filled send screen (no device was
 * driven for this). The link follows the documented format exactly; the wallet is the one that
 * shows the final recipient, amount and fee, and the user confirms there.
 *
 * Address checks use viem's EIP-55 implementation. Wallet Core's own `AnyAddress.isValid` accepts
 * a wrongly-cased (bad checksum) Ethereum address, so it would be the weaker check here.
 */
import { getAddress, isAddress } from 'viem';
import type { TrustAssetSymbol, TrustChainId } from '../types/glint_plus.ts';
import { AMOUNT, amountToUnits, formatUnits, PAY_VERBS } from './ton_links.ts';

/** Both documented prefixes. A route + query appended to either is the same deep link. */
export const TRUST_LINK_HTTPS = 'https://link.trustwallet.com';
export const TRUST_LINK_SCHEME = 'trust://';

/** HUD lines are at most this long (the G2 body line). */
const HUD_MAX = 50;

export interface TrustToken {
  /** EIP-55 contract address. */
  address: `0x${string}`;
  decimals: number;
}

export interface TrustChainInfo {
  id: TrustChainId;
  /** Name used in sentences and on the HUD: "Arbitrum". */
  label: string;
  /** Short HUD tag: "arb". */
  short: string;
  /** EIP-155 chain id. */
  chainId: number;
  /** Coin id of the Universal Asset ID (Wallet Core registry `coinId`). */
  coinId: number;
  native: { symbol: 'ETH' | 'BNB'; decimals: 18 };
  tokens: { USDC: TrustToken; USDT: TrustToken };
}

/** See the header for the source of every number in this table. */
export const TRUST_CHAINS: Readonly<Record<TrustChainId, TrustChainInfo>> = {
  ethereum: {
    id: 'ethereum',
    label: 'Ethereum',
    short: 'eth',
    chainId: 1,
    coinId: 60,
    native: { symbol: 'ETH', decimals: 18 },
    tokens: {
      USDC: { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
      USDT: { address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
    },
  },
  arbitrum: {
    id: 'arbitrum',
    label: 'Arbitrum',
    short: 'arb',
    chainId: 42161,
    coinId: 10042221,
    native: { symbol: 'ETH', decimals: 18 },
    tokens: {
      USDC: { address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', decimals: 6 },
      USDT: { address: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', decimals: 6 },
    },
  },
  base: {
    id: 'base',
    label: 'Base',
    short: 'base',
    chainId: 8453,
    coinId: 8453,
    native: { symbol: 'ETH', decimals: 18 },
    tokens: {
      USDC: { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
      USDT: { address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
    },
  },
  bsc: {
    id: 'bsc',
    label: 'BNB Chain',
    short: 'bsc',
    chainId: 56,
    coinId: 20000714,
    native: { symbol: 'BNB', decimals: 18 },
    tokens: {
      USDC: { address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
      USDT: { address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
    },
  },
};

export const TRUST_CHAIN_IDS: readonly TrustChainId[] = ['ethereum', 'arbitrum', 'base', 'bsc'];
export const TRUST_STABLECOINS: readonly TrustAssetSymbol[] = ['USDC', 'USDT'];

export function isTrustChainId(x: unknown): x is TrustChainId {
  return typeof x === 'string' && (TRUST_CHAIN_IDS as readonly string[]).includes(x);
}

export function isTrustAsset(x: unknown): x is TrustAssetSymbol {
  return x === 'ETH' || x === 'BNB' || x === 'USDC' || x === 'USDT';
}

/* ------------------------------------------------------------------------ */
/* Assets                                                                   */
/* ------------------------------------------------------------------------ */

export interface TrustAssetInfo {
  chain: TrustChainId;
  asset: TrustAssetSymbol;
  native: boolean;
  /** Token contract (EIP-55), or null for the native coin. */
  contract: `0x${string}` | null;
  decimals: number;
  /** Universal Asset ID: "c60" for a coin, "c60_t0x..." for a token. */
  assetId: string;
}

/** The asset on that chain, or null when Glint does not support the pair (BNB off BNB Chain, ETH on it). */
export function trustAsset(chain: TrustChainId, asset: TrustAssetSymbol): TrustAssetInfo | null {
  const info = TRUST_CHAINS[chain];
  if (!info) return null;
  if (asset === 'ETH' || asset === 'BNB') {
    if (info.native.symbol !== asset) return null;
    return { chain, asset, native: true, contract: null, decimals: info.native.decimals, assetId: `c${info.coinId}` };
  }
  const token = info.tokens[asset];
  if (!token) return null;
  return { chain, asset, native: false, contract: token.address, decimals: token.decimals, assetId: `c${info.coinId}_t${token.address}` };
}

/* ------------------------------------------------------------------------ */
/* Address validation (EIP-55)                                              */
/* ------------------------------------------------------------------------ */

export type EvmAddressResult =
  | {
      valid: true;
      /** EIP-55 checksum form. */
      address: `0x${string}`;
      /** False when the input was all lower-case: it carries no checksum, so a typo cannot be detected. */
      checksummed: boolean;
    }
  | { valid: false; reason: string };

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Validates a 20-byte EVM address. A mixed-case address must match its EIP-55 checksum; an
 * all-lower-case one has no checksum and is accepted (and flagged). The zero address is refused:
 * anything sent there is gone.
 */
export function validateEvmAddress(input: unknown): EvmAddressResult {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return { valid: false, reason: 'empty address' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(text)) return { valid: false, reason: 'expected 0x followed by 40 hex characters' };
  if (text.toLowerCase() === ZERO_ADDRESS) return { valid: false, reason: 'the zero address cannot receive a payment' };
  if (!isAddress(text, { strict: true })) return { valid: false, reason: 'EIP-55 checksum mismatch (one or more characters are wrong)' };
  return { valid: true, address: getAddress(text), checksummed: text !== text.toLowerCase() };
}

/** "0x12ab...9f3c" (13 chars). */
export function shortEvmAddress(address: string): string {
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

/** Lower-cased contract addresses of every token in the table: never a valid payment recipient. */
const TOKEN_CONTRACTS: ReadonlySet<string> = new Set(
  TRUST_CHAIN_IDS.flatMap((c) => [TRUST_CHAINS[c].tokens.USDC.address, TRUST_CHAINS[c].tokens.USDT.address]).map((a) => a.toLowerCase()),
);

export interface EvmAddressInText {
  /** First valid recipient candidate (EIP-55), or null. */
  address: `0x${string}` | null;
  checksummed: boolean;
  /** Set when the text holds something shaped like an address that failed validation and no valid one. */
  error: string | null;
}

/**
 * Finds the first valid EVM address in free text. Token contract addresses are skipped (people
 * paste them to say WHICH token; tokens sent to their own contract are lost).
 */
export function findEvmAddressInText(text: string): EvmAddressInText {
  const candidates = (typeof text === 'string' ? text : '').match(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g) ?? [];
  let error: string | null = null;
  for (const c of candidates) {
    const v = validateEvmAddress(c);
    if (!v.valid) {
      error ??= `address ${shortEvmAddress(c)} in the message: ${v.reason}`;
      continue;
    }
    if (TOKEN_CONTRACTS.has(v.address.toLowerCase())) {
      error ??= `address ${shortEvmAddress(c)} in the message is a token contract, not a wallet`;
      continue;
    }
    return { address: v.address, checksummed: v.checksummed, error: null };
  }
  return { address: null, checksummed: false, error };
}

/* ------------------------------------------------------------------------ */
/* Link builder                                                             */
/* ------------------------------------------------------------------------ */

export interface TrustSendParams {
  chain: TrustChainId;
  asset: TrustAssetSymbol;
  /** Recipient address. */
  address: string;
  /** Human amount in token units, e.g. 50 or "0.05". Text keeps every digit the sender wrote. */
  amount: string | number;
}

export interface TrustSendLinks {
  ok: true;
  chain: TrustChainId;
  chainLabel: string;
  asset: TrustAssetSymbol;
  assetId: string;
  /** Recipient in EIP-55 form. */
  address: `0x${string}`;
  /** Amount in display units, exactly as it appears in the link ("50", "0.05"). */
  amount: string;
  /** The same amount in base units (decimal string), with the token's real decimals. */
  amountUnits: string;
  decimals: number;
  /** https://link.trustwallet.com/send?... (works without the app: shows the download page). */
  trustLink: string;
  /** trust://send?... (opens the installed app directly). */
  trustUri: string;
  /** HUD summary, <= 50 ASCII chars, e.g. "PAY 50 USDC (Arbitrum) to 0x12ab...9f3c via Trust". */
  hudLine: string;
  warnings: string[];
}

export interface TrustLinkError {
  ok: false;
  error: string;
}

/** First candidate that fits the HUD line; the last one is clipped as a final fallback. */
function fitHud(candidates: readonly string[]): string {
  return candidates.find((c) => c.length <= HUD_MAX) ?? candidates[candidates.length - 1].slice(0, HUD_MAX);
}

/** "PAY 50 USDC (Arbitrum) to 0x12ab...9f3c via Trust", shortened in steps so it never exceeds 50 chars. */
export function trustPayHudLine(amount: string, asset: TrustAssetSymbol, chain: TrustChainId, address: string): string {
  const info = TRUST_CHAINS[chain];
  const to = shortEvmAddress(address);
  return fitHud([
    `PAY ${amount} ${asset} (${info.label}) to ${to} via Trust`,
    `PAY ${amount} ${asset} (${info.short}) to ${to} via Trust`,
    `PAY ${amount} ${asset} (${info.short}) to ${to} Trust`,
    // Never drop the amount: with a huge amount the address goes first (the gate shows it in full).
    `PAY ${amount} ${asset} (${info.short}) via Trust`,
    `PAY ${amount} ${asset}`,
  ]);
}

/**
 * Builds the documented Trust Wallet send link for a native coin or an ERC-20 / BEP-20 token.
 * Nothing is sent: the link only pre-fills the send screen, and the user signs in Trust Wallet.
 */
export function buildTrustSendLinks(params: TrustSendParams): TrustSendLinks | TrustLinkError {
  if (!isTrustChainId(params.chain)) return { ok: false, error: `unsupported chain ${String(params.chain)}` };
  if (!isTrustAsset(params.asset)) return { ok: false, error: `unsupported asset ${String(params.asset)}` };
  const info = TRUST_CHAINS[params.chain];
  const asset = trustAsset(params.chain, params.asset);
  if (!asset) return { ok: false, error: `${params.asset} is not available on ${info.label} in Glint` };

  const addr = validateEvmAddress(params.address);
  if (!addr.valid) return { ok: false, error: `invalid recipient address: ${addr.reason}` };
  if (TOKEN_CONTRACTS.has(addr.address.toLowerCase())) {
    return { ok: false, error: 'the recipient is a token contract address, not a wallet' };
  }

  let units: bigint;
  try {
    units = amountToUnits(params.amount, asset.decimals);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
  const amount = formatUnits(units, asset.decimals);

  const warnings: string[] = [];
  if (!addr.checksummed) warnings.push('recipient address was all lower-case (no EIP-55 checksum to catch a typo)');

  // Every value is plain ASCII from a fixed alphabet (digits, '.', hex, 'c', '_', 't', 'x'), so
  // the query needs no percent-encoding and reads exactly like the documented example.
  const query = `send?asset=${asset.assetId}&address=${addr.address}&amount=${amount}`;
  return {
    ok: true,
    chain: params.chain,
    chainLabel: info.label,
    asset: params.asset,
    assetId: asset.assetId,
    address: addr.address,
    amount,
    amountUnits: units.toString(),
    decimals: asset.decimals,
    trustLink: `${TRUST_LINK_HTTPS}/${query}`,
    trustUri: `${TRUST_LINK_SCHEME}${query}`,
    hudLine: trustPayHudLine(amount, params.asset, params.chain, addr.address),
    warnings,
  };
}

/** Documented "open coin" link: opens that asset's screen in Trust Wallet. Null for an unsupported pair. */
export function buildTrustOpenCoinLink(chain: TrustChainId, asset: TrustAssetSymbol): string | null {
  const a = trustAsset(chain, asset);
  return a ? `${TRUST_LINK_HTTPS}/open_coin?asset=${a.assetId}` : null;
}

/* ------------------------------------------------------------------------ */
/* Payment request detection                                                */
/* ------------------------------------------------------------------------ */

export interface TrustPaymentRequest {
  amount: number;
  /** Amount text without thousands separators, e.g. "50" or "0.05". */
  amountText: string;
  asset: TrustAssetSymbol;
  chain: TrustChainId;
  /** True when the message named no chain and the asset's default chain was used. */
  chainAssumed: boolean;
  /** Recipient found in the message (EIP-55), or null. */
  address: `0x${string}` | null;
  /** Why an address-shaped string in the message was not accepted, when no valid one was found. */
  addressError: string | null;
  /** The matched phrase, e.g. "send 50 USDC". */
  matched: string;
}

const TRUST_ASSET = '(usdc|usdt|usd₮|eth|ether|bnb)';
/** "send 50 USDC", "pay him 0.05 ETH", "settle the 180 usdt tranche". */
const TRUST_VERB_FIRST_RE = new RegExp(`\\b${PAY_VERBS}\\b[^\\d\\n.?!]{0,30}?${AMOUNT}\\s?${TRUST_ASSET}(?![a-z0-9])`, 'i');
/** "180 USDC invoice", "0.2 BNB owed". */
const TRUST_AMOUNT_FIRST_RE = new RegExp(
  `${AMOUNT}\\s?${TRUST_ASSET}(?![a-z0-9])[^\\n.?!]{0,20}?\\b(?:invoice|owed|due|payable|to settle|outstanding)\\b`,
  'i',
);

/**
 * Chain names as people write them. "base" and "eth" are ordinary words / tickers, so they only
 * count as a chain after "on" / "via" ("on Base", "on eth") or with "chain" / "network" / "mainnet".
 */
const CHAIN_PATTERNS: ReadonlyArray<readonly [TrustChainId, RegExp]> = [
  ['arbitrum', /\barbitrum(?:\s+one)?\b|\b(?:on|via)\s+arb\b/i],
  ['base', /\b(?:on|via)\s+base\b|\bbase\s+(?:chain|network|mainnet)\b/i],
  ['bsc', /\bbsc\b|\bbnb\s?(?:smart\s?)?chain\b|\bbinance\s+smart\s+chain\b|\bbep-?20\b|\b(?:on|via)\s+bnb\b/i],
  ['ethereum', /\bethereum\b|\berc-?20\b|\b(?:on|via)\s+(?:eth|mainnet)\b|\beth\s+mainnet\b/i],
];

/** The EVM chain a text names, or null. With several, the one named first wins. */
export function detectEvmChain(text: string): TrustChainId | null {
  let best: { chain: TrustChainId; index: number } | null = null;
  for (const [chain, re] of CHAIN_PATTERNS) {
    const m = re.exec(text);
    if (m && (best === null || m.index < best.index)) best = { chain, index: m.index };
  }
  return best?.chain ?? null;
}

function normalizeTrustAsset(raw: string): TrustAssetSymbol {
  const a = raw.toLowerCase();
  if (a === 'usdc') return 'USDC';
  if (a.startsWith('usd')) return 'USDT';
  if (a === 'bnb') return 'BNB';
  return 'ETH';
}

/**
 * Detects a payment request meant for an EVM wallet: a payment phrase (verb + amount + USDC /
 * USDT / ETH / BNB) AND either an EVM address or an EVM chain name in the same message.
 * "settle 180 USDT" alone is NOT one (it stays a TON request); "settle 180 USDT on Arbitrum" and
 * "send 50 USDC to 0x..." are.
 *
 * Without a chain name the asset's home chain is used and `chainAssumed` is set (BNB only exists
 * on BNB Chain here, so that one is not an assumption). The caller shows the chain before signing.
 */
export function detectTrustPayment(text: string): TrustPaymentRequest | null {
  if (typeof text !== 'string' || !text) return null;
  const m = text.match(TRUST_VERB_FIRST_RE) ?? text.match(TRUST_AMOUNT_FIRST_RE);
  if (!m) return null;
  const amountText = m[1].replace(/,/g, '');
  const amount = Number(amountText);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const asset = normalizeTrustAsset(m[2]);

  const found = findEvmAddressInText(text);
  const named = detectEvmChain(text);
  const hasAddressShape = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/.test(text);
  if (!named && !hasAddressShape) return null;

  const chain: TrustChainId = named ?? (asset === 'BNB' ? 'bsc' : 'ethereum');
  return {
    amount,
    amountText,
    asset,
    chain,
    chainAssumed: named === null && asset !== 'BNB',
    address: found.address,
    addressError: found.address ? null : found.error,
    matched: m[0].trim(),
  };
}
