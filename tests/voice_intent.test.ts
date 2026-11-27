import { describe, expect, it } from 'vitest';
import { classifyVoiceIntent } from '../src/domain/voice_intent.ts';
import { parsePriceAlertCommand } from '../src/domain/price_alerts.ts';

const kind = (text: string) => classifyVoiceIntent(text).kind;
/** Typographic apostrophe, as some speech-to-text engines write "I'm". */
const CURLY = String.fromCharCode(0x2019);

describe('classifyVoiceIntent: existing trade and reply commands stay TRADE', () => {
  it.each([
    'long eth 250',
    'short sol 200',
    'close half',
    'bet 100 yes',
    'reply I am in',
    'tell him I am in',
    'tell them thanks',
    'send 100 usdt',
    'buy 300',
    'say thanks',
    'message got it',
    'Long ETH 250.',
    'LONG ETH 250',
    'Long ETH 250?', // speech-to-text sometimes hears a command as a question
    'please close half',
    'polymarket no 150',
    'sell 100',
    'hedge btc 500',
    'exit',
    'trim',
    'flatten sol',
    'pay 150',
    'settle',
    'yes 50',
    'go long eth 250',
    'eth 250',
  ])('"%s"', (text) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'TRADE' });
  });

  it('never reads the body of a Telegram reply as a command', () => {
    for (const text of [
      'reply what did I miss?',
      'reply busy mode on',
      "tell them I'm back",
      'tell her wallet',
      'tell him to summarize',
      'tell everyone thanks',
      'reply alert me when eth hits 1700',
      'say is this caller any good?',
      'message show wallet',
      'Reply: are you sure?',
    ]) {
      expect(classifyVoiceIntent(text), text).toEqual({ kind: 'TRADE' });
    }
  });

  it('keeps short trade commands that mention positions on the trade path', () => {
    expect(kind('close all positions')).toBe('TRADE');
    expect(kind('just close my positions')).toBe('TRADE');
    expect(kind('flatten positions')).toBe('TRADE');
  });

  it('falls back to TRADE for empty and unknown text', () => {
    expect(classifyVoiceIntent('')).toEqual({ kind: 'TRADE' });
    expect(classifyVoiceIntent('   ')).toEqual({ kind: 'TRADE' });
    expect(classifyVoiceIntent('...')).toEqual({ kind: 'TRADE' });
    expect(classifyVoiceIntent(undefined as unknown as string)).toEqual({ kind: 'TRADE' });
    expect(classifyVoiceIntent('banana')).toEqual({ kind: 'TRADE' });
  });
});

describe('classifyVoiceIntent: ASK', () => {
  it.each([
    ["how's my eth?", "how's my eth?"],
    ['what did I miss', 'what did I miss'],
    ['is this caller any good', 'is this caller any good'],
    ['should I long ETH?', 'should I long ETH?'],
    ['ask what is funding on sol', 'what is funding on sol'],
    ['Ask Glint, how is my ETH doing?', 'how is my ETH doing?'],
    ['ask: who called this', 'who called this'],
    ['hey glint what did i miss', 'what did i miss'],
    ['Glint, why is sol down?', 'why is sol down?'],
    ['eth funding?', 'eth funding?'],
    ['WHAT IS THE FUNDING ON BTC', 'WHAT IS THE FUNDING ON BTC'],
    ['whats the price of ton', 'whats the price of ton'],
    ["isn't eth overbought", "isn't eth overbought"],
    ['can you check the odds', 'can you check the odds'],
    ['are we long eth?', 'are we long eth?'],
    ['what are the odds', 'what are the odds'],
    ['any news', 'any news'],
  ])('"%s"', (text, question) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'ASK', question });
  });

  it('answers requests addressed to Glint instead of sending them to Telegram or drafting a trade', () => {
    for (const text of ['tell me about eth funding', 'show eth price', 'give me the news', 'explain this signal', 'check my pnl']) {
      expect(classifyVoiceIntent(text), text).toEqual({ kind: 'ASK', question: text });
    }
  });

  it('treats talk about alerts that creates none as a question', () => {
    for (const text of ['my alerts', 'show alerts', 'cancel my 1700 alert', 'close the eth 1700 alert', "don't alert me when eth hits 1700", 'what alerts do I have']) {
      expect(classifyVoiceIntent(text), text).toEqual({ kind: 'ASK', question: text });
    }
  });

  it('cuts a very long question at 200 characters', () => {
    const intent = classifyVoiceIntent(`what ${'is going on '.repeat(5000)}?`);
    expect(intent.kind).toBe('ASK');
    if (intent.kind === 'ASK') {
      expect(intent.question.length).toBeLessThanOrEqual(200);
      expect(intent.question.startsWith('what is going on')).toBe(true);
    }
  });

  it('keeps the word "ask" when nothing follows it', () => {
    expect(classifyVoiceIntent('ask')).toEqual({ kind: 'ASK', question: 'ask' });
  });
});

