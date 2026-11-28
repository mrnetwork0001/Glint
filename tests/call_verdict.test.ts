import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildCallVerdict,
  CALL_VERDICT_DISCLAIMER,
  CALL_VERDICT_RULES,
  callerStandingFor,
  callVerdictForSignal,
  NO_DATA_LINE,
  reasonRank,
  verdictNamesCaller,
} from '../src/domain/call_verdict.ts';
import { getInitialHydratedSignals } from '../src/domain/default_signals.ts';
import { sizeForRecord } from '../src/domain/record_sizing.ts';
import { buildSecondOpinion, secondOpinionForSignal, type SecondOpinionInput } from '../src/domain/second_opinion.ts';
import type { HydratedSignal, SenderTrackRecord } from '../src/types/glint.ts';
import type {
  CallVerdictWord,
  OpinionFactor,
  OpinionFactorId,
  OpinionStance,
  OpinionVerdict,
  RecordSizing,
  SecondOpinion,
  SizingTier,
} from '../src/types/glint_plus.ts';

const ASCII = /^[\x20-\x7E]*$/;
const BULLISH_Q = 'Will ETH be above $4,000 on December 31?';
const FLAT = { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 0, side: 'FLAT' as const };

function rec(green: number, red: number): SenderTrackRecord {
  const total = green + red;
  return {
    sender: '@MacroDesk',
    green,
    red,
    total,
    pending: 0,
    winRatePct: total === 0 ? null : Math.round((green / total) * 100),
    avgMovePct: 1.2,
    windowDays: 30,
    hudLabel: `@MacroDesk ${green}/${total} green 30d`,
  };
}

const RECORDS: Record<SizingTier, SenderTrackRecord | null> = {
  PROVEN: rec(7, 3),
  MIXED: rec(5, 5),
  WEAK: rec(3, 5),
  UNPROVEN: rec(2, 1),
};

/** Live market, quiet on every axis. Tests move one thing at a time. */
function opinionFor(
  overrides: Partial<Omit<SecondOpinionInput, 'hl' | 'poly'>> & { hl?: Partial<SecondOpinionInput['hl']>; poly?: Partial<SecondOpinionInput['poly']> } = {}
): SecondOpinion {
  const { hl, poly, ...rest } = overrides;
  return buildSecondOpinion({
    coin: 'ETH',
    direction: 'LONG',
    trackRecord: rec(5, 5),
    ...rest,
    hl: { liveSource: true, fundingRateBp: 0.125, change24hPct: 0.4, openPosition: FLAT, positionStatus: 'LIVE', ...hl },
    poly: { liveSource: true, yesPriceCents: 50, question: BULLISH_Q, ...poly },
  });
}

function sizing(record: SenderTrackRecord | null): RecordSizing {
  return sizeForRecord({ baseNotionalUsd: 250, record });
}

/** A hand-built opinion, for combinations the real second opinion cannot produce. */
function syntheticOpinion(verdict: OpinionVerdict, stances: Partial<Record<OpinionFactorId, OpinionStance>> = {}): SecondOpinion {
  const f = (id: OpinionFactorId, short: string, detail: string): OpinionFactor => ({ id, stance: stances[id] ?? 'NA', short, detail });
  return {
    direction: 'LONG',
    coin: 'ETH',
    verdict,
    factors: [
      f('CALLER', 'caller 50%', 'Caller is 5 of 10 green over 30 days (50%).'),
      f('FUNDING', stances.FUNDING === 'AGAINST' ? 'funding vs you' : 'funding pays you', ''),
      f('ODDS', 'odds 72c', ''),
      f('MOMENTUM', '24h -3.8%', ''),
      f('POSITION', 'you hold SHORT', ''),
    ],
    hudLine: `2ND: ${verdict}`,
  };
}

