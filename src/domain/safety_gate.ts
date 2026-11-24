import type {
  HydratedSignal,
  PairingSession,
  SafetyCheckItem,
  SafetyGateEvaluation,
  SmartDraft,
} from '../types/glint.ts';

export interface SafetyBoundsConfig {
  maxNotionalUsd: number;
  maxLeverage: number;
  maxPriceDeviationPct: number;
  maxSlippageBps: number;
  replayCooldownMs: number;
}

export const DEFAULT_SAFETY_BOUNDS: SafetyBoundsConfig = {
  maxNotionalUsd: 500,
  maxLeverage: 3.0,
  maxPriceDeviationPct: 1.5,
  maxSlippageBps: 35,
  replayCooldownMs: 30_000,
};

/**
 * Pure, zero-LLM deterministic 8-check safety gate for Even G2 1-Tap dual-write actions.
 * Enforces strict testnet/paper execution boundaries, zero custody, notional & leverage caps,
 * and replay protection before any write reaches Hyperliquid Testnet or Telegram.
 */
export function evaluateSafetyGate(params: {
  hydrated: HydratedSignal;
  draft: SmartDraft;
  pairing: PairingSession;
  recentExecutionKeys?: Set<string>;
  bounds?: Partial<SafetyBoundsConfig>;
}): SafetyGateEvaluation {
  const startNs = typeof performance !== 'undefined' ? performance.now() : 0;
  const cfg: SafetyBoundsConfig = { ...DEFAULT_SAFETY_BOUNDS, ...params.bounds };
  const { hydrated, draft, pairing } = params;
  const order = draft.orderSpec;
  const checks: SafetyCheckItem[] = [];

  // 1. Venue must be strictly Testnet, Paper, Non-Custodial Gram DeepLink, or Telegram Only
  const allowedVenues = [
    'HYPERLIQUID_TESTNET',
    'POLYMARKET_PAPER',
    'GRAM_WALLET_TON',
    'TELEGRAM_ONLY',
  ];
  const venue = order?.venue ?? 'TELEGRAM_ONLY';
  const venueAllowed = allowedVenues.includes(venue);
  checks.push({
    id: 'VENUE_TESTNET_OR_PAPER_ONLY',
    name: 'Testnet / Non-Custodial Venue Only',
    passed: venueAllowed,
    detail: venueAllowed
      ? `Venue ${venue} is testnet/paper/non-custodial safe`
      : `Blocked unauthorized live custody venue ${venue}`,
  });

  // 2. Active 6-digit Telegram pairing session
  const pairingOk = Boolean(pairing.paired && /^\d{3}-\d{3}$/.test(pairing.code));
  checks.push({
    id: 'PAIRING_SESSION_ACTIVE',
    name: '6-Digit Telegram Pairing Session',
    passed: pairingOk,
    detail: pairingOk
      ? `Paired as ${pairing.telegramHandle} (${pairing.code})`
      : 'Unpaired session; complete 6-digit Telegram pairing first',
  });

  // 3. Max Notional Cap (<= $500 Testnet default)
  const notional = order?.notionalUsd ?? 0;
  const notionalOk = notional >= 0 && notional <= cfg.maxNotionalUsd;
  checks.push({
    id: 'MAX_NOTIONAL_CAP',
    name: `Max Notional <= $${cfg.maxNotionalUsd}`,
    passed: notionalOk,
    detail: notionalOk
      ? `$${notional.toFixed(0)} <= $${cfg.maxNotionalUsd} cap`
      : `$${notional.toFixed(0)} exceeds $${cfg.maxNotionalUsd} cap`,
  });

  // 4. Max Leverage Cap (<= 3.0x default)
  const leverage = order?.leverage ?? 1.0;
  const leverageOk = leverage >= 1.0 && leverage <= cfg.maxLeverage;
  checks.push({
    id: 'MAX_LEVERAGE_CAP',
    name: `Max Leverage <= ${cfg.maxLeverage.toFixed(1)}x`,
    passed: leverageOk,
    detail: leverageOk
      ? `${leverage.toFixed(1)}x <= ${cfg.maxLeverage.toFixed(1)}x cap`
      : `${leverage.toFixed(1)}x exceeds ${cfg.maxLeverage.toFixed(1)}x cap`,
  });

  // 5. Price Sanity Band (within ±1.5% of live Hyperliquid mark price)
  let priceBandOk = true;
  let priceBandDetail = 'No perp order leg attached';
  if (order && order.venue === 'HYPERLIQUID_TESTNET') {
    const refPx = hydrated.hyperliquid.markPx;
    const diffPct = refPx > 0 ? (Math.abs(order.limitPx - refPx) / refPx) * 100 : 100;
    priceBandOk = diffPxFinite(order.limitPx) && diffPct <= cfg.maxPriceDeviationPct;
    priceBandDetail = priceBandOk
      ? `Limit $${order.limitPx.toFixed(2)} within ${diffPct.toFixed(2)}% of mark $${refPx.toFixed(2)}`
      : `Limit $${order.limitPx.toFixed(2)} deviates ${diffPct.toFixed(2)}% from mark $${refPx.toFixed(2)}`;
  }
  checks.push({
    id: 'PRICE_SANITY_BAND',
    name: `Mark Price Band (±${cfg.maxPriceDeviationPct}%)`,
    passed: priceBandOk,
    detail: priceBandDetail,
  });

  // 6. Slippage Guard (<= 35 bps)
  const slippageBps = order?.estimatedSlippageBps ?? 0;
  const slippageOk = slippageBps >= 0 && slippageBps <= cfg.maxSlippageBps;
  checks.push({
    id: 'SLIPPAGE_GUARD',
    name: `Slippage Guard (<= ${cfg.maxSlippageBps} bps)`,
    passed: slippageOk,
    detail: slippageOk
      ? `${slippageBps} bps <= ${cfg.maxSlippageBps} bps limit`
      : `${slippageBps} bps exceeds ${cfg.maxSlippageBps} bps limit`,
  });

  // 7. Duplicate Replay Guard
  const replayKey = `${hydrated.signal.messageId}:${draft.id}:${draft.label}`;
  const isDuplicate = params.recentExecutionKeys?.has(replayKey) ?? false;
  checks.push({
    id: 'DUPLICATE_REPLAY_GUARD',
    name: 'Idempotent Signal Replay Guard',
    passed: !isDuplicate,
    detail: !isDuplicate
      ? `Key ${replayKey} is fresh`
      : `Blocked duplicate execution for ${replayKey}`,
  });

  // 8. Telegram Reply Payload Guard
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

  const failed = checks.find((c) => !c.passed);
  const elapsedUs =
    typeof performance !== 'undefined'
      ? Math.max(1, Math.round((performance.now() - startNs) * 1000))
      : 4;

  const hudSummaryLine = failed
    ? `RISK BLOCK: ${failed.id} (${failed.detail})`
    : `RISK PASS: 8/8 CHECKS | ${leverage.toFixed(1)}x <= ${cfg.maxLeverage.toFixed(1)}x | $${notional} TESTNET`;

  return {
    passed: !failed,
    rejectCode: failed ? failed.id : null,
    hudSummaryLine,
    checks,
    evaluatedAtUs: elapsedUs,
  };
}

function diffPxFinite(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}
