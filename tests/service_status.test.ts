/** The Services view's reading of GET /api/health, for the old and the new health shape. */
import { describe, expect, it } from 'vitest';
import { agoLabel, hyperliquidError, polymarketStatus } from '../src/app/service_status.ts';

const NOW = 1_800_000_000_000;

describe('Polymarket service state', () => {
  it('new shape: LIVE, IDLE with the last good read, and an error only for ERROR', () => {
    expect(polymarketStatus({ state: 'LIVE', live: true, lastOkAt: NOW - 5_000 }, NOW).state).toBe('Live odds');
    const idle = polymarketStatus({ state: 'IDLE', live: false, lastOkAt: NOW - 4 * 60_000, lastError: 'old timeout' }, NOW);
    expect(idle).toMatchObject({ kind: 'IDLE', dot: 'ok', state: 'Idle, last OK 4 min ago', error: null });
    const err = polymarketStatus({ state: 'ERROR', live: false, lastOkAt: null, lastError: 'Gamma 503' }, NOW);
    expect(err).toMatchObject({ kind: 'ERROR', dot: 'bad', error: 'Gamma 503' });
  });

  it('old shape: live, recent last read without an error is idle, an error is an error, else not live', () => {
    expect(polymarketStatus({ live: true, lastOkAt: NOW }, NOW).kind).toBe('LIVE');
    expect(polymarketStatus({ live: false, lastOkAt: NOW - 10 * 60_000, lastError: null }, NOW)).toMatchObject({
      kind: 'IDLE',
      state: 'Idle, last OK 10 min ago',
    });
    expect(polymarketStatus({ live: false, lastOkAt: NOW - 10 * 60_000, lastError: 'x' }, NOW).kind).toBe('ERROR');
    expect(polymarketStatus({ live: false, lastOkAt: null, lastError: null }, NOW).kind).toBe('NOT_LIVE');
    expect(polymarketStatus({ live: false, lastOkAt: NOW - 3 * 3600_000 }, NOW).kind).toBe('NOT_LIVE');
    expect(polymarketStatus(undefined, NOW).kind).toBe('NOT_LIVE');
  });

  it('labels the age of the last good read', () => {
    expect(agoLabel(NOW - 20_000, NOW)).toBe('under 1 min ago');
    expect(agoLabel(NOW - 61_000, NOW)).toBe('1 min ago');
    expect(agoLabel(NOW - 3 * 3600_000, NOW)).toBe('3 h ago');
  });
});

describe('Hyperliquid service error', () => {
  it('shows the error only when it is newer than the last good read, or prices are not live', () => {
    expect(hyperliquidError({ marketDataLive: true, lastOkAt: NOW, lastError: 'old', lastErrorAt: NOW - 1 })).toBeNull();
    expect(hyperliquidError({ marketDataLive: true, lastOkAt: NOW - 1, lastError: 'new', lastErrorAt: NOW })).toBe('new');
    expect(hyperliquidError({ marketDataLive: true, lastOkAt: NOW, lastError: 'old shape' })).toBeNull();
    expect(hyperliquidError({ marketDataLive: false, lastOkAt: NOW, lastError: 'down' })).toBe('down');
    expect(hyperliquidError({ marketDataLive: false, lastError: null })).toBeNull();
    expect(hyperliquidError(undefined)).toBeNull();
  });
});
