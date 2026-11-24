import type { SmartDraft } from '../types/glint.ts';

/**
 * Deterministic fingerprint of what a draft DOES (not how it is worded).
 *
 * The glasses send the fingerprint of the draft the wearer confirmed. The server rebuilds the
 * draft from its own data and refuses with 409 DRAFT_CHANGED when the rebuilt draft's
 * fingerprint differs, e.g. "2. POLY PAPER" turned into "2. CLOSE 50%" because a position opened
 * in between. Prices are left out on purpose (they move every second and are re-checked by the
 * safety gate); a close's notional is left out because it follows the mark.
 */
export function draftFingerprint(d: Pick<SmartDraft, 'actionType' | 'orderSpec'>): string {
  const o = d.orderSpec;
  if (!o) return `${d.actionType}|TELEGRAM_ONLY`;
  const side = o.isBuy ? 'B' : 'S';
  if (d.actionType === 'HL_CLOSE_AND_TG_REPLY') {
    return `${d.actionType}|${o.venue}|${o.coin}|${side}|close=${o.closeFraction ?? 1}`;
  }
  const notional = Number.isFinite(o.notionalUsd) ? Math.round(o.notionalUsd * 100) / 100 : 'NaN';
  return `${d.actionType}|${o.venue}|${o.coin}|${side}|$${notional}|${o.leverage}x`;
}
