import { describe, expect, it } from 'vitest';
import type { ClearinghousePosition, ClearinghouseState } from '../server/market_data.ts';
import { HUD_LINE_MAX } from '../src/domain/position_guardian.ts';
import {
  buildWalletView,
  formatTokenAmount,
  LIQ_METER,
  LIQ_METER_GLYPHS,
  liqLevelFor,
  liquidationMeter,
  receivedHudLine,
  type WalletViewInput,
} from '../src/domain/wallet_view.ts';
import { encodeFriendlyAddress } from '../src/domain/ton_links.ts';
import { fitG2Line, G2_DISPLAY, hasFirmwareGlyph } from '../src/hud/pretext_layout.ts';
import type {
  TrustAssetSymbol,
  TrustChainBalances,
  TrustChainId,
  TrustHolding,
  TrustWalletRead,
  WalletReceivedEvent,
  WalletTon,
  WalletView,
} from '../src/types/glint_plus.ts';

const T0 = 1_800_000_000_000;
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const TON_ADDRESS = encodeFriendlyAddress(0, 'ab'.repeat(32), { bounceable: false });

const TON_LIVE: WalletTon = { status: 'LIVE', address: TON_ADDRESS, balanceTon: 12.34, usdValue: 41.2, error: null };
const TON_OFF: WalletTon = { status: 'NOT_CONFIGURED', address: null, balanceTon: null, usdValue: null, error: null };
const TON_DOWN: WalletTon = { status: 'UNAVAILABLE', address: TON_ADDRESS, balanceTon: null, usdValue: null, error: 'toncenter timeout' };

/** ETH LONG 0.5 at mark 3300 with the liquidation price 8.2 % below the mark. */
function rawPos(over: Partial<ClearinghousePosition> = {}): { position: ClearinghousePosition } {
  return {
    position: {
      coin: 'ETH',
      szi: '0.5',
      entryPx: '3276',
      positionValue: '1650',
      unrealizedPnl: '12',
      liquidationPx: '3029.4',
      leverage: { type: 'cross', value: 5 },
      ...over,
    },
  };
}

function hlState(
  positions: Array<{ position: ClearinghousePosition }>,
  marginSummary: ClearinghouseState['marginSummary'] = { accountValue: '1234.56', totalMarginUsed: '330' },
): ClearinghouseState {
  return { marginSummary, assetPositions: positions };
}

function view(over: Partial<WalletViewInput> = {}): WalletView {
  return buildWalletView({
    account: ACCOUNT,
    state: hlState([rawPos()]),
    mids: {},
    ton: TON_LIVE,
    dangerPct: 5,
    now: T0,
    ...over,
  });
}

/** One position at mark 100 whose liquidation price is `distancePct` % away on the losing side. */
function posAtDistance(coin: string, side: 'LONG' | 'SHORT', distancePct: number | null, size = 10, pnl = 0) {
  const liq = distancePct === null ? null : side === 'LONG' ? 100 * (1 - distancePct / 100) : 100 * (1 + distancePct / 100);
  return rawPos({
    coin,
    szi: String(side === 'LONG' ? size : -size),
    entryPx: '100',
    positionValue: String(size * 100),
    unrealizedPnl: String(pnl),
    liquidationPx: liq === null ? null : String(liq),
  });
}

function expectHudSafe(line: string, max = HUD_LINE_MAX): void {
  expect(line.length, line).toBeLessThanOrEqual(max);
  expect(line, line).toMatch(/^[\x20-\x7E]+$/);
  expect(line).not.toMatch(/NaN|undefined|Infinity/);
  for (const ch of line) expect(hasFirmwareGlyph(ch), `glyph ${JSON.stringify(ch)} in "${line}"`).toBe(true);
}

describe('liquidationMeter', () => {
  it('fills 10 cells from "at liquidation" (empty) to 25 % away (full)', () => {
    expect(liquidationMeter(0)).toBe('[----------]');
    expect(liquidationMeter(5)).toBe('[##--------]');
    expect(liquidationMeter(12.5)).toBe('[#####-----]');
    expect(liquidationMeter(25)).toBe('[##########]');
    expect(liquidationMeter(60)).toBe('[##########]');
  });

  it('is empty once the mark is past the liquidation price', () => {
    expect(liquidationMeter(-0.01)).toBe('[----------]');
    expect(liquidationMeter(-40)).toBe('[----------]');
  });

  it('rounds down so it never overstates the margin, but keeps one cell while any is left', () => {
    expect(liquidationMeter(8.2)).toBe('[###-------]');
    expect(liquidationMeter(7.5)).toBe('[###-------]');
    expect(liquidationMeter(24.99)).toBe('[#########-]');
    expect(liquidationMeter(2.49)).toBe('[#---------]');
    expect(liquidationMeter(0.01)).toBe('[#---------]');
  });

  it('shows a clearly different n/a meter of the same width when there is no liquidation price', () => {
    const na = liquidationMeter(null);
    expect(na).toBe('[   n/a    ]');
    expect(na).not.toContain(LIQ_METER_GLYPHS.filled);
    expect(na).not.toContain(LIQ_METER_GLYPHS.empty);
    expect(liquidationMeter(Number.NaN)).toBe(na);
    expect(liquidationMeter(Number.POSITIVE_INFINITY)).toBe(na);
  });

  it('always has the same width: cells + 2 brackets', () => {
    for (const d of [null, -5, 0, 0.3, 5, 12.5, 24.9, 25, 60, 1e9]) {
      expect(liquidationMeter(d)).toHaveLength(LIQ_METER.cells + 2);
    }
  });

  it('uses only ASCII glyphs that the G2 firmware font can render', () => {
    for (const glyph of Object.values(LIQ_METER_GLYPHS).join('')) {
      expect(glyph).toMatch(/^[\x20-\x7E]$/);
      expect(hasFirmwareGlyph(glyph), `glyph ${JSON.stringify(glyph)}`).toBe(true);
    }
    for (const d of [null, -5, 0, 5, 12.5, 25, 60]) {
      for (const ch of liquidationMeter(d)) expect(hasFirmwareGlyph(ch), `glyph ${JSON.stringify(ch)}`).toBe(true);
    }
  });
});

