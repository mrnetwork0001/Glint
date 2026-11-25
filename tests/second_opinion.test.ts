import { describe, expect, it } from 'vitest';
import {
  buildSecondOpinion,
  SECOND_OPINION_THRESHOLDS,
  secondOpinionForSignal,
  type SecondOpinionInput,
} from '../src/domain/second_opinion.ts';
import { SIZING_RULES } from '../src/domain/record_sizing.ts';
import type { HydratedSignal, SenderTrackRecord } from '../src/types/glint.ts';
import type { OpinionFactor, OpinionFactorId, OpinionStance, SecondOpinion } from '../src/types/glint_plus.ts';

const ASCII = /^[\x20-\x7E]*$/;
const BULLISH_Q = 'Will ETH be above $4,000 on December 31?';
const BEARISH_Q = 'Will ETH dip to $1,500 in December?';

type Position = SecondOpinionInput['hl']['openPosition'];
const FLAT: Position = { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 0, side: 'FLAT' };
const LONG_POS: Position = { szi: 0.5, entryPx: 3000, unrealizedPnl: 12, leverage: 2, side: 'LONG' };
const SHORT_POS: Position = { szi: -0.5, entryPx: 3000, unrealizedPnl: -12, leverage: 2, side: 'SHORT' };

function rec(green: number, red: number, overrides: Partial<SenderTrackRecord> = {}): SenderTrackRecord {
  const total = green + red;
  return {
    sender: '@MacroDesk',
    green,
    red,
    total,
    pending: 0,
    winRatePct: total === 0 ? null : Math.round((green / total) * 100),
    avgMovePct: total === 0 ? null : 1.2,
    windowDays: 30,
    hudLabel: `@MacroDesk ${green}/${total} green 30d`,
    ...overrides,
  };
}

/** Live market, quiet on every axis: baseline funding, flat day, flat account. */
function hl(overrides: Partial<SecondOpinionInput['hl']> = {}): SecondOpinionInput['hl'] {
  return { liveSource: true, fundingRateBp: 0.125, change24hPct: 0.4, openPosition: FLAT, positionStatus: 'LIVE', ...overrides };
}

function poly(overrides: Partial<SecondOpinionInput['poly']> = {}): SecondOpinionInput['poly'] {
  return { liveSource: true, yesPriceCents: 50, question: BULLISH_Q, ...overrides };
}

/** Every evaluable factor NEUTRAL (the position is flat, so NA). Tests move one thing at a time. */
function input(overrides: Partial<SecondOpinionInput> = {}): SecondOpinionInput {
  return { coin: 'ETH', direction: 'LONG', trackRecord: rec(5, 5), hl: hl(), poly: poly(), ...overrides };
}

/** Nothing live, no record: every factor NA. */
function deadInput(overrides: Partial<SecondOpinionInput> = {}): SecondOpinionInput {
  return {
    coin: 'ETH',
    direction: 'LONG',
    trackRecord: null,
    hl: hl({ liveSource: false, fundingRateBp: 0, change24hPct: 0, positionStatus: 'NOT_CONFIGURED' }),
    poly: poly({ liveSource: false, yesPriceCents: 0 }),
    ...overrides,
  };
}

function f(o: SecondOpinion, id: OpinionFactorId): OpinionFactor {
  const found = o.factors.find((x) => x.id === id);
  if (!found) throw new Error(`missing factor ${id}`);
  return found;
}

function stances(o: SecondOpinion): Record<OpinionFactorId, OpinionStance> {
  return Object.fromEntries(o.factors.map((x) => [x.id, x.stance])) as Record<OpinionFactorId, OpinionStance>;
}

describe('SECOND_OPINION_THRESHOLDS', () => {
  it('shares the caller bar with the sizing rules', () => {
    expect(SECOND_OPINION_THRESHOLDS.minGraded).toBe(SIZING_RULES.minGraded);
    expect(SECOND_OPINION_THRESHOLDS.callerForWinPct).toBe(SIZING_RULES.provenWinPct);
    expect(SECOND_OPINION_THRESHOLDS.callerAgainstBelowWinPct).toBe(SIZING_RULES.mixedWinPct);
  });

  it('keeps the funding thresholds well above the 0.125 bp hourly baseline', () => {
    expect(SECOND_OPINION_THRESHOLDS.fundingPayBpPerHour).toBeGreaterThanOrEqual(0.125 * 3);
    expect(SECOND_OPINION_THRESHOLDS.fundingEarnBpPerHour).toBeGreaterThanOrEqual(0.125 * 3);
  });
});