describe('classifyVoiceIntent: PRICE_ALERT', () => {
  it.each([
    'tell me when ETH hits 1700',
    'alert me if btc drops below 60k',
    'ping me when sol is above 150.5',
    'notify me at 1,700',
    'eth 1700 alert',
    'let me know when ton falls under 3.2',
    'Alert me when BTC breaks 100k.',
    'wake me up when btc hits 100k',
    'can you tell me when eth hits 1700?',
    'set an alert for eth at 1700',
  ])('"%s"', (text) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'PRICE_ALERT', text });
  });

  it('passes on a text the alert parser can read (wake word removed)', () => {
    const intent = classifyVoiceIntent('  Hey Glint,  tell me when ETH hits $1,700.  ');
    expect(intent).toEqual({ kind: 'PRICE_ALERT', text: 'tell me when ETH hits $1,700.' });
    if (intent.kind === 'PRICE_ALERT') {
      expect(parsePriceAlertCommand(intent.text)).toEqual({ coin: 'ETH', targetPx: 1700, direction: null });
    }
  });

  it('routes alert phrasing without a price too, so the wearer gets an honest "could not parse"', () => {
    expect(classifyVoiceIntent('tell me when eth moves')).toEqual({ kind: 'PRICE_ALERT', text: 'tell me when eth moves' });
  });

  it('cuts a very long alert text at 200 characters', () => {
    const intent = classifyVoiceIntent(`alert me when eth hits 1700 ${'and then some '.repeat(5000)}`);
    expect(intent.kind).toBe('PRICE_ALERT');
    if (intent.kind === 'PRICE_ALERT') {
      expect(intent.text.length).toBeLessThanOrEqual(200);
      expect(parsePriceAlertCommand(intent.text)?.targetPx).toBe(1700);
    }
  });
});

describe('classifyVoiceIntent: WALLET', () => {
  it.each(['wallet', 'show wallet', 'my portfolio', 'positions', 'Wallet.', 'WALLET', 'open positions', 'my balance', 'show me my wallet', 'wallet please', 'my long positions'])(
    '"%s"',
    (text) => {
      expect(classifyVoiceIntent(text)).toEqual({ kind: 'WALLET' });
    },
  );

  it('opens the wallet for a short phrase, asks the assistant for a question word + verb', () => {
    // Documented choice: "my balance?" is still the wallet frame; "what's my balance?" is a question.
    expect(classifyVoiceIntent('my balance?')).toEqual({ kind: 'WALLET' });
    expect(classifyVoiceIntent("what's my balance?")).toEqual({ kind: 'ASK', question: "what's my balance?" });
    expect(classifyVoiceIntent('how is my portfolio')).toEqual({ kind: 'ASK', question: 'how is my portfolio' });
    expect(classifyVoiceIntent('ask my balance')).toEqual({ kind: 'ASK', question: 'my balance' });
  });

  it('sends wallet talk longer than 4 words to the assistant', () => {
    expect(classifyVoiceIntent('show me my open positions')).toEqual({ kind: 'ASK', question: 'show me my open positions' });
    expect(kind('how much is in my wallet right now')).toBe('ASK');
  });
});

describe('classifyVoiceIntent: BUSY', () => {
  it.each([
    ['busy mode on', null],
    ['busy on', null],
    ['do not disturb', null],
    ['quiet for 30 minutes', 30],
    ['busy for an hour', 60],
    ['Busy mode on.', null],
    ['BUSY MODE', null],
    ['busy', null],
    ["don't disturb", null],
    ['dnd', null],
    ["i'm busy", null],
    ['turn on busy mode', null],
    ['go into busy mode', null],
    ['enable do not disturb', null],
    ['busy mode please', null],
    ['Quiet for 30 minutes.', 30],
    ['busy for 30 min', 30],
    ['busy for 30m', 30],
    ['busy for 45', 45],
    ['busy for 2 hours', 120],
    ['busy for 2h', 120],
    ['busy for one hour', 60],
    ['busy for half an hour', 30],
    ['busy for an hour and a half', 90],
    ['do not disturb for 2 and a half hours', 150],
    ['quiet for 1.5 hours', 90],
    ['busy for 1 hour 30 minutes', 90],
    ['busy for 1 hour and 30 minutes', 90],
    ['busy for the next 20 minutes', 20],
    ['busy for forty five minutes', 45],
    ['busy mode on for 15 minutes', 15],
    ['busy for 30 minutes or so', 30],
    ['busy for a while', null],
    ['busy for the meeting', null],
    ['busy until 5pm', null],
    ['busy for 0 minutes', null],
    ['busy for 99999 minutes', null],
  ])('"%s" turns busy mode on (minutes: %s)', (text, minutes) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'BUSY', enable: true, minutes });
  });

  it.each([
    'busy off',
    'busy mode off',
    "i'm back",
    'im back',
    `I${CURLY}m back.`,
    "I'm back!",
    'I am back',
    'BUSY OFF',
    'do not disturb off',
    'turn off busy mode',
    'turn busy mode off',
    'exit busy mode',
    'end busy mode',
    'not busy',
  ])('"%s" turns busy mode off', (text) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'BUSY', enable: false, minutes: null });
  });

  it('only matches a whole command, not the word "busy" in other talk', () => {
    expect(kind('is the market busy?')).toBe('ASK');
    expect(kind('what happened while I was busy')).toBe('ASK');
    expect(kind("tell them I'm back")).toBe('TRADE');
    expect(kind('back')).toBe('TRADE');
  });
});

