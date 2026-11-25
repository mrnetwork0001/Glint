/**
 * Price alert store (server only): the wearer's voice price alerts, in memory with optional JSON
 * persistence (data/price_alerts.json by default; same style as ./settings_store.ts).
 *
 * The store never fetches a price. The server passes the Hyperliquid mids it just fetched to
 * `tick(mids)`, which applies the pure rules in src/domain/price_alerts.ts: an ACTIVE alert
 * triggers on a real mid, expires after PRICE_ALERT_LIMITS.ttlMs, and stays ACTIVE on a tick that
 * has no mid for its coin.
 *
 * Active alerts are kept in full (at most PRICE_ALERT_LIMITS.maxActive). Triggered, cancelled and
 * expired alerts move to a history of the PRICE_ALERT_HISTORY_LIMIT most recently closed ones, so
 * a freshly triggered alert is never trimmed away by older history.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelPriceAlert,
  evaluatePriceAlerts,
  PRICE_ALERT_LIMITS,
  priceAlertHudLine,
} from '../src/domain/price_alerts.ts';
import type { GlintCoin } from '../src/types/glint.ts';
import type { PriceAlert, PriceAlertDirection, PriceAlertEvent, PriceAlertStatus } from '../src/types/glint_plus.ts';

export const DEFAULT_PRICE_ALERTS_PATH = path.resolve(process.cwd(), 'data', 'price_alerts.json');

/** How many non-active (triggered / cancelled / expired) alerts are kept for display. */
export const PRICE_ALERT_HISTORY_LIMIT = 20;

const SOURCE_TEXT_MAX = 200;
const COINS: readonly GlintCoin[] = ['ETH', 'SOL', 'BTC', 'TON'];
const STATUSES: readonly PriceAlertStatus[] = ['ACTIVE', 'TRIGGERED', 'CANCELLED', 'EXPIRED'];

export interface PriceAlertStore {
  /** Active alerts plus the last PRICE_ALERT_HISTORY_LIMIT non-active ones, newest first. */
  list(): PriceAlert[];
  /** Active alerts only, newest first. */
  active(): PriceAlert[];
  create(input: {
    coin: GlintCoin;
    targetPx: number;
    direction: PriceAlertDirection;
    /** Mark price right now, or null when the server has none. */
    createdPx: number | null;
    sourceText: string;
  }): PriceAlert | { error: 'ALERT_LIMIT' | 'BAD_TARGET' };
  /** Cancels an ACTIVE alert. null when the id is unknown or the alert is no longer active. */
  cancel(id: string): PriceAlert | null;
  /**
   * Applies evaluatePriceAlerts with the mids of this tick, saves when an alert triggered or
   * expired, and returns the triggered events. (Expiry returns no event: compare `active()`
   * before and after when you need to know.)
   */
  tick(mids: Record<string, number>): PriceAlertEvent[];
}

export interface PriceAlertStoreOptions {
  filePath?: string;
  /** Disable disk reads and writes (tests). */
  persist?: boolean;
  now?: () => number;
}

interface PersistedAlerts {
  version: 1;
  /** Creation order. */
  active: PriceAlert[];
  /** Most recently closed first. */
  history: PriceAlert[];
}

function isPx(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function isTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** Re-validates one stored alert; anything that is not a complete, sane alert is dropped. */
function reviveAlert(raw: unknown): PriceAlert | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (!COINS.includes(r.coin as GlintCoin)) return null;
  if (r.direction !== 'ABOVE' && r.direction !== 'BELOW') return null;
  if (!STATUSES.includes(r.status as PriceAlertStatus)) return null;
  if (!isPx(r.targetPx) || !isTime(r.createdAt) || !isTime(r.expiresAt)) return null;
  const alert: PriceAlert = {
    id: r.id,
    coin: r.coin as GlintCoin,
    targetPx: r.targetPx,
    direction: r.direction,
    status: r.status as PriceAlertStatus,
    createdAt: r.createdAt,
    createdPx: isPx(r.createdPx) ? r.createdPx : null,
    sourceText: typeof r.sourceText === 'string' ? r.sourceText.slice(0, SOURCE_TEXT_MAX) : '',
    expiresAt: r.expiresAt,
    triggeredAt: isTime(r.triggeredAt) ? r.triggeredAt : null,
    triggeredPx: isPx(r.triggeredPx) ? r.triggeredPx : null,
    hudLine: '',
  };
  alert.hudLine =
    typeof r.hudLine === 'string' && r.hudLine && /^[\x20-\x7E]{1,50}$/.test(r.hudLine)
      ? r.hudLine
      : priceAlertHudLine(alert, alert.createdPx);
  return alert;
}

