/**
 * Position guardian — pure alert logic (no I/O).
 *
 * The server polls Hyperliquid testnet `clearinghouseState` for the paired
 * wallet, feeds each position here, and pushes any returned alert to the HUD.
 * The wearer can close the position with one tap via `suggestedAction`.
 *
 * Alert kinds (priority order when several apply at once):
 *   LIQ_NEAR  mark price within `liqDistancePct` % of the liquidation price
 *   PNL_STOP  unrealized PnL <= -pnlStopUsd
 *   PNL_TP    unrealized PnL >= pnlTakeProfitUsd
 *
 * Anti-spam rules per kind:
 *   - fires once when the condition first becomes true;
 *   - while it stays true it re-fires only after `cooldownMs`, or immediately
 *     if it got materially worse (liq distance dropped by `liqWorsenStepPct`
 *     points, or loss grew by `pnlWorsenUsd`);
 *   - it re-arms only after recovering past a hysteresis band, so a price
 *     hovering on the threshold does not flap.
 */

export type PositionSide = 'LONG' | 'SHORT';
export type GuardianAlertKind = 'LIQ_NEAR' | 'PNL_STOP' | 'PNL_TP';
export type GuardianSeverity = 'INFO' | 'WARN' | 'CRITICAL';

export interface GuardianPosition {
  coin: string;
  side: PositionSide;
  /** Signed size in coin units (negative = short). */
  szi: number;
  entryPx: number;
  markPx: number;
  /** Null when Hyperliquid reports no liquidation price (e.g. ample cross margin). */
  liquidationPx: number | null;
  unrealizedPnl: number;
  accountValue: number;
}

export interface GuardianThresholds {
  /** Alert when mark is within this % of liquidation. Default 5. */
  liqDistancePct?: number;
  /** Alert when unrealized PnL >= this many USD. Off when undefined. */
  pnlTakeProfitUsd?: number;
  /** Alert when unrealized loss >= this many USD (sign ignored). Off when undefined. */
  pnlStopUsd?: number;
  /** Min time between repeat alerts of the same kind while still true. Default 5 min. */
  cooldownMs?: number;
  /** Liq distance must recover this many % points past the threshold to re-arm. Default 1. */
  liqHysteresisPct?: number;
  /** Liq distance drop (% points) that counts as materially worse. Default 1. */
  liqWorsenStepPct?: number;
  /** PnL must recover this many USD past a PnL threshold to re-arm. Default 10% of threshold, min $1. */
  pnlHysteresisUsd?: number;
  /** Extra loss (USD) that counts as materially worse. Default 25% of pnlStopUsd, min $1. */
  pnlWorsenUsd?: number;
  /** Liq distance at or below which severity is CRITICAL. Default liqDistancePct / 2. */
  liqCriticalPct?: number;
}

/** Per-kind memory of the last alert. */
export interface KindAlertState {
  /** True from the first alert until the condition recovers past hysteresis. */
  active: boolean;
  lastAlertAt: number;
  /** Metric value at the last alert: liq distance % or unrealized PnL USD. */
  lastValue: number;
}

/** Guardian memory for one position (coin + side). */
export interface GuardianState {
  coin: string;
  side: PositionSide;
  kinds: Partial<Record<GuardianAlertKind, KindAlertState>>;
}

export interface SuggestedCloseAction {
  coin: string;
  /** Fraction of the position to close (1 = all). */
  fraction: number;
  /** Order side that closes the position (sell to close a long). */
  isBuy: boolean;
  /** Absolute size in coin units = |szi| * fraction. */
  size: number;
  reduceOnly: true;
}

export interface GuardianAlert {
  kind: GuardianAlertKind;
  severity: GuardianSeverity;
  /** ASCII, <= HUD_LINE_MAX chars. */
  hudLine: string;
  /** Liq distance % for LIQ_NEAR, unrealized PnL USD otherwise. */
  value: number;
  suggestedAction: SuggestedCloseAction;
  at: number;
}

export interface GuardianResult {
  alert: GuardianAlert | null;
  nextState: GuardianState | null;
}

export const HUD_LINE_MAX = 50;

const DEFAULTS = {
  liqDistancePct: 5,
  cooldownMs: 5 * 60_000,
  liqHysteresisPct: 1,
  liqWorsenStepPct: 1,
} as const;

/**
 * Distance from mark to liquidation as % of mark, positive while safe.
 * Null when there is no liquidation price or the inputs are unusable.
 */
export function liquidationDistancePct(
  side: PositionSide,
  markPx: number,
  liquidationPx: number | null,
): number | null {
  if (liquidationPx === null || !Number.isFinite(liquidationPx) || liquidationPx <= 0) return null;
  if (!Number.isFinite(markPx) || markPx <= 0) return null;
  const gap = side === 'LONG' ? markPx - liquidationPx : liquidationPx - markPx;
  return (gap / markPx) * 100;
}

