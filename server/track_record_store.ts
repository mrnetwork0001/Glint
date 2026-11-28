/**
 * Sender track-record store (server only).
 *
 * - Persists every directional Telegram call to `data/track_record.json`
 *   (override with GLINT_TRACK_RECORD_PATH or the `filePath` option).
 * - Grades calls with REAL historical prices from the Hyperliquid MAINNET
 *   public, read-only info API (`candleSnapshot`). Mainnet is used on purpose:
 *   testnet prices are not real-world prices. No keys are involved.
 *
 * Pricing rule (both ends use the same rule, so the grade is not biased):
 *   entryPx = close of the candle containing the call timestamp
 *   exitPx  = close of the candle containing (call timestamp + horizon)
 * The close (not the open) is used for entry so a sender never gets credit for
 * a move that already happened before they posted.
 *
 * Candle availability: Hyperliquid serves only the most recent 5000 candles per
 * interval (15m ~ 52 days, 1h ~ 208 days, 4h ~ 833 days). The interval is picked
 * per call from its age; calls older than that are marked UNRESOLVABLE.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_HORIZON_HOURS,
  DEFAULT_MIN_MOVE_PCT,
  DEFAULT_WINDOW_DAYS,
  evaluateCall,
  horizonTimestamp,
  callSenderKey,
  lookupSenderKey,
  senderKey,
  summarizeSender,
  type CallDirection,
  type CallOutcome,
  type ChatRecords,
  type GradedCallInput,
  type SenderSummary,
  type TrackedCall,
} from '../src/domain/track_record.ts';

export const HYPERLIQUID_MAINNET_INFO_URL = 'https://api.hyperliquid.xyz/info';
export const DEFAULT_TRACK_RECORD_PATH = path.resolve(process.cwd(), 'data', 'track_record.json');

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Candles
// ---------------------------------------------------------------------------

export type CandleInterval = '15m' | '1h' | '4h';

export const INTERVAL_MS: Record<CandleInterval, number> = {
  '15m': 15 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  '4h': 240 * MINUTE_MS,
};

/** Max age (ms) for which each interval still has candles, with a safety margin. */
const INTERVAL_MAX_AGE_MS: Record<CandleInterval, number> = {
  '15m': 50 * DAY_MS,
  '1h': 200 * DAY_MS,
  '4h': 800 * DAY_MS,
};

/** One candleSnapshot request gives up after this long. */
export const CANDLE_FETCH_TIMEOUT_MS = 5_000;

/** Hyperliquid caps one candleSnapshot response at 5000 candles; stay below it. */
const MAX_CANDLES_PER_REQUEST = 4000;

/** Parsed Hyperliquid candle. `t` = open time, `T` = close time (epoch ms). */
export interface Candle {
  t: number;
  T: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/** Raw candle as returned by POST /info {type:"candleSnapshot"} (prices are strings). */
interface RawCandle {
  t: number;
  T: number;
  s?: string;
  i?: string;
  o: string;
  c: string;
  h: string;
  l: string;
  v?: string;
  n?: number;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Pick the finest interval that (a) still has history for a call of this age
 * and (b) is no coarser than the grading horizon. Null = cannot be graded.
 */
export function pickInterval(callTimestamp: number, now: number, horizonHours: number): CandleInterval | null {
  const age = now - callTimestamp;
  const horizonMs = horizonHours * 60 * MINUTE_MS;
  for (const interval of ['15m', '1h', '4h'] as const) {
    if (INTERVAL_MS[interval] > horizonMs) return null;
    if (age <= INTERVAL_MAX_AGE_MS[interval]) return interval;
  }
  return null;
}

/** Floor a timestamp to the open time of the candle containing it. */
export function candleOpenTime(timestamp: number, interval: CandleInterval): number {
  const ms = INTERVAL_MS[interval];
  return Math.floor(timestamp / ms) * ms;
}

function parseRawCandle(raw: RawCandle): Candle | null {
  const candle: Candle = {
    t: Number(raw.t),
    T: Number(raw.T),
    o: Number(raw.o),
    h: Number(raw.h),
    l: Number(raw.l),
    c: Number(raw.c),
  };
  const ok = Object.values(candle).every((n) => Number.isFinite(n));
  return ok && candle.c > 0 ? candle : null;
}

/**
 * Fetch candles for [startTime, endTime] from the Hyperliquid info API.
 * Throws on HTTP or shape errors (never returns invented data).
 */
export async function fetchCandles(
  coin: string,
  interval: CandleInterval,
  startTime: number,
  endTime: number,
  fetchImpl: FetchLike = fetch,
  infoUrl: string = HYPERLIQUID_MAINNET_INFO_URL,
): Promise<Candle[]> {
  const res = await fetchImpl(infoUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime } }),
    // A hung request must not hold the grading pass (and the store's write queue) forever.
    signal: AbortSignal.timeout(CANDLE_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`candleSnapshot ${coin} ${interval} failed: HTTP ${res.status}`);
  }
  const body: unknown = await res.json();
  if (!Array.isArray(body)) {
    throw new Error(`candleSnapshot ${coin} ${interval} returned a non-array body`);
  }
  return body
    .map((raw) => parseRawCandle(raw as RawCandle))
    .filter((c): c is Candle => c !== null)
    .sort((a, b) => a.t - b.t);
}

