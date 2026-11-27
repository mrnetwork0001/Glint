/**
 * Voice router: decides what a spoken / typed command IS before anything is compiled or sent.
 * Pure, deterministic rules (no language model, no I/O), browser-safe.
 *
 * Order (first match wins):
 *   0. Telegram replies stay TRADE: "reply ...", "say ...", "message ...", "tell him/her/them ...".
 *      Checked first so a reply body is never read as a command ("tell them I'm back").
 *   1. BUSY         whole-utterance commands only: "busy mode on", "do not disturb",
 *                   "quiet for 30 minutes", "busy off", "i'm back".
 *   2. PRICE_ALERT  "tell me when", "let me know when", "alert me", "notify me", "ping me", or the
 *                   word "alert" with a number ("eth 1700 alert").
 *      Then commands that START with a trade verb stay TRADE ("long eth 250", "close half",
 *      "bet 100 yes", "send 100 usdt", "buy 300"), even with a "?" added by speech-to-text.
 *   3. THREAD       "summarize", "sum up", "what are they saying", "catch me up", "suggest a reply".
 *   4. WALLET       <= 4 words containing wallet / portfolio / balance / positions, or a Trust
 *                   Wallet phrase ("trust", "open trust", "my trust wallet", "trust balance").
 *   5. ASK          ends with "?", or starts with a question word or "ask".
 *   6. TRADE        everything else: the existing compileVoiceCommand path.
 *
 * Choices worth knowing:
 *   - "what's my balance?" is ASK and "my balance?" is WALLET: a short wallet phrase opens the
 *     wallet frame unless it starts with a question word (or "ask"), which the assistant answers.
 *   - Talk ABOUT alerts that creates none ("my alerts", "cancel my 1700 alert", "close the eth
 *     alert") is ASK: never a new alert and never a trade.
 *   - Requests addressed to Glint that the old path would have sent to Telegram or turned into an
 *     entry draft are ASK: "tell me ...", "show ...", "give me ...", "explain ...", "check ...",
 *     and wallet talk longer than 4 words. ASK is read-only, so it is the safe side to err on.
 *   - An ASK question has a leading "ask" / "ask glint" removed and is cut at 200 characters.
 */
import type { VoiceIntent } from '../types/glint_plus.ts';
import { looksLikePriceAlert } from './price_alerts.ts';

/** POST /api/ask accepts up to 200 characters; alert texts are cut at the same length. */
const COMMAND_MAX = 200;
/** A busy window longer than a week is not a duration we trust from speech: fall back to "until turned off". */
const BUSY_MINUTES_MAX = 7 * 24 * 60;

const REPLY_HEAD = /^(?:reply|say|message)\b|^tell\b(?!\s+me\b)/;
const TRADE_HEAD = /^(?:long|short|buy|sell|hedge|close|exit|trim|flatten|bet|poly|polymarket|yes|no|send|pay|transfer|settle|gram)\b/;
/** Action verbs that keep a short wallet phrase on the trade path ("just close my positions"). */
const TRADE_ACTION = /\b(?:buy|sell|hedge|close|exit|trim|flatten|bet|send|pay|transfer|settle)\b/;

const BUSY_NAME = "(?:busy|quiet|silent|dnd|do not disturb|don't disturb|dont disturb)(?: mode)?";
const BUSY_TAIL = '(?: now)?(?: (for|until) (.+))?';
const BUSY_OFF_PATTERNS = [
  new RegExp(`^(?:turn |switch |set )?${BUSY_NAME} off$`),
  new RegExp(`^(?:turn off|switch off|disable|stop|end|exit|leave|cancel|close|quit) (?:the )?${BUSY_NAME}$`),
  /^(?:i'm|im|i am) (?:back|free|available|not busy|no longer busy)(?: now)?$/,
  /^(?:not busy|no longer busy)(?: anymore| now)?$/,
];
const BUSY_ON_PATTERNS = [
  new RegExp(`^(?:turn |switch |set )?${BUSY_NAME}(?: on)?${BUSY_TAIL}$`),
  new RegExp(`^(?:turn on|switch on|enable|start|activate|go|go into|enter|set) (?:the )?${BUSY_NAME}(?: on)?${BUSY_TAIL}$`),
  new RegExp(`^(?:i'm|im|i am) busy${BUSY_TAIL}$`),
  new RegExp(`^(?:be|stay|go|keep) quiet${BUSY_TAIL}$`),
];

const NUMBER_WORDS = new Map<string, number>([
  ['a', 1], ['an', 1], ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6],
  ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['fifteen', 15], ['twenty', 20],
  ['thirty', 30], ['forty', 40], ['forty-five', 45], ['fifty', 50], ['sixty', 60], ['ninety', 90],
]);
const HOUR_UNIT = /^(?:h|hr|hrs|hour|hours)$/;
/** "30 minutes" / "30m" (digits, unit may be glued) or "an hour" (number word, then a space). */
const DURATION_SEGMENT = /^(?:(\d+(?:\.\d+)?) ?(h|hrs?|hours?|m|mins?|minutes?)|([a-z-]+) (h|hrs?|hours?|m|mins?|minutes?))(?= |$)/;

