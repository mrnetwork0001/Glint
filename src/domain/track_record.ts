/**
 * Sender track record — pure domain logic (no I/O).
 *
 * A "call" is a directional Telegram message ("long ETH", "$SOL short") from a
 * sender in a chat. Each call is graded against REAL prices `horizonHours`
 * after it was posted:
 *
 *   signed move % = (exitPx - entryPx) / entryPx * 100   (negated for SHORT)
 *   GREEN  if signed move % >  minMovePct
 *   RED    if signed move % <= minMovePct
 *   PENDING if the horizon has not elapsed yet or a price is missing
 *
 * Prices are supplied by the caller (see server/track_record_store.ts, which
 * reads Hyperliquid mainnet candles). This module never fetches anything, so it
 * is safe to import from both the browser bundle and the server.
 */

export type CallDirection = 'LONG' | 'SHORT';
export type CallOutcome = 'GREEN' | 'RED' | 'PENDING';

/** One directional call made by a sender. Timestamps are epoch milliseconds. */
export interface TrackedCall {
  /** Sender handle as shown on the HUD, e.g. "@MacroDesk" (leading @ optional). */
  sender: string;
  chatId: string;
  /** Hyperliquid perp coin symbol, upper-case, e.g. "ETH". */
  coin: string;
  direction: CallDirection;
  /** When the message was posted (epoch ms). */
  timestamp: number;
  /** Price at call time; null until it has been looked up. */
  entryPx: number | null;
  messageId: number;
}

/** A call plus the price observed at its horizon (null = not yet known). */
export interface GradedCallInput extends TrackedCall {
  horizonPx?: number | null;
}

export interface EvaluateCallOptions {
  /** Hours after the call at which it is graded. Default 4. */
  horizonHours?: number;
  /** Minimum direction-adjusted move (%) required for GREEN. Default 0. */
  minMovePct?: number;
  /**
   * Current time (epoch ms). When given, a call whose horizon has not elapsed
   * is PENDING even if a price was passed in.
   */
  now?: number;
}

export const DEFAULT_HORIZON_HOURS = 4;
export const DEFAULT_MIN_MOVE_PCT = 0;
export const DEFAULT_WINDOW_DAYS = 30;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

function isPositiveFinite(x: number | null | undefined): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

/** Epoch ms at which a call is graded. */
export function horizonTimestamp(call: Pick<TrackedCall, 'timestamp'>, horizonHours = DEFAULT_HORIZON_HOURS): number {
  return call.timestamp + horizonHours * HOUR_MS;
}

/**
 * Direction-adjusted move in percent, or null when either price is unusable.
 * Positive = the call was right.
 */
export function signedMovePct(
  direction: CallDirection,
  entryPx: number | null | undefined,
  exitPx: number | null | undefined,
): number | null {
  if (!isPositiveFinite(entryPx) || !isPositiveFinite(exitPx)) return null;
  const raw = ((exitPx - entryPx) / entryPx) * 100;
  return direction === 'LONG' ? raw : -raw;
}

/** Grade one call against the price at its horizon. */
export function evaluateCall(
  call: TrackedCall,
  priceAtHorizon: number | null | undefined,
  options: EvaluateCallOptions = {},
): CallOutcome {
  const horizonHours = options.horizonHours ?? DEFAULT_HORIZON_HOURS;
  const minMovePct = options.minMovePct ?? DEFAULT_MIN_MOVE_PCT;
  if (options.now !== undefined && options.now < horizonTimestamp(call, horizonHours)) {
    return 'PENDING';
  }
  const move = signedMovePct(call.direction, call.entryPx, priceAtHorizon);
  if (move === null) return 'PENDING';
  return move > minMovePct ? 'GREEN' : 'RED';
}

export interface SenderSummary {
  /** Normalized handle, always starting with "@". */
  sender: string;
  green: number;
  red: number;
  /** Resolved calls in the window (green + red). */
  total: number;
  /** Calls in the window that are not graded yet. */
  pending: number;
  /** green / total * 100, rounded to an integer; null when total = 0. */
  winRatePct: number | null;
  /** Mean direction-adjusted move of resolved calls (2 decimals); null when total = 0. */
  avgMovePct: number | null;
  windowDays: number;
  /** ASCII HUD string, e.g. "@MacroDesk 7/10 green 30d" or "@x new sender". */
  hudLabel: string;
}

