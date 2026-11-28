/**
 * Call verdict: pure domain logic (no I/O, no language model: this is RULES).
 *
 * One line that says where the evidence on the card points, before anything else is read:
 *
 *   EVIDENCE AGAINST: caller 3/8, funding against you
 *   LEANS FOR: caller unproven, odds agree
 *   EVIDENCE FOR: caller 7/10, odds agree
 *   MIXED: 24h -3.8% against you, caller 7/10
 *   NO DATA: nothing to check this call against
 *
 * It adds no evidence of its own. It reads two things the card already carries: the second
 * opinion (./second_opinion.ts: caller record, funding, Polymarket odds, 24h momentum, own open
 * position, each FOR / AGAINST / NEUTRAL / NA) and the caller's sizing tier (./record_sizing.ts).
 * The word DESCRIBES THE EVIDENCE from fixed rules. It does not tell the wearer what to do, it
 * does not predict the price and it is not financial advice. "EVIDENCE FOR" means "nothing the
 * card can check argues against this call and the caller has a graded record", never "this trade
 * will win" and never "take this trade".
 *
 * The word (CALL_VERDICT_RULES, by second-opinion verdict, then by the caller's standing):
 *
 *   opinion    caller standing        word
 *   NO_DATA    any                    NO DATA           nothing live to check: said, never guessed
 *   AGAINST    any                    EVIDENCE AGAINST  more evidence against than for
 *   SUPPORTS   PROVEN                 EVIDENCE FOR      nothing against, and a graded record >= 60 %
 *   SUPPORTS   MIXED/WEAK/UNPROVEN    LEANS FOR         nothing against, but the record does not carry it
 *   MIXED      PROVEN/MIXED/UNPROVEN  MIXED             evidence on both sides, or nothing decisive
 *   MIXED      WEAK                   EVIDENCE AGAINST  a tie does not outweigh a losing record
 *
 * "LEANS FOR" sits next to the risk limit the wearer set up in ./record_sizing.ts: the one-tap
 * draft is scaled to 0.5x or 0.25x for every tier but PROVEN.
 *
 * The caller's standing for the trade being considered (callerStandingFor):
 *   - the CALLER factor is NA (too few graded calls, no record, or the message is not a
 *     directional call) -> UNPROVEN, whatever else is known;
 *   - the trade goes AGAINST the caller's call (a spoken "short eth" on a LONG call; the factor
 *     reads "vs caller 70%"): the record is evidence about the opposite trade. Trading against
 *     a caller who is usually right -> WEAK. Against a caller who is usually wrong, or a mixed one
 *     -> MIXED: somebody else's bad record is not a good record for this trade, so trading against
 *     the call never reads EVIDENCE FOR;
 *   - otherwise the sizing tier (PROVEN / MIXED / WEAK / UNPROVEN). Without a sizing object the
 *     same tier is read off the CALLER stance: the two modules share their thresholds.
 *
 * The line names at most two reasons, the strongest first (reasonRank): what argues AGAINST the
 * trade, then a caller whose record does not carry the call (unproven or mixed), then what argues
 * FOR it, then neutral facts. Within a rank: own position, caller, funding, odds, momentum.
 * MIXED shows one reason from each side when both exist, because the conflict is the message.
 * A caller with a graded record is shown as green / graded counts ("caller 3/8"), the form the
 * record is kept in. Factors that are NA are never named, except the unproven caller: that IS the
 * reason for the weaker word.
 */
import type { HydratedSignal } from '../types/glint.ts';
import type {
  CallVerdict,
  CallVerdictWord,
  OpinionFactor,
  OpinionFactorId,
  OpinionVerdict,
  RecordSizing,
  SecondOpinion,
  SizingTier,
} from '../types/glint_plus.ts';
import { HUD_LINE_MAX } from './position_guardian.ts';
import { secondOpinionForSignal } from './second_opinion.ts';

type Direction = 'LONG' | 'SHORT';

/** The word for every second-opinion verdict and caller standing. See the table above. */
export const CALL_VERDICT_RULES: Readonly<Record<OpinionVerdict, Readonly<Record<SizingTier, CallVerdictWord>>>> = {
  NO_DATA: { PROVEN: 'NO DATA', MIXED: 'NO DATA', WEAK: 'NO DATA', UNPROVEN: 'NO DATA' },
  AGAINST: { PROVEN: 'EVIDENCE AGAINST', MIXED: 'EVIDENCE AGAINST', WEAK: 'EVIDENCE AGAINST', UNPROVEN: 'EVIDENCE AGAINST' },
  SUPPORTS: { PROVEN: 'EVIDENCE FOR', MIXED: 'LEANS FOR', WEAK: 'LEANS FOR', UNPROVEN: 'LEANS FOR' },
  MIXED: { PROVEN: 'MIXED', MIXED: 'MIXED', WEAK: 'EVIDENCE AGAINST', UNPROVEN: 'MIXED' },
};

/** The line and the sentence when there is nothing live to check the call against. */
export const NO_DATA_LINE = 'NO DATA: nothing to check this call against';
export const NO_DATA_REASON = 'No data: there is no live evidence to check this call against.';