/**
 * In-memory candle cache keyed by coin + interval + open time. Only CLOSED
 * candles are cached, because an open candle's close keeps changing.
 */
export class CandleCache {
  private readonly byKey = new Map<string, Map<number, Candle>>();

  private bucket(coin: string, interval: CandleInterval): Map<number, Candle> {
    const key = `${coin}:${interval}`;
    let bucket = this.byKey.get(key);
    if (!bucket) {
      bucket = new Map();
      this.byKey.set(key, bucket);
    }
    return bucket;
  }

  get(coin: string, interval: CandleInterval, openTime: number): Candle | undefined {
    return this.byKey.get(`${coin}:${interval}`)?.get(openTime);
  }

  /** Store candles whose close time is before `now`. */
  putClosed(coin: string, interval: CandleInterval, candles: readonly Candle[], now: number): void {
    const bucket = this.bucket(coin, interval);
    for (const candle of candles) {
      if (candle.T < now) bucket.set(candle.t, candle);
    }
  }

  size(): number {
    let n = 0;
    for (const bucket of this.byKey.values()) n += bucket.size;
    return n;
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export type CallStatus = 'OPEN' | 'RESOLVED' | 'UNRESOLVABLE';

/** A call as persisted on disk. */
export interface StoredCall extends TrackedCall {
  horizonHours: number;
  /** Close at the horizon candle; null until resolved. */
  horizonPx: number | null;
  status: CallStatus;
  outcome: CallOutcome;
  /** Candle interval used to price this call (set when resolved). */
  interval: CandleInterval | null;
  /** Where the record came from. */
  source: 'LIVE_TELEGRAM' | 'TELEGRAM_EXPORT';
  recordedAt: number;
  resolvedAt: number | null;
  /** Last pricing problem, if any (e.g. "NO_CANDLES", "TOO_OLD", HTTP error). */
  lastError: string | null;
  resolveAttempts: number;
}

interface TrackRecordFile {
  version: 1;
  calls: StoredCall[];
}

export interface RecordCallInput {
  /** Label: "@username" or a display name. */
  sender: string;
  /** Telegram identity ("id:42"); calls are keyed by it when present. */
  senderId?: string | null;
  chatId: string | number;
  coin: string;
  /** NEUTRAL (or anything else) is ignored and returns null. */
  direction: CallDirection | 'NEUTRAL' | string;
  /** Epoch milliseconds (Telegram `date` is seconds: multiply by 1000). */
  timestamp: number;
  messageId: number;
  source?: StoredCall['source'];
}

export interface ResolveReport {
  resolved: number;
  unresolvable: number;
  stillOpen: number;
  errors: string[];
}

export interface TrackRecordStoreOptions {
  filePath?: string;
  fetchImpl?: FetchLike;
  infoUrl?: string;
  horizonHours?: number;
  minMovePct?: number;
  /** Clock injection for tests. */
  now?: () => number;
  /** After this many failed pricing attempts on a past-horizon call, give up. Default 5. */
  maxResolveAttempts?: number;
}

export interface SenderSummaryOptions {
  windowDays?: number;
  /** The sender's Telegram identity ("id:42"): matched first, the label is then only for display. */
  senderId?: string | null;
  /** Try to grade open calls for this sender first (network). Default true. */
  resolveFirst?: boolean;
}

/** Which OPEN calls one resolve pass looks at. */
export interface ResolveFilter {
  sender?: string;
  /** Only calls recorded for this chat. */
  chatId?: string | number;
  /**
   * A pass asked for by a chat command rather than the timer: a pricing failure is reported but
   * does not count towards `maxResolveAttempts`, so repeated commands during a price outage can
   * never make a call give up early.
   */
  bestEffort?: boolean;
}

export interface TrackRecordStore {
  readonly filePath: string;
  /** Hours after a call at which this store grades it. */
  readonly horizonHours: number;
  /** Persist one directional call. Returns null for non-directional input or duplicates. */
  recordCall(input: RecordCallInput): Promise<StoredCall | null>;
  /** Persist many calls with one write (used by the export importer). Returns the number added. */
  recordCalls(inputs: readonly RecordCallInput[]): Promise<number>;
  /** Price and grade every OPEN call whose candles are available. */
  resolvePending(filter?: ResolveFilter): Promise<ResolveReport>;
  getSenderSummary(sender: string, options?: SenderSummaryOptions): Promise<SenderSummary>;
  /** Summaries for every sender with calls in the window, best record first. */
  getAllSummaries(windowDays?: number): Promise<SenderSummary[]>;
  /**
   * Summaries for ONE chat: computed only from calls stored with this chat id, so a sender's calls
   * in other chats never count here. Reads what is already graded (no network) and does not wait
   * behind a resolve pass that is still fetching prices.
   */
  getChatRecords(chatId: string | number, windowDays?: number): Promise<ChatRecords>;
  /** The stored call for one chat message (a copy), or null. */
  getCall(chatId: string | number, messageId: number): Promise<StoredCall | null>;
  listCalls(): Promise<StoredCall[]>;
}

const VALID_COIN = /^[A-Z0-9]{1,12}$/;

function callKey(call: Pick<TrackedCall, 'chatId' | 'messageId'>): string {
  return `${call.chatId}:${call.messageId}`;
}

/** Validate and normalize a record input; null = not a call worth storing. */
export function toStoredCall(input: RecordCallInput, horizonHours: number, now: number): StoredCall | null {
  if (input.direction !== 'LONG' && input.direction !== 'SHORT') return null;
  const coin = String(input.coin ?? '').toUpperCase().replace(/^\$/, '');
  if (!VALID_COIN.test(coin)) return null;
  if (!Number.isFinite(input.timestamp) || input.timestamp <= 0) return null;
  if (!Number.isInteger(input.messageId)) return null;
  if (!input.sender || !String(input.sender).trim()) return null;
  const senderId = typeof input.senderId === 'string' && /^id:-?\d+$/.test(input.senderId) ? input.senderId : null;
  return {
    sender: String(input.sender).trim(),
    ...(senderId ? { senderId } : {}),
    chatId: String(input.chatId),
    coin,
    direction: input.direction,
    timestamp: input.timestamp,
    entryPx: null,
    messageId: input.messageId,
    horizonHours,
    horizonPx: null,
    status: 'OPEN',
    outcome: 'PENDING',
    interval: null,
    source: input.source ?? 'LIVE_TELEGRAM',
    recordedAt: now,
    resolvedAt: null,
    lastError: null,
    resolveAttempts: 0,
  };
}

export function createTrackRecordStore(options: TrackRecordStoreOptions = {}): TrackRecordStore {
  const filePath = options.filePath ?? process.env.GLINT_TRACK_RECORD_PATH ?? DEFAULT_TRACK_RECORD_PATH;
  const fetchImpl = options.fetchImpl ?? fetch;
  const infoUrl = options.infoUrl ?? HYPERLIQUID_MAINNET_INFO_URL;
  const horizonHours = options.horizonHours ?? DEFAULT_HORIZON_HOURS;
  const minMovePct = options.minMovePct ?? DEFAULT_MIN_MOVE_PCT;
  const clock = options.now ?? Date.now;
  const maxAttempts = options.maxResolveAttempts ?? 5;
  const cache = new CandleCache();

  let calls: StoredCall[] | null = null;
  let index = new Map<string, StoredCall>();
  // Serializes load/mutate/save so concurrent requests never interleave writes.
  let queue: Promise<unknown> = Promise.resolve();

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  async function load(): Promise<StoredCall[]> {
    if (calls) return calls;
    try {
      const text = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(text) as Partial<TrackRecordFile>;
      calls = Array.isArray(parsed.calls) ? parsed.calls : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      calls = [];
    }
    index = new Map(calls.map((c) => [callKey(c), c]));
    return calls;
  }

  // Writes are serialized on their own chain, so a call recorded while a resolve pass is waiting
  // for prices is saved at once instead of queueing behind the network.
  let saving: Promise<unknown> = Promise.resolve();

  async function writeFile(): Promise<void> {
    const data: TrackRecordFile = { version: 1, calls: calls ?? [] };
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tmp, filePath);
  }

  function save(): Promise<void> {
    const run = saving.then(writeFile, writeFile);
    saving = run.catch(() => undefined);
    return run;
  }

  function addUnlocked(input: RecordCallInput, now: number): StoredCall | null {
    const stored = toStoredCall(input, horizonHours, now);
    if (!stored || index.has(callKey(stored))) return null;
    calls!.push(stored);
    index.set(callKey(stored), stored);
    return stored;
  }

  /** Make sure the cache holds closed candles covering [from, to] for coin/interval. */
  async function ensureCandles(coin: string, interval: CandleInterval, from: number, to: number, now: number) {
    const step = INTERVAL_MS[interval];
    const first = candleOpenTime(from, interval);
    const last = candleOpenTime(to, interval);
    let missing = false;
    for (let t = first; t <= last; t += step) {
      if (!cache.get(coin, interval, t)) {
        missing = true;
        break;
      }
    }
    if (!missing) return;
    const chunk = MAX_CANDLES_PER_REQUEST * step;
    for (let start = first; start <= last; start += chunk) {
      const end = Math.min(start + chunk - 1, last + step - 1);
      const candles = await fetchCandles(coin, interval, start, end, fetchImpl, infoUrl);
      cache.putClosed(coin, interval, candles, now);
    }
  }

  async function resolveUnlocked(filter?: ResolveFilter): Promise<ResolveReport> {
    const all = await load();
    const now = clock();
    const report: ResolveReport = { resolved: 0, unresolvable: 0, stillOpen: 0, errors: [] };
    const wanted = filter?.sender ? lookupSenderKey(filter.sender) : null;
    const wantedChat = filter?.chatId !== undefined ? String(filter.chatId) : null;
    const countAttempts = !filter?.bestEffort;

    // Group gradable calls by coin + interval so each group is one fetch range.
    const groups = new Map<string, { coin: string; interval: CandleInterval; calls: StoredCall[] }>();
    for (const call of all) {
      if (call.status !== 'OPEN') continue;
      if (wanted && senderKey(call.sender) !== wanted && callSenderKey(call) !== wanted) continue;
      if (wantedChat !== null && call.chatId !== wantedChat) continue;
      const horizonAt = horizonTimestamp(call, call.horizonHours);
      if (horizonAt >= now) {
        report.stillOpen += 1;
        continue;
      }
      const interval = pickInterval(call.timestamp, now, call.horizonHours);
      if (!interval) {
        markUnresolvable(call, 'TOO_OLD', now);
        report.unresolvable += 1;
        continue;
      }
      // Wait until the candle containing the horizon has closed.
      if (candleOpenTime(horizonAt, interval) + INTERVAL_MS[interval] > now) {
        report.stillOpen += 1;
        continue;
      }
      const key = `${call.coin}:${interval}`;
      const group = groups.get(key) ?? { coin: call.coin, interval, calls: [] };
      group.calls.push(call);
      groups.set(key, group);
    }

    for (const { coin, interval, calls: groupCalls } of groups.values()) {
      const from = Math.min(...groupCalls.map((c) => c.timestamp));
      const to = Math.max(...groupCalls.map((c) => horizonTimestamp(c, c.horizonHours)));
      try {
        await ensureCandles(coin, interval, from, to, now);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        report.errors.push(message);
        for (const call of groupCalls) {
          if (countAttempts) call.resolveAttempts += 1;
          call.lastError = message;
          if (call.resolveAttempts >= maxAttempts) {
            markUnresolvable(call, `GAVE_UP: ${message}`, now);
            report.unresolvable += 1;
          } else {
            report.stillOpen += 1;
          }
        }
        continue;
      }
      for (const call of groupCalls) {
        const entry = cache.get(coin, interval, candleOpenTime(call.timestamp, interval));
        const exit = cache.get(coin, interval, candleOpenTime(horizonTimestamp(call, call.horizonHours), interval));
        if (!entry || !exit) {
          // The whole range is in the past, so missing candles = no market/history.
          if (countAttempts) call.resolveAttempts += 1;
          if (call.resolveAttempts >= maxAttempts || (!entry && !exit)) {
            markUnresolvable(call, 'NO_CANDLES', now);
            report.unresolvable += 1;
          } else {
            call.lastError = 'NO_CANDLES';
            report.stillOpen += 1;
          }
          continue;
        }
        call.entryPx = entry.c;
        call.horizonPx = exit.c;
        call.interval = interval;
        call.outcome = evaluateCall(call, exit.c, { horizonHours: call.horizonHours, minMovePct, now });
        call.status = call.outcome === 'PENDING' ? 'OPEN' : 'RESOLVED';
        call.resolvedAt = call.status === 'RESOLVED' ? now : null;
        call.lastError = null;
        if (call.status === 'RESOLVED') report.resolved += 1;
        else report.stillOpen += 1;
      }
    }

    if (report.resolved > 0 || report.unresolvable > 0 || report.errors.length > 0) await save();
    return report;
  }

  function markUnresolvable(call: StoredCall, reason: string, now: number) {
    call.status = 'UNRESOLVABLE';
    call.outcome = 'PENDING';
    call.lastError = reason;
    call.resolvedAt = now;
  }

  /** "@handle" -> the id of the most recent id-keyed call posted under that handle. */
  function handleOwners(all: readonly StoredCall[]): Map<string, { id: string; at: number }> {
    const owners = new Map<string, { id: string; at: number }>();
    for (const c of all) {
      if (!c.senderId || !c.sender.trim().startsWith('@')) continue;
      const k = senderKey(c.sender);
      const cur = owners.get(k);
      if (!cur || c.timestamp >= cur.at) owners.set(k, { id: c.senderId, at: c.timestamp });
    }
    return owners;
  }

  /**
   * The identity a call is counted under. A legacy call stored by "@handle" without an id counts
   * for whoever posted under that handle with an id; a display name never borrows a handle.
   */
  function identityOf(c: StoredCall, owners: Map<string, { id: string; at: number }>): string {
    if (c.senderId) return c.senderId;
    if (c.sender.trim().startsWith('@')) return owners.get(senderKey(c.sender))?.id ?? senderKey(c.sender);
    return senderKey(c.sender);
  }

  /** Which identities a lookup means: by id (plus its legacy handle), else by the current @handle or name. */
  function targetIdentities(all: readonly StoredCall[], sender: string, senderId: string | null | undefined, owners: Map<string, { id: string; at: number }>): Set<string> {
    const keys = new Set<string>();
    if (senderId) {
      keys.add(senderId);
      if (sender.trim().startsWith('@')) {
        const h = senderKey(sender);
        const owner = owners.get(h);
        if (!owner || owner.id === senderId) keys.add(h);
      }
      return keys;
    }
    const k = lookupSenderKey(sender);
    keys.add(k.startsWith('@') ? (owners.get(k)?.id ?? k) : k);
    // A display name typed as a query also finds id-keyed senders currently shown with that name.
    if (!k.startsWith('@')) {
      let latest: StoredCall | undefined;
      for (const c of all) if (c.senderId && senderKey(c.sender) === k && (!latest || c.timestamp >= latest.timestamp)) latest = c;
      if (latest?.senderId) keys.add(latest.senderId);
    }
    return keys;
  }

  function chatRecords(all: readonly StoredCall[], chatId: string, windowDays: number): ChatRecords {
    const now = clock();
    // Per-chat isolation: everything below sees only this chat's calls.
    const own = all.filter((c) => c.chatId === chatId);
    const owners = handleOwners(all);
    const ids = new Set<string>();
    for (const c of own) {
      if (c.status === 'UNRESOLVABLE') continue;
      if (c.timestamp >= now - windowDays * DAY_MS && c.timestamp <= now) ids.add(identityOf(c, owners));
    }
    return {
      chatId,
      windowDays,
      horizonHours,
      senders: [...ids]
        .map((id) => summarizeIdentities(own, new Set([id]), owners, windowDays, id))
        .sort((a, b) => (b.winRatePct ?? -1) - (a.winRatePct ?? -1) || b.total - a.total),
    };
  }

  function summarizeIdentities(
    all: readonly StoredCall[],
    ids: Set<string>,
    owners: Map<string, { id: string; at: number }>,
    windowDays: number,
    sender: string,
  ): SenderSummary {
    // UNRESOLVABLE calls are excluded entirely: they are neither wins, losses, nor pending.
    const gradable = all.filter((c) => c.status !== 'UNRESOLVABLE');
    const belongs = (c: GradedCallInput) => ids.has(identityOf(c as StoredCall, owners));
    const summary = summarizeSender(gradable, clock(), windowDays, { sender, horizonHours, minMovePct, belongs });
    const id = [...ids].find((k) => k.startsWith('id:'));
    return id && !summary.senderId ? { ...summary, senderId: id } : summary;
  }

  function summarize(all: readonly StoredCall[], sender: string, windowDays: number, senderId?: string | null): SenderSummary {
    const owners = handleOwners(all);
    return summarizeIdentities(all, targetIdentities(all, sender, senderId, owners), owners, windowDays, sender);
  }

  return {
    filePath,
    horizonHours,

    recordCall(input) {
      // Once loaded, add in memory and save at once: never wait behind a resolve pass.
      if (calls) {
        const stored = addUnlocked(input, clock());
        return stored ? save().then(() => stored) : Promise.resolve(null);
      }
      return exclusive(async () => {
        await load();
        const stored = addUnlocked(input, clock());
        if (stored) await save();
        return stored;
      });
    },

    recordCalls(inputs) {
      return exclusive(async () => {
        await load();
        const now = clock();
        let added = 0;
        for (const input of inputs) if (addUnlocked(input, now)) added += 1;
        if (added > 0) await save();
        return added;
      });
    },

    resolvePending(filter) {
      return exclusive(() => resolveUnlocked(filter));
    },

    getSenderSummary(sender, opts = {}) {
      const windowDays = opts.windowDays ?? DEFAULT_WINDOW_DAYS;
      if (!(opts.resolveFirst ?? true) && calls) {
        // Read what is already graded, like getChatRecords: never wait behind a resolve pass.
        return Promise.resolve(summarize(calls, sender, windowDays, opts.senderId));
      }
      return exclusive(async () => {
        if (opts.resolveFirst ?? true) {
          // Best effort: a pricing outage must not block the HUD card.
          await resolveUnlocked({ sender }).catch(() => undefined);
        }
        return summarize(await load(), sender, windowDays, opts.senderId);
      });
    },

    getAllSummaries(windowDays = DEFAULT_WINDOW_DAYS) {
      return exclusive(async () => {
        const all = await load();
        const now = clock();
        const owners = handleOwners(all);
        const ids = new Set<string>();
        for (const c of all) {
          if (c.timestamp >= now - windowDays * DAY_MS) ids.add(identityOf(c, owners));
        }
        return [...ids]
          .map((id) => summarizeIdentities(all, new Set([id]), owners, windowDays, id))
          .sort((a, b) => (b.winRatePct ?? -1) - (a.winRatePct ?? -1) || b.total - a.total);
      });
    },

    getChatRecords(chatId, windowDays = DEFAULT_WINDOW_DAYS) {
      const id = String(chatId);
      // Once loaded, read the in-memory calls directly: a resolve pass mutates them in place
      // between awaits, so this never blocks a chat reply on a slow price request.
      if (calls) return Promise.resolve(chatRecords(calls, id, windowDays));
      return exclusive(async () => chatRecords(await load(), id, windowDays));
    },

    getCall(chatId, messageId) {
      const key = callKey({ chatId: String(chatId), messageId });
      const copy = () => {
        const c = index.get(key);
        return c ? { ...c } : null;
      };
      if (calls) return Promise.resolve(copy());
      return exclusive(async () => {
        await load();
        return copy();
      });
    },

    listCalls() {
      return exclusive(async () => (await load()).map((c) => ({ ...c })));
    },
  };
}
