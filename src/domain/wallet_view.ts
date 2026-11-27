/**
 * Wallet glance + liquidation meter: pure view model (no I/O, browser- and Node-safe).
 *
 * The server fetches the real data (Hyperliquid TESTNET `clearinghouseState` + `allMids` for the
 * configured account, and the TON mainnet balance from toncenter) and passes it in; this module
 * only turns it into numbers and length-limited ASCII lines for the 576x288 G2 HUD.
 *
 * Nothing here is invented:
 *   - no account            -> status NOT_CONFIGURED, no positions, no totals;
 *   - no usable state       -> status UNAVAILABLE with the upstream error;
 *   - Hyperliquid reports no liquidation price (or there is no usable mark) -> "LIQ n/a",
 *     level NA, never a made-up distance;
 *   - the TON line repeats exactly what the balance reader reported;
 *   - the Trust Wallet lines repeat exactly what the chains returned (server/venues/trust_wallet.ts):
 *     a USD total only over values that are known, marked ">=" when a chain or a price is missing.
 *
 * Meter: `[####------]`, 10 cells. Filled cells = how far the mark is from the liquidation price:
 * full at >= 25 % away, empty at or past liquidation, rounded DOWN in between so the meter never
 * overstates the margin (any distance above 0 keeps one cell, so empty always means "at liq").
 * The danger levels use the same distance and the same threshold as the position guardian's
 * LIQ_NEAR alert, so the meter and the alert never disagree.
 */
import type {
  LiqLevel,
  TrustAssetSymbol,
  TrustChainId,
  TrustHolding,
  TrustWalletRead,
  WalletPosition,
  WalletReceivedEvent,
  WalletTon,
  WalletTrust,
  WalletView,
} from '../types/glint_plus.ts';
import {
  formatSignedUsd,
  formatUsdPx,
  HUD_LINE_MAX,
  liquidationDistancePct,
  positionsFromClearinghouseState,
  type ClearinghouseStateLike,
  type GuardianPosition,
} from './position_guardian.ts';

export const LIQ_METER = { cells: 10, fullAtPct: 25 } as const;

/** ASCII only: every glyph has a non-zero advance width in the G2 firmware font (tested). */
export const LIQ_METER_GLYPHS = { open: '[', close: ']', filled: '#', empty: '-', naLabel: 'n/a', naPad: ' ' } as const;

/**
 * The G2 header container is 420 px wide, narrower than a body line. "WALLET | HL testnet  | uPnL "
 * takes 238 px of it and a digit is up to 13 px in the firmware font, so 14 chars of numbers always
 * fit. Past 42 chars the header switches to a shorter number format instead of letting the HUD cut
 * a dollar amount in half (tested against the real font metrics).
 */
const HEADER_SOFT_MAX = 42;

const LEVEL_RANK: Record<LiqLevel, number> = { DANGER: 3, WATCH: 2, SAFE: 1, NA: 0 };

export interface WalletViewInput {
  /** Hyperliquid master account (HL_TESTNET_ACCOUNT_ADDRESS); null -> NOT_CONFIGURED. */
  account: string | null;
  /** `clearinghouseState` of that account; null (+ `error`) -> UNAVAILABLE. */
  state: ClearinghouseStateLike | null;
  /** `allMids` marks by coin. A missing coin falls back to positionValue / size. */
  mids: Record<string, number>;
  ton: WalletTon;
  /** The wearer's Trust Wallet read (multi-chain). Absent: the view has no Trust section. */
  trust?: TrustWalletRead | null;
  /** Incoming Trust Wallet notices, newest first (kept by the server). */
  received?: WalletReceivedEvent[];
  /** The guardian's liqDistancePct setting: DANGER at or below it, WATCH up to twice it. */
  dangerPct: number;
  now: number;
  error?: string | null;
}

/* ------------------------------------------------------------------------ */
/* Meter + level                                                            */
/* ------------------------------------------------------------------------ */