/** One sentence for the companion: what the word is, and what it is not. */
export const CALL_VERDICT_DISCLAIMER =
  'Glint counts the evidence on the card with fixed rules. It does not predict prices, it does not tell you what to trade and it is not financial advice.';

/** Most reasons one verdict line names. */
export const CALL_VERDICT_MAX_REASONS = 2;

const WORD_TEXT: Record<CallVerdictWord, string> = {
  'EVIDENCE FOR': 'Evidence for',
  'LEANS FOR': 'Leans for',
  MIXED: 'Mixed',
  'EVIDENCE AGAINST': 'Evidence against',
  'NO DATA': 'No data',
};

/** Order of reasons within one rank: the same order the second opinion uses on the HUD. */
const FACTOR_ORDER: readonly OpinionFactorId[] = ['POSITION', 'CALLER', 'FUNDING', 'ODDS', 'MOMENTUM'];

function callerFactorOf(opinion: SecondOpinion): OpinionFactor | undefined {
  return opinion.factors.find((f) => f.id === 'CALLER');
}

/** True when the trade goes against the caller's own call ("vs caller 70%"). */
function isFade(caller: OpinionFactor | undefined): boolean {
  return caller !== undefined && caller.stance !== 'NA' && caller.short.startsWith('vs caller');
}

/**
 * The caller's standing for the trade the opinion is about. Not always the sizing tier: an
 * unusable record is UNPROVEN, and a trade against the caller's call reads the record the other
 * way round (see the module comment).
 */
export function callerStandingFor(opinion: SecondOpinion, sizing: RecordSizing | null | undefined): SizingTier {
  const caller = callerFactorOf(opinion);
  if (caller?.stance === 'NA') return 'UNPROVEN';
  if (isFade(caller)) return caller?.stance === 'AGAINST' ? 'WEAK' : 'MIXED';
  if (sizing) return sizing.tier;
  if (!caller) return 'UNPROVEN';
  return caller.stance === 'FOR' ? 'PROVEN' : caller.stance === 'AGAINST' ? 'WEAK' : 'MIXED';
}

/**
 * How strong a reason is on the line (lower = named first), or null when the factor is not named:
 *   0 it argues against the trade
 *   1 the caller's record does not carry the call (unproven, not a call, or mixed)
 *   2 it argues for the trade
 *   3 a neutral fact (funding flat, odds near even, a quiet day, adds to your own position)
 */
export function reasonRank(f: OpinionFactor): number | null {
  if (f.stance === 'AGAINST') return 0;
  if (f.id === 'CALLER' && (f.stance === 'NA' || f.stance === 'NEUTRAL')) return 1;
  if (f.stance === 'NA') return null;
  return f.stance === 'FOR' ? 2 : 3;
}

interface Reason {
  factor: OpinionFactor;
  /** HUD fragments, longest first; the line takes the longest pair that fits. */
  hud: string[];
  /** Clause for the sentence, e.g. "funding is against a long". */
  clause: string;
}