describe('baseline', () => {
  it('returns one factor per id in a fixed order, with the direction and coin', () => {
    const o = buildSecondOpinion(input({ coin: 'SOL', direction: 'SHORT' }));
    expect(o.direction).toBe('SHORT');
    expect(o.coin).toBe('SOL');
    expect(o.factors.map((x) => x.id)).toEqual(['CALLER', 'FUNDING', 'ODDS', 'MOMENTUM', 'POSITION']);
  });

  it('a quiet market with a middling caller is all NEUTRAL', () => {
    const o = buildSecondOpinion(input());
    expect(stances(o)).toEqual({ CALLER: 'NEUTRAL', FUNDING: 'NEUTRAL', ODDS: 'NEUTRAL', MOMENTUM: 'NEUTRAL', POSITION: 'NA' });
    expect(o.verdict).toBe('MIXED');
  });
});

describe('CALLER factor', () => {
  it('FOR: a proven caller', () => {
    const c = f(buildSecondOpinion(input({ trackRecord: rec(7, 3) })), 'CALLER');
    expect(c).toEqual({ id: 'CALLER', stance: 'FOR', short: 'caller 70%', detail: 'Caller is 7 of 10 green over 30 days (70%).' });
  });

  it('AGAINST: a weak caller', () => {
    const c = f(buildSecondOpinion(input({ trackRecord: rec(3, 5) })), 'CALLER');
    expect(c).toEqual({ id: 'CALLER', stance: 'AGAINST', short: 'caller 38%', detail: 'Caller is 3 of 8 green over 30 days (38%).' });
  });

  it('NEUTRAL: in between, with the boundaries on the right side', () => {
    expect(f(buildSecondOpinion(input({ trackRecord: rec(5, 5) })), 'CALLER').stance).toBe('NEUTRAL');
    expect(f(buildSecondOpinion(input({ trackRecord: rec(6, 4) })), 'CALLER').stance).toBe('FOR'); // exactly 60%
    expect(f(buildSecondOpinion(input({ trackRecord: rec(59, 41) })), 'CALLER').stance).toBe('NEUTRAL');
    expect(f(buildSecondOpinion(input({ trackRecord: rec(9, 11) })), 'CALLER').stance).toBe('NEUTRAL'); // exactly 45%
    expect(f(buildSecondOpinion(input({ trackRecord: rec(44, 56) })), 'CALLER').stance).toBe('AGAINST');
  });

  it('NA "caller unproven": too few graded calls, or no record', () => {
    const few = f(buildSecondOpinion(input({ trackRecord: rec(2, 1) })), 'CALLER');
    expect(few).toMatchObject({ stance: 'NA', short: 'caller unproven' });
    expect(few.detail).toBe('Caller has 3 graded calls over 30 days; the record counts from 5.');
    expect(f(buildSecondOpinion(input({ trackRecord: rec(4, 0) })), 'CALLER').stance).toBe('NA'); // 100% but 4 graded
    expect(f(buildSecondOpinion(input({ trackRecord: rec(4, 0, { pending: 30 }) })), 'CALLER').stance).toBe('NA');
    expect(f(buildSecondOpinion(input({ trackRecord: rec(5, 0) })), 'CALLER').stance).toBe('FOR'); // exactly the minimum
    for (const trackRecord of [null, undefined]) {
      expect(f(buildSecondOpinion(input({ trackRecord })), 'CALLER')).toEqual({
        id: 'CALLER',
        stance: 'NA',
        short: 'caller unproven',
        detail: 'No track record for this caller yet.',
      });
    }
  });

  it('flips when the trade goes against the call', () => {
    const fadeProven = f(buildSecondOpinion(input({ trackRecord: rec(7, 3), callerDirection: 'SHORT' })), 'CALLER');
    expect(fadeProven).toMatchObject({ stance: 'AGAINST', short: 'fading caller 70%' });
    expect(fadeProven.detail).toBe("Caller is 7 of 10 green over 30 days (70%). This LONG trades against the caller's SHORT call.");
    expect(f(buildSecondOpinion(input({ trackRecord: rec(3, 5), callerDirection: 'SHORT' })), 'CALLER')).toMatchObject({
      stance: 'FOR',
      short: 'fading caller 38%',
    });
    expect(f(buildSecondOpinion(input({ trackRecord: rec(5, 5), callerDirection: 'SHORT' })), 'CALLER').stance).toBe('NEUTRAL');
    expect(f(buildSecondOpinion(input({ trackRecord: rec(2, 0), callerDirection: 'SHORT' })), 'CALLER').short).toBe('caller unproven');
  });

  it('counts as written when the trade follows the call', () => {
    for (const callerDirection of ['LONG', null, undefined] as const) {
      expect(f(buildSecondOpinion(input({ trackRecord: rec(7, 3), callerDirection })), 'CALLER')).toMatchObject({
        stance: 'FOR',
        short: 'caller 70%',
      });
    }
  });

  it('is NA when the message is not a directional call', () => {
    const c = f(buildSecondOpinion(input({ trackRecord: rec(7, 3), callerDirection: 'NEUTRAL' })), 'CALLER');
    expect(c).toMatchObject({ stance: 'NA', short: 'no call to follow' });
  });
});

