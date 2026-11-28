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
  /**
   * Sender label as shown on the HUD: "@MacroDesk" for a username, else a display name such as
   * "Macro Desk" (which never counts as a handle).
   */
  sender: string;
  /**
   * Identity the call counts under: "id:<Telegram user id>" ("id:<chat id>" for a channel post).
   * Absent on calls stored before ids were recorded; those are keyed by their handle.
   */
  senderId?: string;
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
  /** Label: "@handle" (the latest one seen for this sender) or a plain display name. */
  sender: string;
  /** The Telegram identity ("id:42") when the record is keyed by one. */
  senderId?: string;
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
  /** The sender's Telegram identity ("id:42"). When given, calls are matched by it. */
  senderId?: string;
  /** Overrides the matching: which calls belong to this sender (the store resolves identities). */
  belongs?: (call: GradedCallInput) => boolean;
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

/**
 * The label a sender is shown with: "@name" for a handle, else the display name in printable
 * ASCII with single spaces ("Macro Desk"). A display name is never turned into a handle.
 */
export function senderLabel(sender: string): string {
  const s = String(sender ?? '').trim();
  if (s.startsWith('@')) return normalizeSenderHandle(s);
  const name = s
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return name || 'unknown';
}

/**
 * Case-insensitive identity key for a stored sender label or id: "id:42" stays as is, "@Name"
 * becomes "@name", a display name becomes "name:macro desk" (its own namespace, so "Macro Desk"
 * never matches "@MacroDesk").
 */
export function senderKey(sender: string): string {
  const s = String(sender ?? '').trim();
  if (/^id:-?\d+$/.test(s)) return s;
  if (s.startsWith('@')) return normalizeSenderHandle(s).toLowerCase();
  return `name:${senderLabel(s).toLowerCase()}`;
}

/** A typed query: a bare username-like word ("MacroDesk") means that @handle. */
export function lookupSenderKey(query: string): string {
  const s = String(query ?? '').trim();
  return /^[A-Za-z0-9_]{1,64}$/.test(s) ? `@${s.toLowerCase()}` : senderKey(s);
}

/** The label for a typed query: a bare username-like word is that @handle. */
export function senderQueryLabel(query: string): string {
  const s = String(query ?? '').trim();
  return /^[A-Za-z0-9_]{1,64}$/.test(s) ? normalizeSenderHandle(s) : senderLabel(s);
}

/** The identity key a call counts under: its Telegram id, else (legacy) its handle or name. */
export function callSenderKey(call: { sender: string; senderId?: string | null }): string {
  return call.senderId ? call.senderId : senderKey(call.sender);
}

function truncateHandle(handle: string, maxChars: number): string {
  const at = handle.startsWith('@') ? '@' : '';
  const body = handle.slice(at.length);
  if (body.length <= maxChars) return handle;
  return `${at}${body.slice(0, Math.max(1, maxChars - 1)).trimEnd()}~`;
}