/** "3 of 8 green" in the factor's sentence (or the sizing sentence) -> [3, 8]. */
function gradedCounts(caller: OpinionFactor, sizing: RecordSizing | null | undefined): [number, number] | null {
  const m = /(\d+) of (\d+) green/.exec(caller.detail) ?? /(\d+) of (\d+) green/.exec(sizing?.reason ?? '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function callerReason(f: OpinionFactor, sizing: RecordSizing | null | undefined): Reason {
  if (f.stance === 'NA') {
    return f.short === 'not a call'
      ? { factor: f, hud: ['not a call'], clause: 'the message is not a directional call' }
      : { factor: f, hud: ['caller unproven'], clause: 'the caller is unproven' };
  }
  const counts = gradedCounts(f, sizing);
  const fade = isFade(f);
  // Without counts (an opinion built elsewhere) the factor's own text is used as it is.
  const record = counts ? `${counts[0]}/${counts[1]}` : f.short.replace(/^(vs )?caller /, '');
  const said = counts ? `${counts[0]} of ${counts[1]} green` : `${record} green`;
  return fade
    ? { factor: f, hud: [`vs caller ${record}`], clause: `you are trading against a caller who is ${said}` }
    : { factor: f, hud: [`caller ${record}`], clause: `the caller is ${said}` };
}

function reasonFor(f: OpinionFactor, side: string, sizing: RecordSizing | null | undefined): Reason {
  switch (f.id) {
    case 'CALLER':
      return callerReason(f, sizing);
    case 'FUNDING':
      if (f.stance === 'AGAINST') return { factor: f, hud: ['funding against you', 'funding against'], clause: `funding is against a ${side}` };
      if (f.stance === 'FOR') return { factor: f, hud: ['funding pays you'], clause: `funding pays a ${side}` };
      return { factor: f, hud: ['funding flat'], clause: 'funding is flat' };
    case 'ODDS':
      if (f.stance === 'AGAINST') return { factor: f, hud: ['odds disagree'], clause: `Polymarket odds lean against a ${side}` };
      if (f.stance === 'FOR') return { factor: f, hud: ['odds agree'], clause: `Polymarket odds agree with a ${side}` };
      return { factor: f, hud: ['odds near even'], clause: 'Polymarket odds show no clear lean' };
    case 'MOMENTUM': {
      const move = f.short.replace(/^24h\s*/, '');
      if (f.stance === 'AGAINST') {
        return { factor: f, hud: [`24h ${move} against you`, `24h ${move} against`, `24h ${move}`], clause: `the 24h move (${move}) is against a ${side}` };
      }
      if (f.stance === 'FOR') return { factor: f, hud: [`24h ${move} with you`, `24h ${move}`], clause: `the 24h move (${move}) is with a ${side}` };
      return { factor: f, hud: [`24h ${move}`], clause: `the 24h move (${move}) is small` };
    }
    case 'POSITION': {
      const held = /(LONG|SHORT)/.exec(f.short)?.[1] ?? '';
      if (f.stance === 'AGAINST') return { factor: f, hud: [f.short], clause: `you already hold a ${held.toLowerCase() || 'position the other way'}` };
      return { factor: f, hud: [f.short], clause: `this adds to your ${held.toLowerCase() || 'open position'}` };
    }
  }
}

function ascii(text: string): string {
  return text
    .replace(/[‒-―]/g, '-')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The longest "<WORD>: a, b" that fits: both long forms, then shorter forms, then one reason. */
function fitLine(word: CallVerdictWord, reasons: readonly Reason[]): string {
  const [a, b] = reasons;
  const candidates: string[] = [];
  if (a && b) {
    // The stronger reason keeps its long form as long as any form of the second one fits beside it.
    for (const x of a.hud) for (const y of b.hud) candidates.push(`${word}: ${x}, ${y}`);
  }
  if (a) for (const x of a.hud) candidates.push(`${word}: ${x}`);
  candidates.push(word);
  const clean = candidates.map(ascii);
  return clean.find((c) => c.length <= HUD_LINE_MAX) ?? word;
}

/**
 * The verdict for one trade direction. `direction` is the direction being considered: NEUTRAL
 * (a message that is not a call, with no direction chosen) has no verdict and returns null.
 * A missing opinion is reported as NO DATA, never filled in.
 */
export function buildCallVerdict(input: {
  opinion: SecondOpinion | null | undefined;
  sizing: RecordSizing | null | undefined;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
}): CallVerdict | null {
  const { opinion, sizing, direction } = input;
  if (direction !== 'LONG' && direction !== 'SHORT') return null;
  if (!opinion || opinion.verdict === 'NO_DATA') return { word: 'NO DATA', hudLine: NO_DATA_LINE, reason: NO_DATA_REASON };

  const word = CALL_VERDICT_RULES[opinion.verdict][callerStandingFor(opinion, sizing)];
  const side = direction.toLowerCase();
  const ranked = opinion.factors
    .map((f) => ({ f, rank: reasonRank(f) }))
    .filter((x): x is { f: OpinionFactor; rank: number } => x.rank !== null)
    .sort((a, b) => a.rank - b.rank || FACTOR_ORDER.indexOf(a.f.id) - FACTOR_ORDER.indexOf(b.f.id));

  const first = ranked[0];
  // MIXED shows the conflict: the strongest reason against, then the strongest one for.
  const second =
    (word === 'MIXED' && first?.rank === 0 ? ranked.find((x) => x.f.stance === 'FOR') : undefined) ?? ranked[1];
  const reasons = [first, second]
    .filter((x): x is { f: OpinionFactor; rank: number } => x !== undefined)
    .slice(0, CALL_VERDICT_MAX_REASONS)
    .map((x) => reasonFor(x.f, side, sizing));

  const clauses = reasons.map((r) => r.clause);
  const sentence = clauses.length ? `${WORD_TEXT[word]}: ${clauses.join(' and ')}.` : `${WORD_TEXT[word]}.`;
  return { word, hudLine: fitLine(word, reasons), reason: ascii(sentence) };
}

/**
 * Verdict for a hydrated signal. Without `direction` it is the verdict on the call itself: null
 * for a NEUTRAL message and for a payment request (an invoice is not a trade call). With
 * `direction` it is the verdict on that trade (the safety gate: a draft may trade against the
 * call), computed from the same card evidence.
 */
export function callVerdictForSignal(h: HydratedSignal, direction?: Direction): CallVerdict | null {
  const called = h.signal.detectedDirection;
  if (!direction && (called === 'NEUTRAL' || h.invoice)) return null;
  const chosen: Direction | null = direction ?? (called === 'NEUTRAL' ? null : called);
  if (!chosen) return null;
  const own = h.secondOpinion;
  // The server's opinion is for the call's own direction; any other direction is evaluated here.
  const opinion = own && chosen === called && own.direction === chosen ? own : secondOpinionForSignal(h, chosen);
  return buildCallVerdict({ opinion, sizing: h.sizing, direction: chosen });
}

/** True when the verdict line already tells the wearer about the caller (record or "unproven"). */
export function verdictNamesCaller(v: Pick<CallVerdict, 'hudLine'> | null | undefined): boolean {
  return !!v && /caller|not a call/.test(v.hudLine);
}