describe('FUNDING factor (hourly bp, positive = longs pay shorts)', () => {
  const funding = (direction: 'LONG' | 'SHORT', fundingRateBp: number) =>
    f(buildSecondOpinion(input({ direction, hl: hl({ fundingRateBp }) })), 'FUNDING');

  it('AGAINST "funding vs you": the crowded side pays', () => {
    expect(funding('LONG', 0.8)).toEqual({
      id: 'FUNDING',
      stance: 'AGAINST',
      short: 'funding vs you',
      detail: 'Funding is +0.8 bp per hour (about 70% a year, longs pay shorts): a LONG pays to hold, on the crowded side.',
    });
    expect(funding('SHORT', -0.8)).toMatchObject({ stance: 'AGAINST', short: 'funding vs you' });
    expect(funding('SHORT', -0.8).detail).toContain('-0.8 bp per hour (about 70% a year, shorts pay longs): a SHORT pays to hold');
  });

  it('FOR "funding pays you": the other side pays', () => {
    expect(funding('SHORT', 0.8)).toMatchObject({ stance: 'FOR', short: 'funding pays you' });
    expect(funding('LONG', -0.8)).toMatchObject({ stance: 'FOR', short: 'funding pays you' });
    expect(funding('LONG', -0.8).detail).toContain('a LONG is paid to hold');
  });

  it('NEUTRAL "funding flat": the baseline is not a warning, in either direction', () => {
    expect(funding('LONG', 0.125)).toMatchObject({ stance: 'NEUTRAL', short: 'funding flat' });
    expect(funding('SHORT', 0.125)).toMatchObject({ stance: 'NEUTRAL', short: 'funding flat' });
    expect(funding('LONG', 0.125).detail).toBe(
      'Funding is +0.125 bp per hour (about 11% a year, longs pay shorts): too small to matter either way.',
    );
    expect(funding('LONG', 0)).toMatchObject({ stance: 'NEUTRAL' });
    expect(funding('LONG', 0).detail).toContain('Funding is 0 bp per hour (about 0% a year, nobody pays)');
  });

  it('switches exactly at the thresholds', () => {
    const { fundingPayBpPerHour: pay, fundingEarnBpPerHour: earn } = SECOND_OPINION_THRESHOLDS;
    expect(funding('LONG', pay).stance).toBe('AGAINST');
    expect(funding('LONG', pay - 0.001).stance).toBe('NEUTRAL');
    expect(funding('LONG', -earn).stance).toBe('FOR');
    expect(funding('LONG', -(earn - 0.001)).stance).toBe('NEUTRAL');
    expect(funding('SHORT', earn).stance).toBe('FOR');
    expect(funding('SHORT', -pay).stance).toBe('AGAINST');
  });

  it('NA when Hyperliquid data is not live or the rate is unusable', () => {
    const notLive = f(buildSecondOpinion(input({ hl: hl({ liveSource: false, fundingRateBp: 5 }) })), 'FUNDING');
    expect(notLive).toMatchObject({ stance: 'NA', short: 'funding n/a' });
    expect(funding('LONG', Number.NaN).stance).toBe('NA');
    expect(funding('LONG', Number.POSITIVE_INFINITY).stance).toBe('NA');
  });
});

