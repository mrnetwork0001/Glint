/**
 * Busy mode: pure rules (no I/O, browser-safe). The state lives on the glasses client.
 *
 * While busy, only urgent things may take the display:
 *   - guardian alerts that can cost the position: LIQ_NEAR (any severity) and PNL_STOP;
 *   - receipts whose protection failed (the entry filled but its TP/SL legs were rejected).
 * Everything else (new signals, PNL_TP alerts, price alerts) is held and counted, then
 * summarizeHeld builds the "WHILE YOU WERE BUSY" lines from exactly what was held. Nothing is
 * dropped silently: the first line always carries the full counts.
 */
import type { ExecutionStatus, HydratedSignal } from '../types/glint.ts';
import type { BusyState, HeldSummary, PriceAlertEvent } from '../types/glint_plus.ts';
import { formatSignedUsd, formatUsdPx, HUD_LINE_MAX, type GuardianAlert } from './position_guardian.ts';

/** HeldSummary.hudLines never has more lines than this (1 totals line + the newest items). */
export const HELD_SUMMARY_MAX_LINES = 4;

export const BUSY_OFF: BusyState = Object.freeze({ enabled: false, since: null, until: null });

/** LIQ_NEAR (any severity) and PNL_STOP interrupt busy mode; PNL_TP (good news) can wait. */
export function isUrgentAlert(a: Pick<GuardianAlert, 'kind' | 'severity'>): boolean {
  return a.kind === 'LIQ_NEAR' || a.kind === 'PNL_STOP';
}

/** A receipt interrupts busy mode only when the position was left without its TP/SL protection. */
export function isUrgentReceipt(status: ExecutionStatus): boolean {
  return status === 'PROTECTION_FAILED' || status === 'PROTECTION_FAILED_CLOSED';
}

/** True only when busy mode is on and its auto-off time has been reached. */
export function busyExpired(b: BusyState, now: number): boolean {
  return b.enabled && b.until !== null && now >= b.until;
}

/** Busy from `now`; auto-off after `minutes`, or until turned off when minutes is null / not > 0. */
export function startBusy(now: number, minutes: number | null): BusyState {
  const timed = typeof minutes === 'number' && Number.isFinite(minutes) && minutes > 0;
  return { enabled: true, since: now, until: timed ? now + Math.round(minutes * 60_000) : null };
}

/* ------------------------------------------------------------------------ */
/* Catch-up summary                                                         */
/* ------------------------------------------------------------------------ */

/** Printable ASCII only: common typographic characters are mapped, the rest (emoji, ...) dropped. */
function toAscii(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hudLine(text: string): string {
  const ascii = toAscii(text);
  return ascii.length <= HUD_LINE_MAX ? ascii : `${ascii.slice(0, HUD_LINE_MAX - 3).trimEnd()}...`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** "ETH LONG @MacroDesk: breakout above 1.7k" (direction is omitted for a NEUTRAL message). */
function signalLine(h: HydratedSignal): string {
  const s = h.signal;
  const head = s.detectedDirection === 'NEUTRAL' ? s.detectedTicker : `${s.detectedTicker} ${s.detectedDirection}`;
  const text = toAscii(s.distilledText || s.rawText || '');
  const sender = toAscii(s.senderHandle || '');
  return [sender ? `${head} ${sender}` : head, text].filter(Boolean).join(': ');
}

/** "SOL profit level hit (+$152)". The alert's own hudLine says "TAP CLOSE", which is wrong in a summary. */
function alertLine(a: GuardianAlert): string {
  const coin = a.suggestedAction.coin;
  if (a.kind === 'LIQ_NEAR') {
    return Number.isFinite(a.value) ? `${coin} near liquidation (${Math.max(0, a.value).toFixed(1)}% away)` : `${coin} near liquidation`;
  }
  const label = a.kind === 'PNL_TP' ? 'profit level hit' : 'stop level hit';
  return Number.isFinite(a.value) ? `${coin} ${label} (${formatSignedUsd(a.value)})` : `${coin} ${label}`;
}

/** "ETH crossed above $1,700": the event line without its "| now $..." part, which is stale by now. */
function priceAlertLine(e: PriceAlertEvent): string {
  const head = (e.hudLine || '').split(' | ')[0].trim();
  if (head) return head;
  return `${e.alert.coin} crossed ${e.alert.direction === 'ABOVE' ? 'above' : 'below'} ${formatUsdPx(e.alert.targetPx)}`;
}

function time(at: unknown): number {
  return typeof at === 'number' && Number.isFinite(at) ? at : 0;
}

/**
 * What was held while busy: the counts, plus up to 4 HUD lines (<= 50 ASCII chars each). Line 1
 * is the totals ("3 signals | 1 alert | 1 price alert"), then the newest held items, newest first.
 */
export function summarizeHeld(input: {
  signals: HydratedSignal[];
  alerts: GuardianAlert[];
  priceAlerts: PriceAlertEvent[];
}): HeldSummary {
  const signals = input.signals ?? [];
  const alerts = input.alerts ?? [];
  const priceAlerts = input.priceAlerts ?? [];
  const counts = { signals: signals.length, alerts: alerts.length, priceAlerts: priceAlerts.length };

  if (counts.signals + counts.alerts + counts.priceAlerts === 0) {
    return { ...counts, hudLines: ['Nothing was held'] };
  }

  const totals = [
    counts.signals > 0 ? count(counts.signals, 'signal') : '',
    counts.alerts > 0 ? count(counts.alerts, 'alert') : '',
    counts.priceAlerts > 0 ? count(counts.priceAlerts, 'price alert') : '',
  ]
    .filter(Boolean)
    .join(' | ');

  const items = [
    ...signals.map((h) => ({ at: time(h.signal.timestamp), line: signalLine(h) })),
    ...alerts.map((a) => ({ at: time(a.at), line: alertLine(a) })),
    ...priceAlerts.map((e) => ({ at: time(e.at), line: priceAlertLine(e) })),
  ].sort((a, b) => b.at - a.at);

  return {
    ...counts,
    hudLines: [totals, ...items.slice(0, HELD_SUMMARY_MAX_LINES - 1).map((i) => i.line)].map(hudLine),
  };
}