describe('liqLevelFor', () => {
  it('is DANGER at or below the guardian threshold, WATCH up to twice it, else SAFE', () => {
    expect(liqLevelFor(3, 5)).toBe('DANGER');
    expect(liqLevelFor(5, 5)).toBe('DANGER');
    expect(liqLevelFor(5.01, 5)).toBe('WATCH');
    expect(liqLevelFor(10, 5)).toBe('WATCH');
    expect(liqLevelFor(10.01, 5)).toBe('SAFE');
    expect(liqLevelFor(80, 5)).toBe('SAFE');
  });

  it('treats a mark at or past the liquidation price as DANGER', () => {
    expect(liqLevelFor(0, 5)).toBe('DANGER');
    expect(liqLevelFor(-2, 5)).toBe('DANGER');
  });

  it('is NA without a distance', () => {
    expect(liqLevelFor(null, 5)).toBe('NA');
    expect(liqLevelFor(Number.NaN, 5)).toBe('NA');
  });

  it('follows the configured threshold', () => {
    expect(liqLevelFor(8, 10)).toBe('DANGER');
    expect(liqLevelFor(18, 10)).toBe('WATCH');
    expect(liqLevelFor(21, 10)).toBe('SAFE');
  });

  it('never hides a position at liquidation behind a bad threshold', () => {
    for (const bad of [0, -5, Number.NaN]) {
      expect(liqLevelFor(0, bad)).toBe('DANGER');
      expect(liqLevelFor(-1, bad)).toBe('DANGER');
      expect(liqLevelFor(3, bad)).toBe('SAFE');
    }
  });
});