describe('ODDS factor (YES price is about the question, not the coin)', () => {
  const odds = (direction: 'LONG' | 'SHORT', yesPriceCents: number, question = BULLISH_Q) =>
    f(buildSecondOpinion(input({ direction, poly: poly({ yesPriceCents, question }) })), 'ODDS');

  it('bullish question: a high YES is FOR a long and AGAINST a short', () => {
    expect(odds('LONG', 68)).toMatchObject({ stance: 'FOR', short: 'odds 68c' });
    expect(odds('SHORT', 68)).toMatchObject({ stance: 'AGAINST', short: 'odds 68c' });
    expect(odds('LONG', 68).detail).toBe(
      `Polymarket prices "${BULLISH_Q}" at 68c YES. YES is bullish for ETH, so the market gives the LONG side 68%: it leans with you.`,
    );
  });

  it('bullish question: a low YES is AGAINST a long and FOR a short', () => {
    expect(odds('LONG', 22)).toMatchObject({ stance: 'AGAINST', short: 'odds 22c' });
    expect(odds('SHORT', 22)).toMatchObject({ stance: 'FOR', short: 'odds 22c' });
  });

  it('bearish question: the mapping is reversed', () => {
    expect(odds('LONG', 80, BEARISH_Q)).toMatchObject({ stance: 'AGAINST', short: 'odds 80c' });
    expect(odds('SHORT', 80, BEARISH_Q)).toMatchObject({ stance: 'FOR', short: 'odds 80c' });
    expect(odds('LONG', 20, BEARISH_Q)).toMatchObject({ stance: 'FOR', short: 'odds 20c' });
    expect(odds('SHORT', 20, BEARISH_Q)).toMatchObject({ stance: 'AGAINST', short: 'odds 20c' });
    expect(odds('LONG', 80, BEARISH_Q).detail).toBe(
      `Polymarket prices "${BEARISH_Q}" at 80c YES. YES is bearish for ETH, so the market gives the LONG side 20%: it leans against you.`,
    );
    for (const q of ['BTC below $60k by Friday?', 'Will SOL fall under $100?', 'ETH crash to $1,000 this year?']) {
      expect(odds('LONG', 85, q).stance).toBe('AGAINST');
    }
  });

  it('NEUTRAL in the band around 50, switching exactly at its edges', () => {
    const band = SECOND_OPINION_THRESHOLDS.oddsNeutralBandPts;
    expect(odds('LONG', 41)).toMatchObject({ stance: 'NEUTRAL', short: 'odds 41c' });
    expect(odds('LONG', 41).detail).toContain('no clear lean');
    expect(odds('LONG', 50).stance).toBe('NEUTRAL');
    expect(odds('LONG', 50 + band).stance).toBe('FOR');
    expect(odds('LONG', 50 + band - 0.1).stance).toBe('NEUTRAL');
    expect(odds('LONG', 50 - band).stance).toBe('AGAINST');
    expect(odds('LONG', 50 - band + 0.1).stance).toBe('NEUTRAL');
    expect(odds('SHORT', 50 - band).stance).toBe('FOR');
    expect(odds('SHORT', 50 + band, BEARISH_Q).stance).toBe('FOR');
    expect(odds('LONG', 41, BEARISH_Q).stance).toBe('NEUTRAL'); // 59% bullish
  });

  it('shows fractional cents to one decimal', () => {
    expect(odds('LONG', 41.46).short).toBe('odds 41.5c');
    expect(odds('LONG', 99.94).short).toBe('odds 99.9c');
    expect(odds('LONG', 68.0).short).toBe('odds 68c');
  });

  it('NA when the market is not live or the reading is unusable', () => {
    const notLive = f(buildSecondOpinion(input({ poly: poly({ liveSource: false, yesPriceCents: 68 }) })), 'ODDS');
    expect(notLive).toEqual({ id: 'ODDS', stance: 'NA', short: 'odds n/a', detail: 'Polymarket odds are not live for this signal.' });
    expect(odds('LONG', 0).stance).toBe('NA');
    expect(odds('LONG', -5).stance).toBe('NA');
    expect(odds('LONG', 150).stance).toBe('NA');
    expect(odds('LONG', Number.NaN).stance).toBe('NA');
    expect(odds('LONG', 68, '   ').stance).toBe('NA');
  });
});

describe('MOMENTUM factor (24h change)', () => {
  const momentum = (direction: 'LONG' | 'SHORT', change24hPct: number) =>
    f(buildSecondOpinion(input({ direction, hl: hl({ change24hPct }) })), 'MOMENTUM');

  it('FOR when the day moved with the direction', () => {
    expect(momentum('LONG', 4.2)).toEqual({
      id: 'MOMENTUM',
      stance: 'FOR',
      short: '24h +4.2%',
      detail: 'ETH is +4.2% over 24h: momentum is with a LONG.',
    });
    expect(momentum('SHORT', -4.2)).toMatchObject({ stance: 'FOR', short: '24h -4.2%' });
  });

  it('AGAINST when the day moved the other way', () => {
    expect(momentum('LONG', -4.2)).toMatchObject({ stance: 'AGAINST', short: '24h -4.2%' });
    expect(momentum('SHORT', 4.2)).toMatchObject({ stance: 'AGAINST', short: '24h +4.2%' });
    expect(momentum('SHORT', 4.2).detail).toBe('ETH is +4.2% over 24h: momentum is against a SHORT.');
  });

  it('NEUTRAL under the threshold, switching exactly at it', () => {
    const t = SECOND_OPINION_THRESHOLDS.momentumPct;
    expect(momentum('LONG', 0.4)).toMatchObject({ stance: 'NEUTRAL', short: '24h +0.4%' });
    expect(momentum('LONG', 0.4).detail).toBe('ETH is +0.4% over 24h: no clear momentum.');
    expect(momentum('LONG', t).stance).toBe('FOR');
    expect(momentum('LONG', t - 0.1).stance).toBe('NEUTRAL');
    expect(momentum('LONG', -t).stance).toBe('AGAINST');
    expect(momentum('LONG', -(t - 0.1)).stance).toBe('NEUTRAL');
    expect(momentum('SHORT', -t).stance).toBe('FOR');
  });

  it('prints zero without a sign', () => {
    expect(momentum('LONG', 0).short).toBe('24h 0.0%');
    expect(momentum('LONG', -0.04).short).toBe('24h 0.0%');
  });

  it('NA when Hyperliquid data is not live or the change is unusable', () => {
    const notLive = f(buildSecondOpinion(input({ hl: hl({ liveSource: false, change24hPct: 9 }) })), 'MOMENTUM');
    expect(notLive).toMatchObject({ stance: 'NA', short: '24h n/a' });
    expect(momentum('LONG', Number.NaN).stance).toBe('NA');
  });
});

