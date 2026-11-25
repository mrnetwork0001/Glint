/**
 * Second opinion: pure domain logic (no I/O, no language model: this is RULES).
 *
 * One HUD line that checks a trade direction against five pieces of evidence the card already
 * carries. Each factor takes a stance on the direction being considered:
 *
 *   CALLER    the sender's graded hit rate (./track_record.ts, graded on real candles)
 *   FUNDING   Hyperliquid hourly funding: does this side pay, or get paid, to hold
 *   ODDS      the live Polymarket YES price, mapped to bullish / bearish for the coin
 *   MOMENTUM  the 24h price change, with or against the direction
 *   POSITION  the wearer's own open position in the coin
 *
 * Honesty rules:
 *   - A factor is NA, never guessed, when its input is not live: funding and momentum need
 *     `hl.liveSource`, odds need `poly.liveSource`, the position needs `positionStatus: 'LIVE'`
 *     (demo positions do not count), the caller needs enough graded calls. NA factors stay in
 *     `factors` so the companion can say why, but they are left off the HUD line.
 *   - The verdict is a count of stances, not a prediction and not advice:
 *       NO_DATA   every factor is NA
 *       AGAINST   more factors against than for
 *       SUPPORTS  more for than against, and nothing against
 *       MIXED     everything else
 *   - The HUD line lists AGAINST fragments first, so the warning is what survives the 50 char
 *     limit: "2ND: AGAINST | caller 38% | funding vs you".
 */
import type {
  GlintCoin,
  HydratedSignal,
  HyperliquidContext,
  PolymarketContext,
  SenderTrackRecord,
} from '../types/glint.ts';
import type {
  OpinionFactor,
  OpinionFactorId,
  OpinionStance,
  OpinionVerdict,
  SecondOpinion,
} from '../types/glint_plus.ts';
import { HUD_LINE_MAX } from './position_guardian.ts';
import { gradeRecord, SIZING_RULES } from './record_sizing.ts';
import { isBearishQuestion } from './voice_compiler.ts';

type Direction = 'LONG' | 'SHORT';

export interface SecondOpinionInput {
  coin: GlintCoin;
  direction: Direction;
  trackRecord: SenderTrackRecord | null | undefined;
  /** HyperliquidContext fields */
  hl: Pick<HyperliquidContext, 'liveSource' | 'fundingRateBp' | 'change24hPct' | 'openPosition' | 'positionStatus'>;
  poly: Pick<PolymarketContext, 'liveSource' | 'yesPriceCents' | 'question'>;
  /**
   * What the caller actually called, when the trade may not follow it (a spoken "short eth" on a
   * LONG call). Omitted or equal to `direction`: the record counts as written. Opposite: the
   * wearer is fading the caller, so the CALLER stance flips. NEUTRAL: the message is not a
   * directional call, so the record says nothing about this trade (CALLER is NA).
   */
  callerDirection?: Direction | 'NEUTRAL' | null;
}

export const SECOND_OPINION_THRESHOLDS = {
  /**
   * CALLER: graded calls (green + red) needed before the record counts. Below it the factor is
   * NA ("caller unproven"). Shared with SIZING_RULES so the card and the size never disagree.
   */
  minGraded: SIZING_RULES.minGraded,
  /** CALLER: win rate (%) at or above which the record is FOR following the call. */
  callerForWinPct: SIZING_RULES.provenWinPct,
  /** CALLER: win rate (%) below which the record is AGAINST following the call. */
  callerAgainstBelowWinPct: SIZING_RULES.mixedWinPct,
  /**
   * FUNDING: hourly rate in bp that this side PAYS, at or above which funding is AGAINST the
   * trade. Hyperliquid's baseline is 0.125 bp per hour (0.00125 %, about 11 % a year), which
   * longs pay in a quiet market. 0.5 bp per hour is 4x the baseline: 12 bp a day, about 43.8 % a
   * year (0.5 * 24 * 365 / 100). That is a crowded side, not noise.
   */
  fundingPayBpPerHour: 0.5,
  /**
   * FUNDING: hourly rate in bp that this side RECEIVES, at or above which funding is FOR the
   * trade. Same size as the paying threshold (about 43.8 % a year), so a short at the 0.125 bp
   * baseline is NEUTRAL, not "paid".
   */
  fundingEarnBpPerHour: 0.5,
  /**
   * ODDS: half width, in points, of the neutral band around 50 %. The implied probability of the
   * outcome that favors the direction must be >= 60 % (FOR) or <= 40 % (AGAINST) to count as a
   * lean; a few cents either side of 50 is spread and noise on a thin market.
   */
  oddsNeutralBandPts: 10,
  /**
   * MOMENTUM: 24h change (%) with or against the direction, at or above which it counts. About
   * one ordinary day's move for ETH / BTC / SOL, so a quiet day stays NEUTRAL.
   */
  momentumPct: 3,
} as const;