describe('buildWalletView: live account', () => {
  it('builds the documented position line, header and totals', () => {
    const v = view();
    expect(v.status).toBe('LIVE');
    expect(v.network).toBe('HYPERLIQUID_TESTNET');
    expect(v.account).toBe(ACCOUNT);
    expect(v.accountValueUsd).toBe(1234.56);
    expect(v.marginUsedUsd).toBe(330);
    expect(v.totalUnrealizedPnlUsd).toBe(12);
    expect(v.fetchedAt).toBe(T0);
    expect(v.error).toBeNull();
    expect(v.headerLine).toBe('WALLET | HL testnet $1,234.56 | uPnL +$12');
    expect(v.hudLines).toEqual(['ETH LONG 0.5 +$12 LIQ [###-------] 8.2%', 'TON 12.34 ($41.20)']);

    expect(v.positions).toHaveLength(1);
    const p = v.positions[0];
    expect(p).toMatchObject({
      coin: 'ETH',
      side: 'LONG',
      size: 0.5,
      entryPx: 3276,
      markPx: 3300,
      positionValueUsd: 1650,
      unrealizedPnlUsd: 12,
      leverage: 5,
      liquidationPx: 3029.4,
      liqLevel: 'WATCH',
      meter: '[###-------]',
      hudLine: 'ETH LONG 0.5 +$12 LIQ [###-------] 8.2%',
    });
    expect(p.liqDistancePct).toBeCloseTo(8.2, 6);
    expect(v.worstLiqLevel).toBe('WATCH');
  });

  it('measures the distance for a SHORT from the liquidation price above the mark', () => {
    const v = view({
      state: hlState([
        rawPos({ coin: 'SOL', szi: '-20', entryPx: '95.75', positionValue: '2000', unrealizedPnl: '-85', liquidationPx: '104' }),
      ]),
    });
    const p = v.positions[0];
    expect(p.side).toBe('SHORT');
    expect(p.size).toBe(20);
    expect(p.markPx).toBe(100);
    expect(p.liqDistancePct).toBeCloseTo(4, 6);
    expect(p.liqLevel).toBe('DANGER');
    expect(p.hudLine).toBe('SOL SHORT 20 -$85 LIQ [#---------] 4.0%');
    expect(v.totalUnrealizedPnlUsd).toBe(-85);
    expect(v.headerLine).toBe('WALLET | HL testnet $1,234.56 | uPnL -$85');
  });

  it('uses the live mid when available and positionValue / size otherwise', () => {
    const withMid = view({ mids: { ETH: 3200, BTC: 97_000 } }).positions[0];
    expect(withMid.markPx).toBe(3200);
    expect(withMid.liqDistancePct).toBeCloseTo(((3200 - 3029.4) / 3200) * 100, 6);
    expect(withMid.hudLine).toBe('ETH LONG 0.5 +$12 LIQ [##--------] 5.3%');

    const derived = view({ mids: { BTC: 97_000 } }).positions[0];
    expect(derived.markPx).toBe(3300);

    const badMid = view({ mids: { ETH: Number.NaN } }).positions[0];
    expect(badMid.markPx).toBe(3300);
  });

  it('reports no distance, not a guess, when there is no usable mark at all', () => {
    const p = view({ state: hlState([rawPos({ positionValue: '0' })]) }).positions[0];
    expect(p.markPx).toBeNull();
    expect(p.liqDistancePct).toBeNull();
    expect(p.liqLevel).toBe('NA');
    expect(p.positionValueUsd).toBe(0);
    expect(p.hudLine).toBe('ETH LONG 0.5 +$12 LIQ n/a');
  });

  it('shows "LIQ n/a" when Hyperliquid reports no liquidation price', () => {
    const v = view({ state: hlState([rawPos({ liquidationPx: null })]) });
    const p = v.positions[0];
    expect(p.liquidationPx).toBeNull();
    expect(p.liqDistancePct).toBeNull();
    expect(p.liqLevel).toBe('NA');
    expect(p.meter).toBe('[   n/a    ]');
    expect(p.hudLine).toBe('ETH LONG 0.5 +$12 LIQ n/a');
    expect(v.worstLiqLevel).toBe('NA');
  });

  it('sorts the most dangerous position first and positions without a liquidation price last', () => {
    const v = view({
      state: hlState([
        posAtDistance('BTC', 'LONG', null),
        posAtDistance('ETH', 'LONG', 8.2),
        posAtDistance('DOGE', 'SHORT', 30),
        posAtDistance('SOL', 'SHORT', 4),
        posAtDistance('TON', 'LONG', null),
        posAtDistance('ARB', 'LONG', -1.5),
      ]),
    });
    expect(v.positions.map((p) => p.coin)).toEqual(['ARB', 'SOL', 'ETH', 'DOGE', 'BTC', 'TON']);
    expect(v.positions.map((p) => p.liqLevel)).toEqual(['DANGER', 'DANGER', 'WATCH', 'SAFE', 'NA', 'NA']);
    expect(v.worstLiqLevel).toBe('DANGER');
    // Body = one line per position in that order, then the TON line.
    expect(v.hudLines).toHaveLength(7);
    expect(v.hudLines.slice(0, 6)).toEqual(v.positions.map((p) => p.hudLine));
    expect(v.hudLines[0]).toBe('ARB LONG 10 +$0 LIQ [----------] 0.0%');
    expect(v.hudLines[6]).toBe('TON 12.34 ($41.20)');
  });

  it('reports the worst level present: DANGER > WATCH > SAFE > NA', () => {
    const worst = (...positions: ReturnType<typeof posAtDistance>[]) => view({ state: hlState(positions) }).worstLiqLevel;
    expect(worst(posAtDistance('ETH', 'LONG', 40), posAtDistance('BTC', 'LONG', null))).toBe('SAFE');
    expect(worst(posAtDistance('ETH', 'LONG', 40), posAtDistance('SOL', 'SHORT', 9))).toBe('WATCH');
    expect(worst(posAtDistance('ETH', 'LONG', 9), posAtDistance('SOL', 'SHORT', 5))).toBe('DANGER');
    expect(worst(posAtDistance('BTC', 'LONG', null))).toBe('NA');
    expect(worst()).toBe('NA');
  });

  it('applies the guardian threshold it is given', () => {
    const state = hlState([posAtDistance('ETH', 'LONG', 8.2)]);
    expect(view({ state, dangerPct: 5 }).positions[0].liqLevel).toBe('WATCH');
    expect(view({ state, dangerPct: 10 }).positions[0].liqLevel).toBe('DANGER');
    expect(view({ state, dangerPct: 2 }).positions[0].liqLevel).toBe('SAFE');
  });

  it('sums unrealized PnL over positions and skips closed (zero size) entries', () => {
    const v = view({
      state: hlState([
        rawPos({ unrealizedPnl: '12.4' }),
        rawPos({ coin: 'SOL', szi: '-20', positionValue: '2000', unrealizedPnl: '-85.15', liquidationPx: '130' }),
        rawPos({ coin: 'BTC', szi: '0', positionValue: '0', unrealizedPnl: '999' }),
      ]),
    });
    expect(v.positions.map((p) => p.coin)).toEqual(['ETH', 'SOL']);
    expect(v.totalUnrealizedPnlUsd).toBe(-72.75);
    expect(v.headerLine).toBe('WALLET | HL testnet $1,234.56 | uPnL -$73');
  });

  it('says "No open positions" for a flat live account and still shows the TON line', () => {
    const v = view({ state: hlState([], { accountValue: '999', totalMarginUsed: '0' }) });
    expect(v.status).toBe('LIVE');
    expect(v.positions).toEqual([]);
    expect(v.worstLiqLevel).toBe('NA');
    expect(v.accountValueUsd).toBe(999);
    expect(v.marginUsedUsd).toBe(0);
    expect(v.totalUnrealizedPnlUsd).toBe(0);
    expect(v.headerLine).toBe('WALLET | HL testnet $999.00 | uPnL +$0');
    expect(v.hudLines).toEqual(['No open positions', 'TON 12.34 ($41.20)']);
  });

  it('leaves values Hyperliquid did not send as null / 0 instead of inventing them', () => {
    const noMargin = view({ state: { marginSummary: { accountValue: '500' }, assetPositions: [] } });
    expect(noMargin.marginUsedUsd).toBeNull();

    const badValue = view({ state: hlState([rawPos()], { accountValue: 'not-a-number' }) });
    expect(badValue.accountValueUsd).toBeNull();
    expect(badValue.headerLine).toBe('WALLET | HL testnet value n/a | uPnL +$12');

    // The guardian's minimal state shape has no leverage field.
    const noLeverage = view({
      state: {
        marginSummary: { accountValue: '500' },
        assetPositions: [
          { position: { coin: 'ETH', szi: '0.5', entryPx: '3276', positionValue: '1650', unrealizedPnl: 'oops', liquidationPx: null } },
        ],
      },
    });
    expect(noLeverage.positions[0].leverage).toBe(0);
    expect(noLeverage.positions[0].unrealizedPnlUsd).toBe(0);
    expect(noLeverage.positions[0].hudLine).toBe('ETH LONG 0.5 PnL n/a LIQ n/a');
    expect(noLeverage.totalUnrealizedPnlUsd).toBe(0);
  });

  it('keeps a partial-failure note next to live data', () => {
    const v = view({ error: 'allMids failed: HL testnet info timeout' });
    expect(v.status).toBe('LIVE');
    expect(v.error).toBe('allMids failed: HL testnet info timeout');
  });
});