describe('POSITION factor', () => {
  const position = (direction: 'LONG' | 'SHORT', over: Partial<SecondOpinionInput['hl']>) =>
    f(buildSecondOpinion(input({ direction, hl: hl(over) })), 'POSITION');

  it('AGAINST when the wearer already holds the opposite side', () => {
    expect(position('LONG', { openPosition: SHORT_POS })).toEqual({
      id: 'POSITION',
      stance: 'AGAINST',
      short: 'you hold SHORT',
      detail: 'You already hold a SHORT ETH position: a LONG order reduces or flips it instead of opening a fresh trade.',
    });
    expect(position('SHORT', { openPosition: LONG_POS })).toMatchObject({ stance: 'AGAINST', short: 'you hold LONG' });
  });

  it('NEUTRAL when it adds to the same side', () => {
    expect(position('LONG', { openPosition: LONG_POS })).toMatchObject({ stance: 'NEUTRAL', short: 'adds to LONG' });
    expect(position('SHORT', { openPosition: SHORT_POS })).toMatchObject({ stance: 'NEUTRAL', short: 'adds to SHORT' });
  });

  it('NA when flat', () => {
    expect(position('LONG', { openPosition: FLAT })).toEqual({
      id: 'POSITION',
      stance: 'NA',
      short: 'no position',
      detail: 'You hold no ETH position.',
    });
    expect(position('LONG', { openPosition: { ...SHORT_POS, szi: 0 } }).stance).toBe('NA');
  });

  it('NA when the position is unknown, even if a position object is present', () => {
    for (const positionStatus of ['NOT_CONFIGURED', 'UNAVAILABLE', 'DEMO', undefined] as const) {
      const p = position('LONG', { openPosition: SHORT_POS, positionStatus });
      expect(p).toMatchObject({ stance: 'NA', short: 'position n/a' });
      expect(p.detail.startsWith('Your open ETH position is not known: ')).toBe(true);
    }
  });
});

describe('verdict', () => {
  it('NO_DATA when every factor is NA', () => {
    const o = buildSecondOpinion(deadInput());
    expect(o.factors).toHaveLength(5);
    expect(o.factors.every((x) => x.stance === 'NA')).toBe(true);
    expect(o.verdict).toBe('NO_DATA');
    expect(o.hudLine).toBe('2ND: no data yet');
  });

  it('is not NO_DATA as soon as one factor can be evaluated', () => {
    const o = buildSecondOpinion(deadInput({ trackRecord: rec(5, 5) }));
    expect(o.verdict).toBe('MIXED');
    expect(o.hudLine).toBe('2ND: MIXED | caller 50%');
  });

  it('SUPPORTS: more for than against and nothing against', () => {
    const one = buildSecondOpinion(input({ trackRecord: rec(7, 3) }));
    expect(one.verdict).toBe('SUPPORTS');
    const all = buildSecondOpinion(
      input({ trackRecord: rec(7, 3), hl: hl({ fundingRateBp: -0.8, change24hPct: 4.2 }), poly: poly({ yesPriceCents: 68 }) }),
    );
    expect(stances(all)).toEqual({ CALLER: 'FOR', FUNDING: 'FOR', ODDS: 'FOR', MOMENTUM: 'FOR', POSITION: 'NA' });
    expect(all.verdict).toBe('SUPPORTS');
  });

  it('AGAINST: more against than for', () => {
    const onlyAgainst = buildSecondOpinion(input({ trackRecord: rec(3, 5) }));
    expect(onlyAgainst.verdict).toBe('AGAINST');
    const twoToOne = buildSecondOpinion(
      input({ trackRecord: rec(3, 5), hl: hl({ fundingRateBp: 0.8, change24hPct: 4.2 }) }),
    );
    expect(stances(twoToOne)).toMatchObject({ CALLER: 'AGAINST', FUNDING: 'AGAINST', MOMENTUM: 'FOR' });
    expect(twoToOne.verdict).toBe('AGAINST');
  });

  it('MIXED: for wins but something is against, a tie, or nothing leans', () => {
    const twoForOneAgainst = buildSecondOpinion(
      input({ trackRecord: rec(7, 3), hl: hl({ fundingRateBp: 0.8, change24hPct: 4.2 }) }),
    );
    expect(stances(twoForOneAgainst)).toMatchObject({ CALLER: 'FOR', FUNDING: 'AGAINST', MOMENTUM: 'FOR' });
    expect(twoForOneAgainst.verdict).toBe('MIXED');
    const tie = buildSecondOpinion(input({ trackRecord: rec(7, 3), hl: hl({ fundingRateBp: 0.8 }) }));
    expect(tie.verdict).toBe('MIXED');
    expect(buildSecondOpinion(input()).verdict).toBe('MIXED');
  });
});