describe('the word: every second-opinion verdict x caller tier', () => {
  const EXPECTED: Record<OpinionVerdict, Record<SizingTier, CallVerdictWord>> = {
    NO_DATA: { PROVEN: 'NO DATA', MIXED: 'NO DATA', WEAK: 'NO DATA', UNPROVEN: 'NO DATA' },
    AGAINST: { PROVEN: 'EVIDENCE AGAINST', MIXED: 'EVIDENCE AGAINST', WEAK: 'EVIDENCE AGAINST', UNPROVEN: 'EVIDENCE AGAINST' },
    SUPPORTS: { PROVEN: 'EVIDENCE FOR', MIXED: 'LEANS FOR', WEAK: 'LEANS FOR', UNPROVEN: 'LEANS FOR' },
    MIXED: { PROVEN: 'MIXED', MIXED: 'MIXED', WEAK: 'EVIDENCE AGAINST', UNPROVEN: 'MIXED' },
  };
  const VERDICTS: OpinionVerdict[] = ['NO_DATA', 'AGAINST', 'SUPPORTS', 'MIXED'];
  const TIERS: SizingTier[] = ['PROVEN', 'MIXED', 'WEAK', 'UNPROVEN'];

  it('the exported table is the documented one', () => {
    expect(CALL_VERDICT_RULES).toEqual(EXPECTED);
  });

  for (const verdict of VERDICTS) {
    for (const tier of TIERS) {
      it(`${verdict} + ${tier} caller -> ${EXPECTED[verdict][tier]}`, () => {
        // The CALLER stance that tier has in the real second opinion, so the standing is the tier.
        const callerStance: OpinionStance = tier === 'PROVEN' ? 'FOR' : tier === 'WEAK' ? 'AGAINST' : tier === 'MIXED' ? 'NEUTRAL' : 'NA';
        const opinion = syntheticOpinion(verdict, verdict === 'NO_DATA' ? {} : { CALLER: callerStance, FUNDING: 'AGAINST', ODDS: 'FOR' });
        const v = buildCallVerdict({ opinion, sizing: sizing(RECORDS[tier]), direction: 'LONG' });
        expect(v?.word).toBe(EXPECTED[verdict][tier]);
        expect(v?.hudLine.startsWith(`${v.word}`)).toBe(true);
        expect(v?.hudLine.length).toBeLessThanOrEqual(50);
        expect(v?.hudLine).toMatch(ASCII);
        expect(v?.reason).toMatch(ASCII);
        expect(v?.reason).toMatch(/\.$/);
      });
    }
  }

  it('real evidence: the examples of the card', () => {
    // Weak caller, crowded funding: skip.
    let o = opinionFor({ trackRecord: rec(3, 5), hl: { fundingRateBp: 0.9 } });
    expect(o.verdict).toBe('AGAINST');
    let v = buildCallVerdict({ opinion: o, sizing: sizing(rec(3, 5)), direction: 'LONG' });
    expect(v).toEqual({
      word: 'EVIDENCE AGAINST',
      hudLine: 'EVIDENCE AGAINST: caller 3/8, funding against you',
      reason: 'Evidence against: the caller is 3 of 8 green and funding is against a long.',
    });

    // Proven caller, odds lean with the call: follow.
    o = opinionFor({ trackRecord: rec(7, 3), poly: { yesPriceCents: 72 } });
    expect(o.verdict).toBe('SUPPORTS');
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(7, 3)), direction: 'LONG' });
    expect(v?.hudLine).toBe('EVIDENCE FOR: caller 7/10, odds agree');
    expect(v?.reason).toBe('Evidence for: the caller is 7 of 10 green and Polymarket odds agree with a long.');

    // No record yet, odds lean with the call: follow, small.
    o = opinionFor({ trackRecord: null, poly: { yesPriceCents: 72 } });
    expect(o.verdict).toBe('SUPPORTS');
    v = buildCallVerdict({ opinion: o, sizing: sizing(null), direction: 'LONG' });
    expect(v?.hudLine).toBe('LEANS FOR: caller unproven, odds agree');
    expect(v?.reason).toBe('Leans for: the caller is unproven and Polymarket odds agree with a long.');

    // A mixed record that the odds support is still not a full follow.
    o = opinionFor({ trackRecord: rec(5, 5), poly: { yesPriceCents: 72 } });
    expect(o.verdict).toBe('SUPPORTS');
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(5, 5)), direction: 'LONG' });
    expect(v?.hudLine).toBe('LEANS FOR: caller 5/10, odds agree');

    // Proven caller but the day runs against the call: caution, one reason from each side.
    o = opinionFor({ trackRecord: rec(7, 3), hl: { change24hPct: -3.8 } });
    expect(o.verdict).toBe('MIXED');
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(7, 3)), direction: 'LONG' });
    expect(v?.hudLine).toBe('MIXED: 24h -3.8% against you, caller 7/10');
    expect(v?.reason).toBe('Mixed: the 24h move (-3.8%) is against a long and the caller is 7 of 10 green.');

    // A tie with a losing record is a skip.
    o = opinionFor({ trackRecord: rec(3, 5), poly: { yesPriceCents: 72 } });
    expect(o.verdict).toBe('MIXED');
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(3, 5)), direction: 'LONG' });
    expect(v?.hudLine).toBe('EVIDENCE AGAINST: caller 3/8, odds agree');

    // Nothing live and no record.
    o = opinionFor({ trackRecord: null, hl: { liveSource: false, positionStatus: 'NOT_CONFIGURED' }, poly: { liveSource: false } });
    expect(o.verdict).toBe('NO_DATA');
    v = buildCallVerdict({ opinion: o, sizing: sizing(null), direction: 'LONG' });
    expect(v?.word).toBe('NO DATA');
    expect(v?.hudLine).toBe(NO_DATA_LINE);
    expect(v?.hudLine).toBe('NO DATA: nothing to check this call against');
  });

  it('nothing is invented: no opinion is NO DATA, a NEUTRAL call has no verdict', () => {
    expect(buildCallVerdict({ opinion: null, sizing: null, direction: 'LONG' })?.word).toBe('NO DATA');
    expect(buildCallVerdict({ opinion: undefined, sizing: sizing(rec(7, 3)), direction: 'SHORT' })?.word).toBe('NO DATA');
    expect(buildCallVerdict({ opinion: opinionFor(), sizing: sizing(rec(5, 5)), direction: 'NEUTRAL' })).toBeNull();
    expect(buildCallVerdict({ opinion: null, sizing: null, direction: 'NEUTRAL' })).toBeNull();
  });

  it('says what it is: a count of evidence, not a prediction and not financial advice', () => {
    expect(CALL_VERDICT_DISCLAIMER).toMatch(/counts the evidence/);
    expect(CALL_VERDICT_DISCLAIMER).toMatch(/fixed rules/);
    expect(CALL_VERDICT_DISCLAIMER).toMatch(/does not predict/);
    expect(CALL_VERDICT_DISCLAIMER).toMatch(/not financial advice/);
  });

  it('the disclaimer appears once on the landing page and once in the README', () => {
    const count = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').split(CALL_VERDICT_DISCLAIMER).length - 1;
    expect(count('../landing/index.html')).toBe(1);
    expect(count('../README.md')).toBe(1);
  });

  it('describes the evidence and never instructs: no word tells the wearer what to do', () => {
    const words = new Set(Object.values(CALL_VERDICT_RULES).flatMap((row) => Object.values(row)));
    for (const w of words) expect(w).not.toMatch(/FOLLOW|SKIP|BUY|SELL|CAUTION|TAKE|AVOID/);
    expect([...words].sort()).toEqual(['EVIDENCE AGAINST', 'EVIDENCE FOR', 'LEANS FOR', 'MIXED', 'NO DATA']);
  });
});

