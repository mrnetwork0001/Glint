import { describe, expect, it } from 'vitest';
import {
  buildHudLine,
  evaluatePositionAlert,
  evaluatePositions,
  formatSignedUsd,
  formatUsdPx,
  HUD_LINE_MAX,
  liquidationDistancePct,
  positionsFromClearinghouseState,
  type GuardianPosition,
  type GuardianState,
  type GuardianThresholds,
} from '../src/domain/position_guardian.ts';

const T0 = 1_800_000_000_000;
const MIN = 60_000;

function pos(overrides: Partial<GuardianPosition> = {}): GuardianPosition {
  return {
    coin: 'ETH',
    side: 'LONG',
    szi: 0.5,
    entryPx: 3300,
    markPx: 3300,
    liquidationPx: 3000,
    unrealizedPnl: 0,
    accountValue: 1000,
    ...overrides,
  };
}

/** Mark price that puts a LONG `pct` % above its liquidation price of 3000. */
const markAtDist = (pct: number) => 3000 / (1 - pct / 100);

describe('liquidationDistancePct', () => {
  it('measures the safe gap for longs and shorts', () => {
    expect(liquidationDistancePct('LONG', 100, 95)).toBeCloseTo(5);
    expect(liquidationDistancePct('SHORT', 100, 104)).toBeCloseTo(4);
    expect(liquidationDistancePct('LONG', 100, 101)).toBeCloseTo(-1); // past liq
    expect(liquidationDistancePct('LONG', 100, null)).toBeNull();
    expect(liquidationDistancePct('LONG', 0, 95)).toBeNull();
  });
});

describe('evaluatePositionAlert — liquidation proximity', () => {
  const t: GuardianThresholds = { liqDistancePct: 5 };

  it('stays quiet while far from liquidation', () => {
    const r = evaluatePositionAlert(pos({ markPx: markAtDist(9) }), t, null, T0);
    expect(r.alert).toBeNull();
    expect(r.nextState).toEqual({ coin: 'ETH', side: 'LONG', kinds: {} });
  });

  it('alerts once inside the threshold with an ASCII HUD line and a close action', () => {
    const r = evaluatePositionAlert(pos({ markPx: markAtDist(3.1) }), t, null, T0);
    expect(r.alert).toMatchObject({ kind: 'LIQ_NEAR', severity: 'WARN' });
    expect(r.alert!.hudLine).toBe('ETH LONG 3.1% from liq $3,000 - TAP CLOSE');
    expect(r.alert!.hudLine.length).toBeLessThanOrEqual(HUD_LINE_MAX);
    expect(r.alert!.suggestedAction).toEqual({ coin: 'ETH', fraction: 1, isBuy: false, size: 0.5, reduceOnly: true });
  });

  it('is CRITICAL at half the threshold or less', () => {
    const r = evaluatePositionAlert(pos({ markPx: markAtDist(2) }), t, null, T0);
    expect(r.alert!.severity).toBe('CRITICAL');
  });

  it('does not re-alert on the next poll (cooldown) when not materially worse', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), t, null, T0);
    const second = evaluatePositionAlert(pos({ markPx: markAtDist(3.5) }), t, first.nextState, T0 + 10_000);
    expect(second.alert).toBeNull();
    // the state still remembers the original alert value
    expect(second.nextState!.kinds.LIQ_NEAR!.lastValue).toBeCloseTo(4);
  });

  it('re-alerts immediately when it gets materially worse (>= 1 pct point)', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), t, null, T0);
    const worse = evaluatePositionAlert(pos({ markPx: markAtDist(2.9) }), t, first.nextState, T0 + 10_000);
    expect(worse.alert?.kind).toBe('LIQ_NEAR');
    // and the reference point moves, so 2.5% does not fire again
    const slightly = evaluatePositionAlert(pos({ markPx: markAtDist(2.5) }), t, worse.nextState, T0 + 20_000);
    expect(slightly.alert).toBeNull();
  });

  it('re-alerts after the cooldown if still in danger', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), t, null, T0);
    const later = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), t, first.nextState, T0 + 5 * MIN);
    expect(later.alert?.kind).toBe('LIQ_NEAR');
    const custom = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), { ...t, cooldownMs: MIN }, first.nextState, T0 + MIN);
    expect(custom.alert).not.toBeNull();
  });

  it('applies hysteresis: hovering just above the threshold does not re-arm', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4.9) }), t, null, T0);
    // bounce to 5.5% (inside the 1-point band) and back to 4.9%
    const hover = evaluatePositionAlert(pos({ markPx: markAtDist(5.5) }), t, first.nextState, T0 + 10_000);
    expect(hover.nextState!.kinds.LIQ_NEAR?.active).toBe(true);
    const back = evaluatePositionAlert(pos({ markPx: markAtDist(4.9) }), t, hover.nextState, T0 + 20_000);
    expect(back.alert).toBeNull();
  });

  it('re-arms after recovering past the band, then alerts fresh', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4.9) }), t, null, T0);
    const recovered = evaluatePositionAlert(pos({ markPx: markAtDist(6.5) }), t, first.nextState, T0 + 10_000);
    expect(recovered.nextState!.kinds.LIQ_NEAR).toBeUndefined();
    const again = evaluatePositionAlert(pos({ markPx: markAtDist(4.9) }), t, recovered.nextState, T0 + 20_000);
    expect(again.alert?.kind).toBe('LIQ_NEAR');
  });

  it('handles shorts: liq above mark and a buy-to-close action', () => {
    const short = pos({ side: 'SHORT', szi: -2, markPx: 100, liquidationPx: 103, coin: 'SOL' });
    const r = evaluatePositionAlert(short, t, null, T0);
    expect(r.alert!.hudLine).toBe('SOL SHORT 3.0% from liq $103 - TAP CLOSE');
    expect(r.alert!.suggestedAction).toMatchObject({ isBuy: true, size: 2, reduceOnly: true });
  });

  it('ignores positions without a liquidation price', () => {
    expect(evaluatePositionAlert(pos({ liquidationPx: null }), t, null, T0).alert).toBeNull();
  });

  it('resets state for a flat position or a flipped side', () => {
    const first = evaluatePositionAlert(pos({ markPx: markAtDist(4) }), t, null, T0);
    expect(evaluatePositionAlert(pos({ szi: 0 }), t, first.nextState, T0 + 1).nextState).toBeNull();
    const flipped = evaluatePositionAlert(
      pos({ side: 'SHORT', szi: -0.5, markPx: 100, liquidationPx: 104 }),
      t,
      first.nextState,
      T0 + 1,
    );
    expect(flipped.alert?.kind).toBe('LIQ_NEAR'); // new position, alerts despite cooldown
  });
});

