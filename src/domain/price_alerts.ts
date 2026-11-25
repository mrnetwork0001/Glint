/**
 * Voice price alerts: pure parsing and evaluation (no I/O, browser-safe).
 *
 *   "tell me when ETH hits 1700"  ->  parsePriceAlertCommand  ->  { coin: 'ETH', targetPx: 1700, direction: null }
 *
 * The server stores the alert (server/price_alert_store.ts) and calls evaluatePriceAlerts with the
 * mids it just fetched from Hyperliquid. Nothing here invents a price: an alert only triggers on a
 * mid the caller passed in, and an alert whose coin has no mid on a tick simply stays ACTIVE.
 *
 * A text is only read as an alert when it is phrased as one ("tell me when", "let me know when",
 * "alert me", "notify me", "ping me", or the word "alert" next to a number). Trade and reply
 * commands ("long eth 250", "reply 1700 is the level", "tell him I am in") never parse.
 *
 * Direction words (looked up in the clause in front of the target price):
 *   above / over / higher than, or a rising verb (breaks, exceeds, goes up to, rises to)  -> ABOVE
 *   below / under / lower than, or a falling verb (drops to, falls to, dips to)           -> BELOW
 *   hits / reaches / touches / at / gets to                                               -> null
 * An explicit above / below beats the verb ("breaks below 60k" is BELOW). null means "whichever
 * side the price is on now": the server resolves it with inferDirection against the current mark.
 */
import type { GlintCoin } from '../types/glint.ts';
import type { PriceAlert, PriceAlertDirection, PriceAlertEvent } from '../types/glint_plus.ts';
import { formatUsdPx, HUD_LINE_MAX } from './position_guardian.ts';
import { spokenCoin } from './voice_compiler.ts';

export const PRICE_ALERT_LIMITS = { maxActive: 20, ttlMs: 7 * 24 * 3600_000 } as const;

export interface ParsedPriceAlert {
  coin: GlintCoin;
  targetPx: number;
  /** null = "hits": infer from the current mark with inferDirection. */
  direction: PriceAlertDirection | null;
}

/* ------------------------------------------------------------------------ */
/* Parsing                                                                  */
/* ------------------------------------------------------------------------ */

/** A spoken command is short; anything past this is ignored so the work stays bounded. */
const MAX_COMMAND_CHARS = 400;