describe('classifyVoiceIntent: THREAD', () => {
  it.each([
    'summarize',
    'sum up the chat',
    'what are they saying',
    'catch me up on this chat',
    'suggest a reply',
    'Summarize.',
    'SUMMARISE THE CHAT',
    'sum it up',
    'give me a summary',
    'catch me up',
    "what's everyone saying?",
    'what are they talking about',
    'suggest replies',
    'what should I reply',
    'recap',
    'tl;dr',
  ])('"%s"', (text) => {
    expect(classifyVoiceIntent(text)).toEqual({ kind: 'THREAD' });
  });

  it('does not take a wallet summary for a chat summary', () => {
    expect(kind('summarize my positions')).toBe('WALLET');
    expect(kind('summarize all of my open positions now')).toBe('ASK');
  });

  it('leaves "what did I miss" to the assistant', () => {
    expect(kind('what did I miss')).toBe('ASK');
  });
});

describe('classifyVoiceIntent: robustness', () => {
  it('follows the documented order when several rules could match', () => {
    // BUSY before ASK ("do" is a question word), PRICE_ALERT before ASK, THREAD before ASK.
    expect(kind('do not disturb')).toBe('BUSY');
    expect(kind('can you alert me when eth hits 1700?')).toBe('PRICE_ALERT');
    expect(kind('what are they saying?')).toBe('THREAD');
    // PRICE_ALERT before WALLET / THREAD.
    expect(kind('alert me when my balance hits 1700')).toBe('PRICE_ALERT');
  });

  it('handles very long input quickly and without throwing', () => {
    const started = Date.now();
    expect(kind('blah '.repeat(100_000))).toBe('TRADE');
    expect(kind(`${'word '.repeat(50_000)}?`)).toBe('ASK');
    expect(kind(`busy for ${'a '.repeat(50_000)}`)).toBe('BUSY');
    expect(kind(`sum ${'the chat '.repeat(20_000)}`)).toBe('TRADE');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('is not confused by object property names', () => {
    expect(kind('constructor')).toBe('TRADE');
    expect(kind('busy for constructor minutes')).toBe('BUSY');
    expect(kind('__proto__ toString valueOf')).toBe('TRADE');
  });

  it('always returns a fresh object', () => {
    expect(classifyVoiceIntent('long eth 250')).not.toBe(classifyVoiceIntent('long eth 250'));
  });
});

describe('classifyVoiceIntent: Trust Wallet phrases', () => {
  it.each(['trust wallet', 'Trust Wallet.', 'trust balance', 'trust balances', 'my trust wallet', 'show my trust wallet', 'open trust', 'check trust wallet', 'trust', 'Glint, trust wallet please'])(
    '"%s" opens the wallet frame',
    (text) => {
      expect(classifyVoiceIntent(text)).toEqual({ kind: 'WALLET' });
    },
  );

  it.each([`send 50 usdc to 0x1234567890AbcdEF1234567890aBcdef12345678`, 'pay 50 usdc on arbitrum', 'send 0.05 eth on base', 'settle 180 usdt on arbitrum', 'trust me long eth 250', 'i trust this call'])(
    '"%s" keeps its meaning (TRADE)',
    (text) => {
      expect(classifyVoiceIntent(text)).toEqual({ kind: 'TRADE' });
    },
  );

  it('questions about it are answered by the assistant', () => {
    expect(kind('how much usdc do I have in my trust wallet?')).toBe('ASK');
    expect(kind('what is my trust balance?')).toBe('ASK');
    expect(kind('can I trust this caller?')).toBe('ASK');
  });
});