describe('evaluatePositionAlert — PnL levels', () => {
  const t: GuardianThresholds = { pnlTakeProfitUsd: 150, pnlStopUsd: 80, liqDistancePct: 5 };
  const safe = { markPx: markAtDist(20) };

  it('fires take-profit and stop alerts', () => {
    const tp = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 152.4 }), t, null, T0);
    expect(tp.alert).toMatchObject({ kind: 'PNL_TP', severity: 'INFO', hudLine: 'ETH LONG +$152 TP hit - TAP CLOSE' });
    const stop = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -85 }), t, null, T0);
    expect(stop.alert).toMatchObject({ kind: 'PNL_STOP', severity: 'WARN', hudLine: 'ETH LONG -$85 stop hit - TAP CLOSE' });
  });

  it('accepts a negative stop value', () => {
    const stop = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -85 }), { pnlStopUsd: -80 }, null, T0);
    expect(stop.alert?.kind).toBe('PNL_STOP');
  });

  it('re-alerts a stop when the loss grows materially (25% of stop = $20)', () => {
    const first = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -85 }), t, null, T0);
    const bit = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -95 }), t, first.nextState, T0 + 1000);
    expect(bit.alert).toBeNull();
    const lot = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -110 }), t, bit.nextState, T0 + 2000);
    expect(lot.alert?.kind).toBe('PNL_STOP');
  });

  it('does not repeat take-profit before the cooldown, even with more profit', () => {
    const first = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 160 }), t, null, T0);
    const more = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 400 }), t, first.nextState, T0 + 1000);
    expect(more.alert).toBeNull();
    const later = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 400 }), t, more.nextState, T0 + 6 * MIN);
    expect(later.alert?.kind).toBe('PNL_TP');
  });

  it('re-arms TP only after dropping below the hysteresis band ($15 under)', () => {
    const first = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 151 }), t, null, T0);
    const dip = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 140 }), t, first.nextState, T0 + 1000);
    expect(dip.nextState!.kinds.PNL_TP?.active).toBe(true);
    const drop = evaluatePositionAlert(pos({ ...safe, unrealizedPnl: 130 }), t, dip.nextState, T0 + 2000);
    expect(drop.nextState!.kinds.PNL_TP).toBeUndefined();
  });

  it('prioritizes liquidation over a stop and delivers the stop on a later poll', () => {
    const danger = pos({ markPx: markAtDist(3), unrealizedPnl: -120 });
    const first = evaluatePositionAlert(danger, t, null, T0);
    expect(first.alert?.kind).toBe('LIQ_NEAR');
    expect(first.nextState!.kinds.PNL_STOP).toBeUndefined();
    const second = evaluatePositionAlert(danger, t, first.nextState, T0 + 1000);
    expect(second.alert?.kind).toBe('PNL_STOP');
    const third = evaluatePositionAlert(danger, t, second.nextState, T0 + 2000);
    expect(third.alert).toBeNull();
  });

  it('PnL alerts are off unless configured', () => {
    expect(evaluatePositionAlert(pos({ ...safe, unrealizedPnl: -10_000 }), {}, null, T0).alert).toBeNull();
  });
});

