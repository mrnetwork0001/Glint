/**
 * Pure, deterministic Telegram signal parser (no network, no LLM).
 *
 * Turns a raw chat message such as
 *   "🚨 $ETH reclaiming 3,460 — adding 2x long here, TP 3.6k"
 * into structured fields the HUD and the noise filter can use:
 *   ticker, direction, urgency words, numeric levels and a distilled one-liner
 *   short enough for the 576x288 G2 glance card (<= 74 chars).
 *
 * Safe to import from both the browser bundle (src/) and the Node server.
 */

/** Assets Glint can hydrate with Hyperliquid testnet perp data. */
export type SignalTicker = 'ETH' | 'SOL' | 'BTC' | 'TON';

export type SignalDirection = 'LONG' | 'SHORT' | 'NEUTRAL';

/** What a number in the message most likely means. */
export type NumberKind = 'PRICE' | 'PERCENT' | 'LEVERAGE' | 'AMOUNT' | 'NUMBER';

export interface ParsedNumber {
  /** Numeric value with k/m suffixes expanded (e.g. "3.6k" -> 3600). */
  value: number;
  /** The exact text that was matched, e.g. "$3,460" or "2x". */
  raw: string;
  kind: NumberKind;
}

export interface ParsedSignal {
  /** Primary ticker (most mentioned, ties broken by first mention), or null. */
  ticker: SignalTicker | null;
  /** Every distinct ticker mentioned, in first-mention order. */
  tickers: SignalTicker[];
  direction: SignalDirection;
  /** Direction words that were counted (lower-cased), e.g. ["adding", "long"]. */
  directionWords: string[];
  /** Urgency markers found (lower-cased), e.g. ["breaking", "now"]. */
  urgencyWords: string[];
  /** All numbers with a best-effort classification. */
  numbers: ParsedNumber[];
  /** Convenience: values of numbers classified as PRICE. */
  priceLevels: number[];
  /** Cleaned single line, <= maxDistilledChars (default 74). */
  distilled: string;
}

export interface ParseSignalOptions {
  /** Max length of the distilled line. Default 74 (G2 glance card width). */
  maxDistilledChars?: number;
  /**
   * Suffix appended when the distilled line is truncated. Default "..." (ASCII,
   * because the G2 firmware font is not guaranteed to have a "…" glyph).
   */
  ellipsis?: string;
}

export const DEFAULT_MAX_DISTILLED_CHARS = 74;

/* ------------------------------------------------------------------------ */
/* Ticker detection                                                         */
/* ------------------------------------------------------------------------ */

interface TickerPattern {
  ticker: SignalTicker;
  /** Global, case-insensitive regex. */
  re: RegExp;
}

/**
 * Alias table. Cashtags/hashtags ($ETH, #BTC), pair notation (ETHUSDT, ETH-PERP,
 * ETH/USD) and common names (ether, ethereum, bitcoin, solana, toncoin) are covered.
 * Bare "ton" is handled separately because "a ton of" is common English.
 */