describe('the caller standing', () => {
  it('is the sizing tier for a trade that follows the call, and falls back to the CALLER stance', () => {
    for (const tier of ['PROVEN', 'MIXED', 'WEAK', 'UNPROVEN'] as const) {
      const o = opinionFor({ trackRecord: RECORDS[tier] });
      expect(callerStandingFor(o, sizing(RECORDS[tier]))).toBe(tier);
      expect(callerStandingFor(o, null)).toBe(tier);
    }
  });

  it('a trade against the call reads the record the other way and never reads EVIDENCE FOR', () => {
    // Fading a caller who is usually right: the record argues against this trade.
    let o = opinionFor({ direction: 'SHORT', callerDirection: 'LONG', trackRecord: rec(7, 3), poly: { yesPriceCents: 28 } });
    expect(o.factors[0].short).toBe('vs caller 70%');
    expect(callerStandingFor(o, sizing(rec(7, 3)))).toBe('WEAK');
    let v = buildCallVerdict({ opinion: o, sizing: sizing(rec(7, 3)), direction: 'SHORT' });
    expect(o.verdict).toBe('MIXED');
    expect(v?.word).toBe('EVIDENCE AGAINST');
    expect(v?.hudLine).toBe('EVIDENCE AGAINST: vs caller 7/10, odds agree');
    expect(v?.reason).toBe('Evidence against: you are trading against a caller who is 7 of 10 green and Polymarket odds agree with a short.');

    // Fading a caller who is usually wrong: evidence for the trade, but not a record of its own.
    o = opinionFor({ direction: 'SHORT', callerDirection: 'LONG', trackRecord: rec(3, 5) });
    expect(o.verdict).toBe('SUPPORTS');
    expect(callerStandingFor(o, sizing(rec(3, 5)))).toBe('MIXED');
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(3, 5)), direction: 'SHORT' });
    expect(v?.word).toBe('LEANS FOR');
    expect(v?.hudLine).toBe('LEANS FOR: vs caller 3/8, funding flat');
  });

  it('a message that is not a call leaves the caller out of it', () => {
    const o = opinionFor({ callerDirection: 'NEUTRAL', trackRecord: rec(7, 3), poly: { yesPriceCents: 72 } });
    expect(callerStandingFor(o, sizing(rec(7, 3)))).toBe('UNPROVEN');
    const v = buildCallVerdict({ opinion: o, sizing: sizing(rec(7, 3)), direction: 'LONG' });
    expect(v?.hudLine).toBe('LEANS FOR: not a call, odds agree');
  });
});

