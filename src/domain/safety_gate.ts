import type {
  HydratedSignal,
  PairingSession,
  SafetyCheckItem,
  SafetyGateEvaluation,
  SmartDraft,
} from '../types/glint.ts';
import type { WalletPaymentCheck } from '../types/glint_plus.ts';

export interface SafetyBoundsConfig {
  maxNotionalUsd: number;
  maxLeverage: number;
  maxPriceDeviationPct: number;
  maxSlippageBps: number;
  replayCooldownMs: number;
  /** Hyperliquid's minimum order notional (entry orders below it are rejected by the exchange). */
  minHlNotionalUsd: number;
}

/** Hard ceilings for a one-tap wearable flow. User settings may only tighten these. */
export const DEFAULT_SAFETY_BOUNDS: SafetyBoundsConfig = {
  maxNotionalUsd: 500,
  maxLeverage: 3.0,
  maxPriceDeviationPct: 1.5,
  maxSlippageBps: 35,
  replayCooldownMs: 30_000,
  minHlNotionalUsd: 10,
};

/** A mark price the SERVER fetched itself from Hyperliquid testnet (never a client value). */
export interface ServerMark {
  coin: string;
  markPx: number;
  fetchedAt: number;
}

/**
 * Combines bounds so that the result is never looser than DEFAULT_SAFETY_BOUNDS:
 * every cap is min(hard ceiling, each provided override).
 */
export function tightenBounds(...overrides: Array<Partial<SafetyBoundsConfig> | undefined>): SafetyBoundsConfig {
  const out: SafetyBoundsConfig = { ...DEFAULT_SAFETY_BOUNDS };
  const capKeys = ['maxNotionalUsd', 'maxLeverage', 'maxPriceDeviationPct', 'maxSlippageBps'] as const;
  for (const o of overrides) {
    if (!o) continue;
    for (const k of capKeys) {
      const v = o[k];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.min(out[k], v);
    }
    if (typeof o.replayCooldownMs === 'number' && o.replayCooldownMs > out.replayCooldownMs) {
      out.replayCooldownMs = o.replayCooldownMs;
    }
  }
  return out;
}

/** Default replay key (client HUD compatible). The server passes its own `${signalId}:...` key. */
export function defaultReplayKey(hydrated: HydratedSignal, draft: SmartDraft): string {
  return `${hydrated.signal.messageId}:${draft.id}:${draft.label}`;
}

/**
 * Pure, zero-LLM deterministic safety gate for Even G2 one-tap actions.
 *
 * On the SERVER (`serverMark` given) the price band is checked against a mark price the server
 * fetched itself from Hyperliquid testnet; the draft itself must have been rebuilt server-side.
 * On the CLIENT (no `serverMark`) the evaluation is a preview only (`markSource: 'CLIENT_PREVIEW'`)
 * and the server re-runs every check before anything is sent.
 *
 * `bounds` may only tighten DEFAULT_SAFETY_BOUNDS (see {@link tightenBounds}).
 */