const TICKER_PATTERNS: TickerPattern[] = [
  {
    ticker: 'ETH',
    re: /(?<![A-Za-z0-9])(?:[$#]?eth(?:[-/]?(?:usdt?|usdc|perp))?|ether|ethereum)(?![A-Za-z0-9])/gi,
  },
  {
    ticker: 'BTC',
    re: /(?<![A-Za-z0-9])(?:[$#]?(?:btc|xbt)(?:[-/]?(?:usdt?|usdc|perp))?|bitcoin)(?![A-Za-z0-9])/gi,
  },
  {
    ticker: 'SOL',
    re: /(?<![A-Za-z0-9])(?:[$#]?sol(?:[-/]?(?:usdt?|usdc|perp))?|solana)(?![A-Za-z0-9])/gi,
  },
  {
    ticker: 'TON',
    re: /(?<![A-Za-z0-9])(?:[$#]ton(?:[-/]?(?:usdt?|usdc|perp))?|ton[-/]?(?:usdt?|usdc|perp)|toncoin)(?![A-Za-z0-9])/gi,
  },
];

/** Bare "TON"/"ton" not used as an English quantity ("a ton of", "tons"). */
const BARE_TON_RE = /(?<![A-Za-z0-9$#])ton(?![A-Za-z0-9])/gi;

interface TickerHit {
  ticker: SignalTicker;
  index: number;
}

function isEnglishTon(text: string, index: number, matched: string): boolean {
  if (matched === 'TON') return false; // all-caps is the asset
  const before = text.slice(Math.max(0, index - 3), index).toLowerCase();
  const after = text.slice(index + matched.length, index + matched.length + 4).toLowerCase();
  return /\ba\s$/.test(before) || /^\s+of\b/.test(after);
}

function findTickerHits(text: string): TickerHit[] {
  const hits: TickerHit[] = [];
  for (const { ticker, re } of TICKER_PATTERNS) {
    for (const m of text.matchAll(re)) hits.push({ ticker, index: m.index ?? 0 });
  }
  for (const m of text.matchAll(BARE_TON_RE)) {
    const idx = m.index ?? 0;
    if (!isEnglishTon(text, idx, m[0])) hits.push({ ticker: 'TON', index: idx });
  }
  // Pair forms like "ETH/BTC" can register twice at the same index; dedupe.
  const seen = new Set<string>();
  return hits
    .sort((a, b) => a.index - b.index)
    .filter((h) => {
      const key = `${h.ticker}@${h.index}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Returns all distinct tickers (first-mention order) and the primary one. */
export function extractTickers(text: string): { ticker: SignalTicker | null; tickers: SignalTicker[] } {
  const hits = findTickerHits(text);
  const counts = new Map<SignalTicker, { count: number; first: number }>();
  for (const h of hits) {
    const c = counts.get(h.ticker);
    if (c) c.count += 1;
    else counts.set(h.ticker, { count: 1, first: h.index });
  }
  const tickers = [...counts.entries()].sort((a, b) => a[1].first - b[1].first).map(([t]) => t);
  let primary: SignalTicker | null = null;
  let best = { count: -1, first: Number.POSITIVE_INFINITY };
  for (const [t, c] of counts) {
    if (c.count > best.count || (c.count === best.count && c.first < best.first)) {
      primary = t;
      best = c;
    }
  }
  return { ticker: primary, tickers };
}

/* ------------------------------------------------------------------------ */
/* Direction + urgency                                                      */
/* ------------------------------------------------------------------------ */

const LONG_WORDS = [
  'long', 'longs', 'longing', 'longed', 'buy', 'buys', 'buying', 'bought', 'add', 'adding', 'added',
  'accumulate', 'accumulating', 'bid', 'bidding', 'bullish', 'calls', 'load', 'loading', 'loaded',
  'ape', 'aping', 'aped', 'upside',
];

const SHORT_WORDS = [
  'short', 'shorts', 'shorting', 'shorted', 'sell', 'sells', 'selling', 'sold', 'trim', 'trims',
  'trimming', 'trimmed', 'hedge', 'hedges', 'hedging', 'hedged', 'bearish', 'puts', 'dump',
  'dumping', 'downside', 'fade', 'fading',
];

const NEGATORS = new Set(['not', "don't", 'dont', 'no', 'never', "won't", 'wont', 'avoid', 'stop']);

/** Multi-word phrases are matched on the normalized lower-case text. */
const URGENCY_PHRASES = ['right now', 'breaking out', 'last chance'];
const URGENCY_WORDS = [
  'now', 'urgent', 'asap', 'breaking', 'alert', 'immediately', 'breakout', 'squeeze', 'liquidation',
  'liquidations', 'liquidated', 'nuking', 'pumping', 'ripping', 'crashing', 'flash',
];

/**
 * Phrasings that use direction words but are not a new call, so they get no direction:
 *  - exits and closes ("closing my long", "took profit", "tp hit", "stopped out", "cut my"),
 *    but not a candle close used as a level ("daily close above 3400");
 *  - questions (a "?", or opening with anyone / who / should / is);
 *  - squeeze and liquidation talk ("short squeeze incoming": it does not say which side to take);
 *  - warnings ("don't be the one buying", "too early to short").
 */
const NON_CALL_PATTERNS: readonly RegExp[] = [
  /\b(?:clos(?:e|es|ed|ing)(?!\s+(?:above|below|over|under)\b)|exit(?:s|ed|ing)?|took\s+profits?|taking\s+profits?|tp\s+hit|stopped\s+out|cut(?:ting)?\s+my)\b/i,
  /\?|^\s*(?:anyone|who|should|is)\b/i,
  /\bsqueez(?:e|es|ed|ing)\b|\bliquidations?\b/i,
  /\b(?:don['\u2019]?t|do\s+not|never)\s+be\s+the\s+one\b|\btoo\s+(?:early|late)\s+to\b/i,
];

/** True when the message talks about a trade without making a new call (see NON_CALL_PATTERNS). */
export function isNonCall(text: string): boolean {
  return NON_CALL_PATTERNS.some((re) => re.test(text));
}

/** Lower-case word tokens (letters, digits, apostrophes). */
function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}

/**
 * Scores LONG vs SHORT vocabulary. A word preceded (within two tokens) by a
 * negator ("don't buy", "not shorting") is ignored rather than flipped, because
 * "don't short" does not reliably mean "long".
 */
export function extractDirection(text: string): { direction: SignalDirection; words: string[] } {
  if (isNonCall(text)) return { direction: 'NEUTRAL', words: [] };
  const tokens = tokenize(text);
  let longScore = 0;
  let shortScore = 0;
  const words: string[] = [];
  tokens.forEach((tok, i) => {
    const isLong = LONG_WORDS.includes(tok);
    const isShort = SHORT_WORDS.includes(tok);
    if (!isLong && !isShort) return;
    const negated = [tokens[i - 1], tokens[i - 2]].some((t) => t !== undefined && NEGATORS.has(t));
    if (negated) return;
    words.push(tok);
    if (isLong) longScore += 1;
    if (isShort) shortScore += 1;
  });
  const direction: SignalDirection =
    longScore > shortScore ? 'LONG' : shortScore > longScore ? 'SHORT' : 'NEUTRAL';
  return { direction, words };
}

export function extractUrgency(text: string): string[] {
  const lower = text.toLowerCase().replace(/\s+/g, ' ');
  const found: string[] = [];
  for (const p of URGENCY_PHRASES) if (lower.includes(p)) found.push(p);
  const tokens = new Set(tokenize(text));
  for (const w of URGENCY_WORDS) {
    if (tokens.has(w) && !found.some((f) => f.split(' ').includes(w))) found.push(w);
  }
  if (/🚨|⚠️|‼️|!!!/u.test(text)) found.push('!');
  return found;
}

/* ------------------------------------------------------------------------ */
/* Numbers                                                                  */
/* ------------------------------------------------------------------------ */

/**
 * Matches "$3,460", "3460.5", "3.6k", "1.2m", "2x", "5%", "250 usdt".
 * Group 1: optional "$", group 2: number, group 3: suffix (k/m/x/%), then we
 * peek at the following word for currency / timeframe units.
 */
const NUMBER_RE = /(\$)?(?<![A-Za-z0-9.,])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k|m|x|%)?(?![A-Za-z0-9])/gi;

const PRICE_CUES = new Set([
  'at', 'above', 'below', 'over', 'under', 'to', 'target', 'targets', 'tp', 'sl', 'stop', 'entry',
  'support', 'resistance', 'break', 'breaks', 'reclaim', 'reclaiming', 'near', 'around', 'from',
  'level', 'lose', 'losing', 'hold', 'holding', 'retest', 'test', 'tag', 'tagged', '@',
]);

const AMOUNT_UNITS = new Set(['usdt', 'usdc', 'usd', 'dollars', 'bucks', 'ton', 'gram', 'grams']);
const TIME_UNITS = new Set(['d', 'h', 'm', 'w', 'min', 'mins', 'hr', 'hrs', 'day', 'days', 'hour', 'hours', 'week', 'weeks']);

function precedingToken(text: string, index: number): string | undefined {
  const before = text.slice(0, index).toLowerCase();
  const m = before.match(/([a-z@]+)[\s:]*$/);
  return m?.[1];
}

function followingToken(text: string, endIndex: number): string | undefined {
  const m = text.slice(endIndex).toLowerCase().match(/^\s*([a-z]+)/);
  return m?.[1];
}

export function extractNumbers(text: string): ParsedNumber[] {
  const out: ParsedNumber[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const [raw, dollar, digits, suffixRaw] = m;
    const idx = m.index ?? 0;
    const suffix = suffixRaw?.toLowerCase();
    let value = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    const next = followingToken(text, idx + raw.length);
    if (!suffix && next && TIME_UNITS.has(next)) continue; // "30 days", "1 h"
    // "24h", "30d", "1w" are glued time units — NUMBER_RE's lookahead already rejects them.

    let kind: NumberKind;
    if (suffix === '%') kind = 'PERCENT';
    else if (suffix === 'x') kind = 'LEVERAGE';
    else if (next && AMOUNT_UNITS.has(next)) kind = 'AMOUNT';
    else if (dollar || (precedingToken(text, idx) && PRICE_CUES.has(precedingToken(text, idx)!))) kind = 'PRICE';
    else if (digits.includes(',') || suffix === 'k' || suffix === 'm') kind = 'PRICE';
    else kind = 'NUMBER';

    if (suffix === 'k') value *= 1_000;
    if (suffix === 'm') value *= 1_000_000;
    out.push({ value, raw: raw.trim(), kind });
  }
  return out;
}

/* ------------------------------------------------------------------------ */
/* Distillation                                                             */
/* ------------------------------------------------------------------------ */

const URL_RE = /\bhttps?:\/\/\S+|\bt\.me\/\S+/gi;
const EMOJI_RE = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;

/** Strips URLs/emoji, normalizes dashes/quotes to ASCII and collapses whitespace. */
export function cleanText(text: string): string {
  return text
    .replace(URL_RE, ' ')
    .replace(EMOJI_RE, ' ')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/^[\s\-–—:|,]+|[\s\-–—:|,]+$/g, '')
    .trim();
}

/**
 * Trims `text` to at most `max` characters at a word boundary, appending the
 * ellipsis. Trailing punctuation/connectors before the cut are dropped so the
 * line never ends in " -" or ",". Falls back to a hard cut for a single
 * over-long word.
 */
export function truncateAtWord(text: string, max: number, ellipsis = '...'): string {
  if (text.length <= max) return text;
  const budget = Math.max(1, max - ellipsis.length);
  const slice = text.slice(0, budget + 1); // +1 to see if the cut lands on a space
  let cut = slice.lastIndexOf(' ');
  if (cut < Math.floor(budget * 0.5)) cut = budget; // no sensible boundary: hard cut
  const head = text
    .slice(0, Math.min(cut, budget))
    .replace(/[\s,;:\-|/(]+$/g, '')
    .replace(/\s+(?:and|or|but|the|a|an|to|of|in|on|at|for|with|-)$/i, '');
  return `${head}${ellipsis}`;
}

export function distill(text: string, options: ParseSignalOptions = {}): string {
  const max = options.maxDistilledChars ?? DEFAULT_MAX_DISTILLED_CHARS;
  return truncateAtWord(cleanText(text), max, options.ellipsis ?? '...');
}

/* ------------------------------------------------------------------------ */
/* Entry point                                                              */
/* ------------------------------------------------------------------------ */

export function parseSignal(text: string, options: ParseSignalOptions = {}): ParsedSignal {
  const safe = typeof text === 'string' ? text : '';
  const { ticker, tickers } = extractTickers(safe);
  const { direction, words } = extractDirection(safe);
  const numbers = extractNumbers(safe);
  return {
    ticker,
    tickers,
    direction,
    directionWords: words,
    urgencyWords: extractUrgency(safe),
    numbers,
    priceLevels: numbers.filter((n) => n.kind === 'PRICE').map((n) => n.value),
    distilled: distill(safe, options),
  };
}