const T = SECOND_OPINION_THRESHOLDS;
const SHORT_MAX = 18;
const QUESTION_MAX = 90;

/** Fixed order of `SecondOpinion.factors`. */
const FACTOR_ORDER: readonly OpinionFactorId[] = ['CALLER', 'FUNDING', 'ODDS', 'MOMENTUM', 'POSITION'];

/**
 * Order of fragments on the HUD line within one stance. A conflict with the wearer's own position
 * comes first: it changes what the order does (it reduces or flips the position).
 */
const HUD_ORDER: readonly OpinionFactorId[] = ['POSITION', 'CALLER', 'FUNDING', 'ODDS', 'MOMENTUM'];
const STANCE_RANK: Record<Exclude<OpinionStance, 'NA'>, number> = { AGAINST: 0, FOR: 1, NEUTRAL: 2 };

function ascii(text: string): string {
  return text.replace(/[^\x20-\x7E]/g, '');
}

function factor(id: OpinionFactorId, stance: OpinionStance, short: string, detail: string): OpinionFactor {
  return { id, stance, short: ascii(short).slice(0, SHORT_MAX), detail };
}

/** Round to `digits` decimals (the precision shown), so a stance never disagrees with its text. */
function roundTo(value: number, digits: number): number {
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r; // no "-0"
}

function signed(value: number, text: string): string {
  return `${value > 0 ? '+' : value < 0 ? '-' : ''}${text}`;
}