export interface SummarizeOptions extends Omit<EvaluateCallOptions, 'now'> {
  /** Which sender to summarize (case-insensitive). Defaults to the sender of the first call. */
  sender?: string;
  /** Max characters of the handle shown on the HUD (excluding "@"). Default 16. */
  maxHandleChars?: number;
}

/**
 * Normalize a handle to ASCII "@name": strips non-printable/non-ASCII glyphs
 * (the G2 firmware font lacks many), whitespace, and duplicate leading "@".
 */
export function normalizeSenderHandle(sender: string): string {
  const ascii = sender
    .normalize('NFKD')
    .replace(/[^\x21-\x7E]/g, '')
    .replace(/^@+/, '');
  return `@${ascii || 'unknown'}`;
}

/** Case-insensitive identity key for a sender. */
export function senderKey(sender: string): string {
  return normalizeSenderHandle(sender).toLowerCase();
}

function truncateHandle(handle: string, maxChars: number): string {
  const body = handle.slice(1);
  if (body.length <= maxChars) return handle;
  return `@${body.slice(0, Math.max(1, maxChars - 1))}~`;
}

/** Build the short ASCII HUD label for a summary. */
export function formatTrackRecordLabel(
  sender: string,
  green: number,
  total: number,
  windowDays: number,
  maxHandleChars = 16,
): string {
  const handle = truncateHandle(normalizeSenderHandle(sender), maxHandleChars);
  if (total === 0) return `${handle} new sender`;
  return `${handle} ${green}/${total} green ${windowDays}d`;
}

/**
 * Summarize a sender's calls posted within the last `windowDays` before `now`.
 * Calls from other senders (case-insensitive) are ignored. Each call is graded
 * with `evaluateCall` using its `horizonPx`.
 */
export function summarizeSender(
  calls: readonly GradedCallInput[],
  now: number,
  windowDays: number = DEFAULT_WINDOW_DAYS,
  options: SummarizeOptions = {},
): SenderSummary {
  const key = senderKey(options.sender ?? calls[0]?.sender ?? 'unknown');
  // Display the handle as the sender wrote it, not as the caller typed the query.
  const sender = normalizeSenderHandle(
    calls.find((c) => senderKey(c.sender) === key)?.sender ?? options.sender ?? 'unknown',
  );
  const windowStart = now - windowDays * DAY_MS;
  const evalOpts: EvaluateCallOptions = {
    horizonHours: options.horizonHours,
    minMovePct: options.minMovePct,
    now,
  };

  let green = 0;
  let red = 0;
  let pending = 0;
  let moveSum = 0;
  for (const call of calls) {
    if (senderKey(call.sender) !== key) continue;
    if (call.timestamp < windowStart || call.timestamp > now) continue;
    const outcome = evaluateCall(call, call.horizonPx, evalOpts);
    if (outcome === 'PENDING') {
      pending += 1;
      continue;
    }
    if (outcome === 'GREEN') green += 1;
    else red += 1;
    moveSum += signedMovePct(call.direction, call.entryPx, call.horizonPx) ?? 0;
  }

  const total = green + red;
  return {
    sender,
    green,
    red,
    total,
    pending,
    winRatePct: total === 0 ? null : Math.round((green / total) * 100),
    avgMovePct: total === 0 ? null : Math.round((moveSum / total) * 100) / 100,
    windowDays,
    hudLabel: formatTrackRecordLabel(sender, green, total, windowDays, options.maxHandleChars),
  };
}

// ---------------------------------------------------------------------------
// Minimal call parser (ticker + direction). Intentionally self-contained so the
// track record does not depend on the live signal parser; it is conservative:
// ambiguous direction => no call.
// ---------------------------------------------------------------------------

