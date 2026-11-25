import { describe, expect, it } from 'vitest';
import {
  BUSY_OFF,
  busyExpired,
  HELD_SUMMARY_MAX_LINES,
  isUrgentAlert,
  isUrgentReceipt,
  startBusy,
  summarizeHeld,
} from '../src/domain/busy_mode.ts';
import { getInitialHydratedSignals } from '../src/domain/default_signals.ts';
import { evaluatePriceAlerts, PRICE_ALERT_LIMITS } from '../src/domain/price_alerts.ts';
import type { GuardianAlert, GuardianAlertKind, GuardianSeverity } from '../src/domain/position_guardian.ts';
import type { ExecutionStatus, HydratedSignal, TelegramSignal } from '../src/types/glint.ts';
import type { PriceAlert, PriceAlertEvent } from '../src/types/glint_plus.ts';

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const ASCII = /^[\x20-\x7E]*$/;

function signal(overrides: Partial<TelegramSignal> = {}): HydratedSignal {
  const base = getInitialHydratedSignals(T0)[0];
  return {
    ...base,
    signal: {
      ...base.signal,
      senderHandle: '@MacroDesk',
      distilledText: 'breakout above 1.7k',
      detectedTicker: 'ETH',
      detectedDirection: 'LONG',
      timestamp: T0,
      ...overrides,
    },
  };
}

function guardianAlert(kind: GuardianAlertKind, coin: string, value: number, at: number, severity: GuardianSeverity = 'INFO'): GuardianAlert {
  return {
    kind,
    severity,
    hudLine: `${coin} LONG - TAP CLOSE`,
    value,
    suggestedAction: { coin, fraction: 1, isBuy: false, size: 1, reduceOnly: true },
    at,
  };
}

/** A real event, produced by the same evaluation the server runs. */
function priceEvent(coin: PriceAlert['coin'], targetPx: number, mid: number, at: number): PriceAlertEvent {
  const alert: PriceAlert = {
    id: `pa_${coin}`,
    coin,
    targetPx,
    direction: 'ABOVE',
    status: 'ACTIVE',
    createdAt: T0 - MIN,
    createdPx: targetPx * 0.99,
    sourceText: '',
    expiresAt: T0 + PRICE_ALERT_LIMITS.ttlMs,
    triggeredAt: null,
    triggeredPx: null,
    hudLine: '',
  };
  return evaluatePriceAlerts([alert], { [coin]: mid }, at).triggered[0];
}

describe('isUrgentAlert', () => {
  it('lets liquidation and stop alerts through, at any severity', () => {
    for (const severity of ['INFO', 'WARN', 'CRITICAL'] as const) {
      expect(isUrgentAlert({ kind: 'LIQ_NEAR', severity })).toBe(true);
      expect(isUrgentAlert({ kind: 'PNL_STOP', severity })).toBe(true);
    }
  });

  it('holds take-profit alerts', () => {
    for (const severity of ['INFO', 'WARN', 'CRITICAL'] as const) {
      expect(isUrgentAlert({ kind: 'PNL_TP', severity })).toBe(false);
    }
  });
});

describe('isUrgentReceipt', () => {
  it('is urgent only when the position lost its protection', () => {
    const expected: Record<ExecutionStatus, boolean> = {
      FILLED: false,
      RESTING: false,
      PROTECTION_FAILED: true,
      PROTECTION_FAILED_CLOSED: true,
      LINK_READY: false,
      PAPER_LOGGED: false,
      REPLY_SENT: false,
    };
    for (const [status, urgent] of Object.entries(expected)) {
      expect(isUrgentReceipt(status as ExecutionStatus), status).toBe(urgent);
    }
  });
});

describe('startBusy / busyExpired / BUSY_OFF', () => {
  it('starts a timed busy window', () => {
    expect(startBusy(T0, 30)).toEqual({ enabled: true, since: T0, until: T0 + 30 * MIN });
    expect(startBusy(T0, 60)).toEqual({ enabled: true, since: T0, until: T0 + 60 * MIN });
    expect(startBusy(T0, 1.5)).toEqual({ enabled: true, since: T0, until: T0 + 90_000 });
  });

  it('starts an open-ended busy window without usable minutes', () => {
    for (const minutes of [null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, undefined as unknown as null]) {
      expect(startBusy(T0, minutes)).toEqual({ enabled: true, since: T0, until: null });
    }
  });

  it('expires only when enabled and the auto-off time has been reached', () => {
    const timed = startBusy(T0, 30);
    expect(busyExpired(timed, T0)).toBe(false);
    expect(busyExpired(timed, T0 + 30 * MIN - 1)).toBe(false);
    expect(busyExpired(timed, T0 + 30 * MIN)).toBe(true);
    expect(busyExpired(timed, T0 + 31 * MIN)).toBe(true);
    expect(busyExpired(startBusy(T0, null), T0 + 1000 * MIN)).toBe(false);
    expect(busyExpired(BUSY_OFF, T0)).toBe(false);
    expect(busyExpired({ enabled: false, since: T0, until: T0 - 1 }, T0)).toBe(false);
  });

  it('BUSY_OFF is off and cannot be changed by accident', () => {
    expect(BUSY_OFF).toEqual({ enabled: false, since: null, until: null });
    expect(Object.isFrozen(BUSY_OFF)).toBe(true);
  });
});