/** Build the short ASCII HUD label for a summary. */
export function formatTrackRecordLabel(
  sender: string,
  green: number,
  total: number,
  windowDays: number,
  maxHandleChars = 16,
): string {
  const handle = truncateHandle(senderLabel(sender), maxHandleChars);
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
  const first = calls[0];
  const wantedId = options.senderId ?? (options.sender === undefined ? first?.senderId : undefined);
  const key = wantedId ?? (options.sender !== undefined ? lookupSenderKey(options.sender) : first ? callSenderKey(first) : '@unknown');
  // A legacy call (no id) under the same @handle counts for the id that now holds that handle.
  const handleKey = options.sender !== undefined && String(options.sender).trim().startsWith('@') ? senderKey(options.sender) : null;
  const belongs =
    options.belongs ??
    ((c: GradedCallInput) => callSenderKey(c) === key || (!c.senderId && handleKey !== null && senderKey(c.sender) === handleKey));
  // Display the label the sender used most recently, not as the caller typed the query.
  let latest: GradedCallInput | undefined;
  for (const c of calls) if (belongs(c) && (!latest || c.timestamp >= latest.timestamp)) latest = c;
  const sender = latest ? senderLabel(latest.sender) : senderQueryLabel(options.sender ?? 'unknown');
  const senderId = latest?.senderId ?? wantedId;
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
    if (!belongs(call)) continue;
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
    ...(senderId ? { senderId } : {}),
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
// Caller records as plain chat text (Telegram /record and /leaderboard).
// Pure formatting over SenderSummary: nothing here invents a number. A sender
// without graded calls gets "no graded calls yet", never a rate.
// ---------------------------------------------------------------------------

/** Graded calls a sender needs before appearing as a ranked leaderboard row. */
export const LEADERBOARD_MIN_GRADED = 3;
/** Most ranked rows in one leaderboard message. */
export const LEADERBOARD_MAX_ROWS = 8;
/** Longest handle (excluding "@") printed in chat text. */
const CHAT_HANDLE_MAX_CHARS = 32;
/** Most names listed on the "not enough graded calls" line. */
const NOT_ENOUGH_MAX_NAMES = 8;

/** The graded records of ONE chat: every sender with a call from that chat in the window. */
export interface ChatRecords {
  chatId: string;
  windowDays: number;
  horizonHours: number;
  senders: SenderSummary[];
}

export interface RecordTextOptions {
  /** Grading horizon named in the text. Default 4. */
  horizonHours?: number;
  /** Window named in the text. Default: the summary's own window, else 30. */
  windowDays?: number;
}

export interface LeaderboardOptions extends RecordTextOptions {
  minGraded?: number;
  maxRows?: number;
}

/** "+1.4%", "-0.3%", "0.0%" (no sign on a move that rounds to zero). */
export function formatSignedPct(pct: number, decimals = 1): string {
  const f = 10 ** decimals;
  const r = Math.round(pct * f) / f;
  return `${r > 0 ? '+' : r < 0 ? '-' : ''}${Math.abs(r).toFixed(decimals)}%`;
}

const callWord = (n: number): string => (n === 1 ? 'call' : 'calls');

function gradingRule(horizonHours: number): string {
  return `Glint grades a call ${horizonHours} hours after it is posted, against Hyperliquid prices.`;
}

/**
 * One sender's record as a chat line, e.g.
 * "@MacroDesk: 7 of 10 calls green in 30 days (70%). Average move +1.4% in the call's direction
 * after 4h. 2 calls not graded yet."
 */
export function formatCallerRecord(summary: SenderSummary, options: RecordTextOptions = {}): string {
  const horizonHours = options.horizonHours ?? DEFAULT_HORIZON_HOURS;
  const windowDays = options.windowDays ?? summary.windowDays ?? DEFAULT_WINDOW_DAYS;
  const handle = truncateHandle(senderLabel(summary.sender), CHAT_HANDLE_MAX_CHARS);
  const pending = summary.pending > 0 ? ` ${summary.pending} ${callWord(summary.pending)} not graded yet.` : '';
  if (summary.total === 0 || summary.winRatePct === null) {
    return `${handle}: no graded calls yet. ${gradingRule(horizonHours)}${pending}`;
  }
  return (
    `${handle}: ${summary.green} of ${summary.total} ${callWord(summary.total)} green in ${windowDays} days (${summary.winRatePct}%). ` +
    `Average move ${formatSignedPct(summary.avgMovePct ?? 0)} in the call's direction after ${horizonHours}h.${pending}`
  );
}

/**
 * Split senders into ranked rows (at least `minGraded` graded calls; best hit rate first, ties
 * by more graded calls, then better average move, then name) and the rest.
 */
export function rankLeaderboard(
  senders: readonly SenderSummary[],
  options: Pick<LeaderboardOptions, 'minGraded' | 'maxRows'> = {},
): { ranked: SenderSummary[]; notEnough: SenderSummary[] } {
  const minGraded = options.minGraded ?? LEADERBOARD_MIN_GRADED;
  const maxRows = options.maxRows ?? LEADERBOARD_MAX_ROWS;
  const ranked = senders
    .filter((s) => s.total >= minGraded && s.winRatePct !== null)
    .sort(
      (a, b) =>
        (b.winRatePct ?? 0) - (a.winRatePct ?? 0) ||
        b.total - a.total ||
        (b.avgMovePct ?? 0) - (a.avgMovePct ?? 0) ||
        a.sender.localeCompare(b.sender),
    )
    .slice(0, maxRows);
  const notEnough = senders
    .filter((s) => s.total < minGraded && s.total + s.pending > 0)
    .sort((a, b) => b.total - a.total || b.pending - a.pending || a.sender.localeCompare(b.sender));
  return { ranked, notEnough };
}

/**
 * The chat leaderboard as plain text for a phone, e.g.
 *
 *   Caller records, last 30 days (graded 4h after each call)
 *   1. @MacroDesk  7/10 green  70%  avg +1.4%
 *   2. @SolanaFlow  5/9 green  56%  avg +0.3%
 *   Not enough graded calls yet: @x (1), @y (2)
 *
 * The number in brackets is that sender's graded calls so far.
 */
export function formatLeaderboard(senders: readonly SenderSummary[], options: LeaderboardOptions = {}): string {
  const horizonHours = options.horizonHours ?? DEFAULT_HORIZON_HOURS;
  const windowDays = options.windowDays ?? senders[0]?.windowDays ?? DEFAULT_WINDOW_DAYS;
  const minGraded = options.minGraded ?? LEADERBOARD_MIN_GRADED;
  const { ranked, notEnough } = rankLeaderboard(senders, options);
  const name = (s: SenderSummary) => truncateHandle(senderLabel(s.sender), CHAT_HANDLE_MAX_CHARS);
  const lines = [`Caller records, last ${windowDays} days (graded ${horizonHours}h after each call)`];
  if (ranked.length === 0 && notEnough.length === 0) {
    lines.push(`No calls recorded in this chat yet. A call is a message with a coin and a clear long or short. ${gradingRule(horizonHours)}`);
    return lines.join('\n');
  }
  if (ranked.length === 0) {
    lines.push(`Nobody has ${minGraded} graded calls yet. ${gradingRule(horizonHours)}`);
  }
  ranked.forEach((s, i) => {
    lines.push(`${i + 1}. ${name(s)}  ${s.green}/${s.total} green  ${s.winRatePct}%  avg ${formatSignedPct(s.avgMovePct ?? 0)}`);
  });
  if (notEnough.length > 0) {
    const shown = notEnough.slice(0, NOT_ENOUGH_MAX_NAMES).map((s) => `${name(s)} (${s.total})`);
    const more = notEnough.length - shown.length;
    lines.push(`Not enough graded calls yet: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`);
  }
  return lines.join('\n');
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