/** Filled cells for a distance: 0 at or past liquidation, all cells at >= fullAtPct. */
function filledCells(distancePct: number): number {
  const { cells, fullAtPct } = LIQ_METER;
  if (distancePct <= 0) return 0;
  if (distancePct >= fullAtPct) return cells;
  // The epsilon only absorbs float noise on exact steps (7.5 % must be 3 cells, not 2).
  return Math.max(1, Math.floor((distancePct * cells) / fullAtPct + 1e-9));
}

/**
 * "[####------]": full = far from liquidation. A null distance (no liquidation price) gives
 * "[   n/a    ]", the same width, so it can never be mistaken for an empty meter.
 */
export function liquidationMeter(distancePct: number | null): string {
  const g = LIQ_METER_GLYPHS;
  if (distancePct === null || !Number.isFinite(distancePct)) {
    const pad = LIQ_METER.cells - g.naLabel.length;
    const left = Math.floor(pad / 2);
    return `${g.open}${g.naPad.repeat(left)}${g.naLabel}${g.naPad.repeat(pad - left)}${g.close}`;
  }
  const filled = filledCells(distancePct);
  return `${g.open}${g.filled.repeat(filled)}${g.empty.repeat(LIQ_METER.cells - filled)}${g.close}`;
}

/** DANGER at or below `dangerPct`, WATCH up to twice that, else SAFE. No distance -> NA. */
export function liqLevelFor(distancePct: number | null, dangerPct: number): LiqLevel {
  if (distancePct === null || !Number.isFinite(distancePct)) return 'NA';
  // A bad setting must not hide a position that is already at or past its liquidation price.
  const danger = Number.isFinite(dangerPct) && dangerPct > 0 ? dangerPct : 0;
  if (distancePct <= danger) return 'DANGER';
  if (distancePct <= danger * 2) return 'WATCH';
  return 'SAFE';
}

/* ------------------------------------------------------------------------ */
/* Formatting                                                               */
/* ------------------------------------------------------------------------ */

function toAscii(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '');
}

/** First candidate within `softMax`, else the first within the HUD limit, else a hard clip. */
function fitLine(candidates: readonly string[], softMax: number = HUD_LINE_MAX): string {
  const ascii = candidates.map(toAscii);
  return (
    ascii.find((c) => c.length <= softMax) ??
    ascii.find((c) => c.length <= HUD_LINE_MAX) ??
    ascii[ascii.length - 1].slice(0, HUD_LINE_MAX)
  );
}

function clipLine(text: string): string {
  const ascii = toAscii(text).replace(/\s+/g, ' ').trim();
  return ascii.length <= HUD_LINE_MAX ? ascii : `${ascii.slice(0, HUD_LINE_MAX - 3).trimEnd()}...`;
}

