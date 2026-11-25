/**
 * Size by the sender's record: pure sizing rules (no I/O, no language model: this is RULES).
 *
 * The one-tap entry draft does not use the same notional for every caller. The default notional
 * (already capped by the wearer's own limit) is scaled by the caller's graded hit rate, which
 * ./track_record.ts computes from real Hyperliquid candles:
 *
 *   PROVEN    >= 5 graded calls, win rate >= 60 %    1x     (full size)
 *   MIXED     >= 5 graded calls, win rate >= 45 %    0.5x
 *   WEAK      >= 5 graded calls, win rate <  45 %    0.25x
 *   UNPROVEN  fewer than 5 graded calls or no record 0.25x
 *
 * "Graded" means green + red; pending calls do not count. The win rate is
 * Math.round(green / graded * 100), the same whole number the glance card shows, so the tier
 * never disagrees with the percentage the wearer reads.
 *
 * What the result guarantees:
 *   - it only ever scales DOWN: notionalUsd is never above baseNotionalUsd;
 *   - full size (1x) is the base, untouched; a reduced size is rounded down to a multiple of $5;
 *   - a reduced size is never below $10 (Hyperliquid's minimum order value), unless the base
 *     itself is below $10, in which case the base is returned as it is;
 *   - `enabled: false` returns the base with multiplier 1 (the tier is still reported).
 *
 * A spoken amount ("long eth 250") is the wearer's own decision and bypasses this module.
 */
import type { SenderTrackRecord } from '../types/glint.ts';
import type { RecordSizing, SizingTier } from '../types/glint_plus.ts';
import { normalizeSenderHandle } from './track_record.ts';

export const SIZING_RULES = {
  /** Graded calls (green + red) needed before a win rate means anything. */
  minGraded: 5,
  /** Win rate (%) at or above which the caller gets full size. */
  provenWinPct: 60,
  /** Win rate (%) at or above which the caller gets half size; below it is WEAK. */
  mixedWinPct: 45,
  multipliers: { PROVEN: 1, MIXED: 0.5, WEAK: 0.25, UNPROVEN: 0.25 },
  /** Reduced sizes are rounded down to a multiple of this. */
  roundToUsd: 5,
  /** Hyperliquid's minimum order value. */
  minNotionalUsd: 10,
} as const;

const HUD_LINE_MAX = 50;

/** A sender's record reduced to what the sizing (and the second opinion's CALLER factor) needs. */
export interface RecordGrade {
  tier: SizingTier;
  /** ASCII "@handle", or null when there is no record. */
  sender: string | null;
  green: number;
  /** Graded calls in the window: green + red. */
  graded: number;
  /** Math.round(green / graded * 100); null when nothing is graded. */
  winPct: number | null;
  /** Window the record covers, or null when unknown. */
  windowDays: number | null;
}

function count(x: number | null | undefined): number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0;
}

/** Grade a track record into a sizing tier. Counts come from `green` and `red` only. */
export function gradeRecord(record: SenderTrackRecord | null | undefined): RecordGrade {
  if (!record) return { tier: 'UNPROVEN', sender: null, green: 0, graded: 0, winPct: null, windowDays: null };
  const green = count(record.green);
  const graded = green + count(record.red);
  const winPct = graded === 0 ? null : Math.round((green / graded) * 100);
  const tier: SizingTier =
    winPct === null || graded < SIZING_RULES.minGraded
      ? 'UNPROVEN'
      : winPct >= SIZING_RULES.provenWinPct
        ? 'PROVEN'
        : winPct >= SIZING_RULES.mixedWinPct
          ? 'MIXED'
          : 'WEAK';
  return {
    tier,
    sender: normalizeSenderHandle(String(record.sender ?? '')),
    green,
    graded,
    winPct,
    windowDays: count(record.windowDays) || null,
  };
}

type Adjustment = 'NONE' | 'RAISED_TO_MIN' | 'BASE_BELOW_MIN';

function scaleNotional(base: number, multiplier: number): { notionalUsd: number; adjustment: Adjustment } {
  const { roundToUsd, minNotionalUsd } = SIZING_RULES;
  if (base < minNotionalUsd) return { notionalUsd: base, adjustment: 'BASE_BELOW_MIN' };
  if (multiplier >= 1) return { notionalUsd: base, adjustment: 'NONE' };
  // 1e-9 keeps a product like 60.00000000000001 or 59.99999999999999 on the intended $5 step.
  const scaled = Math.floor((base * multiplier) / roundToUsd + 1e-9) * roundToUsd;
  if (scaled < minNotionalUsd) return { notionalUsd: minNotionalUsd, adjustment: 'RAISED_TO_MIN' };
  return { notionalUsd: Math.min(scaled, base), adjustment: 'NONE' };
}

