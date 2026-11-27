/**
 * Pure noise filter: decides what deserves a slot on the 576x288 G2 HUD.
 *
 * Rule (deterministic, explainable):
 *   HUD    if the message is a payment/invoice request ("settle 180 USDT", or an EVM one for
 *          Trust Wallet: "send 50 USDC on Arbitrum to 0x..."), OR
 *          it names a supported ticker AND has (a clear LONG/SHORT direction
 *          OR urgency words OR a price level).
 *   DIGEST otherwise (chatter, questions without a ticker, GMs, links...).
 *
 * The score is for ranking and display only; the decision follows the rule
 * above so it can be explained in one line on the glasses.
 */

import { parseSignal, type ParsedSignal, type SignalTicker } from './signal_parser.ts';
import { detectInvoiceRequest, type InvoiceRequest } from './ton_links.ts';
import { detectTrustPayment, type TrustPaymentRequest } from './trust_links.ts';

export type NoiseDecision = 'HUD' | 'DIGEST';

export interface NoiseFilterResult {
  decision: NoiseDecision;
  /** 0..100, higher = more actionable. */
  score: number;
  /** Short machine-readable reasons, e.g. ["ticker:ETH", "direction:LONG", "price:3460"]. */
  reasons: string[];
  parsed: ParsedSignal;
  invoice: InvoiceRequest | null;
  /** An EVM payment request (an EVM address or chain was named): drives the Trust Wallet draft. */
  trustPayment: TrustPaymentRequest | null;
}

export const SCORE_WEIGHTS = {
  ticker: 25,
  direction: 30,
  urgencyEach: 10,
  urgencyMax: 20,
  priceLevel: 15,
  invoice: 60,
} as const;

/** Scores one message. Pass a pre-parsed signal to avoid parsing twice. */
export function scoreMessage(text: string, parsed: ParsedSignal = parseSignal(text)): NoiseFilterResult {
  const reasons: string[] = [];
  let score = 0;

  const invoice = detectInvoiceRequest(text);
  const trustPayment = detectTrustPayment(text);
  if (trustPayment) {
    score += SCORE_WEIGHTS.invoice;
    reasons.push(`invoice:${trustPayment.amountText} ${trustPayment.asset} ${trustPayment.chain}`);
  } else if (invoice) {
    score += SCORE_WEIGHTS.invoice;
    reasons.push(`invoice:${invoice.amountText} ${invoice.asset}`);
  }

  const hasTicker = parsed.ticker !== null;
  if (hasTicker) {
    score += SCORE_WEIGHTS.ticker;
    reasons.push(`ticker:${parsed.ticker}`);
  } else {
    reasons.push('no-ticker');
  }

  const hasDirection = parsed.direction !== 'NEUTRAL';
  if (hasDirection) {
    score += SCORE_WEIGHTS.direction;
    reasons.push(`direction:${parsed.direction}`);
  }

  const hasUrgency = parsed.urgencyWords.length > 0;
  if (hasUrgency) {
    score += Math.min(SCORE_WEIGHTS.urgencyMax, parsed.urgencyWords.length * SCORE_WEIGHTS.urgencyEach);
    reasons.push(`urgency:${parsed.urgencyWords.join(',')}`);
  }

  const hasPrice = parsed.priceLevels.length > 0;
  if (hasPrice) {
    score += SCORE_WEIGHTS.priceLevel;
    reasons.push(`price:${parsed.priceLevels.join(',')}`);
  }

  const actionableSignal = hasTicker && (hasDirection || hasUrgency || hasPrice);
  if (hasTicker && !actionableSignal) reasons.push('no-direction-urgency-or-level');

  return {
    decision: invoice || trustPayment || actionableSignal ? 'HUD' : 'DIGEST',
    score: Math.min(100, score),
    reasons,
    parsed,
    invoice,
    trustPayment,
  };
}

/* ------------------------------------------------------------------------ */
/* Digest                                                                   */
/* ------------------------------------------------------------------------ */

export interface DigestItem {
  chatId: string;
  chatTitle: string;
  text: string;
  /** Unix ms. */
  timestamp: number;
  /** Optional pre-computed ticker; parsed from text when omitted. */
  ticker?: SignalTicker | null;
}

export interface TickerCount {
  ticker: SignalTicker;
  count: number;
}

export interface ChatDigest {
  chatId: string;
  chatTitle: string;
  count: number;
  /** Tickers mentioned in digest messages, most frequent first (max 3). */
  topTickers: TickerCount[];
  firstAt: number;
  latestAt: number;
  /** One HUD-ready line, e.g. "Daos Hub: 12 msgs | ETH x4, SOL x2". */
  hudLine: string;
}

export interface DigestSummary {
  totalCount: number;
  chats: ChatDigest[];
}

const MAX_HUD_LINE = 74;

function chatHudLine(title: string, count: number, top: TickerCount[]): string {
  const tickers = top.length ? ` | ${top.map((t) => `${t.ticker} x${t.count}`).join(', ')}` : '';
  const tail = `: ${count} msg${count === 1 ? '' : 's'}${tickers}`;
  const room = Math.max(4, MAX_HUD_LINE - tail.length);
  const name = title.length > room ? `${title.slice(0, room - 3).trimEnd()}...` : title;
  return `${name}${tail}`;
}

/**
 * Groups digest messages per chat with counts and top tickers. Chats are
 * ordered by most recent activity first.
 */
export function summarizeDigest(items: readonly DigestItem[]): DigestSummary {
  const byChat = new Map<string, { title: string; items: DigestItem[]; tickers: Map<SignalTicker, number> }>();
  for (const item of items) {
    let entry = byChat.get(item.chatId);
    if (!entry) {
      entry = { title: item.chatTitle, items: [], tickers: new Map() };
      byChat.set(item.chatId, entry);
    }
    entry.items.push(item);
    const tickers =
      item.ticker !== undefined ? (item.ticker ? [item.ticker] : []) : parseSignal(item.text).tickers;
    for (const t of tickers) entry.tickers.set(t, (entry.tickers.get(t) ?? 0) + 1);
  }

  const chats: ChatDigest[] = [...byChat.entries()].map(([chatId, e]) => {
    const times = e.items.map((i) => i.timestamp);
    const topTickers = [...e.tickers.entries()]
      .map(([ticker, count]) => ({ ticker, count }))
      .sort((a, b) => b.count - a.count || a.ticker.localeCompare(b.ticker))
      .slice(0, 3);
    return {
      chatId,
      chatTitle: e.title,
      count: e.items.length,
      topTickers,
      firstAt: Math.min(...times),
      latestAt: Math.max(...times),
      hudLine: chatHudLine(e.title, e.items.length, topTickers),
    };
  });
  chats.sort((a, b) => b.latestAt - a.latestAt);
  return { totalCount: items.length, chats };
}

/**
 * Immutable append with a size cap (oldest dropped first), so the server can
 * keep a bounded digest buffer: `digest = appendDigest(digest, item)`.
 */
export function appendDigest(
  buffer: readonly DigestItem[],
  item: DigestItem,
  maxItems = 500,
): DigestItem[] {
  const next = [...buffer, item];
  return next.length > maxItems ? next.slice(next.length - maxItems) : next;
}
