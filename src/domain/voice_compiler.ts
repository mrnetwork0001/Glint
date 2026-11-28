import type {
  GlintCoin,
  GramWalletContext,
  HyperliquidContext,
  PolymarketContext,
  SmartDraft,
  TelegramSignal,
} from '../types/glint.ts';

/**
 * Draft sizing / protection defaults. The server passes the user's (Mini App) risk limits and
 * order-protection settings; the client uses these defaults for its preview only.
 */
export interface DraftOptions {
  /** Default notional for one-tap entries (USD). */
  notionalUsd?: number;
  /** Leverage for entries (integer, isolated on HL). */
  leverage?: number;
  /** IOC slippage bound for entries and closes (bps). */
  slippageBps?: number;
  /** Automatic take-profit, % price move from mark. */
  takeProfitPct?: number;
  /** Automatic stop-loss, % price move from mark. */
  stopLossPct?: number;
  /** Max notional the user allows (voice amounts above it are kept so the gate can block them visibly). */
  maxNotionalUsd?: number;
  /**
   * Market context for other coins (voice "long SOL 200" on an ETH card). Without it, a draft for
   * another coin carries markPx 0 and the safety gate blocks it until the server prices it.
   */
  hlByCoin?: Partial<Record<GlintCoin, HyperliquidContext>>;
}

export const DEFAULT_DRAFT_OPTIONS = {
  notionalUsd: 250,
  leverage: 2,
  slippageBps: 25,
  takeProfitPct: 3,
  stopLossPct: 1.5,
} as const;

interface ResolvedDraftOptions {
  notionalUsd: number;
  leverage: number;
  slippageBps: number;
  takeProfitPct: number;
  stopLossPct: number;
  hlByCoin: Partial<Record<GlintCoin, HyperliquidContext>>;
}

