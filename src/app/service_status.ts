/**
 * How the Services view reads the integration states of GET /api/health. Pure, so it can be tested
 * without the page, and written for both health shapes: before and after Polymarket reported
 * `state` ('LIVE' | 'IDLE' | 'ERROR') next to `live`, and Hyperliquid `lastErrorAt` next to `lastOkAt`.
 */

export type ServiceDot = 'ok' | 'warn' | 'bad' | 'idle';

/** A last good read this recent still counts as "idle" (nobody asked for odds), not as down. */
export const POLY_IDLE_RECENT_MS = 60 * 60_000;

export interface PolymarketStatus {
  kind: 'LIVE' | 'IDLE' | 'ERROR' | 'NOT_LIVE';
  dot: ServiceDot;
  /** Short state for the row: "Live odds", "Idle, last OK 4 min ago", "Error", "Odds not live". */
  state: string;
  /** The server's error, only when the state is an error. */
  error: string | null;
  /** "4 min ago" for the last good read, when the server reported one. */
  lastOk: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim().length > 0 ? v : null);

/** "under 1 min ago", "1 min ago", "12 min ago", "3 h ago". */
export function agoLabel(at: number, now: number): string {
  const min = Math.floor(Math.max(0, now - at) / 60_000);
  if (min < 1) return 'under 1 min ago';
  if (min < 120) return `${min} min ago`;
  return `${Math.floor(min / 60)} h ago`;
}

export function polymarketStatus(pm: Record<string, unknown> | null | undefined, now: number = Date.now()): PolymarketStatus {
  const p = pm ?? {};
  const state = str(p.state)?.toUpperCase() ?? null;
  const lastOkAt = num(p.lastOkAt);
  const lastError = str(p.lastError);
  const lastOk = lastOkAt !== null ? agoLabel(lastOkAt, now) : null;
  const live: PolymarketStatus = { kind: 'LIVE', dot: 'ok', state: 'Live odds', error: null, lastOk };
  const idle: PolymarketStatus = { kind: 'IDLE', dot: 'ok', state: lastOk ? `Idle, last OK ${lastOk}` : 'Idle', error: null, lastOk };
  const error: PolymarketStatus = { kind: 'ERROR', dot: 'bad', state: 'Error', error: lastError, lastOk };
  if (state === 'LIVE') return live;
  if (state === 'IDLE') return idle;
  if (state === 'ERROR') return error;
  // Older health shape: only `live`, `lastOkAt` and `lastError`.
  if (p.live === true) return live;
  if (lastError) return error;
  if (lastOkAt !== null && now - lastOkAt <= POLY_IDLE_RECENT_MS) return idle;
  return { kind: 'NOT_LIVE', dot: 'warn', state: 'Odds not live', error: null, lastOk };
}

/**
 * The Hyperliquid error worth showing: only when it is newer than the last good read (when the
 * server says when it happened), or when market data is not live. An old error after which prices
 * came back is not news.
 */
export function hyperliquidError(hl: Record<string, unknown> | null | undefined): string | null {
  const h = hl ?? {};
  const lastError = str(h.lastError);
  if (!lastError) return null;
  if (h.marketDataLive !== true) return lastError;
  const errAt = num(h.lastErrorAt);
  const okAt = num(h.lastOkAt);
  if (errAt !== null && (okAt === null || errAt > okAt)) return lastError;
  return null;
}