export function evaluateSafetyGate(params: {
  hydrated: HydratedSignal;
  draft: SmartDraft;
  pairing: PairingSession;
  recentExecutionKeys?: Set<string>;
  bounds?: Partial<SafetyBoundsConfig>;
  serverMark?: ServerMark | null;
  /** When true, a perp leg without a server mark fails (server mode). */
  requireServerMark?: boolean;
  replayKey?: string;
  now?: number;
  maxServerMarkAgeMs?: number;
  /**
   * Leverage of a position already open in the order's coin (0 / undefined when flat). A new entry
   * adds to that position at ITS leverage, so the cap is checked against max(order, open).
   * Defaults to hydrated.hyperliquid.openPosition when that context is for the order's coin.
   */
  openPositionLeverage?: number | null;
  /**
   * Trust Wallet payments only: the wearer's balance of the paid token on the paid chain, read by
   * the SERVER. Absent on the client (preview): the check then passes as "not checked".
   */
  walletPayment?: WalletPaymentCheck | null;
}): SafetyGateEvaluation {
  const startNs = typeof performance !== 'undefined' ? performance.now() : 0;
  const cfg: SafetyBoundsConfig = tightenBounds(params.bounds);
  const { hydrated, draft, pairing } = params;
  const order = draft.orderSpec;
  const checks: SafetyCheckItem[] = [];
  const isPerp = order?.venue === 'HYPERLIQUID_TESTNET';
  const isReduceOnly = Boolean(isPerp && order?.reduceOnly);

  // 1. Venue must be testnet, paper, a non-custodial wallet link, or Telegram only
  const allowedVenues = ['HYPERLIQUID_TESTNET', 'POLYMARKET_PAPER', 'GRAM_WALLET_TON', 'TRUST_WALLET', 'TELEGRAM_ONLY'];
  const venue = order?.venue ?? 'TELEGRAM_ONLY';
  const venueAllowed = allowedVenues.includes(venue);
  checks.push({
    id: 'VENUE_TESTNET_OR_PAPER_ONLY',
    name: 'Testnet / Non-Custodial Venue Only',
    passed: venueAllowed,
    detail: venueAllowed
      ? `Venue ${venue} is testnet/paper/non-custodial`
      : `Blocked unauthorized venue ${venue}`,
  });

  // 2. Active 6-digit Telegram pairing session
  const pairingOk = Boolean(pairing.paired && /^\d{3}-\d{3}$/.test(pairing.code));
  checks.push({
    id: 'PAIRING_SESSION_ACTIVE',
    name: '6-Digit Telegram Pairing Session',
    passed: pairingOk,
    detail: pairingOk
      ? `Paired as ${pairing.telegramHandle}${pairing.demo ? ' (DEMO session)' : ''}`
      : 'Unpaired; complete 6-digit Telegram pairing first',
  });

  // 3. Notional cap (opening risk). Reduce-only closes only lower risk, so the cap does not apply.
  const notional = order?.notionalUsd ?? 0;
  let notionalOk = Number.isFinite(notional) && notional >= 0 && notional <= cfg.maxNotionalUsd;
  let notionalDetail = notionalOk
    ? `$${notional.toFixed(0)} <= $${cfg.maxNotionalUsd} cap`
    : `$${Number.isFinite(notional) ? notional.toFixed(0) : '?'} exceeds $${cfg.maxNotionalUsd} cap`;
  if (isPerp && !isReduceOnly && notionalOk && notional < cfg.minHlNotionalUsd) {
    notionalOk = false;
    notionalDetail = `$${notional.toFixed(2)} below Hyperliquid $${cfg.minHlNotionalUsd} minimum`;
  }
  if (isReduceOnly) {
    notionalOk = Number.isFinite(notional) && notional >= 0;
    notionalDetail = 'Reduce-only close: lowers exposure, cap not applicable';
  }
  checks.push({
    id: 'MAX_NOTIONAL_CAP',
    name: `Max Notional <= $${cfg.maxNotionalUsd}`,
    passed: notionalOk,
    detail: notionalDetail,
  });

  // 4. Leverage cap
  const orderLeverage = order?.leverage ?? 1.0;
  const ctxPos = hydrated.hyperliquid.coin === order?.coin && hydrated.hyperliquid.openPosition.side !== 'FLAT'
    ? hydrated.hyperliquid.openPosition.leverage
    : 0;
  const openLev = isPerp ? Number(params.openPositionLeverage ?? ctxPos) || 0 : 0;
  const leverage = Math.max(orderLeverage, openLev);
  const leverageOk = isReduceOnly || (orderLeverage >= 1.0 && leverage <= cfg.maxLeverage);
  const openTag = openLev > orderLeverage ? ` (open ${order?.coin} position is ${openLev.toFixed(1)}x)` : '';
  checks.push({
    id: 'MAX_LEVERAGE_CAP',
    name: `Max Leverage <= ${cfg.maxLeverage.toFixed(1)}x`,
    passed: leverageOk,
    detail: isReduceOnly
      ? 'Reduce-only close: no new leverage'
      : leverageOk
        ? `${leverage.toFixed(1)}x <= ${cfg.maxLeverage.toFixed(1)}x cap${openTag}`
        : `${leverage.toFixed(1)}x exceeds ${cfg.maxLeverage.toFixed(1)}x cap${openTag}`,
  });

  // 5. Price band against the reference mark (server-fetched on the server)
  let priceBandOk = true;
  let priceBandDetail = 'No perp order leg attached';
  let referenceMarkPx: number | null = null;
  const serverMark = params.serverMark ?? null;
  const markSource: 'SERVER_LIVE' | 'CLIENT_PREVIEW' = serverMark ? 'SERVER_LIVE' : 'CLIENT_PREVIEW';
  if (order && isPerp) {
    const now = params.now ?? Date.now();
    const maxAge = params.maxServerMarkAgeMs ?? 15_000;
    if (serverMark && (serverMark.coin !== order.coin || !(serverMark.markPx > 0))) {
      priceBandOk = false;
      priceBandDetail = `Server mark is for ${serverMark.coin}, order is ${order.coin}`;
    } else if (serverMark && now - serverMark.fetchedAt > maxAge) {
      priceBandOk = false;
      priceBandDetail = `Server mark is stale (${Math.round((now - serverMark.fetchedAt) / 1000)}s old)`;
    } else if (!serverMark && params.requireServerMark) {
      priceBandOk = false;
      priceBandDetail = 'No server-fetched mark price; refusing to trust client prices';
    } else {
      const refPx = serverMark ? serverMark.markPx : hydrated.hyperliquid.markPx;
      referenceMarkPx = refPx > 0 ? refPx : null;
      const limitOk = Number.isFinite(order.limitPx) && order.limitPx > 0;
      const diffPct = refPx > 0 && limitOk ? (Math.abs(order.limitPx - refPx) / refPx) * 100 : Infinity;
      priceBandOk = limitOk && diffPct <= cfg.maxPriceDeviationPct;
      const src = serverMark ? 'server mark' : 'preview mark';
      priceBandDetail = !(refPx > 0)
        ? `No live mark price for ${order.coin}`
        : priceBandOk
          ? `Limit $${order.limitPx} within ${diffPct.toFixed(2)}% of ${src} $${refPx}`
          : `Limit $${limitOk ? order.limitPx : '?'} deviates ${Number.isFinite(diffPct) ? diffPct.toFixed(2) : '?'}% from ${src} $${refPx}`;
    }
  }
  checks.push({
    id: 'PRICE_SANITY_BAND',
    name: `Mark Price Band (+/-${cfg.maxPriceDeviationPct}%)`,
    passed: priceBandOk,
    detail: priceBandDetail,
  });

  // 6. Slippage guard
  const slippageBps = order?.estimatedSlippageBps ?? 0;
  const slippageOk = Number.isFinite(slippageBps) && slippageBps >= 0 && slippageBps <= cfg.maxSlippageBps;
  checks.push({
    id: 'SLIPPAGE_GUARD',
    name: `Slippage Guard (<= ${cfg.maxSlippageBps} bps)`,
    passed: slippageOk,
    detail: slippageOk
      ? `${slippageBps} bps <= ${cfg.maxSlippageBps} bps limit`
      : `${slippageBps} bps exceeds ${cfg.maxSlippageBps} bps limit`,
  });

  // 7. Automatic protection: every perp ENTRY must carry a stop-loss and take-profit
  let protectionOk = true;
  let protectionDetail = 'No perp entry (protection not required)';
  if (order && isPerp && !isReduceOnly) {
    const sl = order.stopLossPct;
    const tp = order.takeProfitPct;
    const slOk = typeof sl === 'number' && Number.isFinite(sl) && sl > 0 && sl < 100;
    const tpOk = typeof tp === 'number' && Number.isFinite(tp) && tp > 0;
    protectionOk = slOk && tpOk;
    protectionDetail = protectionOk
      ? `TP +${tp}% / SL -${sl}% attached`
      : `Missing ${slOk ? '' : 'stop-loss '}${tpOk ? '' : 'take-profit'}`.trim();
  }
  checks.push({
    id: 'PROTECTIVE_TPSL_ATTACHED',
    name: 'Auto Stop-Loss + Take-Profit',
    passed: protectionOk,
    detail: protectionDetail,
  });

  // 8. Duplicate replay guard
  const replayKey = params.replayKey ?? defaultReplayKey(hydrated, draft);
  const isDuplicate = params.recentExecutionKeys?.has(replayKey) ?? false;
  checks.push({
    id: 'DUPLICATE_REPLAY_GUARD',
    name: 'Idempotent Signal Replay Guard',
    passed: !isDuplicate,
    detail: !isDuplicate ? `Key ${replayKey} is fresh` : `Blocked duplicate execution for ${replayKey}`,
  });

  // 9. Telegram reply payload guard
  const replyLen = draft.telegramReplyText.trim().length;
  const replyOk = replyLen >= 2 && replyLen <= 280;
  checks.push({
    id: 'TELEGRAM_REPLY_SANITY',
    name: 'Telegram Reply Sanity (2-280 chars)',
    passed: replyOk,
    detail: replyOk
      ? `Reply (${replyLen} chars) ready for ${hydrated.signal.chatTitle}`
      : `Invalid Telegram reply length (${replyLen})`,
  });

  // 10. Wallet payments only (Trust Wallet links): the wearer's LIVE balance must cover the amount.
  //     Every other draft keeps exactly the nine checks above. An unknown balance passes and says
  //     why: the wallet itself refuses an overdraft, so the check only saves a pointless signature.
  if (order?.venue === 'TRUST_WALLET') {
    const w = params.walletPayment ?? null;
    let passed = true;
    let detail: string;
    if (!w) {
      detail = 'balance not checked: preview (the server reads the balance before sending)';
    } else if (w.balanceUnits === null) {
      detail = `balance not checked: ${w.unknownReason ?? 'balance unavailable'}`;
    } else if (w.balanceUnits < w.amountUnits) {
      passed = false;
      detail = `TRUST BALANCE ${w.balanceText ?? '?'} ${w.asset} < ${w.amountText} ${w.asset} on ${w.chainLabel}`;
    } else {
      detail = `Trust balance ${w.balanceText ?? '?'} ${w.asset} >= ${w.amountText} ${w.asset} on ${w.chainLabel}`;
    }
    checks.push({ id: 'WALLET_BALANCE_COVERS_PAYMENT', name: 'Wallet Balance Covers Payment', passed, detail });
  }

  const failed = checks.find((c) => !c.passed);
  const elapsedUs =
    typeof performance !== 'undefined' ? Math.max(1, Math.round((performance.now() - startNs) * 1000)) : 4;

  const n = checks.length;
  const sourceTag = isPerp ? (serverMark ? ' | SERVER MARK' : ' | PREVIEW') : '';
  const hudSummaryLine = failed
    ? `RISK BLOCK: ${failed.id} (${failed.detail})`
    : `RISK PASS: ${n}/${n} CHECKS | ${leverage.toFixed(1)}x <= ${cfg.maxLeverage.toFixed(1)}x | $${notional}${sourceTag}`;

  return {
    passed: !failed,
    rejectCode: failed ? failed.id : null,
    hudSummaryLine,
    checks,
    evaluatedAtUs: elapsedUs,
    markSource,
    referenceMarkPx,
  };
}