interface CoinAlias {
  coin: string;
  pattern: RegExp;
}

/**
 * Coins recognized in free text. Symbols that are also common English words
 * (TON, LINK, SUI, ARB, HYPE) are matched case-sensitively so "a ton of" or
 * "link in bio" do not count; they match upper-case, as a $cashtag, or by name.
 */
const COIN_ALIASES: readonly CoinAlias[] = [
  { coin: 'BTC', pattern: /(?:\$btc\b|\bbtc\b|\bbitcoin\b|\bxbt\b)/i },
  { coin: 'ETH', pattern: /(?:\$eth\b|\beth\b|\bethereum\b|\bether\b)/i },
  { coin: 'SOL', pattern: /(?:\$sol\b|\bsol\b|\bsolana\b)/i },
  { coin: 'DOGE', pattern: /(?:\$doge\b|\bdoge\b|\bdogecoin\b)/i },
  { coin: 'XRP', pattern: /(?:\$xrp\b|\bxrp\b|\bripple\b)/i },
  { coin: 'AVAX', pattern: /(?:\$avax\b|\bavax\b|\bavalanche\b)/i },
  { coin: 'BNB', pattern: /(?:\$bnb\b|\bbnb\b)/i },
  { coin: 'HYPE', pattern: /(?:\$hype\b|\$HYPE\b|\bHYPE\b|\b[Hh]yperliquid\b)/ },
  { coin: 'TON', pattern: /(?:\$ton\b|\$TON\b|\bTON\b|\b[Tt]oncoin\b)/ },
  { coin: 'LINK', pattern: /(?:\$link\b|\$LINK\b|\bLINK\b|\b[Cc]hainlink\b)/ },
  { coin: 'SUI', pattern: /(?:\$sui\b|\$SUI\b|\bSUI\b)/ },
  { coin: 'ARB', pattern: /(?:\$arb\b|\$ARB\b|\bARB\b|\b[Aa]rbitrum\b)/ },
];

/** Coins the parser can recognize. */
export const PARSEABLE_COINS: readonly string[] = COIN_ALIASES.map((a) => a.coin);

/** Phrases that contain direction words but carry no trading direction. */
const NON_DIRECTIONAL_PHRASES =
  /\b(?:how long|as long as|so long|long time|long term|long-term|long way|long story|before long|short term|short-term|in short|short while|short of|shortly|sell-side|buy-side)\b/gi;

const LONG_WORDS =
  /\b(?:long|longs|longing|longed|buy|buying|bought|bid|bidding|bullish|bull|calls|moon|pump|send it|going up|breakout|accumulate|ape)\b/i;
const SHORT_WORDS =
  /\b(?:short|shorts|shorting|shorted|sell|selling|sold|bearish|bear|puts|dump|dumping|going down|breakdown|fade|rug)\b/i;

export interface ParsedCall {
  coin: string;
  direction: CallDirection;
}

/** Find the first-mentioned recognized coin in `text`, or null. */
export function detectCoin(text: string): string | null {
  let best: { coin: string; index: number } | null = null;
  for (const alias of COIN_ALIASES) {
    const match = alias.pattern.exec(text);
    if (match && (best === null || match.index < best.index)) {
      best = { coin: alias.coin, index: match.index };
    }
  }
  return best?.coin ?? null;
}

/** LONG / SHORT if exactly one direction is expressed, else null. */
export function detectDirection(text: string): CallDirection | null {
  const cleaned = text.replace(NON_DIRECTIONAL_PHRASES, ' ');
  const isLong = LONG_WORDS.test(cleaned);
  const isShort = SHORT_WORDS.test(cleaned);
  if (isLong === isShort) return null;
  return isLong ? 'LONG' : 'SHORT';
}

/**
 * Extract a directional call from message text. Returns null unless the text
 * names a recognized coin AND exactly one direction.
 */
export function parseCallFromText(text: string): ParsedCall | null {
  if (!text) return null;
  const coin = detectCoin(text);
  if (!coin) return null;
  const direction = detectDirection(text);
  if (!direction) return null;
  return { coin, direction };
}