describe('hudLine', () => {
  it('matches the documented example', () => {
    const o = buildSecondOpinion(
      input({ trackRecord: rec(3, 5), hl: hl({ fundingRateBp: 0.8 }), poly: poly({ liveSource: false }) }),
    );
    expect(o.hudLine).toBe('2ND: AGAINST | caller 38% | funding vs you');
  });

  it('puts AGAINST fragments first, then FOR, then NEUTRAL', () => {
    const o = buildSecondOpinion(input({ trackRecord: rec(7, 3), poly: poly({ yesPriceCents: 22 }) }));
    expect(stances(o)).toMatchObject({ CALLER: 'FOR', FUNDING: 'NEUTRAL', ODDS: 'AGAINST', MOMENTUM: 'NEUTRAL' });
    expect(o.hudLine).toBe('2ND: MIXED | odds 22c | caller 70% | funding flat');
    // `factors` keeps its fixed order; only the HUD line is re-ordered.
    expect(o.factors.map((x) => x.id)).toEqual(['CALLER', 'FUNDING', 'ODDS', 'MOMENTUM', 'POSITION']);
  });

  it('leads with a conflicting open position', () => {
    const o = buildSecondOpinion(input({ trackRecord: rec(3, 5), hl: hl({ openPosition: SHORT_POS }) }));
    expect(o.hudLine).toBe('2ND: AGAINST | you hold SHORT | caller 38%');
  });

  it('leaves NA factors off the line but keeps them in factors', () => {
    const o = buildSecondOpinion(deadInput({ hl: hl({ change24hPct: 4.2, positionStatus: 'UNAVAILABLE' }) }));
    expect(stances(o)).toEqual({ CALLER: 'NA', FUNDING: 'NEUTRAL', ODDS: 'NA', MOMENTUM: 'FOR', POSITION: 'NA' });
    expect(o.hudLine).toBe('2ND: SUPPORTS | 24h +4.2% | funding flat');
    expect(o.hudLine).not.toContain('unproven');
    expect(o.hudLine).not.toContain('n/a');
  });

  it('drops trailing fragments that do not fit, never the leading warning', () => {
    const o = buildSecondOpinion(
      input({
        direction: 'LONG',
        trackRecord: rec(3, 5),
        hl: hl({ fundingRateBp: 0.8, change24hPct: -4.2, openPosition: SHORT_POS }),
        poly: poly({ yesPriceCents: 22 }),
      }),
    );
    expect(Object.values(stances(o))).toEqual(['AGAINST', 'AGAINST', 'AGAINST', 'AGAINST', 'AGAINST']);
    expect(o.verdict).toBe('AGAINST');
    expect(o.hudLine).toBe('2ND: AGAINST | you hold SHORT | caller 38%');
    expect(o.hudLine.length).toBeLessThanOrEqual(50);
  });

  it('never lets a NEUTRAL fragment push out an AGAINST one', () => {
    const o = buildSecondOpinion(
      input({ trackRecord: rec(7, 3), callerDirection: 'SHORT', hl: hl({ fundingRateBp: 0.8, openPosition: LONG_POS }) }),
    );
    expect(stances(o)).toMatchObject({ CALLER: 'AGAINST', FUNDING: 'AGAINST', POSITION: 'NEUTRAL' });
    expect(o.hudLine).toBe('2ND: AGAINST | fading caller 70% | funding vs you');
    expect(o.hudLine.length).toBe(49);
  });

  it('stays within the limits for long and extreme inputs', () => {
    const longQuestion = `Will ETH dip below $1,500 \u2014 ${'really '.repeat(80)}soon?`;
    const o = buildSecondOpinion(
      input({
        direction: 'SHORT',
        trackRecord: rec(100, 0, { sender: `@${'x'.repeat(200)}`, windowDays: 3650 }),
        callerDirection: 'LONG',
        hl: hl({ fundingRateBp: -99_999.1234, change24hPct: 123_456.789, openPosition: LONG_POS }),
        poly: poly({ yesPriceCents: 99.94, question: longQuestion }),
      }),
    );
    expect(o.hudLine.length).toBeLessThanOrEqual(50);
    expect(o.hudLine.startsWith('2ND: AGAINST | you hold LONG | ')).toBe(true);
    expect(f(o, 'CALLER').short).toBe('fading caller 100%');
    expect(f(o, 'MOMENTUM').short).toBe('24h +123456.8%');
    for (const x of o.factors) {
      expect(x.short.length).toBeLessThanOrEqual(18);
      expect(x.short).toMatch(ASCII);
      expect(x.detail).not.toMatch(/[\u2013\u2014]/);
    }
    // The question is quoted in the detail, clipped, with the dash made plain.
    expect(f(o, 'ODDS').detail.length).toBeLessThan(260);
    expect(f(o, 'ODDS').detail).toContain('"Will ETH dip below $1,500 - really');
  });

  it('holds its format over a sweep of every factor state', () => {
    const records = [null, rec(7, 3), rec(5, 5), rec(3, 5), rec(100, 0)];
    const fundings = [Number.NaN, -1234.567, 0.125, 0.8];
    const yesPrices = [0, 3.3, 50, 68, 99.9];
    const changes = [-99.9, 0, 1234.5];
    const positions: Array<Partial<SecondOpinionInput['hl']>> = [
      { openPosition: FLAT },
      { openPosition: LONG_POS },
      { openPosition: SHORT_POS },
      { openPosition: SHORT_POS, positionStatus: 'DEMO' },
    ];
    const callerDirections = [undefined, 'SHORT', 'NEUTRAL'] as const;
    let checked = 0;
    for (const direction of ['LONG', 'SHORT'] as const) {
      for (const trackRecord of records) {
        for (const fundingRateBp of fundings) {
          for (const yesPriceCents of yesPrices) {
            for (const change24hPct of changes) {
              for (const pos of positions) {
                for (const callerDirection of callerDirections) {
                  for (const live of [true, false]) {
                    const o = buildSecondOpinion({
                      coin: 'BTC',
                      direction,
                      trackRecord,
                      callerDirection,
                      hl: hl({ liveSource: live, fundingRateBp, change24hPct, ...pos }),
                      poly: poly({ liveSource: live, yesPriceCents, question: checked % 2 ? BULLISH_Q : BEARISH_Q }),
                    });
                    checked += 1;
                    expect(o.hudLine.length).toBeLessThanOrEqual(50);
                    expect(o.hudLine).toMatch(ASCII);
                    expect(o.hudLine.startsWith('2ND: ')).toBe(true);
                    expect(o.factors.map((x) => x.id)).toEqual(['CALLER', 'FUNDING', 'ODDS', 'MOMENTUM', 'POSITION']);
                    const shown = o.factors.filter((x) => x.stance !== 'NA');
                    const against = shown.filter((x) => x.stance === 'AGAINST');
                    const votesFor = shown.filter((x) => x.stance === 'FOR').length;
                    if (shown.length === 0) {
                      expect(o.verdict).toBe('NO_DATA');
                      expect(o.hudLine).toBe('2ND: no data yet');
                    } else {
                      const expected =
                        against.length > votesFor ? 'AGAINST' : votesFor > 0 && against.length === 0 ? 'SUPPORTS' : 'MIXED';
                      expect(o.verdict).toBe(expected);
                      const parts = o.hudLine.split(' | ');
                      expect(parts[0]).toBe(`2ND: ${expected}`);
                      // At least one fragment always fits, and a fragment is only ever a factor's short text.
                      expect(parts.length).toBeGreaterThanOrEqual(2);
                      const shorts = shown.map((x) => x.short);
                      for (const part of parts.slice(1)) expect(shorts).toContain(part);
                      // With anything against, the first fragment is an AGAINST one.
                      if (against.length) expect(against.map((x) => x.short)).toContain(parts[1]);
                    }
                    for (const x of o.factors) {
                      expect(x.short.length).toBeGreaterThan(0);
                      expect(x.short.length).toBeLessThanOrEqual(18);
                      expect(x.short).toMatch(ASCII);
                      expect(x.detail.endsWith('.')).toBe(true);
                      expect(x.detail).not.toMatch(/[\u2013\u2014]/);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(2 * 5 * 4 * 5 * 3 * 4 * 3 * 2);
  }, 30_000);
});

describe('secondOpinionForSignal', () => {
  function hydrated(direction: 'LONG' | 'SHORT' | 'NEUTRAL', overrides: Partial<HydratedSignal> = {}): HydratedSignal {
    return {
      signal: {
        messageId: 7,
        chatId: '-1001',
        chatTitle: 'Macro Desk',
        senderHandle: '@MacroDesk',
        rawText: 'ETH breaking out',
        distilledText: 'ETH breaking out',
        timestamp: 1_800_000_000_000,
        detectedTicker: 'ETH',
        detectedDirection: direction,
        polymarketQuery: 'ETH above $4,000',
      },
      hyperliquid: {
        coin: 'ETH',
        markPx: 3452.4,
        change24hPct: 4.2,
        fundingRateBp: 0.125,
        sparklinePts: [],
        liveSource: true,
        endpointUrl: 'https://api.hyperliquid-testnet.xyz/info',
        openPosition: FLAT,
        positionStatus: 'LIVE',
      },
      polymarket: {
        conditionId: '0xabc',
        question: BULLISH_Q,
        yesPriceCents: 68,
        delta1hCents: 0,
        volumeUsd: 1000,
        liveSource: true,
        endpointUrl: 'https://gamma-api.polymarket.com',
      },
      gramWallet: { recipientHandle: '', suggestedUsdt: 0, deepLink: '' },
      smartDrafts: [],
      trackRecord: rec(7, 3),
      ...overrides,
    };
  }

  it("defaults to the signal's own direction", () => {
    const long = secondOpinionForSignal(hydrated('LONG'));
    expect(long).toMatchObject({ direction: 'LONG', coin: 'ETH', verdict: 'SUPPORTS' });
    expect(long?.hudLine).toBe('2ND: SUPPORTS | caller 70% | odds 68c | 24h +4.2%');
    const short = secondOpinionForSignal(hydrated('SHORT'));
    expect(short).toMatchObject({ direction: 'SHORT', verdict: 'AGAINST' });
    expect(short?.hudLine).toBe('2ND: AGAINST | odds 68c | 24h +4.2% | caller 70%');
  });

  it('equals buildSecondOpinion on the same fields', () => {
    const h = hydrated('LONG');
    expect(secondOpinionForSignal(h)).toEqual(
      buildSecondOpinion({ coin: 'ETH', direction: 'LONG', trackRecord: h.trackRecord, hl: h.hyperliquid, poly: h.polymarket }),
    );
  });

  it('returns null for a NEUTRAL signal with no override', () => {
    expect(secondOpinionForSignal(hydrated('NEUTRAL'))).toBeNull();
    expect(secondOpinionForSignal(hydrated('NEUTRAL'), undefined)).toBeNull();
  });

  it('a NEUTRAL signal with an override gets an opinion without a caller vote', () => {
    const o = secondOpinionForSignal(hydrated('NEUTRAL'), 'LONG');
    expect(o).not.toBeNull();
    expect(o).toMatchObject({ direction: 'LONG', verdict: 'SUPPORTS' });
    expect(o?.factors.find((x) => x.id === 'CALLER')).toMatchObject({ stance: 'NA', short: 'no call to follow' });
    expect(o?.hudLine).toBe('2ND: SUPPORTS | odds 68c | 24h +4.2%');
  });

  it('an override against the call fades the caller', () => {
    const o = secondOpinionForSignal(hydrated('LONG'), 'SHORT');
    expect(o).toMatchObject({ direction: 'SHORT', verdict: 'AGAINST' });
    expect(o?.factors.find((x) => x.id === 'CALLER')).toMatchObject({ stance: 'AGAINST', short: 'fading caller 70%' });
    expect(o?.hudLine).toBe('2ND: AGAINST | fading caller 70% | odds 68c');
    // An override that agrees with the call changes nothing.
    expect(secondOpinionForSignal(hydrated('LONG'), 'LONG')).toEqual(secondOpinionForSignal(hydrated('LONG')));
  });

  it('reports NO_DATA for an offline demo card instead of inventing a view', () => {
    const base = hydrated('LONG');
    const o = secondOpinionForSignal(
      hydrated('LONG', {
        trackRecord: null,
        hyperliquid: { ...base.hyperliquid, liveSource: false, positionStatus: 'DEMO', openPosition: LONG_POS },
        polymarket: { ...base.polymarket, liveSource: false },
      }),
    );
    expect(o).toMatchObject({ verdict: 'NO_DATA', hudLine: '2ND: no data yet' });
  });

  it('works without a trackRecord field at all', () => {
    const h = hydrated('LONG');
    delete h.trackRecord;
    expect(secondOpinionForSignal(h)?.factors[0]).toMatchObject({ id: 'CALLER', stance: 'NA', short: 'caller unproven' });
  });
});