/** Telegram replies ("reply ...", "say ...", "message ...", "tell him ...") are never alerts. */
const REPLY_HEAD = /^(?:reply|say|message)\b|^tell\b(?!\s+me\b)/;
const TELL_ME_WHEN = /\b(?:tell me|let me know)\s+(?:when|if|once|as soon as)\b/;
const VERB_ME = /\b(?:alert|notify|ping|warn|wake)\s+me\b/;
const ALERT_WORD = /\balerts?\b/;
/** "don't alert me ...", "cancel my 1700 alert": about alerts, but not a request to create one. */
const NOT_A_REQUEST = /\b(?:cancel|remove|delete|don't|dont|do not)\b/;
/** "show alerts above 1700", "close the 1700 alert": managing alerts, only checked for the bare "alert" form. */
const MANAGE_WORD = /\b(?:show|list|view|clear|stop|kill|disable|close|end|exit|off)\b/;

/** Maps (not object literals) so a spoken word like "constructor" can never hit a prototype key. */
function wordMap<T>(value: T, words: string): Array<[string, T]> {
  return words.split(' ').map((w) => [w, value]);
}

const STRONG_DIRECTION = new Map<string, PriceAlertDirection>([
  ...wordMap<PriceAlertDirection>('ABOVE', 'above over higher greater > >='),
  ...wordMap<PriceAlertDirection>('BELOW', 'below under beneath lower less < <='),
]);

const WEAK_DIRECTION = new Map<string, PriceAlertDirection>([
  ...wordMap<PriceAlertDirection>(
    'ABOVE',
    'breaks break breaking broke exceeds exceed tops clears surpasses rises rise rising climbs climb pumps pump rallies rally jumps up',
  ),
  ...wordMap<PriceAlertDirection>(
    'BELOW',
    'drops drop dropping falls fall falling dips dip dipping dumps dump sinks sink crashes crash slides slips tanks loses down',
  ),
]);

/** The condition starts after these words; direction words before them belong to the request ("wake me UP when ..."). */
const CLAUSE_START = new Set(['when', 'whenever', 'if', 'once', 'me']);

const MULTIPLIER_WORD = new Map<string, number>([
  ['k', 1_000],
  ['thousand', 1_000],
  ['grand', 1_000],
  ['million', 1_000_000],
  ['mil', 1_000_000],
]);

/** A number followed by one of these is a percentage, a duration or a leverage, not a price. */
const NOT_A_PRICE_UNIT = new Set([
  '%', 'percent', 'pct', 'x', 'times',
  'second', 'seconds', 'sec', 'secs', 'minute', 'minutes', 'min', 'mins',
  'hour', 'hours', 'hr', 'hrs', 'day', 'days', 'week', 'weeks',
]);

/** "1700", "1,700", "$1,700", "150.5", ".5", "60k", "1.7k", "1700usd". Group 1/2 = minus sign. */
const NUMBER_TOKEN = /^(-)?\$?(-)?(\d{1,3}(?:,\d{3})+|\d+)?(\.\d+)?(k)?(?:\$|usd[tc]?)?$/;

function normalize(text: string): string {
  return String(text ?? '')
    .slice(0, MAX_COMMAND_CHARS)
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Words without the punctuation speech-to-text glues on ("1,700." -> "1,700", "(eth)" -> "eth"). */
function tokenize(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(' ').map((w) => w.replace(/^[("'[]+/, '').replace(/[)"'\].,!?;:]+$/, ''));
}

interface NumberHit {
  /** Index of the number token. */
  index: number;
  value: number;
}

/** Every price-like number in the tokens, in order (values may be <= 0; the caller decides). */
function scanNumbers(tokens: readonly string[]): NumberHit[] {
  const hits: NumberHit[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const m = NUMBER_TOKEN.exec(tokens[i]);
    if (!m || (m[3] === undefined && m[4] === undefined)) continue;
    let value = Number(`${(m[3] ?? '0').replace(/,/g, '')}${m[4] ?? ''}`);
    let unitAt = i + 1;
    if (m[5]) {
      value *= 1_000; // "60k"
    } else {
      const multiplier = MULTIPLIER_WORD.get(tokens[unitAt]); // "60 k", "100 thousand"
      if (multiplier !== undefined) {
        value *= multiplier;
        unitAt += 1;
      }
    }
    if (NOT_A_PRICE_UNIT.has(tokens[unitAt])) continue;
    if (m[1] || m[2]) value = -value;
    // toPrecision removes binary noise from the multiplication (1.15k -> 1150, not 1149.9999999999998).
    hits.push({ index: i, value: Number.isFinite(value) ? Number(value.toPrecision(12)) : value });
  }
  return hits;
}

function isAlertRequest(normalized: string, numbers: readonly NumberHit[]): boolean {
  if (REPLY_HEAD.test(normalized) || NOT_A_REQUEST.test(normalized)) return false;
  if (TELL_ME_WHEN.test(normalized) || VERB_ME.test(normalized)) return true;
  return ALERT_WORD.test(normalized) && numbers.length > 0 && !MANAGE_WORD.test(normalized);
}

/**
 * True when the text is phrased as a request to create a price alert ("tell me when ...",
 * "alert me ...", "eth 1700 alert"). It may still fail to parse (no price, no coin): the voice
 * router sends it to the alert endpoint anyway so the wearer gets an honest "could not parse".
 */
export function looksLikePriceAlert(text: string): boolean {
  const normalized = normalize(text);
  return normalized !== '' && isAlertRequest(normalized, scanNumbers(tokenize(normalized)));
}

function directionBefore(tokens: readonly string[], numberIndex: number): PriceAlertDirection | null {
  let weak: PriceAlertDirection | null = null;
  for (let i = numberIndex - 1; i >= 0; i -= 1) {
    const word = tokens[i];
    if (CLAUSE_START.has(word)) break;
    const strong = STRONG_DIRECTION.get(word);
    if (strong) return strong;
    if (!weak) weak = WEAK_DIRECTION.get(word) ?? null;
  }
  return weak;
}

/**
 * Parses a spoken / typed alert request. Returns null when the text is not phrased as an alert,
 * has no price, has a price <= 0, or names no coin and no `defaultCoin` was given (the coin of the
 * signal on screen). When several numbers are spoken the first price is the target.
 */
export function parsePriceAlertCommand(text: string, defaultCoin?: GlintCoin | null): ParsedPriceAlert | null {
  const normalized = normalize(text);
  if (!normalized) return null;
  const tokens = tokenize(normalized);
  const numbers = scanNumbers(tokens);
  if (!isAlertRequest(normalized, numbers) || numbers.length === 0) return null;

  const target = numbers[0];
  if (!Number.isFinite(target.value) || target.value <= 0) return null;
  const coin = spokenCoin(normalized) ?? defaultCoin ?? null;
  if (!coin) return null;
  return { coin, targetPx: target.value, direction: directionBefore(tokens, target.index) };
}

/** Direction for a "hits 1700" alert: target above the current mark -> ABOVE, else BELOW. */
export function inferDirection(targetPx: number, markPx: number): PriceAlertDirection {
  return targetPx > markPx ? 'ABOVE' : 'BELOW';
}

/* ------------------------------------------------------------------------ */
/* HUD lines                                                                */
/* ------------------------------------------------------------------------ */

function isPx(px: unknown): px is number {
  return typeof px === 'number' && Number.isFinite(px) && px > 0;
}

/** The target as the wearer set it ("$1,700", "$1,700.5", "$3.2"), never rounded to whole dollars. */
function fmtTarget(px: number): string {
  const text = px.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 8 });
  return `$${text === '0' ? Number(px.toPrecision(3)) : text}`;
}

/**
 * The mark next to a target. formatUsdPx rounds prices >= $1,000 to whole dollars, which would
 * print a $1,699.99 mark as the $1,700 target itself while the alert is still waiting. When the
 * rounded mark would read as equal to (or on the wrong side of) the target, decimals are added.
 */
function fmtMark(markPx: number, targetPx: number): string {
  const plain = formatUsdPx(markPx);
  if (plain === '$0') return `$${Number(markPx.toPrecision(3))}`;
  const side = Math.sign(markPx - targetPx);
  if (Math.sign(Number(plain.replace(/[$,]/g, '')) - targetPx) === side) return plain;
  for (const digits of [2, 4, 6, 8]) {
    if (Math.sign(Number(markPx.toFixed(digits)) - targetPx) !== side) continue;
    return `$${markPx.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  }
  return plain;
}

/** First candidate that fits the HUD line, ASCII only. */
function fit(candidates: readonly string[]): string {
  const ascii = candidates.map((c) => c.replace(/[^\x20-\x7E]/g, ''));
  return ascii.find((c) => c.length <= HUD_LINE_MAX) ?? ascii[ascii.length - 1].slice(0, HUD_LINE_MAX);
}

function baseLine(a: Pick<PriceAlert, 'coin' | 'targetPx' | 'direction'>): string {
  return `${a.coin} ${a.direction === 'ABOVE' ? 'above' : 'below'} ${fmtTarget(a.targetPx)}`;
}

/** "ETH above $1,700 (now $1,680)", or "ETH above $1,700" when there is no mark. <= 50 ASCII chars. */
export function priceAlertHudLine(a: Pick<PriceAlert, 'coin' | 'targetPx' | 'direction'>, markPx: number | null): string {
  const base = baseLine(a);
  return isPx(markPx) ? fit([`${base} (now ${fmtMark(markPx, a.targetPx)})`, base]) : fit([base]);
}

/** Was the condition already true at the mark the alert was created at? Then it never "crossed". */
function trueAtCreation(a: PriceAlert): boolean {
  if (!isPx(a.createdPx)) return false;
  return a.direction === 'ABOVE' ? a.createdPx >= a.targetPx : a.createdPx <= a.targetPx;
}

function eventHudLine(a: PriceAlert, markPx: number): string {
  const side = a.direction === 'ABOVE' ? 'above' : 'below';
  const head = `${a.coin} ${trueAtCreation(a) ? 'is' : 'crossed'} ${side} ${fmtTarget(a.targetPx)}`;
  return fit([`${head} | now ${fmtMark(markPx, a.targetPx)}`, head]);
}

/** The wearer cancelled an alert: a CANCELLED copy (the input is not changed). */
export function cancelPriceAlert(a: PriceAlert): PriceAlert {
  const base = baseLine(a);
  return { ...a, status: 'CANCELLED', hudLine: fit([`${base} (cancelled)`, base]) };
}

/* ------------------------------------------------------------------------ */
/* Evaluation                                                               */
/* ------------------------------------------------------------------------ */

/**
 * One tick over the alerts with the mids fetched on this tick (`mids[coin]`). Pure: every alert
 * in `next` is a new object, in the input order.
 *
 * - ACTIVE and `now >= expiresAt`            -> EXPIRED (checked first: an expired alert never fires)
 * - ACTIVE, ABOVE and mid >= target, or
 *   ACTIVE, BELOW and mid <= target          -> TRIGGERED with triggeredAt / triggeredPx, plus an event
 * - ACTIVE with a mid that does not trigger  -> stays ACTIVE, hudLine refreshed with that mid
 * - ACTIVE with no usable mid for its coin   -> stays ACTIVE, untouched
 * - any other status                         -> passed through unchanged
 */
export function evaluatePriceAlerts(
  alerts: readonly PriceAlert[],
  mids: Record<string, number>,
  now: number,
): { triggered: PriceAlertEvent[]; expired: PriceAlert[]; next: PriceAlert[] } {
  const triggered: PriceAlertEvent[] = [];
  const expired: PriceAlert[] = [];
  const next: PriceAlert[] = [];

  for (const alert of alerts) {
    if (alert.status !== 'ACTIVE') {
      next.push({ ...alert });
      continue;
    }
    const base = baseLine(alert);
    if (now >= alert.expiresAt) {
      const gone: PriceAlert = { ...alert, status: 'EXPIRED', hudLine: fit([`${base} (expired)`, base]) };
      expired.push(gone);
      next.push(gone);
      continue;
    }
    const mid = mids[alert.coin];
    if (!isPx(mid)) {
      next.push({ ...alert });
      continue;
    }
    const hit = alert.direction === 'ABOVE' ? mid >= alert.targetPx : mid <= alert.targetPx;
    if (!hit) {
      next.push({ ...alert, hudLine: priceAlertHudLine(alert, mid) });
      continue;
    }
    const done: PriceAlert = {
      ...alert,
      status: 'TRIGGERED',
      triggeredAt: now,
      triggeredPx: mid,
      hudLine: fit([`${base} (hit ${fmtMark(mid, alert.targetPx)})`, base]),
    };
    triggered.push({ alert: done, markPx: mid, at: now, hudLine: eventHudLine(alert, mid) });
    next.push(done);
  }
  return { triggered, expired, next };
}