const ALERT_TOPIC = /\balerts?\b|\b(?:alert|notify|ping)\s+me\b/;
const THREAD_COMMAND = new RegExp(
  [
    '\\bsummari[sz]e\\b',
    '\\bsummary\\b',
    '\\brecap\\b',
    '\\btl ?dr\\b',
    '\\bsum (?:(?:it|this|that|everything|(?:the |this |that )?(?:chat|thread|conversation|convo|group|channel)) )?up\\b',
    '\\bcatch me up\\b',
    "\\bwhat(?:'s| is| are|s)? (?:they|everyone|everybody|people|(?:the|this) (?:chat|group|thread)) (?:saying|talking about|discussing|chatting about|on about)\\b",
    '\\bsuggest(?: me)?(?: a| an| some)? (?:reply|replies|response|responses|answer|answers)\\b',
    '\\b(?:what|how) (?:should|do|can|could) i (?:reply|say|respond|answer)\\b',
  ].join('|'),
);
const WALLET_TOPIC = /\b(?:wallet|portfolio|balances?|positions)\b/;
/**
 * The Trust Wallet section of the wallet frame, by name. Whole utterance only: "i trust this call"
 * or "trust me, long eth" must keep meaning what they meant before.
 */
const TRUST_WALLET_PHRASE = /^(?:(?:open|show|check)(?: me)? )?(?:my )?trust(?: wallet)?(?: balances?| holdings| funds)?$/;
const QUESTION_HEAD = new RegExp(
  '^(?:' +
    "(?:how|what|why|who|is|are|should|can|could|would|will|do|does|did|where|when|which|am|was|were|has|have|any|whats|hows)\\b" +
    "|(?:is|are|do|does|did|should|could|would|ca|wo|was|were|has|have)n't\\b" +
    ')',
);
const ASK_HEAD = /^ask\b/;
/** Imperatives addressed to the assistant. "show wallet" never gets here: WALLET is checked first. */
const REQUEST_HEAD = /^(?:tell me|show|give me|explain|check)\b/;

/** Trimmed, single-spaced, without a wake word or a leading "please". Keeps case and punctuation. */
function tidy(text: string): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:(?:hey|ok|okay|hi|yo)[ ,]+)?glint[ ,:]+/i, '')
    .replace(/^(?:please|pls)[ ,]+/i, '');
}

/** Lowercase, straight apostrophes, no sentence punctuation, no trailing "please" / "thanks". */
function normalize(tidied: string): string {
  return tidied
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[!?;:]/g, ' ')
    .replace(/[.,](?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ (?:please|pls|thanks|thank you)$/, '');
}

/**
 * Minutes in "30 minutes", "30m", "an hour", "half an hour", "an hour and a half", "1.5 hours",
 * "1 hour 30 minutes", "45" (a bare number is minutes). null when no duration can be read
 * ("a while", "the meeting"): busy mode then stays on until it is turned off.
 */