describe('formatting', () => {
  it('formats prices and PnL as ASCII', () => {
    expect(formatUsdPx(3120.4)).toBe('$3,120');
    expect(formatUsdPx(97250)).toBe('$97,250');
    expect(formatUsdPx(142.567)).toBe('$142.57');
    expect(formatUsdPx(0.123456)).toBe('$0.1235');
    expect(formatSignedUsd(1520.6)).toBe('+$1,521');
    expect(formatSignedUsd(-85.2)).toBe('-$85');
  });

  it('falls back to a shorter line for long coin names and large prices', () => {
    const line = buildHudLine(
      'LIQ_NEAR',
      pos({ coin: 'kPEPEPEPEPE', side: 'SHORT', liquidationPx: 1234567.89 }),
      3.14,
    );
    expect(line.length).toBeLessThanOrEqual(HUD_LINE_MAX);
    expect(line).toMatch(/^[\x20-\x7E]+$/);
  });
});

describe('multi-position helpers', () => {
  it('evaluates many positions, sorts by severity, and drops closed ones', () => {
    const stale: GuardianState = { coin: 'DOGE', side: 'LONG', kinds: {} };
    const { alerts, nextStateMap } = evaluatePositions(
      [
        pos({ coin: 'ETH', markPx: markAtDist(4) }),
        pos({ coin: 'BTC', markPx: markAtDist(1) }),
      ],
      { liqDistancePct: 5 },
      { DOGE: stale },
      T0,
    );
    expect(alerts.map((a) => [a.suggestedAction.coin, a.severity])).toEqual([
      ['BTC', 'CRITICAL'],
      ['ETH', 'WARN'],
    ]);
    expect(Object.keys(nextStateMap).sort()).toEqual(['BTC', 'ETH']);
  });

  it('parses Hyperliquid clearinghouseState into guardian positions', () => {
    const positions = positionsFromClearinghouseState({
      marginSummary: { accountValue: '1012.5' },
      assetPositions: [
        { position: { coin: 'ETH', szi: '0.5', entryPx: '3300.0', positionValue: '1650.0', unrealizedPnl: '0.0', liquidationPx: '3010.2' } },
        { position: { coin: 'SOL', szi: '-2.0', entryPx: '150.0', positionValue: '290.0', unrealizedPnl: '10.0', liquidationPx: null } },
        { position: { coin: 'BTC', szi: '0.0', entryPx: '0', positionValue: '0', unrealizedPnl: '0', liquidationPx: null } },
      ],
    }, { SOL: 146 });
    expect(positions).toEqual([
      { coin: 'ETH', side: 'LONG', szi: 0.5, entryPx: 3300, markPx: 3300, liquidationPx: 3010.2, unrealizedPnl: 0, accountValue: 1012.5 },
      { coin: 'SOL', side: 'SHORT', szi: -2, entryPx: 150, markPx: 146, liquidationPx: null, unrealizedPnl: 10, accountValue: 1012.5 },
    ]);
  });
});