/** "$250" / "$1,250" / "$8.5": ASCII dollars, cents only when the amount has them. */
function usd(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function sizeWord(multiplier: number): string {
  if (multiplier >= 1) return 'full size';
  if (multiplier === 0.5) return 'half size';
  if (multiplier === 0.25) return 'quarter size';
  return `${multiplier}x size`;
}

function fitHudLine(candidates: readonly string[]): string {
  const ascii = candidates.map((c) => c.replace(/[^\x20-\x7E]/g, ''));
  return ascii.find((c) => c.length <= HUD_LINE_MAX) ?? ascii[ascii.length - 1].slice(0, HUD_LINE_MAX);
}

const TIER_WORD: Record<SizingTier, string> = {
  PROVEN: 'proven',
  MIXED: 'mixed',
  WEAK: 'weak',
  UNPROVEN: 'unproven',
};

/** HUD fragment for the record, e.g. "weak caller 38% (3/8)" or "unproven caller (2 graded)". */
function recordFragment(g: RecordGrade): string {
  if (g.sender === null) return 'unproven caller (no record)';
  if (g.tier === 'UNPROVEN') return `unproven caller (${g.graded} graded)`;
  return `${TIER_WORD[g.tier]} caller ${g.winPct}% (${g.green}/${g.graded})`;
}

/** First half of the companion sentence, e.g. "@MacroDesk is 7 of 10 green over 30 days". */
function recordClause(g: RecordGrade): string {
  if (g.sender === null) return 'No track record for this caller yet';
  if (g.tier === 'UNPROVEN') {
    const window = g.windowDays === null ? '' : ` in ${plural(g.windowDays, 'day')}`;
    return `${g.sender} has ${plural(g.graded, 'graded call')}${window} (needs ${SIZING_RULES.minGraded})`;
  }
  const window = g.windowDays === null ? '' : ` over ${plural(g.windowDays, 'day')}`;
  return `${g.sender} is ${g.green} of ${g.graded} green${window}`;
}

/**
 * Notional for the one-tap entry draft, scaled by the caller's record.
 * `baseNotionalUsd` is the default notional after the wearer's own cap; a value that is not a
 * positive finite number is treated as 0. `enabled` defaults to true.
 */
export function sizeForRecord(input: {
  baseNotionalUsd: number;
  record: SenderTrackRecord | null | undefined;
  enabled?: boolean;
}): RecordSizing {
  const base =
    typeof input.baseNotionalUsd === 'number' && Number.isFinite(input.baseNotionalUsd) && input.baseNotionalUsd > 0
      ? input.baseNotionalUsd
      : 0;
  const grade = gradeRecord(input.record);
  const { minNotionalUsd } = SIZING_RULES;

  if (input.enabled === false) {
    return {
      enabled: false,
      tier: grade.tier,
      multiplier: 1,
      baseNotionalUsd: base,
      notionalUsd: base,
      hudLine: fitHudLine([`SIZE ${usd(base)} | sizing by record is off`, `SIZE ${usd(base)} | by record off`, `SIZE ${usd(base)}`]),
      reason: `Sizing by record is off: the default ${usd(base)} is used for every caller.`,
    };
  }

  const multiplier = SIZING_RULES.multipliers[grade.tier];
  const { notionalUsd, adjustment } = scaleNotional(base, multiplier);
  const fragment = recordFragment(grade);
  const clause = recordClause(grade);

  if (adjustment === 'BASE_BELOW_MIN') {
    return {
      enabled: true,
      tier: grade.tier,
      multiplier,
      baseNotionalUsd: base,
      notionalUsd,
      hudLine: fitHudLine([
        `SIZE ${usd(notionalUsd)} | base under ${usd(minNotionalUsd)} HL min, not scaled`,
        `SIZE ${usd(notionalUsd)} | under HL min, not scaled`,
        `SIZE ${usd(notionalUsd)}`,
      ]),
      reason: `${clause}. The default ${usd(base)} is already below the ${usd(minNotionalUsd)} Hyperliquid minimum, so it is not scaled.`,
    };
  }

  const head =
    adjustment === 'RAISED_TO_MIN' ? `SIZE ${usd(notionalUsd)} = HL min` : `SIZE ${usd(notionalUsd)} = ${multiplier}x`;
  const until =
    grade.tier !== 'UNPROVEN'
      ? ''
      : grade.sender === null
        ? ` until ${plural(SIZING_RULES.minGraded, 'call')} are graded`
        : ' until proven';
  const raised =
    adjustment === 'RAISED_TO_MIN' ? ` Raised to the ${usd(minNotionalUsd)} Hyperliquid minimum order.` : '';

  return {
    enabled: true,
    tier: grade.tier,
    multiplier,
    baseNotionalUsd: base,
    notionalUsd,
    hudLine: fitHudLine([`${head} | ${fragment}`, `${head} | ${TIER_WORD[grade.tier]} caller`, head]),
    reason: `${clause}: ${sizeWord(multiplier)}${until}.${raised}`,
  };
}
