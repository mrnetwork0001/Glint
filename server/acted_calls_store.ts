/**
 * Calls the wearer acted on, waiting for their grade (data/acted_calls.json by default).
 *
 * When the wearer takes a call (a filled or resting Hyperliquid testnet entry, or a Polymarket
 * paper trade), the server remembers which chat message it was. Once the track record has graded
 * that call (4 hours later, against Hyperliquid mainnet candles) the wearer is told how the call
 * went, exactly once per execution. This file keeps the waiting list and the last outcomes, so a
 * restart loses neither.
 *
 * Same tolerant JSON style as settings_store.ts: everything is re-validated on load, a broken or
 * missing file means an empty list, and a failed write is a warning, never a crash.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CallOutcomeEvent } from '../src/types/glint_plus.ts';

export const DEFAULT_ACTED_CALLS_PATH = path.resolve(process.cwd(), 'data', 'acted_calls.json');
/** A waiting entry older than this is dropped: its call was never graded (no candles, store off). */
export const ACTED_CALL_MAX_AGE_MS = 48 * 3_600_000;
/** Outcomes kept (and served by GET /api/outcomes). */
export const MAX_OUTCOMES = 20;
const MAX_PENDING = 500;

/** One execution on a real Telegram call that has not been graded yet. */
export interface ActedCall {
  executionId: string;
  signalId: string;
  /** Key of the call in the track record: chat id + Telegram message id. */
  chatId: string;
  messageId: number;
  sender: string;
  coin: string;
  direction: 'LONG' | 'SHORT';
  /**
   * True when the wearer opened a Hyperliquid position on the same coin and side as the call.
   * False for a Polymarket paper trade or an entry against the call: the result text then talks
   * about "the call", not "your long".
   */
  sameSide: boolean;
  /** When the execution happened (epoch ms). */
  actedAt: number;
}

interface ActedCallsFile {
  version: 1;
  pending: ActedCall[];
  outcomes: CallOutcomeEvent[];
}

export interface ActedCallsStore {
  readonly filePath: string;
  /** Remember one execution. False when it is invalid or already known. */
  add(entry: ActedCall): boolean;
  /** Waiting entries, oldest first (copies). */
  pending(): ActedCall[];
  /** Drop a waiting entry without an outcome (e.g. its call can never be graded). */
  remove(executionId: string): void;
  /** Drop waiting entries older than ACTED_CALL_MAX_AGE_MS. Returns how many were dropped. */
  prune(now: number): number;
  /** Move an entry from waiting to done, with its outcome. False when it was not waiting (already done). */
  complete(outcome: CallOutcomeEvent): boolean;
  /** Last outcomes, newest first (copies). */
  outcomes(): CallOutcomeEvent[];
}

export interface ActedCallsStoreOptions {
  filePath?: string;
  /** Disable disk reads and writes (tests). */
  persist?: boolean;
}

const str = (v: unknown, max = 120): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v : null);
const isDirection = (v: unknown): v is 'LONG' | 'SHORT' => v === 'LONG' || v === 'SHORT';
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Validate one waiting entry read from disk or handed in; null = not usable. */
export function toActedCall(raw: unknown): ActedCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const executionId = str(r.executionId);
  const signalId = str(r.signalId);
  const chatId = typeof r.chatId === 'number' ? String(r.chatId) : str(r.chatId);
  const sender = str(r.sender);
  const coin = str(r.coin, 12);
  if (!executionId || !signalId || !chatId || !sender || !coin) return null;
  if (!Number.isInteger(r.messageId) || !isDirection(r.direction)) return null;
  if (!finite(r.actedAt) || r.actedAt <= 0) return null;
  return {
    executionId,
    signalId,
    chatId,
    messageId: r.messageId as number,
    sender,
    coin: coin.toUpperCase(),
    direction: r.direction,
    sameSide: r.sameSide === true,
    actedAt: r.actedAt,
  };
}

function toOutcome(raw: unknown): CallOutcomeEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const executionId = str(r.executionId);
  const signalId = str(r.signalId);
  const sender = str(r.sender);
  const coin = str(r.coin, 12);
  const callerLabel = str(r.callerLabel);
  const hudLine = str(r.hudLine, 50);
  if (!executionId || !signalId || !sender || !coin || callerLabel === null || !hudLine) return null;
  if (!isDirection(r.direction) || (r.outcome !== 'GREEN' && r.outcome !== 'RED')) return null;
  if (!finite(r.movePct) || !finite(r.horizonHours) || !finite(r.at)) return null;
  return { executionId, signalId, sender, coin, direction: r.direction, movePct: r.movePct, outcome: r.outcome, horizonHours: r.horizonHours, callerLabel, hudLine, at: r.at };
}

export function createActedCallsStore(opts: ActedCallsStoreOptions = {}): ActedCallsStore {
  const filePath = opts.filePath ?? DEFAULT_ACTED_CALLS_PATH;
  const persist = opts.persist ?? true;

  let pending: ActedCall[] = [];
  let outcomes: CallOutcomeEvent[] = [];

  if (persist && fs.existsSync(filePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<ActedCallsFile>;
      outcomes = (Array.isArray(raw.outcomes) ? raw.outcomes : [])
        .map(toOutcome)
        .filter((o): o is CallOutcomeEvent => o !== null)
        .sort((a, b) => b.at - a.at)
        .slice(0, MAX_OUTCOMES);
      const done = new Set(outcomes.map((o) => o.executionId));
      const seen = new Set<string>();
      for (const item of Array.isArray(raw.pending) ? raw.pending : []) {
        const entry = toActedCall(item);
        // An execution that already has an outcome never waits again.
        if (!entry || seen.has(entry.executionId) || done.has(entry.executionId)) continue;
        seen.add(entry.executionId);
        pending.push(entry);
      }
      pending = pending.sort((a, b) => a.actedAt - b.actedAt).slice(-MAX_PENDING);
    } catch (err) {
      console.warn(`[acted-calls] could not read ${filePath}: ${(err as Error).message}; starting empty`);
    }
  }

  function write(): void {
    if (!persist) return;
    try {
      const data: ActedCallsFile = { version: 1, pending, outcomes };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, filePath);
    } catch (err) {
      console.warn(`[acted-calls] could not write ${filePath}: ${(err as Error).message}`);
    }
  }

  return {
    filePath,
    add(entry) {
      const valid = toActedCall(entry);
      if (!valid) return false;
      if (pending.some((p) => p.executionId === valid.executionId) || outcomes.some((o) => o.executionId === valid.executionId)) return false;
      pending.push(valid);
      if (pending.length > MAX_PENDING) pending = pending.slice(-MAX_PENDING);
      write();
      return true;
    },
    pending: () => pending.map((p) => ({ ...p })),
    remove(executionId) {
      const before = pending.length;
      pending = pending.filter((p) => p.executionId !== executionId);
      if (pending.length !== before) write();
    },
    prune(now) {
      const before = pending.length;
      pending = pending.filter((p) => now - p.actedAt <= ACTED_CALL_MAX_AGE_MS);
      const dropped = before - pending.length;
      if (dropped > 0) write();
      return dropped;
    },
    complete(outcome) {
      if (!pending.some((p) => p.executionId === outcome.executionId)) return false;
      pending = pending.filter((p) => p.executionId !== outcome.executionId);
      outcomes = [{ ...outcome }, ...outcomes].slice(0, MAX_OUTCOMES);
      write();
      return true;
    },
    outcomes: () => outcomes.map((o) => ({ ...o })),
  };
}