describe('buildWalletView: HUD limits with extreme numbers', () => {
  const sizes = [0.00001, 0.0123, 0.5, 12.345, 999.94, 1234.5, 99_999, 1.5e6, 2.5e9, 1e13, 1e18];
  const pnls = [0, 12, -85, 1234, -99_999, 1.5e6, -2.5e9, 9.9e14];
  const coins = ['ETH', 'kPEPE', 'FARTCOIN', 'xyz:XYZ100', 'AVERYLONGCOINNAME123'];
  const distances = [null, -5, 0.5, 8.2, 24.9, 99.94, 150, 5000];

  it('never exceeds 50 ASCII chars per position line, whatever the size, PnL, coin or distance', () => {
    let checked = 0;
    for (const coin of coins) {
      for (const size of sizes) {
        for (const pnl of pnls) {
          for (const d of distances) {
            const side = d !== null && d >= 100 ? 'SHORT' : checked % 2 === 0 ? 'SHORT' : 'LONG';
            const p = view({ state: hlState([posAtDistance(coin, side, d, size, pnl)]) }).positions[0];
            expectHudSafe(p.hudLine);
            // The distance to liquidation always survives the clipping.
            if (d === null) expect(p.hudLine.endsWith('LIQ n/a'), p.hudLine).toBe(true);
            else expect(p.hudLine, p.hudLine).toMatch(/ LIQ \[[#-]{10}\] (>999|\d{1,3}(\.\d)?)%$/);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBe(coins.length * sizes.length * pnls.length * distances.length);
  });

  it('shortens large sizes and PnL before dropping them', () => {
    const line = (size: number, pnl: number, coin = 'ETH') =>
      view({ state: hlState([posAtDistance(coin, 'SHORT', 8.2, size, pnl)]) }).positions[0].hudLine;
    expect(line(1234.5, -1234)).toBe('ETH SHORT 1234.5 -$1,234 LIQ [###-------] 8.2%');
    expect(line(123_456, 5_400)).toBe('ETH SHORT 123.5k +$5,400 LIQ [###-------] 8.2%');
    expect(line(999_999, -1_234_567, 'kPEPE')).toBe('kPEPE SHORT 1M -$1,234,567 LIQ [###-------] 8.2%');
    expect(line(123_456, -1_234_567, 'kPEPE')).toBe('kPEPE SHORT 123.5k -$1.23M LIQ [###-------] 8.2%');
    expect(line(2.5e9, -2.5e9, 'FARTCOIN')).toBe('FARTCOIN SHORT 2.5B -$2.5B LIQ [###-------] 8.2%');
    expect(line(123_456, -1_234_567, 'FARTCOIN')).toBe('FARTCOIN SHORT -$1.23M LIQ [###-------] 8.2%');
    expect(line(1e18, 9.9e14, 'AVERYLONGCOINNAME123')).toBe('AVERYLONGCOI SHORT +$990T LIQ [###-------] 8.2%');
  });

  it('prints distances from 0.0% (past liquidation) to >999%', () => {
    const pct = (d: number) => view({ state: hlState([posAtDistance('ETH', 'SHORT', d)]) }).positions[0].hudLine.split(' ').pop();
    expect(pct(-5)).toBe('0.0%');
    expect(pct(0.04)).toBe('0.0%');
    expect(pct(24.94)).toBe('24.9%');
    expect(pct(99.94)).toBe('99.9%');
    expect(pct(150)).toBe('150%');
    expect(pct(5000)).toBe('>999%');
  });

  it('keeps realistic body lines inside the 552 px G2 content width (no pixel truncation)', () => {
    for (const coin of ['ETH', 'BTC', 'kPEPE', 'FARTCOIN', 'xyz:XYZ100']) {
      for (const size of [0.01234, 0.5, 88.888, 1234.5, 888_888, 8.88e6]) {
        for (const pnl of [12, -888, 8_888, -88_888, 8.88e6]) {
          for (const d of [null, 0.5, 8.8, 25, 88.8]) {
            const line = view({ state: hlState([posAtDistance(coin, 'SHORT', d, size, pnl)]) }).positions[0].hudLine;
            expect(fitG2Line(line, G2_DISPLAY.CONTENT_WIDTH), line).toBe(line);
          }
        }
      }
    }
  });

  it('keeps the header within 50 chars and inside the 420 px header container', () => {
    // 4 and 7 are the widest digits in the firmware font, M the widest suffix.
    const values = ['0', '0.5', '999', '1234.56', '9999.99', '47474.74', '888888.88', '7474747.47', '1e9', '7.47e11', '1e15', '1e21', '-250.5', '-47474.74'];
    const pnls = [0, 12, -888, -999, 4_747, -47_474, 747_474, -7.47e6, 7.47e8, 8.88e9, -1e15, 1e21];
    for (const accountValue of values) {
      for (const pnl of pnls) {
        const v = view({ state: hlState([posAtDistance('ETH', 'LONG', 8.2, 10, pnl)], { accountValue }) });
        expectHudSafe(v.headerLine);
        expect(v.headerLine.startsWith('WALLET | HL '), v.headerLine).toBe(true);
        expect(fitG2Line(v.headerLine, G2_DISPLAY.HEADER_WIDTH), v.headerLine).toBe(v.headerLine);
        for (const line of v.hudLines) expectHudSafe(line);
      }
    }
  });

  it('drops cents, then switches to k / M, as the header numbers grow', () => {
    const header = (accountValue: string, pnl: number) =>
      view({ state: hlState([posAtDistance('ETH', 'LONG', 8.2, 10, pnl)], { accountValue }) }).headerLine;
    expect(header('9999.99', -999)).toBe('WALLET | HL testnet $9,999.99 | uPnL -$999');
    expect(header('12345.67', -1234)).toBe('WALLET | HL testnet $12,346 | uPnL -$1,234');
    expect(header('123456.78', 12)).toBe('WALLET | HL testnet $123,457 | uPnL +$12');
    expect(header('123456.78', -12_345)).toBe('WALLET | HL testnet $123.5k | uPnL -$12.3k');
    expect(header('1234567.89', 123_456)).toBe('WALLET | HL testnet $1.23M | uPnL +$123.5k');
    expect(header('747474747.47', -74_747_474)).toBe('WALLET | HL $747.47M | -$74.75M');
    expect(header('1e21', -1e15)).toBe('WALLET | HL $1.0e21 | -$1.0e15');
    expect(header('-250.5', -300)).toBe('WALLET | HL testnet -$250.50 | uPnL -$300');
  });
});

describe('buildWalletView: Hyperliquid not configured / unavailable', () => {
  it('is NOT_CONFIGURED without an account, in one plain line, and still shows the TON line', () => {
    for (const account of [null, '', '   ']) {
      const v = view({ account, state: null });
      expect(v.status).toBe('NOT_CONFIGURED');
      expect(v.account).toBeNull();
      expect(v.accountValueUsd).toBeNull();
      expect(v.marginUsedUsd).toBeNull();
      expect(v.totalUnrealizedPnlUsd).toBeNull();
      expect(v.positions).toEqual([]);
      expect(v.worstLiqLevel).toBe('NA');
      expect(v.error).toBeNull();
      expect(v.headerLine).toBe('WALLET | no Hyperliquid account set');
      expect(v.hudLines).toEqual(['Hyperliquid: set HL_TESTNET_ACCOUNT_ADDRESS', 'TON 12.34 ($41.20)']);
      expect(v.ton).toEqual(TON_LIVE);
      for (const line of [v.headerLine, ...v.hudLines]) expectHudSafe(line);
    }
  });

  it('never shows positions for a missing account, even if a state is passed by mistake', () => {
    const v = view({ account: null });
    expect(v.status).toBe('NOT_CONFIGURED');
    expect(v.positions).toEqual([]);
    expect(v.accountValueUsd).toBeNull();
  });

  it('is UNAVAILABLE with the upstream error when the Hyperliquid request failed', () => {
    const v = view({ state: null, error: 'HL testnet info timeout', ton: TON_DOWN });
    expect(v.status).toBe('UNAVAILABLE');
    expect(v.account).toBe(ACCOUNT);
    expect(v.accountValueUsd).toBeNull();
    expect(v.totalUnrealizedPnlUsd).toBeNull();
    expect(v.positions).toEqual([]);
    expect(v.worstLiqLevel).toBe('NA');
    expect(v.error).toBe('HL testnet info timeout');
    expect(v.headerLine).toBe('WALLET | Hyperliquid data unavailable');
    expect(v.hudLines).toEqual(['Hyperliquid unavailable: HL testnet info timeout', 'TON balance unavailable']);
    expect(v.fetchedAt).toBe(T0);
  });

  it('is UNAVAILABLE, never LIVE, when there is no state and no error text', () => {
    const v = view({ state: null });
    expect(v.status).toBe('UNAVAILABLE');
    expect(v.error).toBe('no Hyperliquid data');
    expect(v.hudLines[0]).toBe('Hyperliquid unavailable: no Hyperliquid data');
  });

  it('is UNAVAILABLE for a state without the expected shape', () => {
    const broken = [
      { marginSummary: { accountValue: '1' } },
      { assetPositions: [] },
      { marginSummary: { accountValue: '1' }, assetPositions: [{}] },
      { marginSummary: { accountValue: '1' }, assetPositions: [null] },
    ] as unknown as ClearinghouseState[];
    for (const state of broken) {
      const v = view({ state });
      expect(v.status).toBe('UNAVAILABLE');
      expect(v.error).toBe('unexpected clearinghouseState shape');
      expect(v.positions).toEqual([]);
      expect(v.accountValueUsd).toBeNull();
    }
  });

  it('clips a long or non-ASCII upstream error to one 50-char ASCII line', () => {
    const error = 'fetch failed \u2014 getaddrinfo ENOTFOUND api.hyperliquid-testnet.xyz (attempt 3 of 3)\nretry later';
    const v = view({ state: null, error });
    expect(v.error).toBe(error);
    expectHudSafe(v.hudLines[0]);
    expect(v.hudLines[0]).toBe('Hyperliquid unavailable: fetch failed getaddrin...');
    expect(v.hudLines).toHaveLength(2);
  });
});

describe('buildWalletView: TON line', () => {
  const tonLine = (ton: WalletTon) => view({ ton }).hudLines.at(-1);

  it('shows the balance and its USD value when both are live', () => {
    expect(tonLine(TON_LIVE)).toBe('TON 12.34 ($41.20)');
    expect(tonLine({ ...TON_LIVE, balanceTon: 1_234_567.891, usdValue: 4_123_456.78 })).toBe('TON 1,234,567.89 ($4,123,456.78)');
    expect(tonLine({ ...TON_LIVE, balanceTon: 0, usdValue: 0 })).toBe('TON 0.00 ($0.00)');
    expect(tonLine({ ...TON_LIVE, balanceTon: 0.0123, usdValue: 0.04 })).toBe('TON 0.0123 ($0.04)');
  });

  it('omits the USD part when there is no TON price', () => {
    expect(tonLine({ ...TON_LIVE, usdValue: null })).toBe('TON 12.34');
    expect(tonLine({ ...TON_LIVE, usdValue: Number.NaN })).toBe('TON 12.34');
  });

  it('names the env variable when the wallet is not set', () => {
    expect(tonLine(TON_OFF)).toBe('TON wallet: not set (GLINT_TON_WALLET_ADDRESS)');
  });

  it('says the balance is unavailable when the read failed, and never prints a LIVE balance that is missing', () => {
    expect(tonLine(TON_DOWN)).toBe('TON balance unavailable');
    expect(tonLine({ ...TON_LIVE, balanceTon: null })).toBe('TON balance unavailable');
    expect(tonLine({ ...TON_DOWN, balanceTon: 99, usdValue: 300 })).toBe('TON balance unavailable');
  });

  it('stays within the HUD limit for huge balances and passes the TON data through unchanged', () => {
    const huge: WalletTon = { ...TON_LIVE, balanceTon: 5_123_456_789.123456, usdValue: 1.7e22 };
    const v = view({ ton: huge });
    expectHudSafe(v.hudLines.at(-1)!);
    expect(v.hudLines.at(-1)).toBe('TON 5,123,456,789.12 ($1.7e22)');
    expect(v.ton).toBe(huge);
  });

  it('is always the last body line, after the positions or the Hyperliquid notice', () => {
    expect(view({ ton: TON_OFF }).hudLines).toEqual(['ETH LONG 0.5 +$12 LIQ [###-------] 8.2%', 'TON wallet: not set (GLINT_TON_WALLET_ADDRESS)']);
    expect(view({ account: null, state: null, ton: TON_OFF }).hudLines).toEqual([
      'Hyperliquid: set HL_TESTNET_ACCOUNT_ADDRESS',
      'TON wallet: not set (GLINT_TON_WALLET_ADDRESS)',
    ]);
    expect(view({ state: null, error: 'HL testnet info HTTP 502', ton: TON_OFF }).hudLines).toEqual([
      'Hyperliquid unavailable: HL testnet info HTTP 502',
      'TON wallet: not set (GLINT_TON_WALLET_ADDRESS)',
    ]);
  });
});

/* ------------------------------------------------------------------------ */
/* Trust Wallet section                                                     */
/* ------------------------------------------------------------------------ */

const TRUST_ADDR = '0x650b5E446EdabaD7EBa7FA7BB2F6119B2630bFBB';
const LABELS: Record<TrustChainId, string> = { ethereum: 'Ethereum', arbitrum: 'Arbitrum', base: 'Base', bsc: 'BNB Chain' };
const CHAIN_IDS: Record<TrustChainId, number> = { ethereum: 1, arbitrum: 42161, base: 8453, bsc: 56 };

function holding(chain: TrustChainId, asset: TrustAssetSymbol, balance: number, usdValue: number | null | 'auto' = 'auto'): TrustHolding {
  const native = asset === 'ETH' || asset === 'BNB';
  const decimals = native || chain === 'bsc' ? 18 : 6;
  return {
    chain,
    asset,
    native,
    contract: native ? null : '0x0000000000000000000000000000000000000001',
    decimals,
    decimalsSource: native ? 'KNOWN' : 'CONTRACT',
    balanceUnits: balance === 0 ? '0' : String(BigInt(Math.round(balance * 1e6)) * 10n ** BigInt(decimals - 6)),
    balance,
    usdValue: usdValue === 'auto' ? (native ? null : balance) : usdValue,
  };
}

function chainRead(chain: TrustChainId, holdings: TrustHolding[], over: Partial<TrustChainBalances> = {}): TrustChainBalances {
  return {
    chain,
    label: LABELS[chain],
    chainId: CHAIN_IDS[chain],
    status: 'LIVE',
    blockNumber: 1000,
    holdings,
    missing: [],
    notes: [],
    rpcHost: 'rpc.example',
    fetchedAt: T0,
    error: null,
    ...over,
  };
}

function downChain(chain: TrustChainId, error = 'RPC HTTP 429'): TrustChainBalances {
  return chainRead(chain, [], { status: 'UNAVAILABLE', blockNumber: null, fetchedAt: null, error });
}

function trustRead(chains: TrustChainBalances[]): TrustWalletRead {
  const live = chains.filter((c) => c.status === 'LIVE').length;
  return { status: live === chains.length ? 'LIVE' : live > 0 ? 'PARTIAL' : 'UNAVAILABLE', address: TRUST_ADDR, chains, error: live === chains.length ? null : 'some chains down' };
}

function received(amount: number): WalletReceivedEvent {
  return { id: `wr_${amount}`, chain: 'arbitrum', chainLabel: 'Arbitrum', asset: 'USDC', amount, newBalance: amount, at: T0, hudLine: receivedHudLine(amount, 'USDC', 'arbitrum') };
}

const ascii50 = /^[\x20-\x7E]{1,50}$/;

describe('buildWalletView: Trust Wallet section', () => {
  it('no trust input: no section and the old lines (older servers / callers)', () => {
    const w = view();
    expect(w.trust).toBeUndefined();
    expect(w.hudLines.at(-1)).toMatch(/^TON /);
  });

  it('NOT_CONFIGURED: one honest line after the TON line', () => {
    const w = view({ trust: { status: 'NOT_CONFIGURED', address: null, chains: [], error: null } });
    expect(w.trust).toMatchObject({ status: 'NOT_CONFIGURED', totalUsd: null, totalUsdComplete: false, top: [] });
    expect(w.hudLines.slice(-2)).toEqual(['TON 12.34 ($41.20)', 'Trust Wallet: not set (GLINT_TRUST_WALLET_ADDRESS)']);
  });

  it('LIVE: total over known values, top holdings by USD, the brief line shape', () => {
    const t = trustRead([
      chainRead('ethereum', [holding('ethereum', 'ETH', 0), holding('ethereum', 'USDC', 0), holding('ethereum', 'USDT', 0)]),
      chainRead('arbitrum', [holding('arbitrum', 'ETH', 0), holding('arbitrum', 'USDC', 310), holding('arbitrum', 'USDT', 0)]),
      chainRead('base', [holding('base', 'ETH', 0.04, 102), holding('base', 'USDC', 0), holding('base', 'USDT', 0)]),
      chainRead('bsc', [holding('bsc', 'BNB', 0), holding('bsc', 'USDC', 0), holding('bsc', 'USDT', 0)]),
    ]);
    const w = view({ trust: t });
    expect(w.trust).toMatchObject({ status: 'LIVE', totalUsd: 412, totalUsdComplete: true });
    expect(w.trust!.top.map((h) => `${h.asset}:${h.chain}`)).toEqual(['USDC:arbitrum', 'ETH:base']);
    expect(w.trust!.hudLines).toEqual(['Trust $412: 310 USDC arb, 0.04 ETH base']);
    expect(w.hudLines.at(-1)).toBe('Trust $412: 310 USDC arb, 0.04 ETH base');
  });

  it('an unpriced coin makes the total a lower bound (>=) and is listed last', () => {
    const t = trustRead([chainRead('bsc', [holding('bsc', 'BNB', 0.5, null), holding('bsc', 'USDT', 3)])]);
    const w = view({ trust: t });
    expect(w.trust).toMatchObject({ totalUsd: 3, totalUsdComplete: false });
    expect(w.trust!.hudLines[0]).toBe('Trust >=$3: 3 USDT bsc, 0.5 BNB bsc');
  });

  it('only unpriced holdings: no dollar figure at all, never a guessed one', () => {
    const t = trustRead([chainRead('ethereum', [holding('ethereum', 'ETH', 1.5, null)])]);
    const w = view({ trust: t });
    expect(w.trust!.totalUsd).toBeNull();
    expect(w.trust!.hudLines[0]).toBe('Trust: 1.5 ETH eth');
  });

  it('an empty wallet says so', () => {
    const w = view({ trust: trustRead([chainRead('base', [holding('base', 'ETH', 0, 0), holding('base', 'USDC', 0)])]) });
    expect(w.trust!.hudLines).toEqual(['Trust $0: no USDC, USDT, ETH or BNB']);
  });

  it('PARTIAL: the chains that answered, and a line naming the ones that did not', () => {
    const t = trustRead([chainRead('arbitrum', [holding('arbitrum', 'USDC', 310)]), downChain('base'), downChain('bsc')]);
    const w = view({ trust: t });
    expect(w.trust).toMatchObject({ status: 'PARTIAL', totalUsd: 310, totalUsdComplete: false });
    expect(w.trust!.hudLines).toEqual(['Trust >=$310: 310 USDC arb', 'Trust: Base, BNB Chain unavailable']);
  });

  it('a token that could not be read is named, and the total is a lower bound', () => {
    const t = trustRead([chainRead('ethereum', [holding('ethereum', 'USDC', 5)], { missing: ['USDT'] })]);
    const w = view({ trust: t });
    expect(w.trust!.totalUsdComplete).toBe(false);
    expect(w.trust!.hudLines).toEqual(['Trust >=$5: 5 USDC eth', 'Trust: not read: USDT eth']);
  });

  it('UNAVAILABLE: the reason, clipped to the line', () => {
    const w = view({ trust: { status: 'UNAVAILABLE', address: null, chains: [], error: `invalid GLINT_TRUST_WALLET_ADDRESS: ${'x'.repeat(80)}` } });
    expect(w.trust!.hudLines).toHaveLength(1);
    expect(w.trust!.hudLines[0]).toMatch(/^Trust Wallet unavailable: invalid/);
    expect(w.trust!.hudLines[0]).toMatch(ascii50);
  });

  it('many holdings spill onto a second line; never more than two Trust lines', () => {
    const chains = (['ethereum', 'arbitrum', 'base'] as const).map((c) =>
      chainRead(c, [holding(c, 'ETH', 1.2345, 4000), holding(c, 'USDC', 1234.56), holding(c, 'USDT', 98.7)]),
    );
    const w = view({ trust: trustRead([...chains, chainRead('bsc', [holding('bsc', 'BNB', 2, 1200), holding('bsc', 'USDT', 7)])]) });
    expect(w.trust!.hudLines).toHaveLength(2);
    expect(w.trust!.hudLines[1]).toMatch(/^\+ /);
    for (const l of w.trust!.hudLines) expect(l).toMatch(ascii50);
  });

  it('extreme values stay within 50 ASCII characters', () => {
    for (const n of [1e-12, 0.00009, 0.123456789, 999.99, 12_345.678, 9.87e8, 1.5e15, 4.2e30]) {
      const t = trustRead([chainRead('bsc', [holding('bsc', 'USDT', n, n), holding('bsc', 'BNB', n, null)])]);
      const w = view({ trust: t });
      for (const l of [...w.trust!.hudLines, ...w.hudLines]) expect(l).toMatch(ascii50);
      expect(receivedHudLine(n, 'USDT', 'bsc')).toMatch(ascii50);
    }
  });

  it('keeps the received list (newest first, at most 20)', () => {
    const list = Array.from({ length: 25 }, (_, i) => received(25 - i));
    const w = view({ trust: trustRead([chainRead('arbitrum', [holding('arbitrum', 'USDC', 1)])]), received: list });
    expect(w.trust!.received).toHaveLength(20);
    expect(w.trust!.received[0].amount).toBe(25);
  });

  it('the Trust lines follow the TON line in every Hyperliquid state', () => {
    const t = trustRead([chainRead('arbitrum', [holding('arbitrum', 'USDC', 310)])]);
    expect(view({ account: null, trust: t }).hudLines).toEqual(['Hyperliquid: set HL_TESTNET_ACCOUNT_ADDRESS', 'TON 12.34 ($41.20)', 'Trust $310: 310 USDC arb']);
    expect(view({ state: null, error: 'down', trust: t }).hudLines.slice(-2)).toEqual(['TON 12.34 ($41.20)', 'Trust $310: 310 USDC arb']);
  });
});

describe('receivedHudLine / formatTokenAmount', () => {
  it('reads "RECEIVED 180 USDC on Arbitrum (Trust)" and shortens in steps', () => {
    expect(receivedHudLine(180, 'USDC', 'arbitrum')).toBe('RECEIVED 180 USDC on Arbitrum (Trust)');
    expect(receivedHudLine(1_234_567, 'USDT', 'bsc')).toBe('RECEIVED 1.23M USDT on BNB Chain (Trust)');
  });

  it('formats token amounts for the HUD', () => {
    expect(formatTokenAmount(0)).toBe('0');
    expect(formatTokenAmount(310)).toBe('310');
    expect(formatTokenAmount(310.56)).toBe('310.6');
    expect(formatTokenAmount(1.2345)).toBe('1.23');
    expect(formatTokenAmount(0.04)).toBe('0.04');
    expect(formatTokenAmount(0.00002)).toBe('<0.0001');
    expect(formatTokenAmount(12_345)).toBe('12.3k');
    expect(formatTokenAmount(Number.NaN)).toBe('?');
  });
});