describe('summarizeHeld', () => {
  it('counts what was held and lists the newest items after a totals line', () => {
    const held = summarizeHeld({
      signals: [
        signal({ timestamp: T0 + 1 * MIN }),
        signal({ timestamp: T0 + 5 * MIN, detectedTicker: 'BTC', detectedDirection: 'SHORT', senderHandle: '@whale', distilledText: 'rejecting 100k' }),
        signal({ timestamp: T0 + 2 * MIN, detectedTicker: 'TON', detectedDirection: 'NEUTRAL', senderHandle: '@ops', distilledText: 'invoice sent' }),
      ],
      alerts: [guardianAlert('PNL_TP', 'SOL', 152.4, T0 + 3 * MIN)],
      priceAlerts: [priceEvent('ETH', 1700, 1702, T0 + 4 * MIN)],
    });
    expect(held).toEqual({
      signals: 3,
      alerts: 1,
      priceAlerts: 1,
      hudLines: [
        '3 signals | 1 alert | 1 price alert',
        'BTC SHORT @whale: rejecting 100k',
        'ETH crossed above $1,700',
        'SOL profit level hit (+$152)',
      ],
    });
  });

  it('writes one line per kind of held item', () => {
    expect(summarizeHeld({ signals: [signal()], alerts: [], priceAlerts: [] }).hudLines).toEqual(['1 signal', 'ETH LONG @MacroDesk: breakout above 1.7k']);
    expect(summarizeHeld({ signals: [], alerts: [guardianAlert('PNL_TP', 'SOL', 80, T0)], priceAlerts: [] }).hudLines).toEqual(['1 alert', 'SOL profit level hit (+$80)']);
    expect(summarizeHeld({ signals: [], alerts: [], priceAlerts: [priceEvent('BTC', 100_000, 100_250, T0), priceEvent('ETH', 1700, 1702, T0 + 1)] }).hudLines).toEqual([
      '2 price alerts',
      'ETH crossed above $1,700',
      'BTC crossed above $100,000',
    ]);
    // Urgent kinds are not normally held, but they still read correctly if they are.
    expect(
      summarizeHeld({ signals: [], alerts: [guardianAlert('PNL_STOP', 'ETH', -85, T0, 'WARN'), guardianAlert('LIQ_NEAR', 'BTC', 3.14, T0 + 1, 'CRITICAL')], priceAlerts: [] }).hudLines,
    ).toEqual(['2 alerts', 'BTC near liquidation (3.1% away)', 'ETH stop level hit (-$85)']);
  });

  it('never returns more than 4 lines of at most 50 ASCII characters', () => {
    const emoji = String.fromCodePoint(0x1f680);
    const dash = String.fromCharCode(0x2014);
    const quote = String.fromCharCode(0x2019);
    const signals = Array.from({ length: 12 }, (_, i) =>
      signal({
        timestamp: T0 + i * MIN,
        senderHandle: '@AVeryLongTelegramHandleThatKeepsGoing',
        distilledText: `ETH ${emoji} breaking out ${dash} it${quote}s going to the moon and far beyond the next resistance`,
      }),
    );
    const held = summarizeHeld({
      signals,
      alerts: Array.from({ length: 7 }, (_, i) => guardianAlert('PNL_TP', 'SOL', 1e12 + i, T0 + i)),
      priceAlerts: Array.from({ length: 5 }, (_, i) => priceEvent('BTC', 1e14, 2e14, T0 + i)),
    });
    expect(held).toMatchObject({ signals: 12, alerts: 7, priceAlerts: 5 });
    expect(held.hudLines).toHaveLength(HELD_SUMMARY_MAX_LINES);
    expect(HELD_SUMMARY_MAX_LINES).toBe(4);
    expect(held.hudLines[0]).toBe('12 signals | 7 alerts | 5 price alerts');
    for (const line of held.hudLines) {
      expect(line.length).toBeLessThanOrEqual(50);
      expect(line).toMatch(ASCII);
    }
    expect(held.hudLines[1]).toBe("ETH LONG @AVeryLongTelegramHandleThatKeepsGoing...");
    expect(summarizeHeld({ signals: [signals[0]], alerts: [], priceAlerts: [] }).hudLines[1]).toContain('@AVeryLong');
  });

  it('maps typographic characters to ASCII instead of dropping the words', () => {
    const quote = String.fromCharCode(0x2019);
    const dash = String.fromCharCode(0x2013);
    const held = summarizeHeld({ signals: [signal({ senderHandle: '@a', distilledText: `it${quote}s on ${dash} go` })], alerts: [], priceAlerts: [] });
    expect(held.hudLines[1]).toBe("ETH LONG @a: it's on - go");
  });

  it('falls back to the raw text and leaves out what is missing', () => {
    expect(summarizeHeld({ signals: [signal({ distilledText: '', rawText: 'raw words' })], alerts: [], priceAlerts: [] }).hudLines[1]).toBe('ETH LONG @MacroDesk: raw words');
    expect(summarizeHeld({ signals: [signal({ distilledText: '', rawText: '', senderHandle: '' })], alerts: [], priceAlerts: [] }).hudLines[1]).toBe('ETH LONG');
  });

  it('says so when nothing was held', () => {
    expect(summarizeHeld({ signals: [], alerts: [], priceAlerts: [] })).toEqual({ signals: 0, alerts: 0, priceAlerts: 0, hudLines: ['Nothing was held'] });
  });

  it('does not change its input', () => {
    const input = {
      signals: [signal({ timestamp: T0 }), signal({ timestamp: T0 + MIN })],
      alerts: [guardianAlert('PNL_TP', 'SOL', 10, T0 + 2 * MIN)],
      priceAlerts: [priceEvent('ETH', 1700, 1702, T0 + 3 * MIN)],
    };
    const before = JSON.stringify(input);
    summarizeHeld(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});