/** "$3,120" / "$0.1234" / "$97,250" — ASCII price for the HUD. */
export function formatUsdPx(px: number): string {
  const abs = Math.abs(px);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : 4;
  const text = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: digits });
  return `${px < 0 ? '-' : ''}$${text}`;
}

/** "+$152" / "-$85" — whole-dollar signed PnL for the HUD. */
export function formatSignedUsd(usd: number): string {
  const rounded = Math.round(Math.abs(usd));
  return `${usd < 0 ? '-' : '+'}$${rounded.toLocaleString('en-US')}`;
}

function fitHudLine(candidates: readonly string[]): string {
  const ascii = candidates.map((c) => c.replace(/[^\x20-\x7E]/g, ''));
  return ascii.find((c) => c.length <= HUD_LINE_MAX) ?? ascii[ascii.length - 1].slice(0, HUD_LINE_MAX);
}

/** Build the HUD line for an alert; falls back to shorter forms when needed. */
export function buildHudLine(kind: GuardianAlertKind, position: GuardianPosition, value: number): string {
  const head = `${position.coin} ${position.side}`;
  if (kind === 'LIQ_NEAR') {
    const liq = formatUsdPx(position.liquidationPx ?? 0);
    const pct = `${Math.max(0, value).toFixed(1)}%`;
    return fitHudLine([
      `${head} ${pct} from liq ${liq} - TAP CLOSE`,
      `${head} ${pct} to liq - TAP CLOSE`,
      `${position.coin} ${pct} to liq - CLOSE`,
    ]);
  }
  const pnl = formatSignedUsd(value);
  const label = kind === 'PNL_TP' ? 'TP hit' : 'stop hit';
  return fitHudLine([`${head} ${pnl} ${label} - TAP CLOSE`, `${position.coin} ${pnl} ${label} - CLOSE`]);
}

function closeAction(position: GuardianPosition, fraction = 1): SuggestedCloseAction {
  return {
    coin: position.coin,
    fraction,
    isBuy: position.side === 'SHORT',
    size: Math.abs(position.szi) * fraction,
    reduceOnly: true,
  };
}

interface KindCheck {
  kind: GuardianAlertKind;
  /** Metric value (liq distance % or PnL USD). */
  value: number;
  triggered: boolean;
  /** Recovered past the hysteresis band -> re-arm. */
  recovered: boolean;
  /** Compared to the last alerted value, is it materially worse? */
  worseThan: (last: number) => boolean;
  severity: GuardianSeverity;
}

function buildChecks(position: GuardianPosition, t: GuardianThresholds): KindCheck[] {
  const checks: KindCheck[] = [];
  const liqPct = t.liqDistancePct ?? DEFAULTS.liqDistancePct;
  const dist = liquidationDistancePct(position.side, position.markPx, position.liquidationPx);
  if (dist !== null) {
    const hysteresis = t.liqHysteresisPct ?? DEFAULTS.liqHysteresisPct;
    const step = t.liqWorsenStepPct ?? DEFAULTS.liqWorsenStepPct;
    const critical = t.liqCriticalPct ?? liqPct / 2;
    checks.push({
      kind: 'LIQ_NEAR',
      value: dist,
      triggered: dist <= liqPct,
      recovered: dist > liqPct + hysteresis,
      worseThan: (last) => dist <= last - step,
      severity: dist <= critical ? 'CRITICAL' : 'WARN',
    });
  }

  const pnl = position.unrealizedPnl;
  if (t.pnlStopUsd !== undefined && Number.isFinite(t.pnlStopUsd) && t.pnlStopUsd !== 0 && Number.isFinite(pnl)) {
    const stop = Math.abs(t.pnlStopUsd);
    const hysteresis = t.pnlHysteresisUsd ?? Math.max(1, stop * 0.1);
    const worsen = t.pnlWorsenUsd ?? Math.max(1, stop * 0.25);
    checks.push({
      kind: 'PNL_STOP',
      value: pnl,
      triggered: pnl <= -stop,
      recovered: pnl > -stop + hysteresis,
      worseThan: (last) => pnl <= last - worsen,
      severity: 'WARN',
    });
  }

  if (
    t.pnlTakeProfitUsd !== undefined &&
    Number.isFinite(t.pnlTakeProfitUsd) &&
    t.pnlTakeProfitUsd > 0 &&
    Number.isFinite(pnl)
  ) {
    const tp = t.pnlTakeProfitUsd;
    const hysteresis = t.pnlHysteresisUsd ?? Math.max(1, tp * 0.1);
    checks.push({
      kind: 'PNL_TP',
      value: pnl,
      triggered: pnl >= tp,
      recovered: pnl < tp - hysteresis,
      // More profit is not "worse"; TP repeats only on cooldown.
      worseThan: () => false,
      severity: 'INFO',
    });
  }
  return checks;
}