/** "+4.2%" / "-0.4%" / "0.0%" for a value already rounded to 1 decimal. */
function signedPct(value: number): string {
  return `${signed(value, Math.abs(value).toFixed(1))}%`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function flip(stance: OpinionStance): OpinionStance {
  return stance === 'FOR' ? 'AGAINST' : stance === 'AGAINST' ? 'FOR' : stance;
}

function callerFactor(input: SecondOpinionInput): OpinionFactor {
  const { direction, callerDirection } = input;
  if (callerDirection === 'NEUTRAL') {
    return factor(
      'CALLER',
      'NA',
      'no call to follow',
      `The message is not a directional call, so the caller's record says nothing about a ${direction}.`,
    );
  }
  const g = gradeRecord(input.trackRecord);
  const window = g.windowDays === null ? '' : ` over ${plural(g.windowDays, 'day')}`;
  if (g.winPct === null || g.graded < T.minGraded) {
    const detail =
      g.sender === null
        ? 'No track record for this caller yet.'
        : `Caller has ${plural(g.graded, 'graded call')}${window}; the record counts from ${T.minGraded}.`;
    return factor('CALLER', 'NA', 'caller unproven', detail);
  }
  const following: OpinionStance =
    g.winPct >= T.callerForWinPct ? 'FOR' : g.winPct < T.callerAgainstBelowWinPct ? 'AGAINST' : 'NEUTRAL';
  const fading = callerDirection != null && callerDirection !== direction;
  const record = `Caller is ${g.green} of ${g.graded} green${window} (${g.winPct}%).`;
  return fading
    ? factor(
        'CALLER',
        flip(following),
        `fading caller ${g.winPct}%`,
        `${record} This ${direction} trades against the caller's ${callerDirection} call.`,
      )
    : factor('CALLER', following, `caller ${g.winPct}%`, record);
}

function fundingFactor(input: SecondOpinionInput): OpinionFactor {
  const { direction, hl } = input;
  if (!hl.liveSource || typeof hl.fundingRateBp !== 'number' || !Number.isFinite(hl.fundingRateBp)) {
    return factor('FUNDING', 'NA', 'funding n/a', 'Funding is not available: no live Hyperliquid data.');
  }
  const bp = roundTo(hl.fundingRateBp, 3);
  // Positive funding: longs pay shorts. `paying` > 0 means this direction pays to hold.
  const paying = direction === 'LONG' ? bp : -bp;
  const yearlyPct = Math.round((Math.abs(bp) * 24 * 365) / 100);
  const flow = bp > 0 ? 'longs pay shorts' : bp < 0 ? 'shorts pay longs' : 'nobody pays';
  const rate = `Funding is ${signed(bp, String(Math.abs(bp)))} bp per hour (about ${yearlyPct}% a year, ${flow})`;
  if (paying >= T.fundingPayBpPerHour) {
    return factor('FUNDING', 'AGAINST', 'funding vs you', `${rate}: a ${direction} pays to hold, on the crowded side.`);
  }
  if (-paying >= T.fundingEarnBpPerHour) {
    return factor('FUNDING', 'FOR', 'funding pays you', `${rate}: a ${direction} is paid to hold.`);
  }
  return factor('FUNDING', 'NEUTRAL', 'funding flat', `${rate}: too small to matter either way.`);
}

function oddsFactor(input: SecondOpinionInput): OpinionFactor {
  const { coin, direction, poly } = input;
  const question = typeof poly.question === 'string' ? poly.question.trim() : '';
  const yes = typeof poly.yesPriceCents === 'number' ? roundTo(poly.yesPriceCents, 1) : Number.NaN;
  if (!poly.liveSource || !Number.isFinite(yes) || yes <= 0 || yes > 100 || !question) {
    return factor('ODDS', 'NA', 'odds n/a', 'Polymarket odds are not live for this signal.');
  }
  // The YES price is evidence about the QUESTION. "Will ETH dip to $1,500?" at 80c is bearish.
  const yesIsBearish = isBearishQuestion(question);
  const bullishPct = yesIsBearish ? 100 - yes : yes;
  const sidePct = roundTo(direction === 'LONG' ? bullishPct : 100 - bullishPct, 1);
  const stance: OpinionStance =
    sidePct >= 50 + T.oddsNeutralBandPts ? 'FOR' : sidePct <= 50 - T.oddsNeutralBandPts ? 'AGAINST' : 'NEUTRAL';
  const shown = question.replace(/[\u2012-\u2015]/g, '-').replace(/\s+/g, ' ');
  const quoted = shown.length <= QUESTION_MAX ? shown : `${shown.slice(0, QUESTION_MAX - 3)}...`;
  const lean = stance === 'FOR' ? 'it leans with you' : stance === 'AGAINST' ? 'it leans against you' : 'no clear lean';
  return factor(
    'ODDS',
    stance,
    `odds ${yes}c`,
    `Polymarket prices "${quoted}" at ${yes}c YES. YES is ${yesIsBearish ? 'bearish' : 'bullish'} for ${coin}, ` +
      `so the market gives the ${direction} side ${sidePct}%: ${lean}.`,
  );
}

function momentumFactor(input: SecondOpinionInput): OpinionFactor {
  const { coin, direction, hl } = input;
  if (!hl.liveSource || typeof hl.change24hPct !== 'number' || !Number.isFinite(hl.change24hPct)) {
    return factor('MOMENTUM', 'NA', '24h n/a', 'The 24h change is not available: no live Hyperliquid data.');
  }
  const change = roundTo(hl.change24hPct, 1);
  const withDirection = direction === 'LONG' ? change : -change;
  const stance: OpinionStance =
    withDirection >= T.momentumPct ? 'FOR' : withDirection <= -T.momentumPct ? 'AGAINST' : 'NEUTRAL';
  const read =
    stance === 'FOR'
      ? `momentum is with a ${direction}`
      : stance === 'AGAINST'
        ? `momentum is against a ${direction}`
        : 'no clear momentum';
  return factor('MOMENTUM', stance, `24h ${signedPct(change)}`, `${coin} is ${signedPct(change)} over 24h: ${read}.`);
}

function positionFactor(input: SecondOpinionInput): OpinionFactor {
  const { coin, direction, hl } = input;
  if (hl.positionStatus !== 'LIVE') {
    const why =
      hl.positionStatus === 'NOT_CONFIGURED'
        ? 'no Hyperliquid account is configured'
        : hl.positionStatus === 'UNAVAILABLE'
          ? 'the Hyperliquid account could not be read'
          : hl.positionStatus === 'DEMO'
            ? 'demo data is not a real position'
            : 'it was not read';
    return factor('POSITION', 'NA', 'position n/a', `Your open ${coin} position is not known: ${why}.`);
  }
  const pos = hl.openPosition;
  const side = pos?.side;
  if ((side !== 'LONG' && side !== 'SHORT') || !(Math.abs(pos.szi) > 0)) {
    return factor('POSITION', 'NA', 'no position', `You hold no ${coin} position.`);
  }
  if (side !== direction) {
    return factor(
      'POSITION',
      'AGAINST',
      `you hold ${side}`,
      `You already hold a ${side} ${coin} position: a ${direction} order reduces or flips it instead of opening a fresh trade.`,
    );
  }
  return factor('POSITION', 'NEUTRAL', `adds to ${side}`, `You already hold a ${side} ${coin} position: this adds to it.`);
}

function verdictFor(factors: readonly OpinionFactor[]): OpinionVerdict {
  if (factors.every((f) => f.stance === 'NA')) return 'NO_DATA';
  const votesFor = factors.filter((f) => f.stance === 'FOR').length;
  const votesAgainst = factors.filter((f) => f.stance === 'AGAINST').length;
  if (votesAgainst > votesFor) return 'AGAINST';
  if (votesFor > votesAgainst && votesAgainst === 0) return 'SUPPORTS';
  return 'MIXED';
}

function hudLineFor(verdict: OpinionVerdict, factors: readonly OpinionFactor[]): string {
  if (verdict === 'NO_DATA') return '2ND: no data yet';
  const rank = (f: OpinionFactor) => (f.stance === 'NA' ? 99 : STANCE_RANK[f.stance]);
  const shown = factors
    .filter((f) => f.stance !== 'NA')
    .sort((a, b) => rank(a) - rank(b) || HUD_ORDER.indexOf(a.id) - HUD_ORDER.indexOf(b.id));
  let line = `2ND: ${verdict}`;
  for (const f of shown) {
    const next = `${line} | ${f.short}`;
    // Stop at the first fragment that does not fit: a later, less important one never jumps ahead.
    if (next.length > HUD_LINE_MAX) break;
    line = next;
  }
  return line;
}

/** Check one direction against the evidence. Always returns all five factors, in a fixed order. */
export function buildSecondOpinion(input: SecondOpinionInput): SecondOpinion {
  const byId: Record<OpinionFactorId, OpinionFactor> = {
    CALLER: callerFactor(input),
    FUNDING: fundingFactor(input),
    ODDS: oddsFactor(input),
    MOMENTUM: momentumFactor(input),
    POSITION: positionFactor(input),
  };
  const factors = FACTOR_ORDER.map((id) => byId[id]);
  const verdict = verdictFor(factors);
  return {
    direction: input.direction,
    coin: input.coin,
    verdict,
    factors,
    hudLine: hudLineFor(verdict, factors),
  };
}

/**
 * Convenience: opinion for a hydrated signal in a given direction (default: the signal's own;
 * NEUTRAL -> null). With an override the caller's record is read against the signal's own
 * direction: trading against the call flips the CALLER stance ("fading caller 70%").
 */
export function secondOpinionForSignal(h: HydratedSignal, direction?: Direction): SecondOpinion | null {
  const called = h.signal.detectedDirection;
  const chosen = direction ?? (called === 'NEUTRAL' ? null : called);
  if (!chosen) return null;
  return buildSecondOpinion({
    coin: h.hyperliquid.coin,
    direction: chosen,
    trackRecord: h.trackRecord,
    hl: h.hyperliquid,
    poly: h.polymarket,
    callerDirection: called,
  });
}