function trimDecimals(n: number, decimals: number): string {
  const s = n.toFixed(decimals);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/** "12.3k" / "1.23M" / "4.5B" for magnitudes >= 10,000; null when the plain form is short enough. */
function compactMagnitude(abs: number): string | null {
  if (abs < 1e4) return null;
  const tiers: ReadonlyArray<readonly [number, string, number]> = [
    [1e3, 'k', 1],
    [1e6, 'M', 2],
    [1e9, 'B', 2],
    [1e12, 'T', 2],
  ];
  for (const [unit, suffix, decimals] of tiers) {
    const mantissa = trimDecimals(abs / unit, decimals);
    if (Number(mantissa) < 1000) return `${mantissa}${suffix}`;
  }
  return abs.toExponential(1).replace('+', '');
}

/** "$1,234.56": account value and TON value keep their cents. */
function formatUsdCents(usd: number): string {
  const text = Math.abs(usd).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${usd < 0 ? '-' : ''}$${text}`;
}

function formatUsdCompact(usd: number): string {
  const big = compactMagnitude(Math.abs(usd));
  return big ? `${usd < 0 ? '-' : ''}$${big}` : formatUsdPx(usd);
}

function formatPnlCompact(usd: number): string {
  const big = compactMagnitude(Math.abs(usd));
  return big ? `${usd < 0 ? '-' : '+'}$${big}` : formatSignedUsd(usd);
}

/** Position size in coin units: "0.5", "0.01234", "12.345", "123.4", "12.3k". */
function formatSize(size: number): string {
  const big = compactMagnitude(size);
  if (big) return big;
  if (size >= 100) return trimDecimals(size, 1);
  if (size >= 1) return trimDecimals(size, 3);
  if (size >= 0.00001) return trimDecimals(size, 5);
  return '<0.00001';
}

/** "8.2%"; clamped at 0 once the mark is past the liquidation price (same as the guardian). */
function formatLiqPct(distancePct: number): string {
  const v = Math.max(0, distancePct);
  if (v >= 999.5) return '>999%';
  if (v >= 99.95) return `${Math.round(v)}%`;
  return `${v.toFixed(1)}%`;
}

function formatTonAmount(ton: number): string {
  const abs = Math.abs(ton);
  const digits = abs >= 1 || abs === 0 ? 2 : 4;
  return ton.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

/* ------------------------------------------------------------------------ */
/* Lines                                                                    */
/* ------------------------------------------------------------------------ */

/** "ETH LONG 0.5 +$12 LIQ [###-------] 8.2%", or "... LIQ n/a" without a liquidation price. */
function positionHudLine(p: Omit<WalletPosition, 'hudLine'>, pnlKnown: boolean): string {
  const coin = p.coin.replace(/[^\x21-\x7E]/g, '').slice(0, 12) || '?';
  const head = `${coin} ${p.side}`;
  const size = formatSize(p.size);
  const pnl = pnlKnown ? formatSignedUsd(p.unrealizedPnlUsd) : 'PnL n/a';
  const pnlShort = pnlKnown ? formatPnlCompact(p.unrealizedPnlUsd) : 'PnL n/a';
  const liq = p.liqDistancePct === null ? 'LIQ n/a' : `LIQ ${p.meter} ${formatLiqPct(p.liqDistancePct)}`;
  // Drop detail from the left of the meter first: the distance to liquidation is the point of the line.
  return fitLine([
    `${head} ${size} ${pnl} ${liq}`,
    `${head} ${size} ${pnlShort} ${liq}`,
    `${head} ${pnlShort} ${liq}`,
    `${head} ${liq}`,
    `${coin} ${liq}`,
  ]);
}

function walletHeaderLine(accountValueUsd: number | null, totalPnlUsd: number): string {
  if (accountValueUsd === null) {
    return fitLine(
      [`WALLET | HL testnet value n/a | uPnL ${formatSignedUsd(totalPnlUsd)}`, `WALLET | HL testnet | uPnL ${formatPnlCompact(totalPnlUsd)}`],
      HEADER_SOFT_MAX,
    );
  }
  return fitLine(
    [
      `WALLET | HL testnet ${formatUsdCents(accountValueUsd)} | uPnL ${formatSignedUsd(totalPnlUsd)}`,
      `WALLET | HL testnet ${formatUsdPx(accountValueUsd)} | uPnL ${formatSignedUsd(totalPnlUsd)}`,
      `WALLET | HL testnet ${formatUsdCompact(accountValueUsd)} | uPnL ${formatPnlCompact(totalPnlUsd)}`,
      `WALLET | HL ${formatUsdCompact(accountValueUsd)} | ${formatPnlCompact(totalPnlUsd)}`,
    ],
    HEADER_SOFT_MAX,
  );
}

/** The TON line says exactly what the balance reader reported; a LIVE status without a number is not shown as a balance. */
function tonHudLine(ton: WalletTon): string {
  if (ton.status === 'NOT_CONFIGURED') return 'TON wallet: not set (GLINT_TON_WALLET_ADDRESS)';
  if (ton.status !== 'LIVE' || ton.balanceTon === null || !Number.isFinite(ton.balanceTon)) return 'TON balance unavailable';
  const balance = `TON ${formatTonAmount(ton.balanceTon)}`;
  if (ton.usdValue === null || !Number.isFinite(ton.usdValue)) return fitLine([balance]);
  return fitLine([`${balance} (${formatUsdCents(ton.usdValue)})`, `${balance} (${formatUsdCompact(ton.usdValue)})`, balance]);
}

/* ------------------------------------------------------------------------ */
/* Trust Wallet                                                             */
/* ------------------------------------------------------------------------ */

/** Short chain tags for the HUD; the same as TRUST_CHAINS[chain].short in trust_links.ts (tested). */
export const TRUST_CHAIN_SHORT: Readonly<Record<TrustChainId, string>> = { ethereum: 'eth', arbitrum: 'arb', base: 'base', bsc: 'bsc' };
/** Chain names; the same as TRUST_CHAINS[chain].label (tested). */
export const TRUST_CHAIN_LABEL: Readonly<Record<TrustChainId, string>> = { ethereum: 'Ethereum', arbitrum: 'Arbitrum', base: 'Base', bsc: 'BNB Chain' };

/** Token amount for the HUD: "310", "310.5", "1.25", "0.0412", "12.3k", "<0.0001". */
export function formatTokenAmount(n: number): string {
  if (!Number.isFinite(n)) return '?';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs === 0) return '0';
  const big = compactMagnitude(abs);
  if (big) return `${sign}${big}`;
  if (abs >= 100) return `${sign}${trimDecimals(abs, 1)}`;
  if (abs >= 1) return `${sign}${trimDecimals(abs, 2)}`;
  if (abs >= 0.0001) return `${sign}${trimDecimals(abs, 4)}`;
  return `${sign}<0.0001`;
}

/** Whole dollars for the Trust total: "$412", "$1,234", "$12.3k". */
function formatUsdWhole(usd: number): string {
  const big = compactMagnitude(Math.abs(usd));
  return big ? `$${big}` : `$${Math.round(usd).toLocaleString('en-US')}`;
}

/** "RECEIVED 180 USDC on Arbitrum (Trust)", shortened in steps so it is never over 50 chars. */
export function receivedHudLine(amount: number, asset: TrustAssetSymbol, chain: TrustChainId): string {
  const a = formatTokenAmount(amount);
  return fitLine([
    `RECEIVED ${a} ${asset} on ${TRUST_CHAIN_LABEL[chain]} (Trust)`,
    `RECEIVED ${a} ${asset} ${TRUST_CHAIN_SHORT[chain]} (Trust)`,
    `RECEIVED ${a} ${asset} ${TRUST_CHAIN_SHORT[chain]}`,
  ]);
}

function holdingTag(h: TrustHolding): string {
  return `${formatTokenAmount(h.balance)} ${h.asset} ${TRUST_CHAIN_SHORT[h.chain]}`;
}

/** Non-zero holdings, largest USD value first; unpriced ones last (in read order). */
function topHoldings(holdings: TrustHolding[]): TrustHolding[] {
  return holdings
    .filter((h) => h.balanceUnits !== '0' && h.balance > 0)
    .map((h, i) => ({ h, i }))
    .sort((a, b) => {
      if (a.h.usdValue === null) return b.h.usdValue === null ? a.i - b.i : 1;
      if (b.h.usdValue === null) return -1;
      return b.h.usdValue - a.h.usdValue || a.i - b.i;
    })
    .map((x) => x.h);
}

/** Packs "a, b, c" after `head` into at most 50 chars; returns the line and how many items fit. */
function packLine(head: string, items: string[]): { line: string; used: number } {
  let line = head;
  let used = 0;
  for (const item of items) {
    const next = used === 0 ? `${line} ${item}` : `${line}, ${item}`;
    if (next.length > HUD_LINE_MAX) break;
    line = next;
    used += 1;
  }
  return { line: toAscii(line), used };
}

/**
 * The Trust Wallet section: totals over what the chains returned, and 1-2 HUD lines, e.g.
 * "Trust $412: 310 USDC arb, 0.04 ETH base". A chain that did not answer is named, never zeroed.
 */
export function buildWalletTrust(read: TrustWalletRead, received: WalletReceivedEvent[] = []): WalletTrust {
  const keep = received.slice(0, 20);
  if (read.status === 'NOT_CONFIGURED') {
    return { ...read, totalUsd: null, totalUsdComplete: false, top: [], hudLines: ['Trust Wallet: not set (GLINT_TRUST_WALLET_ADDRESS)'], received: keep };
  }
  const live = read.chains.filter((c) => c.status === 'LIVE');
  if (read.status === 'UNAVAILABLE' || live.length === 0) {
    const reason = read.error ?? 'no chain answered';
    return { ...read, totalUsd: null, totalUsdComplete: false, top: [], hudLines: [clipLine(`Trust Wallet unavailable: ${reason}`)], received: keep };
  }
  const holdings = live.flatMap((c) => c.holdings);
  const priced = holdings.filter((h) => h.usdValue !== null && Number.isFinite(h.usdValue));
  const totalUsd = priced.length > 0 ? Math.round(priced.reduce((s, h) => s + (h.usdValue as number), 0) * 100) / 100 : null;
  const top = topHoldings(holdings);
  const anyMissing = live.some((c) => c.missing.length > 0);
  const unpricedHeld = top.some((h) => h.usdValue === null);
  const totalUsdComplete = read.status === 'LIVE' && !anyMissing && !unpricedHeld && totalUsd !== null;

  const head = totalUsd === null ? 'Trust:' : `Trust ${totalUsdComplete ? '' : '>='}${formatUsdWhole(totalUsd)}:`;
  const tags = top.map(holdingTag);
  const hudLines: string[] = [];
  if (tags.length === 0) {
    hudLines.push(fitLine([`${head} no USDC, USDT, ETH or BNB`, `${head} empty`]));
  } else {
    const first = packLine(head, tags);
    // A single tag longer than the line (never with real numbers) is clipped rather than dropped.
    hudLines.push(first.used > 0 ? first.line : clipLine(`${head} ${tags[0]}`));
    const rest = tags.slice(Math.max(1, first.used));
    if (read.status === 'LIVE' && !anyMissing && rest.length > 0) hudLines.push(packLine('+', rest).line);
  }
  const down = read.chains.filter((c) => c.status !== 'LIVE').map((c) => c.label);
  if (down.length > 0) {
    hudLines.push(fitLine([`Trust: ${down.join(', ')} unavailable`, `Trust: ${down.length} chains unavailable`]));
  } else if (anyMissing) {
    const miss = live.flatMap((c) => c.missing.map((a) => `${a} ${TRUST_CHAIN_SHORT[c.chain]}`));
    hudLines.push(fitLine([`Trust: not read: ${miss.join(', ')}`, `Trust: ${miss.length} balances not read`]));
  }
  return { ...read, totalUsd, totalUsdComplete, top, hudLines: hudLines.slice(0, 2), received: keep };
}

/* ------------------------------------------------------------------------ */
/* View                                                                     */
/* ------------------------------------------------------------------------ */

/** `clearinghouseState` fields the wallet reads when Hyperliquid sends them (the guardian does not need them). */
interface WalletStateExtras {
  marginSummary: { totalMarginUsed?: string };
  assetPositions: Array<{ position: { coin: string; positionValue: string; leverage?: { value?: number } } }>;
}

function finiteOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function isUsableState(state: ClearinghouseStateLike | null): state is ClearinghouseStateLike {
  return Boolean(
    state &&
      state.marginSummary &&
      Array.isArray(state.assetPositions) &&
      state.assetPositions.every((a) => a && typeof a.position === 'object' && a.position !== null),
  );
}

function toWalletPosition(g: GuardianPosition, extras: WalletStateExtras, dangerPct: number): WalletPosition {
  const raw = extras.assetPositions.find((a) => a.position.coin === g.coin)?.position;
  const size = Math.abs(g.szi);
  const markPx = Number.isFinite(g.markPx) && g.markPx > 0 ? g.markPx : null;
  const liquidationPx = g.liquidationPx !== null && g.liquidationPx > 0 ? g.liquidationPx : null;
  const liqDistancePct = markPx === null ? null : liquidationDistancePct(g.side, markPx, liquidationPx);
  const pnlKnown = Number.isFinite(g.unrealizedPnl);
  const position: Omit<WalletPosition, 'hudLine'> = {
    coin: g.coin,
    side: g.side,
    size,
    entryPx: finiteOrNull(g.entryPx) ?? 0,
    markPx,
    positionValueUsd: finiteOrNull(raw?.positionValue) ?? (markPx === null ? 0 : size * markPx),
    unrealizedPnlUsd: pnlKnown ? g.unrealizedPnl : 0,
    // 0 = Hyperliquid did not report a leverage for this position.
    leverage: finiteOrNull(raw?.leverage?.value) ?? 0,
    liquidationPx,
    liqDistancePct,
    liqLevel: liqLevelFor(liqDistancePct, dangerPct),
    meter: liquidationMeter(liqDistancePct),
  };
  return { ...position, hudLine: positionHudLine(position, pnlKnown) };
}

/** Most dangerous first; positions without a liquidation distance keep Hyperliquid's order at the end. */
function byDanger(a: WalletPosition, b: WalletPosition): number {
  if (a.liqDistancePct === null) return b.liqDistancePct === null ? 0 : 1;
  if (b.liqDistancePct === null) return -1;
  return a.liqDistancePct - b.liqDistancePct;
}

export function buildWalletView(input: WalletViewInput): WalletView {
  const account = typeof input.account === 'string' && input.account.trim() ? input.account.trim() : null;
  const error = typeof input.error === 'string' && input.error.trim() ? input.error.trim() : null;
  const tonLine = tonHudLine(input.ton);
  const trust = input.trust ? buildWalletTrust(input.trust, input.received ?? []) : undefined;
  const trustLines = trust?.hudLines ?? [];
  const shared = { network: 'HYPERLIQUID_TESTNET' as const, account, ton: input.ton, fetchedAt: input.now, ...(trust ? { trust } : {}) };
  const empty = {
    accountValueUsd: null,
    marginUsedUsd: null,
    totalUnrealizedPnlUsd: null,
    positions: [],
    worstLiqLevel: 'NA' as const,
  };

  if (!account) {
    return {
      ...shared,
      ...empty,
      status: 'NOT_CONFIGURED',
      headerLine: 'WALLET | no Hyperliquid account set',
      hudLines: ['Hyperliquid: set HL_TESTNET_ACCOUNT_ADDRESS', tonLine, ...trustLines],
      error,
    };
  }

  const state = input.state;
  if (!isUsableState(state)) {
    const reason = error ?? (state ? 'unexpected clearinghouseState shape' : 'no Hyperliquid data');
    return {
      ...shared,
      ...empty,
      status: 'UNAVAILABLE',
      headerLine: 'WALLET | Hyperliquid data unavailable',
      hudLines: [clipLine(`Hyperliquid unavailable: ${reason}`), tonLine, ...trustLines],
      error: reason,
    };
  }

  const extras = state as unknown as WalletStateExtras;
  const positions = positionsFromClearinghouseState(state, input.mids ?? {})
    .map((g) => toWalletPosition(g, extras, input.dangerPct))
    .sort(byDanger);
  const accountValueUsd = finiteOrNull(state.marginSummary.accountValue);
  const totalUnrealizedPnlUsd = Math.round(positions.reduce((sum, p) => sum + p.unrealizedPnlUsd, 0) * 100) / 100;
  const worstLiqLevel = positions.reduce<LiqLevel>(
    (worst, p) => (LEVEL_RANK[p.liqLevel] > LEVEL_RANK[worst] ? p.liqLevel : worst),
    'NA',
  );

  return {
    ...shared,
    status: 'LIVE',
    accountValueUsd,
    marginUsedUsd: finiteOrNull(extras.marginSummary.totalMarginUsed),
    totalUnrealizedPnlUsd,
    positions,
    worstLiqLevel,
    headerLine: walletHeaderLine(accountValueUsd, totalUnrealizedPnlUsd),
    hudLines: [...(positions.length > 0 ? positions.map((p) => p.hudLine) : ['No open positions']), tonLine, ...trustLines],
    error,
  };
}