function isFlat(position: GuardianPosition): boolean {
  return !Number.isFinite(position.szi) || position.szi === 0;
}

/**
 * Evaluate one position. Returns at most one alert (highest priority that is
 * due) and the state to pass back on the next poll. Only the alerted kind's
 * state is advanced, so a lower-priority alert is not lost; it fires on a later
 * poll.
 */
export function evaluatePositionAlert(
  position: GuardianPosition,
  thresholds: GuardianThresholds,
  lastAlertState: GuardianState | null | undefined,
  now: number,
): GuardianResult {
  if (isFlat(position)) return { alert: null, nextState: null };

  // A different coin or a flipped side is a new position: forget old alerts.
  const prior =
    lastAlertState && lastAlertState.coin === position.coin && lastAlertState.side === position.side
      ? lastAlertState
      : null;
  const kinds: GuardianState['kinds'] = { ...(prior?.kinds ?? {}) };
  const cooldown = thresholds.cooldownMs ?? DEFAULTS.cooldownMs;

  let alert: GuardianAlert | null = null;
  for (const check of buildChecks(position, thresholds)) {
    const state = kinds[check.kind];
    if (!check.triggered) {
      if (state?.active && check.recovered) delete kinds[check.kind];
      continue;
    }
    if (alert) continue; // a higher-priority alert already fires this poll

    const due =
      !state?.active || now - state.lastAlertAt >= cooldown || check.worseThan(state.lastValue);
    if (!due) continue;

    alert = {
      kind: check.kind,
      severity: check.severity,
      hudLine: buildHudLine(check.kind, position, check.value),
      value: check.value,
      suggestedAction: closeAction(position),
      at: now,
    };
    kinds[check.kind] = { active: true, lastAlertAt: now, lastValue: check.value };
  }

  return { alert, nextState: { coin: position.coin, side: position.side, kinds } };
}

/** State for many positions, keyed by coin. */
export type GuardianStateMap = Record<string, GuardianState>;

/** Evaluate every open position; drops state for positions that closed. */
export function evaluatePositions(
  positions: readonly GuardianPosition[],
  thresholds: GuardianThresholds,
  stateMap: GuardianStateMap,
  now: number,
): { alerts: GuardianAlert[]; nextStateMap: GuardianStateMap } {
  const alerts: GuardianAlert[] = [];
  const nextStateMap: GuardianStateMap = {};
  for (const position of positions) {
    const { alert, nextState } = evaluatePositionAlert(position, thresholds, stateMap[position.coin], now);
    if (alert) alerts.push(alert);
    if (nextState) nextStateMap[position.coin] = nextState;
  }
  const rank: Record<GuardianSeverity, number> = { CRITICAL: 0, WARN: 1, INFO: 2 };
  alerts.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { alerts, nextStateMap };
}

/** Minimal shape of Hyperliquid `clearinghouseState` that the guardian reads. */
export interface ClearinghouseStateLike {
  marginSummary: { accountValue: string };
  assetPositions: Array<{
    position: {
      coin: string;
      szi: string;
      entryPx: string;
      positionValue: string;
      unrealizedPnl: string;
      liquidationPx: string | null;
    };
  }>;
}

/**
 * Convert a Hyperliquid `clearinghouseState` response into guardian positions.
 * markPx is derived as positionValue / |szi| (clearinghouseState has no mark
 * field); pass `markPxByCoin` (e.g. from `allMids`) to override it.
 */
export function positionsFromClearinghouseState(
  state: ClearinghouseStateLike,
  markPxByCoin: Record<string, number> = {},
): GuardianPosition[] {
  const accountValue = Number(state.marginSummary.accountValue);
  const out: GuardianPosition[] = [];
  for (const { position: p } of state.assetPositions) {
    const szi = Number(p.szi);
    if (!Number.isFinite(szi) || szi === 0) continue;
    const derivedMark = Number(p.positionValue) / Math.abs(szi);
    const override = markPxByCoin[p.coin];
    const liq = p.liquidationPx === null ? null : Number(p.liquidationPx);
    out.push({
      coin: p.coin,
      side: szi > 0 ? 'LONG' : 'SHORT',
      szi,
      entryPx: Number(p.entryPx),
      markPx: override !== undefined && Number.isFinite(override) && override > 0 ? override : derivedMark,
      liquidationPx: liq !== null && Number.isFinite(liq) ? liq : null,
      unrealizedPnl: Number(p.unrealizedPnl),
      accountValue,
    });
  }
  return out;
}