function parseMinutes(phrase: string): number | null {
  let rest = phrase
    .replace(/^(?:the next|next|about|around|roughly|like) /, '')
    .replace(/\bforty five\b/g, 'forty-five')
    .trim();
  if (/^half (?:an? )?hour$/.test(rest)) return 30;
  if (/^\d+(?:\.\d+)?$/.test(rest)) return Math.round(Number(rest));
  const andHalfFirst = /^(\d+|[a-z]+) and a half hours?$/.exec(rest); // "2 and a half hours"
  if (andHalfFirst) {
    const whole = /^\d/.test(andHalfFirst[1]) ? Number(andHalfFirst[1]) : NUMBER_WORDS.get(andHalfFirst[1]);
    return whole === undefined ? null : Math.round((whole + 0.5) * 60);
  }

  let total = 0;
  let segments = 0;
  let lastWasHours = false;
  while (rest) {
    if (segments > 0) {
      if (lastWasHours && /^and a half\b/.test(rest)) {
        total += 30; // "an hour and a half"
        break;
      }
      rest = rest.replace(/^and /, '');
    }
    const m = DURATION_SEGMENT.exec(rest);
    if (!m) break;
    const amount = m[1] !== undefined ? Number(m[1]) : NUMBER_WORDS.get(m[3]);
    if (amount === undefined) break;
    lastWasHours = HOUR_UNIT.test(m[2] ?? m[4]);
    total += lastWasHours ? amount * 60 : amount;
    segments += 1;
    rest = rest.slice(m[0].length).trim();
  }
  // Words after a readable duration ("30 minutes or so") are ignored; no readable duration is null.
  return segments > 0 ? Math.round(total) : null;
}

function busyIntent(t: string): VoiceIntent | null {
  if (BUSY_OFF_PATTERNS.some((re) => re.test(t))) return { kind: 'BUSY', enable: false, minutes: null };
  for (const re of BUSY_ON_PATTERNS) {
    const m = re.exec(t);
    if (!m) continue;
    // "until 5pm" needs a clock this pure function does not have: on, with no auto-off time.
    const minutes = m[1] === 'for' ? parseMinutes(m[2]) : null;
    const usable = minutes !== null && minutes >= 1 && minutes <= BUSY_MINUTES_MAX;
    return { kind: 'BUSY', enable: true, minutes: usable ? minutes : null };
  }
  return null;
}

function askIntent(tidied: string): VoiceIntent {
  const question = tidied.replace(/^ask(?:\s+glint)?\b[\s,:]*/i, '').trim() || tidied;
  return { kind: 'ASK', question: question.slice(0, COMMAND_MAX).trim() };
}

/**
 * Classifies one transcript. Case-insensitive and tolerant of the punctuation speech-to-text adds
 * ("Wallet.", "I'm back!"). Never throws; empty text is TRADE (the existing path decides).
 */
export function classifyVoiceIntent(text: string): VoiceIntent {
  const tidied = tidy(text);
  const t = normalize(tidied);
  if (!t) return { kind: 'TRADE' };

  if (REPLY_HEAD.test(t)) return { kind: 'TRADE' };

  const busy = busyIntent(t);
  if (busy) return busy;

  if (looksLikePriceAlert(tidied)) return { kind: 'PRICE_ALERT', text: tidied.slice(0, COMMAND_MAX).trim() };
  // Talk about alerts that creates none ("my alerts", "close the eth alert") is a question, not a trade.
  if (ALERT_TOPIC.test(t)) return askIntent(tidied);

  if (TRADE_HEAD.test(t)) return { kind: 'TRADE' };
  if (TRUST_WALLET_PHRASE.test(t)) return { kind: 'WALLET' };

  const walletTopic = WALLET_TOPIC.test(t);
  const threadCommand = THREAD_COMMAND.test(t);
  if (threadCommand && !walletTopic) return { kind: 'THREAD' };

  const questionHead = QUESTION_HEAD.test(t) || ASK_HEAD.test(t);
  if (walletTopic && !questionHead && !TRADE_ACTION.test(t)) {
    // "wallet", "show wallet", "my balance?" open the wallet frame; longer wallet talk is a question.
    return t.split(' ').length <= 4 ? { kind: 'WALLET' } : askIntent(tidied);
  }

  if (questionHead || threadCommand || REQUEST_HEAD.test(t) || /\?[\s"')!.]*$/.test(tidied)) return askIntent(tidied);

  return { kind: 'TRADE' };
}