describe('the line: at most two reasons, the strongest first, within 50 characters', () => {
  it('ranks against, then a caller who does not carry the call, then for, then neutral; NA is not named', () => {
    const f = (id: OpinionFactorId, stance: OpinionStance): OpinionFactor => ({ id, stance, short: '', detail: '' });
    expect(reasonRank(f('FUNDING', 'AGAINST'))).toBe(0);
    expect(reasonRank(f('CALLER', 'AGAINST'))).toBe(0);
    expect(reasonRank(f('CALLER', 'NA'))).toBe(1);
    expect(reasonRank(f('CALLER', 'NEUTRAL'))).toBe(1);
    expect(reasonRank(f('CALLER', 'FOR'))).toBe(2);
    expect(reasonRank(f('ODDS', 'FOR'))).toBe(2);
    expect(reasonRank(f('FUNDING', 'NEUTRAL'))).toBe(3);
    expect(reasonRank(f('ODDS', 'NA'))).toBeNull();
  });

  it('an AGAINST reason comes before a FOR reason, and the own position before everything', () => {
    // Odds for, funding against, proven caller: 2 for, 1 against -> MIXED -> MIXED.
    let o = opinionFor({ trackRecord: rec(7, 3), hl: { fundingRateBp: 0.9 }, poly: { yesPriceCents: 72 } });
    let v = buildCallVerdict({ opinion: o, sizing: sizing(rec(7, 3)), direction: 'LONG' });
    expect(v?.hudLine).toBe('MIXED: funding against you, caller 7/10');

    // Holding the other side outranks the rest.
    o = opinionFor({
      trackRecord: rec(3, 5),
      hl: { fundingRateBp: 0.9, openPosition: { szi: -0.5, entryPx: 3000, unrealizedPnl: -12, leverage: 2, side: 'SHORT' } },
    });
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(3, 5)), direction: 'LONG' });
    expect(v?.hudLine).toBe('EVIDENCE AGAINST: you hold SHORT, caller 3/8');
    expect(v?.reason).toBe('Evidence against: you already hold a short and the caller is 3 of 8 green.');

    // Two reasons at most, even with four against.
    o = opinionFor({ trackRecord: rec(3, 5), hl: { fundingRateBp: 0.9, change24hPct: -12.4 }, poly: { yesPriceCents: 20 } });
    v = buildCallVerdict({ opinion: o, sizing: sizing(rec(3, 5)), direction: 'LONG' });
    expect(v?.hudLine).toBe('EVIDENCE AGAINST: caller 3/8, funding against you');
    expect(v?.hudLine.split(': ')[1].split(', ')).toHaveLength(2);
  });

  it('a pair that does not fit is shortened, never cut', () => {
    const o = opinionFor({ trackRecord: null, hl: { fundingRateBp: 0.9, change24hPct: -10.2 } });
    expect(o.verdict).toBe('AGAINST');
    const v = buildCallVerdict({ opinion: o, sizing: sizing(null), direction: 'LONG' });
    // The long pair is 61 characters: the second reason takes its shortest form (49 characters).
    expect(v?.hudLine).toHaveLength(49);
    expect(v?.hudLine).toBe('EVIDENCE AGAINST: funding against you, 24h -10.2%');

    const fade = opinionFor({ direction: 'SHORT', callerDirection: 'LONG', trackRecord: rec(30, 50), hl: { change24hPct: -10.2 } });
    const fv = buildCallVerdict({ opinion: fade, sizing: sizing(rec(30, 50)), direction: 'SHORT' });
    expect(fv?.word).toBe('LEANS FOR');
    // Both long forms fit (47 characters).
    expect(fv?.hudLine).toBe('LEANS FOR: vs caller 30/80, 24h -10.2% with you');
  });

  it('every combination of evidence gives an ASCII line of at most 50 characters and a full sentence', () => {
    const records = [null, rec(2, 1), rec(3, 5), rec(5, 5), rec(7, 3), rec(138, 200)];
    const fundings = [-0.9, 0.125, 0.9];
    const odds = [20, 50, 80];
    const moves = [-12.4, 0.4, 12.4];
    const positions = [FLAT, { szi: -0.5, entryPx: 3000, unrealizedPnl: -12, leverage: 2, side: 'SHORT' as const }, { szi: 0.5, entryPx: 3000, unrealizedPnl: 12, leverage: 2, side: 'LONG' as const }];
    const words = new Set<string>();
    let n = 0;
    for (const trackRecord of records)
      for (const fundingRateBp of fundings)
        for (const yesPriceCents of odds)
          for (const change24hPct of moves)
            for (const openPosition of positions)
              for (const direction of ['LONG', 'SHORT'] as const)
                for (const callerDirection of ['LONG', 'SHORT', 'NEUTRAL'] as const) {
                  const o = opinionFor({ direction, callerDirection, trackRecord, hl: { fundingRateBp, change24hPct, openPosition }, poly: { yesPriceCents } });
                  const v = buildCallVerdict({ opinion: o, sizing: sizing(trackRecord), direction });
                  n++;
                  if (!v) throw new Error('a directional trade always has a verdict');
                  words.add(v.word);
                  expect(v.hudLine.length).toBeLessThanOrEqual(50);
                  expect(v.hudLine).toMatch(ASCII);
                  expect(v.hudLine).not.toMatch(/--/);
                  expect(v.hudLine.startsWith(`${v.word}: `)).toBe(true);
                  expect(v.hudLine.split(': ')[1].split(', ').length).toBeLessThanOrEqual(2);
                  expect(v.reason).toMatch(ASCII);
                  expect(v.reason).toMatch(/^[A-Z][a-z ]+: .+\.$/);
                  // The word follows the table for the standing the module itself reports.
                  expect(v.word).toBe(CALL_VERDICT_RULES[o.verdict][callerStandingFor(o, sizing(trackRecord))]);
                  // EVIDENCE FOR needs nothing against the trade.
                  if (v.word === 'EVIDENCE FOR') expect(o.factors.some((f) => f.stance === 'AGAINST')).toBe(false);
                }
    expect(n).toBe(6 * 3 * 3 * 3 * 3 * 2 * 3);
    expect([...words].sort()).toEqual(['EVIDENCE AGAINST', 'EVIDENCE FOR', 'LEANS FOR', 'MIXED']);
  });
});