function resolveOptions(opts: DraftOptions = {}): ResolvedDraftOptions {
  const pick = (v: number | undefined, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
  let notional = pick(opts.notionalUsd, DEFAULT_DRAFT_OPTIONS.notionalUsd);
  if (typeof opts.maxNotionalUsd === 'number' && opts.maxNotionalUsd > 0) notional = Math.min(notional, opts.maxNotionalUsd);
  return {
    notionalUsd: Math.floor(notional),
    leverage: Math.max(1, Math.floor(pick(opts.leverage, DEFAULT_DRAFT_OPTIONS.leverage))),
    slippageBps: Math.floor(pick(opts.slippageBps, DEFAULT_DRAFT_OPTIONS.slippageBps)),
    takeProfitPct: pick(opts.takeProfitPct, DEFAULT_DRAFT_OPTIONS.takeProfitPct),
    stopLossPct: pick(opts.stopLossPct, DEFAULT_DRAFT_OPTIONS.stopLossPct),
    hlByCoin: opts.hlByCoin ?? {},
  };
}

/** 5 significant figures, the precision Hyperliquid accepts for perp prices. */
function sig5(px: number): number {
  if (!(px > 0) || !Number.isFinite(px)) return 0;
  return Number(px.toPrecision(5));
}

function limitFromMark(markPx: number, isBuy: boolean, bps: number): number {
  return sig5(markPx * (1 + ((isBuy ? 1 : -1) * bps) / 10_000));
}

function fmtPx(px: number): string {
  if (!(px > 0)) return '--';
  return px >= 1000 ? px.toFixed(0) : px >= 10 ? px.toFixed(2) : px.toFixed(4);
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

function hasPosition(hl: HyperliquidContext): boolean {
  return hl.openPosition.side !== 'FLAT' && Math.abs(hl.openPosition.szi) > 0;
}

function isHlTradable(hl: HyperliquidContext): boolean {
  return hl.tradable !== false && hl.markPx > 0;
}

function isPolyLive(poly: PolymarketContext): boolean {
  return poly.liveSource && poly.yesPriceCents > 0;
}

function entryDraft(
  id: 1 | 2 | 3,
  hl: HyperliquidContext,
  coin: GlintCoin,
  isBuy: boolean,
  notional: number,
  o: ResolvedDraftOptions,
  source: SmartDraft['source'],
): SmartDraft {
  const side = isBuy ? 'LONG' : 'SHORT';
  const markPx = coin === hl.coin ? hl.markPx : (o.hlByCoin[coin]?.markPx ?? 0);
  const prefix = source === 'VOICE_STT' ? 'VOICE: ' : '';
  return {
    id,
    label: `${prefix}${side} $${notional} ${coin} (HL Testnet) + TG Reply`,
    hudLine:
      source === 'VOICE_STT'
        ? `VOICE: HL ${side} $${notional} ${coin} @ $${fmtPx(markPx)} TP+${o.takeProfitPct}% SL-${o.stopLossPct}%`
        : `${id}. HL TESTNET: ${side} $${notional} ${coin} @ $${fmtPx(markPx)} TP/SL + Reply`,
    actionType: 'HL_ORDER_AND_TG_REPLY',
    orderSpec: {
      venue: 'HYPERLIQUID_TESTNET',
      coin,
      isBuy,
      notionalUsd: notional,
      limitPx: limitFromMark(markPx, isBuy, o.slippageBps),
      markPx,
      leverage: o.leverage,
      reduceOnly: false,
      estimatedSlippageBps: o.slippageBps,
      takeProfitPct: o.takeProfitPct,
      stopLossPct: o.stopLossPct,
    },
    telegramReplyText: `Glint: going ${side} $${notional} ${coin}-PERP on Hyperliquid testnet (${o.leverage}x, TP +${o.takeProfitPct}% / SL -${o.stopLossPct}%)`,
    source,
  };
}

function closeDraft(
  id: 1 | 2 | 3,
  hl: HyperliquidContext,
  fraction: number,
  o: ResolvedDraftOptions,
  source: SmartDraft['source'],
): SmartDraft {
  const pos = hl.openPosition;
  const closeIsBuy = pos.side === 'SHORT';
  const notional = Math.round(Math.abs(pos.szi) * hl.markPx * fraction);
  const pct = Math.round(fraction * 100);
  const pnl = Math.round(pos.unrealizedPnl * fraction);
  const pnlTxt = `${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl)}`;
  const prefix = source === 'VOICE_STT' ? 'VOICE: ' : '';
  return {
    id,
    label: `${prefix}Close ${pct}% ${hl.coin} (${pnlTxt}) + TG Reply`,
    hudLine:
      source === 'VOICE_STT'
        ? `VOICE: Close ${pct}% ${hl.coin} (${pnlTxt}) @ $${fmtPx(hl.markPx)} + Reply`
        : `${id}. HL TESTNET: Close ${pct}% ${hl.coin} (${pnlTxt}) + Reply`,
    actionType: 'HL_CLOSE_AND_TG_REPLY',
    orderSpec: {
      venue: 'HYPERLIQUID_TESTNET',
      coin: hl.coin,
      isBuy: closeIsBuy,
      notionalUsd: notional,
      limitPx: limitFromMark(hl.markPx, closeIsBuy, o.slippageBps),
      markPx: hl.markPx,
      leverage: pos.leverage || 1,
      reduceOnly: true,
      estimatedSlippageBps: o.slippageBps,
      closeFraction: fraction,
    },
    telegramReplyText: `Glint: closing ${pct}% of my ${hl.coin} position on Hyperliquid testnet`,
    source,
  };
}

/** True when the market question is phrased bearishly ("dip to", "below", "fall under"...). */
export function isBearishQuestion(question: string): boolean {
  return /\b(dip|dips|below|fall|falls|drop|drops|under|crash|crashes|lower|down)\b/i.test(question);
}

/**
 * Picks the Polymarket side that AGREES with the signal: a bullish signal buys YES on a bullish
 * question and NO on a bearish one ("Will ETH dip to $1,500?"), and vice versa.
 */
export function polyNoMatchesSignal(question: string, isBull: boolean): boolean {
  return isBearishQuestion(question) === isBull;
}

function polyDraft(
  id: 1 | 2 | 3,
  hl: HyperliquidContext,
  poly: PolymarketContext,
  isNo: boolean,
  notional: number,
  source: SmartDraft['source'],
): SmartDraft {
  const cents = Math.round((isNo ? 100 - poly.yesPriceCents : poly.yesPriceCents) * 10) / 10;
  const side = isNo ? 'NO' : 'YES';
  const prefix = source === 'VOICE_STT' ? 'VOICE: ' : '';
  return {
    id,
    label: `${prefix}Polymarket PAPER ${side} $${notional} + TG Reply`,
    hudLine: `${source === 'VOICE_STT' ? 'VOICE' : `${id}.`} POLY PAPER: $${notional} ${side} @ ${cents}c + Reply`,
    actionType: 'POLY_PAPER_AND_TG_REPLY',
    orderSpec: {
      venue: 'POLYMARKET_PAPER',
      coin: hl.coin,
      isBuy: !isNo,
      notionalUsd: notional,
      limitPx: cents / 100,
      markPx: cents / 100,
      leverage: 1.0,
      reduceOnly: false,
      estimatedSlippageBps: 0,
    },
    telegramReplyText: clip(`Glint paper trade (not a real bet): $${notional} ${side} on "${poly.question}" @ ${cents}c`, 280),
    source,
  };
}

function gramDraft(id: 1 | 2 | 3, gram: GramWalletContext, amount: number, source: SmartDraft['source']): SmartDraft {
  // A Trust Wallet card has no TON link: its payment is always the Trust Wallet one.
  if (gram.trust) return trustDraft(id, gram, Number.isFinite(amount) && amount > 0 ? String(amount) : trustAmountText(gram), source);
  const asset = gram.asset ?? 'USDT';
  const needsAddr = gram.linkStatus === 'NO_RECIPIENT' ? ' (no wallet addr)' : '';
  const prefix = source === 'VOICE_STT' ? 'VOICE: ' : '';
  return {
    id,
    label: gram.paper ? `${prefix}TON payment ${amount} ${asset} (paper) + TG Reply` : `${prefix}TON wallet link ${amount} ${asset} + TG Reply`,
    hudLine: `${source === 'VOICE_STT' ? 'VOICE' : `${id}.`} TON PAY: ${amount} ${asset} ${gram.paper ? 'paper' : 'wallet link'}${needsAddr} + Reply`,
    actionType: 'GRAM_TRANSFER_AND_TG_REPLY',
    orderSpec: {
      venue: 'GRAM_WALLET_TON',
      coin: 'TON',
      isBuy: true,
      notionalUsd: amount,
      limitPx: 1.0,
      markPx: 1.0,
      leverage: 1.0,
      reduceOnly: false,
      estimatedSlippageBps: 0,
      ...(gram.paper ? { paper: true } : {}),
    },
    // On paper nothing is signed or sent, so the group reply must not say a transfer is under way.
    telegramReplyText: gram.paper
      ? `Glint paper payment (not a real transfer): ${amount} ${asset} logged`
      : `Glint: settling ${amount} ${asset} via TON wallet link (signing on my phone)`,
    source,
  };
}

/**
 * Trust Wallet payment draft. Everything it pays (chain, token, recipient) comes from the card's
 * server-built context; only the amount can come from the wearer's sentence.
 */
function trustDraft(id: 1 | 2 | 3, gram: GramWalletContext, amountText: string, source: SmartDraft['source']): SmartDraft {
  const t = gram.trust!;
  const amount = Number(amountText);
  const pfx = source === 'VOICE_STT' ? 'VOICE:' : `${id}.`;
  const to = t.recipientAddress ? `${t.recipientAddress.slice(0, 6)}...${t.recipientAddress.slice(-4)}` : null;
  const candidates = to
    ? [
        `${pfx} PAY ${amountText} ${t.asset} (${t.chainShort}) to ${to} ${gram.paper ? 'paper' : 'via Trust'}`,
        `${pfx} PAY ${amountText} ${t.asset} (${t.chainShort}) to ${to}`,
        `${pfx} TRUST PAY ${amountText} ${t.asset} (${t.chainShort})`,
      ]
    : [`${pfx} TRUST PAY ${amountText} ${t.asset} (${t.chainShort}) (no wallet addr)`, `${pfx} TRUST PAY ${amountText} ${t.asset} (no addr)`];
  return {
    id,
    label: `${source === 'VOICE_STT' ? 'VOICE: ' : ''}Trust Wallet ${gram.paper ? 'payment (paper)' : 'link'} ${amountText} ${t.asset} on ${t.chainLabel} + TG Reply`,
    hudLine: candidates.find((c) => c.length <= 50) ?? candidates[candidates.length - 1].slice(0, 50),
    actionType: 'GRAM_TRANSFER_AND_TG_REPLY',
    orderSpec: {
      venue: 'TRUST_WALLET',
      coin: 'ETH',
      isBuy: true,
      notionalUsd: Number.isFinite(amount) ? amount : 0,
      limitPx: 1.0,
      markPx: 1.0,
      leverage: 1.0,
      reduceOnly: false,
      estimatedSlippageBps: 0,
      payment: { chain: t.chain, chainLabel: t.chainLabel, asset: t.asset, amount: amountText, recipient: t.recipientAddress, recipientSource: t.recipientSource },
      ...(gram.paper ? { paper: true } : {}),
    },
    telegramReplyText: gram.paper
      ? `Glint paper payment (not a real transfer): ${amountText} ${t.asset} on ${t.chainLabel} logged`
      : `Glint: settling ${amountText} ${t.asset} on ${t.chainLabel} via a Trust Wallet link (signing on my phone)`,
    source,
  };
}

/** Amount text of a Trust card: the link's own text, else the context number. */
function trustAmountText(gram: GramWalletContext): string {
  return gram.trust?.amount || String(gram.suggestedUsdt);
}

/** "pay 50 usdc", "send 0.05 eth": the first plain decimal number in the sentence, as text. */
function spokenAmountText(clean: string): string | null {
  const m = clean.replace(/,/g, '').match(/(?<![\d.])(\d{1,9}(?:\.\d{1,18})?)(?![\d.])/);
  if (!m || !(Number(m[1]) > 0)) return null;
  return m[1].includes('.') ? m[1].replace(/0+$/, '').replace(/\.$/, '') : m[1];
}

function replyDraft(id: 1 | 2 | 3, label: string, hudLine: string, text: string, source: SmartDraft['source']): SmartDraft {
  return { id, label, hudLine, actionType: 'TG_REPLY_ONLY', telegramReplyText: clip(text, 280), source };
}

/**
 * Generates 3 context-aware Smart Drafts for silent ring/temple selection.
 * Drafts only describe intent; the server rebuilds them from its own data before executing.
 */
export function buildSmartDraftsForSignal(
  signal: TelegramSignal,
  hl: HyperliquidContext,
  poly: PolymarketContext,
  gram: GramWalletContext,
  options: DraftOptions = {},
): SmartDraft[] {
  const o = resolveOptions(options);
  const isBull = signal.detectedDirection !== 'SHORT';

  // Draft 1: Hyperliquid testnet entry with automatic TP/SL (or a watch reply if not tradable)
  const draft1: SmartDraft = isHlTradable(hl)
    ? entryDraft(1, hl, hl.coin, isBull, o.notionalUsd, o, 'AI_PRESET')
    : replyDraft(
        1,
        `TG Reply: watching ${hl.coin} (not tradable on HL testnet)`,
        `1. TG REPLY: "Watching ${hl.coin}" (no HL testnet market)`,
        `Watching ${hl.coin} here - thanks ${signal.senderHandle}`,
        'AI_PRESET',
      );

  // Draft 2: close 50% of an open position, else a Polymarket paper trade, else a reply
  const draft2: SmartDraft = hasPosition(hl) && hl.markPx > 0
    ? closeDraft(2, hl, 0.5, o, 'AI_PRESET')
    : isPolyLive(poly)
      ? polyDraft(2, hl, poly, polyNoMatchesSignal(poly.question, isBull), 100, 'AI_PRESET')
      : replyDraft(
          2,
          `TG Reply: "Passing on ${hl.coin} for now"`,
          `2. TG REPLY: "Passing on ${hl.coin} for now"`,
          `Passing on ${hl.coin} for now - will revisit (odds N/A)`,
          'AI_PRESET',
        );

  // Draft 3: TON wallet settlement link when the message asks for a payment, else a reply
  // A Trust Wallet payment card always offers its link (the server only builds `trust` for one).
  const isTrustSignal = Boolean(gram.trust) && gram.linkStatus !== 'NO_INVOICE';
  const isGramSignal = gram.linkStatus !== 'NO_INVOICE' && (signal.detectedTicker === 'TON' || /invoice|settle|usdt|gram|pay/i.test(signal.rawText));
  const draft3: SmartDraft = isTrustSignal
    ? trustDraft(3, gram, trustAmountText(gram), 'AI_PRESET')
    : isGramSignal
    ? gramDraft(3, gram, gram.suggestedUsdt, 'AI_PRESET')
    : replyDraft(
        3,
        `TG Reply Only: "Watching ${hl.coin} @ $${fmtPx(hl.markPx)} first"`,
        `3. TG REPLY: "Watching ${hl.coin} @ $${fmtPx(hl.markPx)} key level"`,
        `Copy ${signal.senderHandle} - watching ${hl.coin} around $${fmtPx(hl.markPx)}${isPolyLive(poly) ? ` (${poly.yesPriceCents}c Polymarket odds)` : ''} before sizing up.`,
        'AI_PRESET',
      );

  return [draft1, draft2, draft3];
}

/** Coin named in a transcript, or null. */
export function spokenCoin(transcript: string): GlintCoin | null {
  if (/\b(eth|ether|ethereum)\b/i.test(transcript)) return 'ETH';
  if (/\b(sol|solana)\b/i.test(transcript)) return 'SOL';
  if (/\b(btc|bitcoin)\b/i.test(transcript)) return 'BTC';
  if (/\b(ton|toncoin)\b/i.test(transcript)) return 'TON';
  return null;
}

/**
 * Compiles a short spoken transcript ("Long ETH 250", "Short SOL 200", "Close half",
 * "Bet 100 Yes", "Reply I am in") into one deterministic SmartDraft for the safety gate.
 */
export function compileVoiceCommand(
  rawTranscript: string,
  signal: TelegramSignal,
  hl: HyperliquidContext,
  poly: PolymarketContext,
  gram: GramWalletContext,
  options: DraftOptions = {},
): SmartDraft {
  const o = resolveOptions(options);
  const clean = rawTranscript.trim();
  const lower = clean.toLowerCase();

  // Any length (commas dropped): "long eth 250000" must reach the gate as $250,000 and be blocked
  // by the notional cap, never shrink to the default size.
  const numMatch = clean.replace(/,/g, '').match(/\b(\d+)\b/);
  const spokenAmount = numMatch ? Number(numMatch[1]) : o.notionalUsd;
  const coin: GlintCoin = spokenCoin(clean) ?? hl.coin;

  // Case 0: Pure Telegram reply ("reply ...", "tell him ..."). Checked FIRST: the words after an
  // explicit reply verb are message text, so "reply no thanks, I will close if it breaks" must
  // never compile to a close order or a paper bet.
  if (/^(reply|tell|say|message)\b/i.test(clean)) {
    const msgBody =
      clean.replace(/^(reply|tell(\s+him|\s+her|\s+them)?|say|message)\s*:?\s*/i, '').trim() || 'Copy that.';
    return replyDraft(1, `VOICE TG Reply: "${clip(msgBody, 60)}"`, `VOICE TG REPLY: "${clip(msgBody, 50)}"`, msgBody, 'VOICE_STT');
  }

  // Case 1: Close ("close half", "close", "exit", "trim")
  if (/\b(close|exit|trim|flatten)\b/.test(lower)) {
    const fraction = /\b(half|50|trim)\b/.test(lower) ? 0.5 : 1;
    const ctx = coin === hl.coin ? hl : o.hlByCoin[coin];
    if (ctx) return closeDraft(1, ctx, fraction, o, 'VOICE_STT');
    return closeDraft(
      1,
      { ...hl, coin, markPx: 0, openPosition: { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 1, side: 'FLAT' } },
      fraction,
      o,
      'VOICE_STT',
    );
  }

  // Case 2: Polymarket paper ("bet 100 yes", "polymarket no 150")
  if (/\b(bet|poly|polymarket|odds|yes|no)\b/.test(lower) && !/\b(long|short)\b/.test(lower)) {
    return polyDraft(1, hl, poly, /\bno\b/.test(lower), spokenAmount, 'VOICE_STT');
  }

  // Case 3a: on a Trust Wallet payment card, "pay 50 usdc on arbitrum" / "send 0.05 eth" / "settle"
  // is that card's payment (its chain, token and recipient), with the spoken amount if one was said.
  if (gram.trust && gram.linkStatus !== 'NO_INVOICE' && /\b(pay|send|transfer|settle|usdc|usdt)\b/.test(lower)) {
    return trustDraft(1, gram, spokenAmountText(clean) ?? trustAmountText(gram), 'VOICE_STT');
  }

  // Case 3: TON wallet transfer ("send 100 usdt", "pay 150", "settle")
  if (/\b(gram|pay|send|transfer|usdt|settle)\b/.test(lower)) {
    return gramDraft(1, gram, numMatch ? spokenAmount : gram.suggestedUsdt, 'VOICE_STT');
  }

  // Case 4: Directional perp entry ("long eth 250", "short sol 200", "buy 300")
  const isShort = /\b(short|sell|hedge)\b/.test(lower);
  return entryDraft(1, hl, coin, !isShort, spokenAmount, o, 'VOICE_STT');
}

/** Reduce-only close draft (used by the position guardian / manual close). */
export function buildCloseDraft(
  hl: HyperliquidContext,
  fraction: number,
  options: DraftOptions = {},
  source: SmartDraft['source'] = 'AI_PRESET',
): SmartDraft {
  return closeDraft(1, hl, fraction, resolveOptions(options), source);
}