/** Counter part of an id (`pa_<base36 time>_<base36 counter>`), used to order alerts created in the same ms. */
function idCounter(id: string): number {
  const n = parseInt(id.slice(id.lastIndexOf('_') + 1), 36);
  return Number.isFinite(n) ? n : 0;
}

function newestFirst(a: PriceAlert, b: PriceAlert): number {
  return b.createdAt - a.createdAt || idCounter(b.id) - idCounter(a.id);
}

export function createPriceAlertStore(opts: PriceAlertStoreOptions = {}): PriceAlertStore {
  const filePath = opts.filePath ?? DEFAULT_PRICE_ALERTS_PATH;
  const persist = opts.persist ?? true;
  const now = opts.now ?? Date.now;

  let active: PriceAlert[] = [];
  let history: PriceAlert[] = [];

  if (persist && fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedAlerts>;
      const seen = new Set<string>();
      const revive = (list: unknown): PriceAlert[] =>
        (Array.isArray(list) ? list : [])
          .map(reviveAlert)
          .filter((a): a is PriceAlert => a !== null && !seen.has(a.id) && Boolean(seen.add(a.id)));
      const storedActive = revive(raw.active);
      const storedHistory = revive(raw.history);
      // Bucket by status, not by the array an alert was found in (the file may have been edited).
      active = [...storedActive, ...storedHistory].filter((a) => a.status === 'ACTIVE').slice(0, PRICE_ALERT_LIMITS.maxActive);
      history = [...storedActive, ...storedHistory].filter((a) => a.status !== 'ACTIVE').slice(0, PRICE_ALERT_HISTORY_LIMIT);
    } catch (err) {
      console.warn(`[price-alerts] could not read ${filePath}: ${(err as Error).message}; starting empty`);
    }
  }

  let counter = [...active, ...history].reduce((max, a) => Math.max(max, idCounter(a.id) + 1), 0);

  function write(): void {
    if (!persist) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      const state: PersistedAlerts = { version: 1, active, history };
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
      fs.renameSync(tmp, filePath);
    } catch (err) {
      console.warn(`[price-alerts] could not write ${filePath}: ${(err as Error).message}`);
    }
  }

  /** Moves closed alerts to the front of the history (the last one closed ends up first). */
  function close(closed: readonly PriceAlert[]): void {
    for (const alert of closed) history.unshift(alert);
    history = history.slice(0, PRICE_ALERT_HISTORY_LIMIT);
  }

  const copy = (alerts: readonly PriceAlert[]): PriceAlert[] => alerts.map((a) => ({ ...a })).sort(newestFirst);

  return {
    list: () => copy([...active, ...history]),
    active: () => copy(active),
    create(input) {
      if (!isPx(input.targetPx)) return { error: 'BAD_TARGET' };
      if (active.length >= PRICE_ALERT_LIMITS.maxActive) return { error: 'ALERT_LIMIT' };
      const createdAt = now();
      const createdPx = isPx(input.createdPx) ? input.createdPx : null;
      const alert: PriceAlert = {
        id: `pa_${createdAt.toString(36)}_${(counter++).toString(36)}`,
        coin: input.coin,
        targetPx: input.targetPx,
        direction: input.direction,
        status: 'ACTIVE',
        createdAt,
        createdPx,
        sourceText: String(input.sourceText ?? '').replace(/\s+/g, ' ').trim().slice(0, SOURCE_TEXT_MAX),
        expiresAt: createdAt + PRICE_ALERT_LIMITS.ttlMs,
        triggeredAt: null,
        triggeredPx: null,
        hudLine: priceAlertHudLine(input, createdPx),
      };
      active.push(alert);
      write();
      return { ...alert };
    },
    cancel(id) {
      const found = active.find((a) => a.id === id);
      if (!found) return null;
      const cancelled = cancelPriceAlert(found);
      active = active.filter((a) => a !== found);
      close([cancelled]);
      write();
      return { ...cancelled };
    },
    tick(mids) {
      const { triggered, next } = evaluatePriceAlerts(active, mids ?? {}, now());
      const closed = next.filter((a) => a.status !== 'ACTIVE');
      active = next.filter((a) => a.status === 'ACTIVE');
      if (closed.length > 0) {
        close(closed);
        write();
      }
      return triggered.map((e) => ({ ...e, alert: { ...e.alert } }));
    },
  };
}