describe('callVerdictForSignal', () => {
  function liveSignal(overrides: Partial<HydratedSignal> = {}): HydratedSignal {
    const base = getInitialHydratedSignals()[0];
    const h: HydratedSignal = {
      ...base,
      demo: false,
      source: 'LIVE_TELEGRAM',
      trackRecord: rec(3, 5),
      hyperliquid: { ...base.hyperliquid, liveSource: true, fundingRateBp: 0.9, positionStatus: 'LIVE', openPosition: FLAT },
      ...overrides,
    };
    return { ...h, secondOpinion: secondOpinionForSignal(h), sizing: sizeForRecord({ baseNotionalUsd: 250, record: h.trackRecord }) };
  }

  it('is the verdict on the call, from the opinion and sizing the card carries', () => {
    const h = liveSignal();
    expect(h.signal.detectedDirection).toBe('LONG');
    const v = callVerdictForSignal(h);
    expect(v).toEqual(buildCallVerdict({ opinion: h.secondOpinion, sizing: h.sizing, direction: 'LONG' }));
    expect(v?.word).toBe('EVIDENCE AGAINST');
    expect(v?.hudLine).toMatch(/^EVIDENCE AGAINST: caller 3\/8, /);
    expect(verdictNamesCaller(v)).toBe(true);
    // A card from a server without the opinion field is evaluated from the same evidence.
    expect(callVerdictForSignal({ ...h, secondOpinion: undefined })).toEqual(v);
  });

  it('a NEUTRAL message has no verdict, unless a direction is chosen for it', () => {
    const base = liveSignal();
    const h: HydratedSignal = { ...base, signal: { ...base.signal, detectedDirection: 'NEUTRAL' }, secondOpinion: null };
    expect(callVerdictForSignal(h)).toBeNull();
    const chosen = callVerdictForSignal(h, 'LONG');
    expect(chosen).not.toBeNull();
    expect(chosen?.hudLine).not.toMatch(/caller \d/);
    expect(chosen?.word).not.toBe('EVIDENCE FOR');
  });

  it('a payment request has no verdict: an invoice is not a trade call', () => {
    const h = liveSignal({ invoice: { amount: 5, asset: 'TON', matched: '5 TON' } });
    expect(callVerdictForSignal(h)).toBeNull();
    expect(verdictNamesCaller(null)).toBe(false);
    // A trade the wearer dictates on that card is still checked.
    expect(callVerdictForSignal(h, 'LONG')?.word).toBe('EVIDENCE AGAINST');
  });

  it('another direction than the call is evaluated as a trade against the caller', () => {
    const h = liveSignal();
    const fade = callVerdictForSignal(h, 'SHORT');
    expect(fade).toEqual(buildCallVerdict({ opinion: secondOpinionForSignal(h, 'SHORT'), sizing: h.sizing, direction: 'SHORT' }));
    expect(fade?.hudLine).toContain('vs caller 3/8');
    expect(fade?.word).not.toBe('EVIDENCE FOR');
  });

  it('a demo card with nothing live says NO DATA', () => {
    const base = getInitialHydratedSignals()[0];
    const h: HydratedSignal = {
      ...base,
      trackRecord: null,
      hyperliquid: { ...base.hyperliquid, liveSource: false, positionStatus: 'DEMO' },
      polymarket: { ...base.polymarket, liveSource: false },
    };
    const v = callVerdictForSignal(h);
    expect(v?.word).toBe('NO DATA');
    expect(verdictNamesCaller(v)).toBe(false);
  });
});
