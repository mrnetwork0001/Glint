/**
 * Glasses HUD, assistant-era features: voice routing, wallet glance, ask, thread summary, price
 * alerts, busy mode, second opinion and sizing lines, and the client API for them.
 * Same approach as tests/glint.test.ts: the real controller on a fake glasses bridge; the
 * callbacks / fetch are mocked, nothing here talks to a server.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeBridge } from '@maticsh/testing';
import { getTextWidth } from '@evenrealities/pretext';
import { AudioInputSource, AudioSpeakerRole, OsEventTypeList } from '@evenrealities/even_hub_sdk';
import { DEFAULT_PAIRING_SESSION, getInitialHydratedSignals } from '../src/domain/default_signals.ts';
import { sizeForRecord } from '../src/domain/record_sizing.ts';
import { callVerdictForSignal } from '../src/domain/call_verdict.ts';
import { secondOpinionForSignal } from '../src/domain/second_opinion.ts';
import { classifyVoiceIntent } from '../src/domain/voice_intent.ts';
import {
  BUSY_STORAGE_KEY,
  GlintHudController,
  WALLET_REFRESH_MS,
  WALLET_TICK_MS,
  HUD_WRITE_BURST,
  HUD_WRITE_INTERVAL_MS,
  assistLabel,
  clockLabel,
  describeDraft,
  protectionLine,
  type AskOutcome,
  type ExecuteOutcome,
  type ExecuteRequest,
  type GlintHudCallbacks,
  type HudGuardianAlert,
  type PriceAlertOutcome,
  type ThreadOutcome,
  type WalletOutcome,
} from '../src/hud/glint_hud.ts';
import {
  ASSIST_TIMEOUT_MS,
  DEFAULT_TIMEOUT_MS,
  STREAM_EVENTS,
  connectRealtime,
  createGlintApi,
  executeBody,
  toAskOutcome,
  toPriceAlertListOutcome,
  toPriceAlertOutcome,
  toThreadOutcome,
  toWalletOutcome,
  type ApiResult,
} from '../src/hud/glint_api.ts';
import { G2_DISPLAY, hasFirmwareGlyph } from '../src/hud/pretext_layout.ts';
import type { HydratedSignal, SenderTrackRecord, SmartDraft } from '../src/types/glint.ts';
import type {
  AskAnswer,
  CallOutcomeEvent,
  PriceAlert,
  PriceAlertEvent,
  ThreadAssist,
  WalletPosition,
  WalletReceivedEvent,
  WalletView,
} from '../src/types/glint_plus.ts';

/* --------------------------------- helpers -------------------------------- */

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
/** Lets the HUD's async event handlers run while vitest's fake timers are on. */
const settle = () => vi.advanceTimersByTimeAsync(0);

afterEach(() => {
  vi.useRealTimers();
});

function makeHud(bridge: FakeBridge, callbacks: GlintHudCallbacks = {}, signals = getInitialHydratedSignals()) {
  return new GlintHudController({
    bridge,
    signals,
    pairing: { ...DEFAULT_PAIRING_SESSION },
    callbacks,
    // The 700 ms tap guard after an alert appears has its own test; the others tap at once.
    undoTickMs: 5, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
  });
}

function mainLines(bridge: FakeBridge): string[] {
  return (bridge.text('main') ?? '').split('\n');
}

/** Header fits its 420 px container, at most 5 body lines, a one-line footer, only firmware glyphs. */
function assertFrameFits(bridge: FakeBridge): void {
  const hdr = bridge.text('hdr') ?? '';
  const ftr = bridge.text('ftr') ?? '';
  expect(hdr).not.toContain('\n');
  expect(ftr).not.toContain('\n');
  expect(getTextWidth(hdr)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
  expect(getTextWidth(ftr)).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
  const lines = mainLines(bridge);
  expect(lines.length).toBeLessThanOrEqual(5);
  for (const line of lines) expect(getTextWidth(line)).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
  for (const name of ['hdr', 'main', 'ftr']) {
    for (const ch of bridge.text(name) ?? '') {
      expect(hasFirmwareGlyph(ch)).toBe(true);
      // HUD text is ASCII (and never an em dash).
      expect(ch === '\n' || (ch >= ' ' && ch <= '~')).toBe(true);
    }
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const RECORD_WEAK: SenderTrackRecord = {
  sender: '@MacroDesk',
  green: 3,
  red: 5,
  total: 8,
  pending: 0,
  winRatePct: 38,
  avgMovePct: -0.4,
  windowDays: 30,
  hudLabel: '@MacroDesk 3/8 green 30d',
};

/** A real-Telegram-shaped card with live market data, a graded caller, a second opinion and sizing. */
function liveSignal(id = 42, overrides: Partial<HydratedSignal> = {}): HydratedSignal {
  const base = getInitialHydratedSignals()[0];
  const h: HydratedSignal = {
    ...base,
    signalId: `-1001:${id}`,
    demo: false,
    source: 'LIVE_TELEGRAM',
    trackRecord: RECORD_WEAK,
    signal: { ...base.signal, chatId: '-1001', chatTitle: 'Alpha Desk', messageId: id, timestamp: Date.now() },
    hyperliquid: {
      ...base.hyperliquid,
      liveSource: true,
      fundingRateBp: 0.9,
      positionStatus: 'LIVE',
      openPosition: { szi: 0, entryPx: 0, unrealizedPnl: 0, leverage: 1, side: 'FLAT' },
    },
    ...overrides,
  };
  return {
    ...h,
    secondOpinion: 'secondOpinion' in overrides ? overrides.secondOpinion : secondOpinionForSignal(h),
    sizing: 'sizing' in overrides ? overrides.sizing : sizeForRecord({ baseNotionalUsd: 250, record: h.trackRecord }),
  };
}

function position(coin: string, liqLevel: WalletPosition['liqLevel'], hudLine: string): WalletPosition {
  return {
    coin,
    side: 'LONG',
    size: 0.5,
    entryPx: 1700,
    markPx: 1710,
    positionValueUsd: 855,
    unrealizedPnlUsd: 5,
    leverage: 5,
    liquidationPx: 1660,
    liqDistancePct: liqLevel === 'DANGER' ? 3.1 : 18,
    liqLevel,
    meter: liqLevel === 'DANGER' ? '[#---------]' : '[#######---]',
    hudLine,
  };
}

function makeWallet(positionCount = 2): WalletView {
  const coins = ['ETH', 'SOL', 'BTC', 'DOGE', 'AVAX', 'LINK', 'ARB'];
  const positions = coins.slice(0, positionCount).map((coin, i) =>
    i === 0
      ? position(coin, 'DANGER', `${coin} LONG 0.5 -$40 LIQ [#---------] 3.1%`)
      : position(coin, 'SAFE', `${coin} LONG 0.5 +$5 LIQ [#######---] 18%`)
  );
  return {
    status: 'LIVE',
    network: 'HYPERLIQUID_TESTNET',
    account: `0x${'1'.repeat(40)}`,
    accountValueUsd: 1234.56,
    marginUsedUsd: 300,
    totalUnrealizedPnlUsd: -35,
    positions,
    worstLiqLevel: positions.length ? 'DANGER' : 'NA',
    ton: { status: 'LIVE', address: 'EQ-demo', balanceTon: 12.5, usdValue: 68.75, error: null },
    headerLine: 'WALLET | HL testnet $1,234.56 | uPnL -$35',
    hudLines: [...(positions.length ? positions.map((p) => p.hudLine) : ['No open positions']), 'TON 12.50 ($68.75)'],
    fetchedAt: Date.now(),
    error: null,
  };
}

function makeAnswer(overrides: Partial<AskAnswer> = {}): AskAnswer {
  return {
    question: "how's my ETH?",
    answer: 'ETH LONG 0.5 is down $40. Liquidation is 3.1% away.',
    lines: ['ETH LONG 0.5 is down $40.', 'Liquidation is 3.1% away.'],
    source: 'CLAUDE',
    model: 'claude-opus-5-5',
    toolsUsed: ['getWallet'],
    ms: 900,
    note: null,
    ...overrides,
  };
}

function makeThread(overrides: Partial<ThreadAssist> = {}): ThreadAssist {
  return {
    signalId: 'demo:901',
    chatTitle: 'Alpha Desk',
    messageCount: 12,
    summary: 'Desk is split on ETH: two longs above 1.7k, one warns about funding and a stop at 1,650.',
    replies: ['Thanks, watching ETH for the long.', 'What is your stop on this one?', 'No thanks, I will close if it breaks.'],
    source: 'CLAUDE',
    model: 'claude-opus-5-5',
    ms: 1200,
    note: null,
    ...overrides,
  };
}

function makeAlert(id = 'pa_1', overrides: Partial<PriceAlert> = {}): PriceAlert {
  return {
    id,
    coin: 'ETH',
    targetPx: 1700,
    direction: 'ABOVE',
    status: 'ACTIVE',
    createdAt: Date.now(),
    createdPx: 1680,
    sourceText: 'tell me when ETH hits 1700',
    expiresAt: Date.now() + 7 * 24 * 3600_000,
    triggeredAt: null,
    triggeredPx: null,
    hudLine: 'ETH above $1,700 (now $1,680)',
    ...overrides,
  };
}

function priceEvent(id = 'pa_1'): PriceAlertEvent {
  return {
    alert: makeAlert(id, { status: 'TRIGGERED', triggeredAt: Date.now(), triggeredPx: 1702 }),
    markPx: 1702,
    at: Date.now(),
    hudLine: 'ETH crossed above $1,700 | now $1,702',
  };
}

function guardianAlert(overrides: Partial<HudGuardianAlert> = {}): HudGuardianAlert {
  return {
    alertId: 'g_1_ETH_LIQ_NEAR',
    resolved: false,
    kind: 'LIQ_NEAR',
    severity: 'CRITICAL',
    hudLine: 'ETH LONG 3.1% from liq $1,631 - TAP CLOSE',
    value: 3.1,
    suggestedAction: { coin: 'ETH', fraction: 1, isBuy: false, size: 0.1484, reduceOnly: true },
    at: Date.now(),
    ...overrides,
  };
}

const profitAlert = (id = 'g_2_SOL_PNL_TP') =>
  guardianAlert({
    alertId: id,
    kind: 'PNL_TP',
    severity: 'INFO',
    hudLine: 'SOL LONG +$152 profit level hit - TAP CLOSE',
    value: 152,
    suggestedAction: { coin: 'SOL', fraction: 1, isBuy: false, size: 3, reduceOnly: true },
  });

/** Callbacks that all answer, with spies, so a test can assert what was (not) called. */
function spies() {
  return {
    onPreview: vi.fn(),
    onExecute: vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'NOT_EXECUTED', error: 'TEST', message: 'not under test' })),
    onWallet: vi.fn(async (): Promise<WalletOutcome> => ({ ok: true, wallet: makeWallet() })),
    onAsk: vi.fn(async (_q: string, _id: string | null): Promise<AskOutcome> => ({ ok: true, answer: makeAnswer() })),
    onThreadAssist: vi.fn(async (_id: string): Promise<ThreadOutcome> => ({ ok: true, thread: makeThread() })),
    onCreatePriceAlert: vi.fn(async (_t: string, _id: string | null): Promise<PriceAlertOutcome> => ({ ok: true, alert: makeAlert() })),
  };
}

/* ------------------------------ voice routing ----------------------------- */

describe('voice routing: classifyVoiceIntent decides before anything is compiled', () => {
  it('TRADE goes to the safety gate exactly as before', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onAsk: s.onAsk, onWallet: s.onWallet, onThreadAssist: s.onThreadAssist, onCreatePriceAlert: s.onCreatePriceAlert });
    await hud.init();
    await hud.applyVoiceTranscript('Long ETH 300', 'TYPED');
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(bridge.text('main')).toContain('BUY $300 ETH');
    expect(bridge.text('main')).toContain('TYPED (not speech): "Long ETH 300"');
    // "tell him ..." and "reply ..." stay Telegram replies, never a question or an alert.
    await hud.applyVoiceTranscript('tell him I am in', 'TYPED');
    expect(hud.getSnapshot().activeDraft?.actionType).toBe('TG_REPLY_ONLY');
    for (const fn of [s.onAsk, s.onWallet, s.onThreadAssist, s.onCreatePriceAlert]) expect(fn).not.toHaveBeenCalled();
    assertFrameFits(bridge);
    hud.destroy();
  });

  it('ASK goes to the assistant with the signal on screen as focus, never to the gate', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onAsk: s.onAsk, onPreview: s.onPreview, onExecute: s.onExecute });
    await hud.init();
    await hud.applyVoiceTranscript("how's my ETH?", 'TYPED');
    expect(s.onAsk).toHaveBeenCalledWith("how's my ETH?", 'demo:901');
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    expect(hud.getSnapshot().activeDraft?.source).not.toBe('VOICE_STT');
    expect(s.onPreview).not.toHaveBeenCalled();
    expect(s.onExecute).not.toHaveBeenCalled();
    hud.destroy();
  });

  it('PRICE_ALERT asks the server to create the alert and confirms with its HUD line', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onCreatePriceAlert: s.onCreatePriceAlert, onPreview: s.onPreview });
    await hud.init();
    await hud.applyVoiceTranscript('tell me when ETH hits 1700', 'TYPED');
    expect(s.onCreatePriceAlert).toHaveBeenCalledWith('tell me when ETH hits 1700', 'demo:901');
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('RECEIPT_TOAST');
    expect(snap.toast).toMatchObject({ kind: 'NOTICE', tone: 'INFO', title: 'PRICE ALERT SET' });
    expect(snap.notice).toBe('Price alert set: ETH above $1,700 (now $1,680)');
    expect(bridge.text('hdr')).toBe('PRICE ALERT SET');
    expect(mainLines(bridge)[0]).toBe('ETH above $1,700 (now $1,680)');
    expect(s.onPreview).not.toHaveBeenCalled();
    assertFrameFits(bridge);
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().notice).toBeNull();
    hud.destroy();
  });

  it('PRICE_ALERT says it is still being set while the server works, and never puts the result over a new action', async () => {
    const bridge = new FakeBridge();
    const first = deferred<PriceAlertOutcome>();
    const second = deferred<PriceAlertOutcome>();
    const answers = [first.promise, second.promise];
    const hud = makeHud(bridge, { onCreatePriceAlert: () => answers.shift()! });
    await hud.init();

    const creating = hud.applyVoiceTranscript('tell me when ETH hits 1700', 'TYPED');
    await wait();
    expect(hud.getSnapshot().toast).toMatchObject({ kind: 'NOTICE', title: 'SETTING PRICE ALERT...', pending: true });
    expect(bridge.text('ftr')).toContain('Please wait');
    assertFrameFits(bridge);
    // The wearer goes back to the feed before the server answered: the confirmation still reaches them.
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    first.resolve({ ok: true, alert: makeAlert() });
    await creating;
    expect(bridge.text('hdr')).toBe('PRICE ALERT SET');
    bridge.tap();
    await wait();

    // The wearer opens the drafts meanwhile: the result does not replace what they are doing.
    const again = hud.applyVoiceTranscript('alert me if bitcoin drops below 60k', 'TYPED');
    await wait();
    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    second.resolve({ ok: false, error: 'ALERT_LIMIT', message: 'Too many active alerts.' });
    await again;
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    expect(hud.getSnapshot().notice).toBeNull();
    hud.destroy();
  });

  it('PRICE_ALERT failure shows the server message and says no alert was created', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onCreatePriceAlert: async () => ({ ok: false, error: 'ALERT_UNPARSEABLE', message: 'Could not read a coin and a price in that sentence.' }),
    });
    await hud.init();
    await hud.applyVoiceTranscript('alert me when it moons', 'TYPED');
    expect(bridge.text('hdr')).toBe('ALERT NOT SET: ALERT_UNPARSEABLE');
    expect(bridge.text('main')).toContain('Could not read a coin and a price in that sentence.');
    expect(bridge.text('main')).toContain('No alert was created.');
    expect(hud.getSnapshot().toast).toMatchObject({ kind: 'NOTICE', tone: 'ERROR' });
    assertFrameFits(bridge);
    hud.destroy();

    // Without a backend the HUD says so instead of pretending the alert exists.
    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2);
    await hud2.init();
    await hud2.applyVoiceTranscript('ping me when sol is above 150.5', 'TYPED');
    expect(bridge2.text('hdr')).toBe('ALERT NOT SET: NO_BACKEND');
    expect(bridge2.text('main')).toContain('No Glint backend connected');
    hud2.destroy();
  });

  it('WALLET opens the wallet frame', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onWallet: s.onWallet, onPreview: s.onPreview });
    await hud.init();
    await hud.applyVoiceTranscript('Wallet.', 'STT');
    expect(hud.getSnapshot().phase).toBe('WALLET');
    expect(s.onWallet).toHaveBeenCalledTimes(1);
    expect(s.onPreview).not.toHaveBeenCalled();
    hud.destroy();
  });

  it('BUSY turns busy mode on (with a spoken duration) and off', async () => {
    const bridge = new FakeBridge();
    const now = Date.now();
    const hud = new GlintHudController({ bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION }, now: () => now, hudWriteIntervalMs: 0 });
    await hud.init();
    await hud.applyVoiceTranscript('quiet for 30 minutes', 'STT');
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().busy).toEqual({ enabled: true, since: now, until: now + 30 * 60_000 });
    await hud.applyVoiceTranscript("I'm back", 'STT');
    expect(hud.getSnapshot().busy.enabled).toBe(false);
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    // "busy off" while it is off: an honest notice, not silence.
    await hud.applyVoiceTranscript('busy off', 'TYPED');
    expect(bridge.text('hdr')).toBe('BUSY MODE IS OFF');
    hud.destroy();
  });

  it('THREAD asks for the summary of the chat of the signal on screen', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onThreadAssist: s.onThreadAssist, onPreview: s.onPreview });
    await hud.init();
    await hud.applyVoiceTranscript('summarize', 'STT');
    expect(s.onThreadAssist).toHaveBeenCalledWith('demo:901');
    expect(hud.getSnapshot().phase).toBe('THREAD');
    expect(s.onPreview).not.toHaveBeenCalled();
    hud.destroy();
  });
});

describe('voice with no signal on screen', () => {
  it('captures and transcribes with a null signal, then routes the question', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const onTranscribePcm = vi.fn(async (_chunks: Uint8Array[], _h: HydratedSignal | null) => ({
      ok: true as const,
      text: 'What did I miss?',
      engine: 'groq-whisper-large-v3-turbo',
      ms: 200,
    }));
    const hud = makeHud(bridge, { onTranscribePcm, onAsk: s.onAsk }, []);
    await hud.init();
    expect(bridge.text('hdr')).toBe('GLINT | WAITING FOR SIGNALS');
    expect(bridge.text('ftr')).toContain('HOLD voice');
    assertFrameFits(bridge);

    bridge.hold();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_CAPTURE');
    expect(bridge.audioOpen).toBe(true);
    expect(bridge.text('main')).toContain('No signal on screen: trade commands need one.');
    assertFrameFits(bridge);
    bridge.emit({
      audioEvent: { audioPcm: new Uint8Array(640).fill(7), source: AudioInputSource.Glasses, direction: 0, speakerRole: AudioSpeakerRole.Self } as never,
    });
    bridge.release();
    await wait(15);
    expect(bridge.audioOpen).toBe(false);
    expect(onTranscribePcm).toHaveBeenCalledTimes(1);
    expect(onTranscribePcm.mock.calls[0][1]).toBeNull();
    expect(s.onAsk).toHaveBeenCalledWith('What did I miss?', null);
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    expect(mainLines(bridge)[0]).toBe('VOICE Q: "What did I miss?"');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('a trade command without a signal gets an honest notice instead of silence', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onPreview: s.onPreview, onExecute: s.onExecute }, []);
    await hud.init();
    await hud.applyVoiceTranscript('Long ETH 250', 'TYPED');
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('RECEIPT_TOAST');
    expect(snap.notice).toBe('No signal on screen for that command.');
    expect(bridge.text('hdr')).toBe('NO SIGNAL');
    expect(mainLines(bridge)).toEqual(['No signal on screen for that command', 'Command: "Long ETH 250"', 'Nothing was compiled or sent.']);
    expect(snap.activeDraft).toBeNull();
    expect(s.onPreview).not.toHaveBeenCalled();
    assertFrameFits(bridge);

    // The thread summary needs a signal too; the wallet does not.
    await hud.applyVoiceTranscript('summarize', 'TYPED');
    expect(bridge.text('hdr')).toBe('NO SIGNAL');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await hud.applyVoiceTranscript('wallet', 'TYPED');
    expect(hud.getSnapshot().phase).toBe('WALLET');
    expect(bridge.text('main')).toBe('No Glint backend connected\nNo balances are shown.');
    hud.destroy();
  });
});

describe('voice capture housekeeping', () => {
  it('every example phrase the listening frame shows routes where the frame says it does', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    bridge.hold();
    await wait();
    const withSignal = bridge.text('main') ?? '';
    assertFrameFits(bridge);
    bridge.doubleTap();
    await wait();
    hud.destroy();
    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2, {}, []);
    await hud2.init();
    bridge2.hold();
    await wait();
    const withoutSignal = bridge2.text('main') ?? '';
    hud2.destroy();

    const kinds: Record<string, string> = { Trade: 'TRADE', Ask: 'ASK|WALLET|BUSY', Alert: 'PRICE_ALERT' };
    let checked = 0;
    for (const line of `${withSignal}\n${withoutSignal}`.split('\n')) {
      const label = /^(Trade|Ask|Alert): /.exec(line)?.[1];
      if (!label) continue;
      for (const phrase of [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1])) {
        expect(kinds[label].split('|')).toContain(classifyVoiceIntent(phrase).kind);
        checked += 1;
      }
    }
    expect(checked).toBe(7); // 2 trade + 2 ask with a signal, 2 ask + 1 alert without
    expect(classifyVoiceIntent('Wallet').kind).toBe('WALLET');
    expect(classifyVoiceIntent('Busy mode on').kind).toBe('BUSY');
    expect(classifyVoiceIntent('How is my ETH?').kind).toBe('ASK');
  });

  const pcm = () => ({
    audioEvent: { audioPcm: new Uint8Array(640).fill(3), source: AudioInputSource.Glasses, direction: 0, speakerRole: AudioSpeakerRole.Self } as never,
  });

  it('a cancelled recording can never come back as the transcript of the next one', async () => {
    const bridge = new FakeBridge();
    const first = deferred<{ ok: true; text: string; engine: string; ms: number }>();
    const second = deferred<{ ok: true; text: string; engine: string; ms: number }>();
    const answers = [first.promise, second.promise];
    const hud = makeHud(bridge, { onTranscribePcm: () => answers.shift()! });
    await hud.init();

    bridge.hold();
    await wait();
    bridge.emit(pcm());
    bridge.release();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_TRANSCRIBING');
    bridge.doubleTap(); // cancel
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');

    bridge.hold();
    await wait();
    bridge.emit(pcm());
    bridge.release();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_TRANSCRIBING');
    first.resolve({ ok: true, text: 'Short BTC 300', engine: 'test', ms: 1 }); // the cancelled one, late
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_TRANSCRIBING');
    expect(hud.getSnapshot().activeDraft?.source).not.toBe('VOICE_STT');
    second.resolve({ ok: true, text: 'Long ETH 250', engine: 'test', ms: 1 });
    await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(bridge.text('main')).toContain('BUY $250 ETH');
    expect(bridge.text('main')).toContain('VOICE: "Long ETH 250"');
    hud.destroy();
  });

  it('a spoken question that was cancelled does not disturb the next recording when its answer arrives late', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const transcript = deferred<{ ok: true; text: string; engine: string; ms: number }>();
    const transcripts = [Promise.resolve({ ok: true as const, text: 'What did I miss?', engine: 'test', ms: 1 }), transcript.promise];
    const hud = makeHud(bridge, { onTranscribePcm: () => transcripts.shift()!, onAsk: () => answer.promise });
    await hud.init();
    bridge.hold();
    await wait();
    bridge.emit(pcm());
    bridge.release();
    await wait();
    expect(hud.getSnapshot().phase).toBe('ASKING');
    bridge.doubleTap(); // cancel the question
    await wait();
    bridge.hold();
    await wait();
    bridge.emit(pcm());
    bridge.release();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_TRANSCRIBING');
    answer.resolve({ ok: true, answer: makeAnswer() }); // the cancelled question answers now
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_TRANSCRIBING');
    transcript.resolve({ ok: true, text: 'Wallet', engine: 'test', ms: 1 });
    await wait();
    expect(hud.getSnapshot().phase).toBe('WALLET');
    hud.destroy();
  });

  it('a menu choice ends a capture in progress, and menu items that need a signal say so without one', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onWallet: s.onWallet }, []);
    await hud.init();
    bridge.hold();
    await wait();
    expect(bridge.audioOpen).toBe(true);
    bridge.menu(2);
    await wait();
    expect(bridge.audioOpen).toBe(false);
    expect(hud.getSnapshot().micActive).toBe(false);
    expect(hud.getSnapshot().phase).toBe('WALLET');

    // Thread summary is the one menu item that needs a signal.
    bridge.tap();
    await wait();
    bridge.menu(3);
    await wait();
    expect(hud.getSnapshot().notice).toBe('No signal on screen for that command.');
    expect(bridge.text('main')).toContain('Nothing was compiled or sent.');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('an unpaired device gets a pairing hint instead of the developer message of the server', async () => {
    const bridge = new FakeBridge();
    const failure = { ok: false as const, error: 'SESSION_REQUIRED', message: 'Pair this device first (POST /api/pair) and send Authorization: Bearer <sessionToken>.' };
    const hud = makeHud(bridge, { onAsk: async () => failure, onCreatePriceAlert: async () => failure });
    await hud.init();
    await hud.ask('what did I miss?');
    expect(bridge.text('hdr')).toBe('ASK FAILED: SESSION_REQUIRED');
    expect(mainLines(bridge)).toEqual([
      'This device is not paired with the Glint server.',
      'Pair it first: send /pair to the Glint bot for a code.',
      'No answer was made up.',
    ]);
    expect(hud.getSnapshot().notice).toBe(failure.message); // the companion still gets the server's words
    assertFrameFits(bridge);
    await hud.applyVoiceTranscript('eth 1700 alert', 'TYPED');
    expect(bridge.text('hdr')).toBe('ALERT NOT SET: SESSION_REQUIRED');
    expect(bridge.text('main')).not.toContain('Bearer');
    hud.destroy();
  });
});

/* --------------------------------- wallet --------------------------------- */

describe('wallet glance', () => {
  it('double tap on the feed asks the glasses to exit (Even Hub rule); the menu and the word "wallet" open the wallet', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onWallet: s.onWallet });
    await hud.init();
    // While the link is not live its status is kept and the gesture hints give way.
    expect(bridge.text('ftr')).toBe('TAP drafts  SWIPE next  HOLD voice | CONNECTING');
    await hud.setLinkStatus('LIVE');
    expect(bridge.text('ftr')).toBe('TAP drafts  SWIPE next  HOLD voice');
    await hud.setDigest({ totalCount: 12, chats: [] });
    expect(bridge.text('ftr')).toBe('TAP drafts  SWIPE next  HOLD voice | DIGEST 12');
    // The first page never advertises a double tap: the glasses use it there for their exit dialog.
    expect(bridge.text('ftr')).not.toMatch(/2x|double/i);
    assertFrameFits(bridge);
    await hud.setDigest({ totalCount: 0, chats: [] });

    bridge.swipe('down');
    await wait();
    expect(hud.getSnapshot().activeSignalIndex).toBe(1);
    bridge.swipe('up');
    await wait();
    expect(hud.getSnapshot().activeSignalIndex).toBe(0);

    const before = bridge.calls.length;
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().activeSignalIndex).toBe(0);
    expect(s.onWallet).not.toHaveBeenCalled();
    // The only call is the exit request with the confirmation mode; nothing was drawn or started.
    expect(bridge.calls.slice(before)).toEqual([{ method: 'shutDownPageContainer', arg: 1 }]);

    bridge.menu(2);
    await wait();
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('WALLET');
    expect(snap.wallet?.accountValueUsd).toBe(1234.56);
    expect(bridge.text('hdr')).toBe('WALLET | HL testnet $1,234.56 | uPnL -$35');
    expect(mainLines(bridge)).toEqual(['!! ETH LONG 0.5 -$40 LIQ [#---------] 3.1%', 'SOL LONG 0.5 +$5 LIQ [#######---] 18%', 'TON 12.50 ($68.75)']);
    expect(bridge.text('ftr')).toBe('TAP back  !! = near liquidation');
    assertFrameFits(bridge);

    // In the wallet (not the first page) a double tap still means back.
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await hud.applyVoiceTranscript('wallet', 'STT');
    expect(hud.getSnapshot().phase).toBe('WALLET');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('the idle frame leaves double tap alone too, and points to the menu for the wallet', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onWallet: s.onWallet }, []);
    await hud.init();
    expect(bridge.text('ftr')).toBe('HOLD voice  MENU wallet, busy, digest | CONNECTING');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(s.onWallet).not.toHaveBeenCalled();
    bridge.menu(2);
    await wait();
    expect(hud.getSnapshot().phase).toBe('WALLET');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.text('hdr')).toBe('GLINT | WAITING FOR SIGNALS');
    assertFrameFits(bridge);
    hud.destroy();
  });

  it('pages 5 lines at a time, refreshes every 10 s while open and blinks danger lines once per second', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const onWallet = vi.fn(async (): Promise<WalletOutcome> => ({ ok: true, wallet: makeWallet(6) })); // 6 positions + TON = 7 lines
    const hud = makeHud(bridge, { onWallet });
    await hud.init();
    bridge.menu(2);
    await settle();
    expect(hud.getSnapshot().phase).toBe('WALLET');
    expect(onWallet).toHaveBeenCalledTimes(1);
    expect(mainLines(bridge)).toHaveLength(5);
    expect(mainLines(bridge)[0]).toBe('!! ETH LONG 0.5 -$40 LIQ [#---------] 3.1%');
    expect(bridge.text('ftr')).toBe('SWIPE page 1/2  TAP back  !! = near liquidation');
    assertFrameFits(bridge);

    // Blink: a text-only update of the main container, never a sparkline redraw.
    const images = () => bridge.calls.filter((c) => c.method === 'updateImageRawData').length;
    const imagesBefore = images();
    await vi.advanceTimersByTimeAsync(WALLET_TICK_MS);
    expect(mainLines(bridge)[0]).toBe('ETH LONG 0.5 -$40 LIQ [#---------] 3.1%');
    expect(mainLines(bridge)[1]).toBe('SOL LONG 0.5 +$5 LIQ [#######---] 18%'); // a safe line never gets the marker
    await vi.advanceTimersByTimeAsync(WALLET_TICK_MS);
    expect(mainLines(bridge)[0]).toBe('!! ETH LONG 0.5 -$40 LIQ [#---------] 3.1%');
    expect(images()).toBe(imagesBefore);

    // Paging wraps around.
    bridge.swipe('down');
    await settle();
    expect(mainLines(bridge)).toEqual(['LINK LONG 0.5 +$5 LIQ [#######---] 18%', 'TON 12.50 ($68.75)']);
    expect(bridge.text('ftr')).toContain('SWIPE page 2/2');
    assertFrameFits(bridge);
    bridge.swipe('down');
    await settle();
    expect(bridge.text('ftr')).toContain('SWIPE page 1/2');

    // Refresh every 10 s while the frame is open.
    await vi.advanceTimersByTimeAsync(WALLET_REFRESH_MS - 2 * WALLET_TICK_MS);
    expect(onWallet).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(WALLET_REFRESH_MS);
    expect(onWallet).toHaveBeenCalledTimes(3);

    // Leaving the frame stops the timer: no more requests, nothing left running.
    bridge.tap();
    await settle();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await vi.advanceTimersByTimeAsync(3 * WALLET_REFRESH_MS);
    expect(onWallet).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('destroy() clears the wallet timer, and a late answer cannot restart it', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const pending = deferred<WalletOutcome>();
    const hud = makeHud(bridge, { onWallet: () => pending.promise });
    await hud.init();
    void hud.openWallet();
    await settle();
    expect(bridge.text('main')).toBe('Loading wallet...');
    expect(vi.getTimerCount()).toBe(1);
    hud.destroy();
    expect(vi.getTimerCount()).toBe(0);
    pending.resolve({ ok: true, wallet: makeWallet() });
    await settle();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows honest loading and error states, and never leaves stale balances up after a failed refresh', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const first = deferred<WalletOutcome>();
    let call = 0;
    const hud = makeHud(bridge, {
      onWallet: () => {
        call += 1;
        if (call === 1) return first.promise;
        return Promise.resolve({ ok: false as const, error: 'BACKEND_UNREACHABLE', message: 'Could not reach the Glint backend' });
      },
    });
    await hud.init();
    void hud.openWallet();
    await settle();
    expect(bridge.text('hdr')).toBe('WALLET');
    expect(bridge.text('main')).toBe('Loading wallet...');
    expect(hud.getSnapshot().wallet).toBeNull();
    first.resolve({ ok: true, wallet: makeWallet() });
    await settle();
    expect(bridge.text('main')).toContain('TON 12.50 ($68.75)');

    await vi.advanceTimersByTimeAsync(WALLET_REFRESH_MS);
    expect(bridge.text('hdr')).toBe('WALLET | BACKEND_UNREACHABLE');
    expect(bridge.text('main')).toBe('Could not reach the Glint backend\nNo balances are shown.');
    expect(hud.getSnapshot().wallet).toBeNull();
    assertFrameFits(bridge);
    hud.destroy();

    // The server reports upstream problems inside the view: its own lines are shown as sent.
    const bridge2 = new FakeBridge();
    const unavailable: WalletView = {
      ...makeWallet(0),
      status: 'UNAVAILABLE',
      accountValueUsd: null,
      headerLine: 'WALLET | Hyperliquid data unavailable',
      hudLines: ['Hyperliquid unavailable: HTTP 502', 'TON balance unavailable'],
      error: 'HTTP 502',
    };
    const hud2 = makeHud(bridge2, { onWallet: async () => ({ ok: true, wallet: unavailable }) });
    await hud2.init();
    await hud2.openWallet();
    expect(bridge2.text('hdr')).toBe('WALLET | Hyperliquid data unavailable');
    expect(bridge2.text('main')).toBe('Hyperliquid unavailable: HTTP 502\nTON balance unavailable');
    expect(bridge2.text('ftr')).toBe('TAP back');
    hud2.destroy();
  });
});

/* ----------------------------------- ask ---------------------------------- */

describe('ask Glint', () => {
  it('shows ASKING, then the answer with who answered', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const hud = makeHud(bridge, { onAsk: () => answer.promise });
    await hud.init();
    const asking = hud.ask("how's my ETH?", 'TYPED');
    await wait();
    expect(hud.getSnapshot().phase).toBe('ASKING');
    expect(bridge.text('hdr')).toBe('ASKING GLINT...');
    expect(mainLines(bridge)[0]).toBe('TYPED Q: "how\'s my ETH?"');
    expect(hud.getSnapshot().askAnswer).toBeNull();
    assertFrameFits(bridge);

    answer.resolve({ ok: true, answer: makeAnswer() });
    await asking;
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('ASK_ANSWER');
    expect(snap.askAnswer?.source).toBe('CLAUDE');
    expect(bridge.text('hdr')).toBe('ASK | CLAUDE opus-5-5');
    expect(mainLines(bridge)).toEqual(['TYPED Q: "how\'s my ETH?"', 'ETH LONG 0.5 is down $40.', 'Liquidation is 3.1% away.']);
    assertFrameFits(bridge);
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('labels a rule-based answer as RULES and shows the server caveat', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onAsk: async () => ({
        ok: true,
        answer: makeAnswer({ source: 'RULES', model: null, lines: ['HL testnet $1,234.56, uPnL -$35', 'ETH LONG 0.5 -$40'], note: 'No AI key configured: rule-based answer.' }),
      }),
    });
    await hud.init();
    await hud.ask('wallet status please?');
    expect(bridge.text('hdr')).toBe('ASK | RULES (no AI model)');
    expect(mainLines(bridge).at(-1)).toBe('No AI key configured: rule-based answer.');
    expect(assistLabel('GROQ', 'meta-llama/llama-4-scout')).toBe('GROQ llama-4-scout');
    expect(assistLabel('CLAUDE', null)).toBe('CLAUDE');
    assertFrameFits(bridge);
    hud.destroy();
  });

  it('a failure becomes a notice with the server message, never an invented answer', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onAsk: async () => ({ ok: false, error: 'ASK_RATE_LIMITED', message: 'Too many questions. Try again in a minute.' }),
    });
    await hud.init();
    await hud.ask('what did I miss?');
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('RECEIPT_TOAST');
    expect(snap.askAnswer).toBeNull();
    expect(snap.notice).toBe('Too many questions. Try again in a minute.');
    expect(bridge.text('hdr')).toBe('ASK FAILED: ASK_RATE_LIMITED');
    expect(bridge.text('main')).toBe('Too many questions. Try again in a minute.\nNo answer was made up.');
    assertFrameFits(bridge);
    hud.destroy();

    // A callback that throws, and no backend at all, are failures too.
    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2, { onAsk: async () => { throw new Error('socket closed'); } });
    await hud2.init();
    await hud2.ask('what did I miss?');
    expect(bridge2.text('hdr')).toBe('ASK FAILED: CLIENT_ERROR');
    expect(bridge2.text('main')).toContain('socket closed');
    hud2.destroy();

    const bridge3 = new FakeBridge();
    const hud3 = makeHud(bridge3);
    await hud3.init();
    await hud3.ask('what did I miss?');
    expect(bridge3.text('hdr')).toBe('ASK FAILED: NO_BACKEND');
    expect(bridge3.text('main')).toContain('No Glint backend connected');
    hud3.destroy();
  });

  it('ignores a second request while one is in flight', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const onAsk = vi.fn((_q: string, _id: string | null) => answer.promise);
    const hud = makeHud(bridge, { onAsk });
    await hud.init();
    const first = hud.ask('first question?');
    await wait();
    expect(hud.getSnapshot().phase).toBe('ASKING');

    await hud.ask('second question?');
    await hud.applyVoiceTranscript('what did I miss?', 'TYPED');
    await hud.applyVoiceTranscript('Long ETH 250', 'TYPED');
    bridge.hold();
    bridge.tap();
    bridge.menu(2);
    await wait();
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(hud.getSnapshot().phase).toBe('ASKING');
    expect(mainLines(bridge)[0]).toBe('TYPED Q: "first question?"');

    answer.resolve({ ok: true, answer: makeAnswer() });
    await first;
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    hud.destroy();
  });

  it('double tap cancels the wait: the late answer is dropped, and asking again meanwhile says so', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const onAsk = vi.fn((_q: string, _id: string | null) => answer.promise);
    const hud = makeHud(bridge, { onAsk });
    await hud.init();
    const first = hud.ask('first question?');
    await wait();
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');

    await hud.ask('second question?');
    expect(onAsk).toHaveBeenCalledTimes(1);
    expect(bridge.text('hdr')).toBe('ASK: STILL WORKING');
    bridge.tap();
    await wait();

    answer.resolve({ ok: true, answer: makeAnswer() });
    await first;
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().askAnswer).toBeNull();
    hud.destroy();
  });
});

/* ---------------------------------- thread -------------------------------- */

describe('thread summary + suggested replies', () => {
  it('shows the summary and 3 replies; swipe picks; tap sends through gate -> undo -> server as "reply ..."', async () => {
    const bridge = new FakeBridge();
    const thread = deferred<ThreadOutcome>();
    const executed: ExecuteRequest[] = [];
    const hud = makeHud(bridge, {
      onThreadAssist: () => thread.promise,
      onExecute: async (req): Promise<ExecuteOutcome> => {
        executed.push(req);
        return { kind: 'NOT_EXECUTED', error: 'TELEGRAM_REPLY_UNAVAILABLE', message: 'Demo signals cannot be replied to.' };
      },
    });
    await hud.init();
    bridge.menu(3);
    await wait();
    expect(hud.getSnapshot().phase).toBe('THREAD_LOADING');
    expect(bridge.text('main')).toContain('Nothing is sent to Telegram.');
    assertFrameFits(bridge);

    thread.resolve({ ok: true, thread: makeThread() });
    await wait();
    expect(hud.getSnapshot().phase).toBe('THREAD');
    expect(bridge.text('hdr')).toBe('THREAD Alpha Desk, 12 msgs | CLAUDE');
    const lines = mainLines(bridge);
    expect(lines).toHaveLength(5);
    expect(`${lines[0]} ${lines[1]}`).toBe(makeThread().summary); // the whole summary, wrapped, not cut
    expect(lines.slice(2)).toEqual(['> Thanks, watching ETH for the long.', 'What is your stop on this one?', 'No thanks, I will close if it breaks.']);
    expect(bridge.text('ftr')).toBe('SWIPE pick  TAP safety gate  2x TAP back');
    assertFrameFits(bridge);

    bridge.swipe('down');
    await wait();
    expect(hud.getSnapshot().selectedReplyIndex).toBe(1);
    expect(mainLines(bridge)[3]).toBe('> What is your stop on this one?');

    bridge.tap();
    await wait();
    const gate = hud.getSnapshot();
    expect(gate.phase).toBe('SAFETY_GATE');
    expect(gate.lastVoiceTranscript).toBe('reply What is your stop on this one?');
    expect(gate.voiceSource).toBe('SUGGESTED');
    expect(gate.activeDraft).toMatchObject({ actionType: 'TG_REPLY_ONLY', telegramReplyText: 'What is your stop on this one?' });
    expect(gate.activeDraft?.orderSpec).toBeUndefined();
    expect(bridge.text('main')).toContain('TELEGRAM REPLY ONLY (no order)');
    expect(bridge.text('main')).toContain('REPLY: "What is your stop on this one?"');
    expect(bridge.text('main')).toContain('SUGGESTED REPLY (CLAUDE), picked by you');
    // A demo card is never replied to in Telegram, and the gate keeps saying so.
    expect(bridge.text('main')).toContain('TG: no reply (demo signal)');
    expect(bridge.text('main')).toContain('LOCAL CHECK');
    expect(executed).toHaveLength(0);
    assertFrameFits(bridge);

    bridge.tap();
    await wait(1);
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(executed).toHaveLength(0);
    await wait(60);
    expect(executed).toHaveLength(1);
    expect(executeBody(executed[0])).toEqual({ signalId: 'demo:901', draftId: 'voice', voiceTranscript: 'reply What is your stop on this one?' });
    expect(bridge.text('hdr')).toBe('NOT EXECUTED: TELEGRAM_REPLY_UNAVAILABLE');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('never turns a suggested reply into an order: a reply that mentions trade words stays a reply', async () => {
    const bridge = new FakeBridge();
    const s = spies();
    const hud = makeHud(bridge, { onThreadAssist: s.onThreadAssist, onExecute: s.onExecute });
    await hud.init();
    await hud.openThreadAssist();
    bridge.swipe('up'); // wraps to the third reply: "No thanks, I will close if it breaks."
    await wait();
    expect(hud.getSnapshot().selectedReplyIndex).toBe(2);
    bridge.tap();
    await wait();
    // The words after "reply" are message text: the gate gets a Telegram reply, not a close order.
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    const draft = hud.getSnapshot().activeDraft;
    expect(draft?.actionType).toBe('TG_REPLY_ONLY');
    expect(draft?.orderSpec).toBeUndefined();
    expect(draft?.telegramReplyText).toBe('No thanks, I will close if it breaks.');
    assertFrameFits(bridge);

    bridge.doubleTap();
    await wait();
    expect(s.onExecute).not.toHaveBeenCalled();
    hud.destroy();
  });

  it('a failed summary becomes a notice; a long chat title never pushes the source label off the header', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onThreadAssist: async () => ({ ok: false, error: 'SIGNAL_NOT_FOUND', message: 'That signal is no longer on the server.' }),
    });
    await hud.init();
    await hud.openThreadAssist();
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(bridge.text('hdr')).toBe('THREAD FAILED: SIGNAL_NOT_FOUND');
    expect(bridge.text('main')).toBe('That signal is no longer on the server.\nNo summary was made up. Nothing was sent.');
    expect(hud.getSnapshot().thread).toBeNull();
    hud.destroy();

    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2, {
      onThreadAssist: async () => ({
        ok: true,
        thread: makeThread({ chatTitle: 'The Very Long Macro And Perps Alpha Desk Of Everything', messageCount: 40, source: 'RULES', model: null }),
      }),
    });
    await hud2.init();
    await hud2.openThreadAssist();
    expect(bridge2.text('hdr')).toMatch(/^THREAD The Very Long.*\.\., 40 msgs \| RULES$/);
    assertFrameFits(bridge2);
    hud2.destroy();
  });
});

/* ------------------------------- price alerts ----------------------------- */

describe('price alerts on the HUD', () => {
  it('interrupts the feed; tap or double tap dismisses; a repeated event is ignored', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.pushPriceAlert(priceEvent('pa_1'));
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('PRICE_ALERT');
    expect(snap.priceAlert?.alert.id).toBe('pa_1');
    expect(bridge.text('hdr')).toBe('PRICE ALERT | ETH');
    expect(mainLines(bridge)[0]).toBe('ETH crossed above $1,700 | now $1,702');
    expect(mainLines(bridge)[1]).toMatch(/^Fired at \d\d:\d\d \(price at that moment\)$/);
    expect(mainLines(bridge)[2]).toBe('You asked: "tell me when ETH hits 1700"');
    expect(bridge.text('ftr')).toBe('TAP dismiss');
    assertFrameFits(bridge);

    // Nothing else starts while it is up.
    await hud.applyVoiceTranscript('Long ETH 250', 'TYPED');
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');

    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().priceAlert).toBeNull();

    await hud.pushPriceAlert(priceEvent('pa_1'));
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await hud.pushPriceAlert(priceEvent('pa_2'));
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('is deferred during the undo countdown and the send, then shown; the receipt comes back after it', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 15, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
      callbacks: { onExecute: async () => ({ kind: 'NOT_EXECUTED', error: 'HL_ORDER_REJECTED', message: 'could not immediately match' }) },
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushPriceAlert(priceEvent('pa_7'));
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    expect(hud.getSnapshot().priceAlert).toBeNull();

    await wait(100);
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    expect(hud.getSnapshot().queuedAlerts).toBe(0);
    bridge.tap();
    await wait();
    // The result of the wearer's own action is not lost under the alert.
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(bridge.text('hdr')).toBe('NOT EXECUTED: HL_ORDER_REJECTED');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    hud.destroy();
  });

  it('waits behind a guardian alert, and is deferred while a question is on its way', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const hud = makeHud(bridge, { onAsk: () => answer.promise });
    await hud.init();
    await hud.pushGuardianAlert(guardianAlert());
    await hud.pushPriceAlert(priceEvent('pa_3'));
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(bridge.text('main')).toContain('1 more alert waiting');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');

    const asking = hud.ask('what did I miss?');
    await wait();
    await hud.pushPriceAlert(priceEvent('pa_4'));
    expect(hud.getSnapshot().phase).toBe('ASKING');
    answer.resolve({ ok: true, answer: makeAnswer() });
    await asking;
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    bridge.tap();
    await wait();
    // The answer the wearer asked for is still there after the alert.
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    expect(bridge.text('hdr')).toBe('ASK | CLAUDE opus-5-5');
    hud.destroy();
  });
});

/* --------------------------------- busy mode ------------------------------ */

describe('busy mode', () => {
  it('holds signals, non-urgent alerts and price alerts; urgent alerts interrupt and return to BUSY', async () => {
    const bridge = new FakeBridge();
    const now = Date.now();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 5, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
      now: () => now,
    });
    await hud.init();
    await hud.setBusy(true, 30);
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().busy).toEqual({ enabled: true, since: now, until: now + 30 * 60_000 });
    expect(JSON.parse(bridge.storage.get(BUSY_STORAGE_KEY) ?? '{}')).toEqual({ enabled: true, since: now, until: now + 30 * 60_000 });
    expect(bridge.text('hdr')).toBe('BUSY MODE | urgent alerts only');
    expect(mainLines(bridge)).toEqual([
      'Nothing held yet.',
      `Auto-off at ${clockLabel(now + 30 * 60_000, now)}`,
      'Liquidation and stop alerts still interrupt.',
    ]);
    expect(bridge.text('ftr')).toBe('2x TAP end busy mode  HOLD voice');
    assertFrameFits(bridge);

    // A new signal is stored but never takes the display.
    const held = liveSignal(77);
    await hud.pushSignal({ ...held, signal: { ...held.signal, timestamp: now + 1_000 } });
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('BUSY');
    expect(snap.signalCount).toBe(5);
    expect(snap.activeSignalKey).toBe('demo:901');
    expect(snap.held).toMatchObject({ signals: 1, alerts: 0, priceAlerts: 0 });
    expect(mainLines(bridge)[0]).toBe('Held: 1 signal');

    // Good news can wait; so can a price alert.
    await hud.pushGuardianAlert(profitAlert());
    await hud.pushPriceAlert(priceEvent('pa_9'));
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('BUSY');
    expect(snap.guardianAlert).toBeNull();
    expect(snap.priceAlert).toBeNull();
    expect(snap.queuedAlerts).toBe(0);
    expect(snap.held).toMatchObject({ signals: 1, alerts: 1, priceAlerts: 1 });
    expect(mainLines(bridge)[0]).toBe('Held: 1 signal, 1 alert, 1 price alert');
    assertFrameFits(bridge);

    // Near liquidation is urgent: it interrupts, and dismissing it returns to the busy frame.
    await hud.pushGuardianAlert(guardianAlert());
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(bridge.text('hdr')).toBe('GUARDIAN CRITICAL | ETH NEAR LIQUIDATION');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().held).toMatchObject({ signals: 1, alerts: 1, priceAlerts: 1 });

    // A tap does nothing on the busy frame; the feed stays hidden.
    bridge.tap();
    bridge.swipe('down');
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    await hud.focusSignal('demo:902');
    expect(hud.getSnapshot().activeSignalKey).toBe('demo:901');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('exit shows CATCH_UP with the held summary, then releases the held alert and returns to the feed', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true);
    expect(mainLines(bridge)[1]).toBe('On until you turn it off.');
    await hud.pushSignal(liveSignal(77));
    await hud.pushGuardianAlert(profitAlert());
    await hud.pushPriceAlert(priceEvent('pa_9'));

    bridge.doubleTap();
    await wait();
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('CATCH_UP');
    expect(snap.busy).toEqual({ enabled: false, since: null, until: null });
    expect(JSON.parse(bridge.storage.get(BUSY_STORAGE_KEY) ?? '{}').enabled).toBe(false);
    expect(snap.held).toMatchObject({ signals: 1, alerts: 1, priceAlerts: 1 });
    expect(bridge.text('hdr')).toBe('WHILE YOU WERE BUSY');
    // The summary as the server-side helper built it; only the totals line reads with commas on the glasses.
    expect(mainLines(bridge).slice(1)).toEqual(snap.held?.hudLines.slice(1));
    expect(snap.held?.hudLines[0]).toBe('1 signal | 1 alert | 1 price alert');
    expect(mainLines(bridge)[0]).toBe('1 signal, 1 alert, 1 price alert');
    expect(bridge.text('main')).toContain('SOL profit level hit (+$152)');
    expect(bridge.text('main')).toContain('ETH crossed above $1,700');
    expect(bridge.text('ftr')).toBe('TAP next: 1 held alert');
    expect(snap.guardianAlert).toBeNull(); // held alerts wait until the summary was read
    assertFrameFits(bridge);

    bridge.tap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('GUARDIAN_ALERT'); // the held profit alert, with its close action
    expect(snap.guardianAlert?.alertId).toBe('g_2_SOL_PNL_TP');
    expect(snap.held).toBeNull();
    bridge.doubleTap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('GLANCE_READ');
    expect(snap.activeSignalKey).toBe('-1001:77'); // the feed moved to the newest held signal
    expect(snap.priceAlert).toBeNull(); // the held price alert was summarized, not raised again
    expect(snap.queuedAlerts).toBe(0);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('skips CATCH_UP when nothing was held', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {}, []);
    await hud.init();
    bridge.menu(4);
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().held).toMatchObject({ signals: 0, alerts: 0, priceAlerts: 0, hudLines: ['Nothing was held'] });
    bridge.menu(4);
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().busy.enabled).toBe(false);
    expect(hud.getSnapshot().held).toBeNull();
    expect(bridge.text('hdr')).toBe('GLINT | WAITING FOR SIGNALS');
    hud.destroy();
  });

  it("the wearer's own action flow still works while busy, and ends on the busy frame", async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true);
    // The feed and its drafts are hidden while busy; a spoken or typed command still reaches the gate.
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    await hud.applyVoiceTranscript('Long ETH 100', 'STT');
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    bridge.tap();
    await wait(1);
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await wait(60);
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(bridge.text('hdr')).toBe('NOT EXECUTED: NO_BACKEND');
    expect(bridge.text('ftr')).toBe('TAP back | CONNECTING'); // not "back to feed": the feed is hidden
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');

    // Menu ids outside the 5 items (the old 6 to 8) do nothing.
    for (const stale of [6, 7, 8]) bridge.menu(stale);
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().busy.enabled).toBe(true);
    assertFrameFits(bridge);
    hud.destroy();
  });

  it('restores from localStorage in init(), and drops a state that expired or is corrupt', async () => {
    const now = Date.now();
    const bridge = new FakeBridge();
    bridge.storage.set(BUSY_STORAGE_KEY, JSON.stringify({ enabled: true, since: now - 5_000, until: now + 60_000 }));
    const hud = makeHud(bridge);
    await hud.init();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().busy).toEqual({ enabled: true, since: now - 5_000, until: now + 60_000 });
    expect(bridge.text('hdr')).toBe('BUSY MODE | urgent alerts only');
    // After a reload the server re-sends its whole list: a message from long before busy mode
    // started was not "held"; one from the busy window was.
    const old = liveSignal(5);
    await hud.pushSignal({ ...old, signal: { ...old.signal, timestamp: now - 30 * 60_000 } });
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(hud.getSnapshot().signalCount).toBe(5);
    expect(hud.getSnapshot().held?.signals).toBe(0);
    // ... and it is where the feed stands (as it would without busy mode), with no frame change.
    expect(hud.getSnapshot().activeSignalKey).toBe('-1001:5');
    expect(bridge.text('hdr')).toBe('BUSY MODE | urgent alerts only');
    await hud.pushSignal(liveSignal(88));
    expect(hud.getSnapshot().held?.signals).toBe(1);
    expect(hud.getSnapshot().activeSignalKey).toBe('-1001:5'); // a held signal waits for the catch-up
    bridge.assertNoViolations();
    hud.destroy();

    const expired = new FakeBridge();
    expired.storage.set(BUSY_STORAGE_KEY, JSON.stringify({ enabled: true, since: now - 120_000, until: now - 1 }));
    const hud2 = makeHud(expired);
    await hud2.init();
    expect(hud2.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud2.getSnapshot().busy.enabled).toBe(false);
    expect(JSON.parse(expired.storage.get(BUSY_STORAGE_KEY) ?? '{}').enabled).toBe(false);
    hud2.destroy();

    const corrupt = new FakeBridge();
    corrupt.storage.set(BUSY_STORAGE_KEY, '{not json');
    const hud3 = makeHud(corrupt);
    await hud3.init();
    expect(hud3.getSnapshot().phase).toBe('GLANCE_READ');
    hud3.destroy();
  });

  it('starts without the stored state when the host storage never answers', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    bridge.getLocalStorage = () => new Promise<string>(() => undefined);
    const hud = makeHud(bridge);
    let started = false;
    void hud.init().then(() => (started = true));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(started).toBe(true);
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.text('main')).toContain('ETH: no live price');
    expect(vi.getTimerCount()).toBe(0);
    hud.destroy();
  });

  it('turns itself off at the auto-off time, and destroy() clears that timer', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true, 1);
    expect(hud.getSnapshot().phase).toBe('BUSY');
    await hud.pushGuardianAlert(profitAlert());
    await vi.advanceTimersByTimeAsync(59_000);
    expect(hud.getSnapshot().busy.enabled).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(hud.getSnapshot().busy.enabled).toBe(false);
    expect(hud.getSnapshot().phase).toBe('CATCH_UP');
    expect(JSON.parse(bridge.storage.get(BUSY_STORAGE_KEY) ?? '{}').enabled).toBe(false);
    hud.destroy();

    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2);
    await hud2.init();
    await hud2.setBusy(true, 5);
    expect(vi.getTimerCount()).toBe(1);
    hud2.destroy();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hud2.getSnapshot().busy.enabled).toBe(true); // nothing fired after destroy
  });

  it('an auto-off in the middle of an action never takes the frame: the catch-up waits until the wearer is back', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true, 1);
    await hud.pushPriceAlert(priceEvent('pa_5'));
    await hud.applyVoiceTranscript('Long ETH 100', 'STT');
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(hud.getSnapshot().busy.enabled).toBe(false);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    bridge.doubleTap();
    await settle();
    expect(hud.getSnapshot().phase).toBe('CATCH_UP');
    expect(bridge.text('main')).toContain('1 price alert');
    expect(bridge.text('ftr')).toBe('TAP back to feed');
    bridge.tap();
    await settle();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    hud.destroy();
  });
});

/* ------------------------- second opinion + sizing ------------------------ */

describe('verdict-first card and sizing lines', () => {
  it('the glance card is three lines: the verdict, the message, the price and position', async () => {
    const bridge = new FakeBridge();
    const h = liveSignal(42, { noise: { score: 0.9, reasons: ['ticker', 'direction'] } });
    expect(h.secondOpinion?.verdict).toBe('AGAINST');
    const verdict = callVerdictForSignal(h);
    expect(verdict?.word).toBe('EVIDENCE AGAINST');
    const hud = makeHud(bridge, {}, [h]);
    await hud.init();
    let lines = mainLines(bridge);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(verdict?.hudLine);
    expect(lines[0]).toMatch(/^EVIDENCE AGAINST: caller 3\/8, /);
    expect(lines[1]).toMatch(/^"/);
    expect(lines[2]).toMatch(/^ETH \$[\d.]+ [+-][\d.]+% \| You: flat$/);
    // The detail moved to the gate: no odds, no record line, no "why shown" on the card.
    expect(bridge.text('main')).not.toContain('Odds');
    expect(bridge.text('main')).not.toContain('Why shown');
    expect(bridge.text('main')).not.toContain('green');
    expect(bridge.text('main')).not.toContain('2ND:');
    expect(bridge.text('ftr')).toBe('TAP drafts  HOLD voice | CONNECTING'); // one signal: no swipe hint
    assertFrameFits(bridge);
    hud.destroy();

    // A NEUTRAL message has no verdict: the first line says why it was shown.
    const bridge2 = new FakeBridge();
    const base = liveSignal(43, { noise: { score: 0.9, reasons: ['ticker', 'direction'] } });
    const neutral: HydratedSignal = { ...base, signal: { ...base.signal, detectedDirection: 'NEUTRAL' }, secondOpinion: null };
    expect(callVerdictForSignal(neutral)).toBeNull();
    const hud2 = makeHud(bridge2, {}, [neutral]);
    await hud2.init();
    lines = mainLines(bridge2);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('Why shown: ticker, direction');
    expect(lines[1]).toMatch(/^"/);
    expect(lines[2]).toMatch(/^ETH \$/);
    expect(bridge2.text('main')).not.toMatch(/EVIDENCE|LEANS FOR|MIXED|NO DATA/);
    assertFrameFits(bridge2);
    hud2.destroy();

    // Without a noise reason, a neutral card leads with the caller's record.
    const bridge5 = new FakeBridge();
    const quiet: HydratedSignal = { ...neutral, noise: null };
    const hud5 = makeHud(bridge5, {}, [quiet]);
    await hud5.init();
    expect(mainLines(bridge5)[0]).toBe('Call NEUTRAL | caller 3/8 green 30d');
    hud5.destroy();

    // A payment request has no verdict either: the payment line comes first.
    const bridge4 = new FakeBridge();
    const pay = liveSignal(45, {
      invoice: { amount: 5, asset: 'TON', matched: '5 TON' },
      gramWallet: { ...getInitialHydratedSignals()[0].gramWallet, hudLine: 'PAY 5 TON: wallet link ready' },
    });
    expect(callVerdictForSignal(pay)).toBeNull();
    const hud4 = makeHud(bridge4, {}, [pay]);
    await hud4.init();
    lines = mainLines(bridge4);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('PAY 5 TON: wallet link ready');
    expect(lines[1]).toMatch(/^"/);
    expect(lines[2]).toMatch(/^ETH \$/);
    expect(bridge4.text('main')).not.toMatch(/EVIDENCE|LEANS FOR|MIXED|NO DATA/);
    assertFrameFits(bridge4);
    hud4.destroy();
  });

  it('the glance card body is at most three lines for every kind of card', async () => {
    const base = liveSignal(50);
    const cards: HydratedSignal[] = [
      ...getInitialHydratedSignals(), // the demo signals (NO DATA: nothing live on a seeded card)
      base,
      liveSignal(51, { trackRecord: null, hyperliquid: { ...base.hyperliquid, change24hPct: -6.2 } }),
      { ...base, signalId: '-1001:52', signal: { ...base.signal, detectedDirection: 'NEUTRAL', messageId: 52 }, secondOpinion: null },
      liveSignal(53, {
        invoice: { amount: 5, asset: 'TON', matched: '5 TON' },
        gramWallet: { ...base.gramWallet, hudLine: 'PAY 5 TON: wallet link ready' },
      }),
      liveSignal(54, {
        invoice: { amount: 50, asset: 'USDC', matched: '50 USDC', trust: { chain: 'arbitrum', chainAssumed: false, address: null, amountText: '50' } },
        gramWallet: { ...base.gramWallet, hudLine: 'PAY 50 USDC (Arbitrum) via Trust: link ready' },
      }),
      liveSignal(55, { trackRecord: null, hyperliquid: { ...base.hyperliquid, liveSource: false, positionStatus: 'NOT_CONFIGURED' } }), // NO DATA
    ];
    expect(callVerdictForSignal(cards.at(-1)!)?.word).toBe('NO DATA');
    for (const h of cards) {
      const bridge = new FakeBridge();
      const hud = makeHud(bridge, {}, [h]);
      await hud.init();
      expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
      const lines = mainLines(bridge);
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(lines[1]).toMatch(/^"/);
      assertFrameFits(bridge);
      hud.destroy();
    }
  });

  it('the drafts frame shows the sizing line for a Hyperliquid entry only', async () => {
    const bridge = new FakeBridge();
    const h = liveSignal();
    expect(h.sizing?.tier).toBe('WEAK');
    const hud = makeHud(bridge, {}, [h]);
    await hud.init();
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    expect(hud.getSnapshot().activeDraft?.actionType).toBe('HL_ORDER_AND_TG_REPLY');
    let lines = mainLines(bridge);
    expect(lines).toHaveLength(5);
    expect(lines[3]).toBe(h.sizing?.hudLine);
    expect(lines[3]).toMatch(/^SIZE \$/);
    expect(lines[4]).toMatch(/^Reply: "/);
    expect(bridge.text('hdr')).toBe('DRAFTS | @MacroDesk');
    expect(bridge.text('ftr')).toBe('SWIPE pick  TAP safety gate  2x TAP back');
    assertFrameFits(bridge);

    const other = h.smartDrafts.findIndex((d) => d.actionType !== 'HL_ORDER_AND_TG_REPLY');
    for (let i = 0; i < other; i++) bridge.swipe('down');
    await wait();
    lines = mainLines(bridge);
    expect(hud.getSnapshot().activeDraft?.actionType).not.toBe('HL_ORDER_AND_TG_REPLY');
    expect(bridge.text('main')).not.toContain('SIZE $');
    expect(lines).toHaveLength(4);
    hud.destroy();

    // A demo card says on the same line that its reply is not sent.
    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2);
    await hud2.init();
    bridge2.tap();
    await wait();
    expect(mainLines(bridge2).at(-1)).toMatch(/^Reply \(not sent, demo\): "/);
    expect(bridge2.text('hdr')).toBe('[DEMO] DRAFTS | @MacroDesk');
    assertFrameFits(bridge2);
    hud2.destroy();
  });

  it('the gate shows the verdict for the draft, the record and odds the card left out, and always the safety line', async () => {
    const bridge = new FakeBridge();
    const h = liveSignal();
    const hud = makeHud(bridge, {}, [h]);
    await hud.init();
    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(bridge.text('hdr')).toBe('CONFIRM | LOCAL PREVIEW');
    let lines = mainLines(bridge);
    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatch(/^HL TESTNET BUY \$/);
    expect(lines[1]).toMatch(/^AUTO TP /);
    expect(lines[2]).toBe(callVerdictForSignal(h, 'LONG')?.hudLine);
    expect(lines[2]).toMatch(/^EVIDENCE AGAINST: caller 3\/8, /);
    // The verdict already names the caller, so the evidence line is the odds.
    expect(lines[3]).toMatch(/^Odds/);
    expect(lines[4]).toMatch(/^LOCAL CHECK \d+\/\d+ - server re-checks on send$/);
    expect(bridge.text('main')).not.toContain('Preset draft');
    assertFrameFits(bridge);

    // A typed command the other way: the verdict is for SHORT (trading against the caller), what
    // was typed moves to the header, the safety line stays.
    await hud.applyVoiceTranscript('Short ETH 100', 'TYPED');
    lines = mainLines(bridge);
    const against = callVerdictForSignal(h, 'SHORT');
    expect(against?.hudLine).toContain('vs caller 3/8');
    expect(against?.hudLine).not.toBe(callVerdictForSignal(h, 'LONG')?.hudLine);
    expect(bridge.text('hdr')).toBe('CONFIRM | TYPED "Short ETH 100"');
    expect(lines).toHaveLength(5);
    expect(lines[2]).toBe(against?.hudLine);
    expect(lines[3]).toMatch(/^Odds/);
    expect(lines[4]).toMatch(/^LOCAL CHECK /);
    assertFrameFits(bridge);

    // Another coin than the card: the card has no evidence about it, so no verdict or odds line.
    await hud.applyVoiceTranscript('Long SOL 100', 'TYPED');
    lines = mainLines(bridge);
    expect(bridge.text('main')).not.toMatch(/EVIDENCE|LEANS FOR|MIXED|NO DATA|Odds/);
    expect(lines.some((l) => /^LOCAL (CHECK|BLOCK)/.test(l))).toBe(true);
    expect(lines[4]).toBe('TYPED (not speech): "Long SOL 100"');

    // A reply is not an entry: no verdict line either.
    await hud.applyVoiceTranscript('Reply watching for now', 'TYPED');
    expect(bridge.text('main')).not.toMatch(/EVIDENCE|LEANS FOR|MIXED|NO DATA/);
    expect(mainLines(bridge).some((l) => /^LOCAL (CHECK|BLOCK)/.test(l))).toBe(true);
    hud.destroy();

    // A verdict that does not name the caller: the evidence line carries the record and the odds.
    const crowded = liveSignal(44, { trackRecord: null, hyperliquid: { ...h.hyperliquid, change24hPct: -6.2 } });
    expect(callVerdictForSignal(crowded)?.hudLine).toBe('EVIDENCE AGAINST: funding against you, 24h -6.2%');
    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2, {}, [crowded]);
    await hud2.init();
    bridge2.tap();
    await wait();
    bridge2.tap();
    await wait();
    lines = mainLines(bridge2);
    expect(lines).toHaveLength(5);
    expect(lines[2]).toBe('EVIDENCE AGAINST: funding against you, 24h -6.2%');
    expect(lines[3]).toMatch(/^caller has no graded calls \| Odds/);
    expect(lines[4]).toMatch(/^LOCAL CHECK /);
    assertFrameFits(bridge2);
    hud2.destroy();
  });
});

/* ------------------------- "how did it go?" results ------------------------ */

function outcomeEvent(id = 'ex_1', overrides: Partial<CallOutcomeEvent> = {}): CallOutcomeEvent {
  return {
    executionId: id,
    signalId: '-1001:42',
    sender: '@MacroDesk',
    coin: 'ETH',
    direction: 'LONG',
    movePct: 2.1,
    outcome: 'GREEN',
    horizonHours: 4,
    callerLabel: '@MacroDesk 4/9 green 30d',
    hudLine: 'Your ETH long from @MacroDesk: +2.1% after 4h',
    at: Date.now(),
    ...overrides,
  };
}

describe('call results on the HUD ("how did it go?")', () => {
  it('shows the graded call; tap or double tap goes back; one frame per execution', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.pushCallOutcome(outcomeEvent('ex_1'));
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('CALL_OUTCOME');
    expect(snap.callOutcome?.executionId).toBe('ex_1');
    expect(bridge.text('hdr')).toBe('RESULT | ETH LONG');
    expect(mainLines(bridge)).toEqual(['Your ETH long from @MacroDesk: +2.1% after 4h', 'Caller now: @MacroDesk 4/9 green 30d']);
    expect(bridge.text('ftr')).toBe('TAP back');
    assertFrameFits(bridge);

    // Nothing else starts while it is up.
    await hud.applyVoiceTranscript('Long ETH 250', 'TYPED');
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');

    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().callOutcome).toBeNull();

    // The same execution again (a reconnect, the list after a reload): ignored.
    await hud.pushCallOutcome(outcomeEvent('ex_1', { movePct: 9.9, hudLine: 'changed' }));
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    // An event without an execution id is not shown.
    await hud.pushCallOutcome({ ...outcomeEvent('x'), executionId: '' });
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');

    await hud.pushCallOutcome(outcomeEvent('ex_2', { coin: 'SOL', direction: 'SHORT', outcome: 'RED', movePct: -1.4, hudLine: 'Your SOL short from @x: -1.4% after 4h', callerLabel: '@x 1/3 green 30d' }));
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');
    expect(bridge.text('hdr')).toBe('RESULT | SOL SHORT');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('never interrupts an action: deferred during the undo countdown and the send, then shown', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 15, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
      callbacks: { onExecute: async () => ({ kind: 'NOT_EXECUTED', error: 'HL_ORDER_REJECTED', message: 'could not immediately match' }) },
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushCallOutcome(outcomeEvent('ex_7'));
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    expect(hud.getSnapshot().callOutcome).toBeNull();

    await wait(100);
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');
    expect(hud.getSnapshot().queuedAlerts).toBe(0);
    bridge.tap();
    await wait();
    // The result of the wearer's own action is not lost under it.
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(bridge.text('hdr')).toBe('NOT EXECUTED: HL_ORDER_REJECTED');
    hud.destroy();
  });

  it('waits behind a guardian alert and a price alert, and while a question is on its way', async () => {
    const bridge = new FakeBridge();
    const answer = deferred<AskOutcome>();
    const hud = makeHud(bridge, { onAsk: () => answer.promise });
    await hud.init();
    await hud.pushGuardianAlert(guardianAlert());
    await hud.pushCallOutcome(outcomeEvent('ex_3'));
    await hud.pushPriceAlert(priceEvent('pa_3'));
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(bridge.text('main')).toContain('2 more alerts waiting');
    bridge.doubleTap();
    await wait();
    // Alerts first, the result last.
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');

    const asking = hud.ask('what did I miss?');
    await wait();
    await hud.pushCallOutcome(outcomeEvent('ex_4'));
    expect(hud.getSnapshot().phase).toBe('ASKING');
    answer.resolve({ ok: true, answer: makeAnswer() });
    await asking;
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    hud.destroy();
  });

  it('busy mode holds and counts it, and the catch-up summary shows it', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true);
    await hud.pushCallOutcome(outcomeEvent('ex_9'));
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('BUSY');
    expect(snap.callOutcome).toBeNull();
    expect(snap.queuedAlerts).toBe(0);
    expect(snap.heldOutcomes).toBe(1);
    expect(mainLines(bridge)[0]).toBe('Held: 1 result');
    assertFrameFits(bridge);

    await hud.pushSignal(liveSignal(77));
    await hud.pushCallOutcome(outcomeEvent('ex_9')); // a repeat is not counted twice
    snap = hud.getSnapshot();
    expect(snap.heldOutcomes).toBe(1);
    expect(snap.held).toMatchObject({ signals: 1, alerts: 0, priceAlerts: 0 });
    expect(mainLines(bridge)[0]).toBe('Held: 1 signal, 1 result');

    bridge.doubleTap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('CATCH_UP');
    expect(bridge.text('hdr')).toBe('WHILE YOU WERE BUSY');
    const lines = mainLines(bridge);
    expect(lines[0]).toBe('1 signal, 1 result');
    expect(lines[1]).toBe('Your ETH long from @MacroDesk: +2.1% after 4h');
    expect(lines.length).toBeLessThanOrEqual(4);
    assertFrameFits(bridge);

    // Read in the summary: it is not raised again afterwards.
    bridge.tap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('GLANCE_READ');
    expect(snap.heldOutcomes).toBe(0);
    expect(snap.callOutcome).toBeNull();
    hud.destroy();
  });

  it('a result alone is enough for a catch-up, and one deferred when busy mode starts is held too', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 15, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
      callbacks: { onExecute: async () => ({ kind: 'NOT_EXECUTED', error: 'HL_ORDER_REJECTED', message: 'could not immediately match' }) },
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushCallOutcome(outcomeEvent('ex_5'));
    await hud.setBusy(true); // mid-action: the state changes, the frame follows later
    await wait(100);
    // The queued result did not take the display: busy mode holds it.
    expect(hud.getSnapshot().callOutcome).toBeNull();
    expect(hud.getSnapshot().heldOutcomes).toBe(1);
    await hud.setBusy(false);
    for (let i = 0; i < 3 && hud.getSnapshot().phase !== 'CATCH_UP'; i++) {
      bridge.tap();
      await wait();
    }
    expect(hud.getSnapshot().phase).toBe('CATCH_UP');
    expect(mainLines(bridge)).toEqual(['1 result', 'Your ETH long from @MacroDesk: +2.1% after 4h']);
    hud.destroy();
  });

  it('fits the display with the longest line and a long caller label', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.pushGuardianAlert(guardianAlert());
    await hud.pushCallOutcome(outcomeEvent('ex_a', { coin: 'kPEPE', hudLine: 'W'.repeat(50), callerLabel: `@${'W'.repeat(32)} 138/200 green 30d` }));
    await hud.pushCallOutcome(outcomeEvent('ex_b'));
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('CALL_OUTCOME');
    expect(bridge.text('hdr')).toBe('RESULT | kPEPE LONG');
    expect(bridge.text('main')).toContain('1 more alert waiting');
    assertFrameFits(bridge);
    hud.destroy();
  });
});

/* ------------------------------ frame budgets ----------------------------- */

describe('every new frame stays inside the HUD budgets with worst-case text', () => {
  it('fits long questions, answers, summaries, replies, model names, wallets and footers', async () => {
    const long = (n: number) => 'W0'.repeat(n).slice(0, n);
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onAsk: async () => ({
        ok: true,
        answer: makeAnswer({ lines: [long(48), long(48), long(48)], source: 'GROQ', model: 'meta-llama/llama-4-maverick-17b-128e-instruct', note: long(120) }),
      }),
      onThreadAssist: async () => ({
        ok: true,
        thread: makeThread({ chatTitle: long(60), messageCount: 40, summary: long(96), replies: [long(60), long(60), long(60)] }),
      }),
      onWallet: async () => ({ ok: true, wallet: { ...makeWallet(7), headerLine: long(50), hudLines: Array.from({ length: 8 }, () => long(50)) } }),
      onCreatePriceAlert: async () => ({ ok: true, alert: makeAlert('pa_1', { hudLine: long(50) }) }),
    });
    await hud.init();
    await hud.setDigest({ totalCount: 1200, chats: [] });
    await hud.setLinkStatus('RECONNECTING');
    expect(bridge.text('ftr')).toContain('| DIGEST 1200 | RECONNECTING'); // the status is never the part that is cut
    assertFrameFits(bridge);

    await hud.ask(long(200));
    expect(hud.getSnapshot().phase).toBe('ASK_ANSWER');
    assertFrameFits(bridge);
    await hud.openThreadAssist();
    expect(hud.getSnapshot().phase).toBe('THREAD');
    expect(bridge.text('hdr')).toMatch(/, 40 msgs \| CLAUDE$/);
    assertFrameFits(bridge);
    await hud.openWallet();
    expect(hud.getSnapshot().phase).toBe('WALLET');
    assertFrameFits(bridge);
    await hud.applyVoiceTranscript(`tell me when ETH hits 1700 ${long(120)}`, 'TYPED');
    expect(hud.getSnapshot().toast).toMatchObject({ kind: 'NOTICE', title: 'PRICE ALERT SET' });
    assertFrameFits(bridge);
    await hud.pushPriceAlert({ ...priceEvent('pa_long'), hudLine: long(50), alert: makeAlert('pa_long', { sourceText: long(200) }) });
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    assertFrameFits(bridge);
    bridge.tap();
    await wait();
    // The confirmation that was interrupted by the alert is back. Switching busy mode on from
    // outside changes the state at once and the frame only when the wearer leaves the notice.
    expect(hud.getSnapshot().toast).toMatchObject({ kind: 'NOTICE', title: 'PRICE ALERT SET' });
    await hud.setBusy(true, 3 * 24 * 60);
    expect(hud.getSnapshot().busy.enabled).toBe(true);
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('BUSY');
    expect(bridge.text('main')).toMatch(/Auto-off at \d\d:\d\d [A-Z][a-z]{2} \d{1,2}/); // another day: the date is shown
    assertFrameFits(bridge);
    bridge.assertNoViolations();
    hud.destroy();
  });
});

/* -------------------------------- client API ------------------------------ */

describe('Glint backend client: wallet, ask, thread, alerts (mocked fetch)', () => {
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const token = 'cd'.repeat(32);

  function recordingApi(reply: (url: string, init?: RequestInit) => Response) {
    const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
    const api = createGlintApi({
      base: 'http://127.0.0.1:8787/',
      tokenStore: { get: () => token, set: () => undefined },
      fetchImpl: async (url, init) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null,
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        });
        return reply(url, init);
      },
    });
    return { api, calls };
  }

  it('hits the contract routes with the right method, body and the Bearer token', async () => {
    const { api, calls } = recordingApi(() => res(200, { ok: true }));
    await api.wallet();
    await api.ask("how's my ETH?", '-1001:42');
    await api.ask('what did I miss?', null);
    await api.threadAssist('-1001:42');
    await api.listAlerts();
    await api.createAlert('tell me when ETH hits 1700', '-1001:42');
    await api.createAlert('eth 1700 alert', null);
    await api.cancelAlert('pa/1 x');
    expect(calls).toEqual([
      { url: 'http://127.0.0.1:8787/api/wallet', method: 'GET', auth: `Bearer ${token}`, body: undefined },
      { url: 'http://127.0.0.1:8787/api/ask', method: 'POST', auth: `Bearer ${token}`, body: { question: "how's my ETH?", signalId: '-1001:42' } },
      { url: 'http://127.0.0.1:8787/api/ask', method: 'POST', auth: `Bearer ${token}`, body: { question: 'what did I miss?' } },
      { url: 'http://127.0.0.1:8787/api/assist/thread', method: 'POST', auth: `Bearer ${token}`, body: { signalId: '-1001:42' } },
      { url: 'http://127.0.0.1:8787/api/alerts', method: 'GET', auth: `Bearer ${token}`, body: undefined },
      { url: 'http://127.0.0.1:8787/api/alerts', method: 'POST', auth: `Bearer ${token}`, body: { text: 'tell me when ETH hits 1700', signalId: '-1001:42' } },
      { url: 'http://127.0.0.1:8787/api/alerts', method: 'POST', auth: `Bearer ${token}`, body: { text: 'eth 1700 alert' } },
      { url: 'http://127.0.0.1:8787/api/alerts/pa%2F1%20x', method: 'DELETE', auth: `Bearer ${token}`, body: undefined },
    ]);
  });

  it('maps successes to typed outcomes', async () => {
    const wallet = makeWallet();
    const { api } = recordingApi((url, init) => {
      if (url.endsWith('/api/wallet')) return res(200, { ok: true, wallet });
      if (url.endsWith('/api/ask')) return res(200, { ok: true, answer: makeAnswer() });
      if (url.endsWith('/api/assist/thread')) return res(200, { ok: true, thread: makeThread() });
      if (url.endsWith('/api/alerts') && init?.method === 'GET') return res(200, { ok: true, alerts: [makeAlert('pa_1'), { junk: true }, makeAlert('pa_2')] });
      return res(200, { ok: true, alert: makeAlert('pa_3') });
    });
    expect(toWalletOutcome(await api.wallet())).toEqual({ ok: true, wallet });
    expect(toAskOutcome(await api.ask('q?', null))).toMatchObject({ ok: true, answer: { source: 'CLAUDE' } });
    expect(toThreadOutcome(await api.threadAssist('demo:901'))).toMatchObject({ ok: true, thread: { messageCount: 12 } });
    const list = toPriceAlertListOutcome(await api.listAlerts());
    expect(list.ok && list.alerts.map((a) => a.id)).toEqual(['pa_1', 'pa_2']);
    expect(toPriceAlertOutcome(await api.createAlert('eth 1700 alert', null))).toMatchObject({ ok: true, alert: { id: 'pa_3' } });
    expect(toPriceAlertOutcome(await api.cancelAlert('pa_3'))).toMatchObject({ ok: true, alert: { id: 'pa_3' } });
  });

  it('maps server errors, an unreachable backend and malformed answers to honest failures', async () => {
    const { api } = recordingApi((url, init) => {
      if (url.endsWith('/api/ask')) return res(429, { ok: false, error: 'ASK_RATE_LIMITED', message: 'One question at a time.' });
      if (url.endsWith('/api/assist/thread')) return res(404, { ok: false, error: 'SIGNAL_NOT_FOUND', message: 'Unknown signal.' });
      if (url.endsWith('/api/alerts') && init?.method === 'POST') return res(400, { ok: false, error: 'ALERT_UNPARSEABLE', message: 'No price found.' });
      if (init?.method === 'DELETE') return res(404, { ok: false, error: 'ALERT_NOT_FOUND', message: 'No such alert.' });
      return res(200, { ok: true });
    });
    expect(toAskOutcome(await api.ask('q?', null))).toEqual({ ok: false, error: 'ASK_RATE_LIMITED', message: 'One question at a time.' });
    expect(toThreadOutcome(await api.threadAssist('x:1'))).toEqual({ ok: false, error: 'SIGNAL_NOT_FOUND', message: 'Unknown signal.' });
    expect(toPriceAlertOutcome(await api.createAlert('moon', null))).toEqual({ ok: false, error: 'ALERT_UNPARSEABLE', message: 'No price found.' });
    expect(toPriceAlertOutcome(await api.cancelAlert('nope'))).toEqual({ ok: false, error: 'ALERT_NOT_FOUND', message: 'No such alert.' });
    // 200 without the promised payload is not a success.
    expect(toWalletOutcome(await api.wallet())).toEqual({ ok: false, error: 'BAD_RESPONSE', message: 'Server answered without a wallet' });
    expect(toPriceAlertListOutcome(await api.listAlerts())).toMatchObject({ ok: false, error: 'BAD_RESPONSE' });
    const empty: ApiResult = { ok: true, status: 200, data: { ok: true, answer: { lines: [], source: 'CLAUDE' } }, error: '', message: '', network: 'OK' };
    expect(toAskOutcome(empty)).toMatchObject({ ok: false, error: 'BAD_RESPONSE' });
    expect(toThreadOutcome({ ...empty, data: { ok: true, thread: { summary: 'x', replies: [], source: 'RULES' } } })).toMatchObject({ ok: false, error: 'BAD_RESPONSE' });

    const down = createGlintApi({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    expect(toWalletOutcome(await down.wallet())).toEqual({ ok: false, error: 'BACKEND_UNREACHABLE', message: 'Could not reach the Glint backend' });
    expect(toAskOutcome(await down.ask('q?', null))).toMatchObject({ ok: false, error: 'BACKEND_UNREACHABLE' });
  });

  it('gives ask and thread 20 s, everything else the default 10 s', async () => {
    vi.useFakeTimers();
    expect(ASSIST_TIMEOUT_MS).toBe(20_000);
    const hanging = createGlintApi({
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    });
    const settled: string[] = [];
    void hanging.wallet().then((r) => settled.push(`wallet:${r.error}`));
    void hanging.ask('q?', null).then((r) => settled.push(`ask:${toAskOutcome(r).ok === false ? r.error : 'ok'}`));
    void hanging.threadAssist('demo:901').then((r) => settled.push(`thread:${r.error}`));
    await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
    expect(settled).toEqual(['wallet:TIMEOUT']);
    await vi.advanceTimersByTimeAsync(ASSIST_TIMEOUT_MS - DEFAULT_TIMEOUT_MS - 1);
    expect(settled).toEqual(['wallet:TIMEOUT']);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled.sort()).toEqual(['ask:TIMEOUT', 'thread:TIMEOUT', 'wallet:TIMEOUT']);
  });

  it('listens for price_alert and alerts on the realtime stream', () => {
    expect(STREAM_EVENTS).toContain('price_alert');
    expect(STREAM_EVENTS).toContain('alerts');
    class FakeES {
      static last: FakeES | null = null;
      listeners = new Map<string, (ev: MessageEvent) => void>();
      onerror: (() => void) | null = null;
      constructor(public url: string) {
        FakeES.last = this;
      }
      addEventListener(name: string, cb: (ev: MessageEvent) => void) {
        this.listeners.set(name, cb);
      }
      close() {}
    }
    const events: Array<[string, unknown]> = [];
    const conn = connectRealtime({
      onEvent: (e, d) => events.push([e, d]),
      onStatus: () => undefined,
      poll: async () => true,
      eventSourceCtor: FakeES as unknown as typeof EventSource,
    });
    const evt = priceEvent('pa_1');
    FakeES.last!.listeners.get('price_alert')?.({ data: JSON.stringify(evt) } as MessageEvent);
    FakeES.last!.listeners.get('alerts')?.({ data: JSON.stringify({ alerts: [] }) } as MessageEvent);
    expect(events).toEqual([
      ['price_alert', evt],
      ['alerts', { alerts: [] }],
    ]);
    conn.close();
  });
});

/* ------------------------------ write limiter ----------------------------- */

describe('text write limiter (about 4 container writes per second over Bluetooth)', () => {
  const textWrites = (bridge: FakeBridge) => bridge.calls.filter((c) => c.method === 'textContainerUpgrade').length;
  /** A HUD with the real limiter (the other tests turn it off). */
  const limitedHud = (bridge: FakeBridge) =>
    new GlintHudController({ bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION }, undoTickMs: 1000 });

  it('defaults to 250 ms per write with a burst of one full frame plus one', () => {
    expect(HUD_WRITE_INTERVAL_MS).toBe(250);
    expect(HUD_WRITE_BURST).toBe(4);
  });

  it('a frame after a quiet moment goes out at once; a run of frames is thinned and the last one always arrives', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const hud = limitedHud(bridge);
    await hud.init();
    await vi.advanceTimersByTimeAsync(2_000); // quiet: the budget is full
    const start = textWrites(bridge);

    // A tap: header, body and footer change. All three are written with no delay.
    bridge.tap();
    await settle();
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    expect(textWrites(bridge) - start).toBe(3);
    expect(bridge.text('hdr')).toBe('[DEMO] DRAFTS | @MacroDesk');
    expect(bridge.text('main')).toBe(hud.getSnapshot().mainText);

    // Six swipes in a row with no time in between: one write is left in the budget.
    for (let i = 0; i < 6; i++) {
      bridge.swipe('down');
      await settle();
    }
    expect(hud.getSnapshot().selectedDraftIndex).toBe(6 % 3);
    expect(textWrites(bridge) - start).toBe(4);
    expect(bridge.text('main')).not.toBe(hud.getSnapshot().mainText); // the newest frame is being held

    // When the next write is earned the frame that is current then goes out: the latest wins,
    // the frames in between are never sent.
    await vi.advanceTimersByTimeAsync(HUD_WRITE_INTERVAL_MS);
    expect(textWrites(bridge) - start).toBe(5);
    expect(bridge.text('main')).toBe(hud.getSnapshot().mainText);
    expect(bridge.text('main')).toContain('> 1. ');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(textWrites(bridge) - start).toBe(5); // nothing more to send
    hud.destroy();
  });

  it('never writes more than the burst plus 4 per second, however fast frames are composed', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const hud = limitedHud(bridge);
    await hud.init();
    await vi.advanceTimersByTimeAsync(2_000);
    const start = textWrites(bridge);
    // 100 footer changes in 2 seconds (one every 20 ms).
    for (let i = 0; i < 100; i++) {
      await hud.setLinkStatus(`S${i}`);
      await vi.advanceTimersByTimeAsync(20);
    }
    const written = textWrites(bridge) - start;
    expect(written).toBeLessThanOrEqual(HUD_WRITE_BURST + 2 * (1000 / HUD_WRITE_INTERVAL_MS));
    expect(written).toBeGreaterThanOrEqual(8); // and it keeps moving: about 4 per second
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bridge.text('ftr')).toBe(hud.getSnapshot().footerText);
    expect(bridge.text('ftr')).toContain('S99');
    hud.destroy();
  });

  it('the undo countdown is never held back: one header write per second is inside the budget', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const onExecute = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'NOT_EXECUTED', error: 'TEST', message: 'not under test' }));
    const hud = new GlintHudController({ bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION }, callbacks: { onExecute } });
    await hud.init();
    await vi.advanceTimersByTimeAsync(2_000);
    bridge.tap();
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    bridge.tap();
    await settle();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    await vi.advanceTimersByTimeAsync(1_000);
    bridge.tap();
    await settle();
    expect(bridge.text('hdr')).toBe('SENDING IN 3..');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bridge.text('hdr')).toBe('SENDING IN 2..');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bridge.text('hdr')).toBe('SENDING IN 1..');
    expect(onExecute).not.toHaveBeenCalled();
    bridge.doubleTap();
    await settle();
    expect(bridge.text('hdr')).toBe('UNDONE - NOTHING WAS SENT');
    hud.destroy();
  });

  it('destroy() drops a held frame instead of writing after the app closed', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const hud = limitedHud(bridge);
    await hud.init();
    for (let i = 0; i < 10; i++) await hud.setLinkStatus(`S${i}`);
    const before = textWrites(bridge);
    hud.destroy();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(textWrites(bridge)).toBe(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

/* ------------------------------ Trust Wallet ------------------------------ */

function receivedEvent(id: string, over: Partial<WalletReceivedEvent> = {}): WalletReceivedEvent {
  return {
    id,
    chain: 'arbitrum',
    chainLabel: 'Arbitrum',
    asset: 'USDC',
    amount: 180,
    newBalance: 490,
    at: Date.now(),
    hudLine: 'RECEIVED 180 USDC on Arbitrum (Trust)',
    ...over,
  };
}

describe('Trust Wallet on the HUD', () => {
  it('the wallet frame pages the Trust lines like any other line', async () => {
    const bridge = new FakeBridge();
    const base = makeWallet(4); // 4 positions + TON = 5 lines: the Trust lines land on page 2
    const trustLines = ['Trust $412: 310 USDC arb, 0.04 ETH base', 'Trust: BNB Chain unavailable'];
    const wallet: WalletView = { ...base, hudLines: [...base.hudLines, ...trustLines] };
    const hud = makeHud(bridge, { onWallet: async () => ({ ok: true, wallet }) });
    await hud.init();
    bridge.menu(2);
    await wait();
    expect(hud.getSnapshot().phase).toBe('WALLET');
    expect(mainLines(bridge)).toHaveLength(5);
    expect(mainLines(bridge)[4]).toBe('TON 12.50 ($68.75)');
    expect(bridge.text('ftr')).toMatch(/^SWIPE page 1\/2/);
    assertFrameFits(bridge);
    bridge.swipe('down');
    await wait();
    expect(mainLines(bridge)).toEqual(trustLines);
    expect(bridge.text('ftr')).toMatch(/^SWIPE page 2\/2/);
    assertFrameFits(bridge);
    bridge.swipe('down');
    await wait();
    expect(mainLines(bridge)[4]).toBe('TON 12.50 ($68.75)'); // wraps back to page 1
    hud.destroy();
  });

  it('"trust wallet" / "trust balance" / "my trust wallet" open the wallet frame', async () => {
    for (const phrase of ['trust wallet', 'Trust balance.', 'my trust wallet']) {
      const bridge = new FakeBridge();
      const onWallet = vi.fn(async (): Promise<WalletOutcome> => ({ ok: true, wallet: makeWallet(1) }));
      const hud = makeHud(bridge, { onWallet });
      await hud.init();
      await hud.applyVoiceTranscript(phrase, 'STT');
      expect(hud.getSnapshot().phase).toBe('WALLET');
      expect(onWallet).toHaveBeenCalledTimes(1);
      hud.destroy();
    }
  });

  it('an incoming payment shows its own frame; tap or double tap goes back; one frame per id', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.pushWalletReceived(receivedEvent('wr_1'));
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('WALLET_RECEIVED');
    expect(snap.walletReceived?.id).toBe('wr_1');
    expect(bridge.text('hdr')).toBe('RECEIVED | Trust Wallet');
    const lines = mainLines(bridge);
    expect(lines[0]).toBe('RECEIVED 180 USDC on Arbitrum (Trust)');
    expect(lines[1]).toBe('New balance 490 USDC on Arbitrum');
    expect(lines[2]).toMatch(/^Seen at .+, read from the chain$/);
    expect(bridge.text('ftr')).toBe('TAP dismiss');
    assertFrameFits(bridge);

    // Nothing else starts while it is up.
    await hud.applyVoiceTranscript('Long ETH 250', 'TYPED');
    expect(hud.getSnapshot().phase).toBe('WALLET_RECEIVED');
    bridge.tap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('GLANCE_READ');
    expect(snap.walletReceived).toBeNull();

    await hud.pushWalletReceived(receivedEvent('wr_1')); // repeat: ignored
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await hud.pushWalletReceived({ ...receivedEvent('x'), id: '' });
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    await hud.pushWalletReceived(receivedEvent('wr_2', { asset: 'USDT', chain: 'bsc', chainLabel: 'BNB Chain', hudLine: 'RECEIVED 5 USDT on BNB Chain (Trust)' }));
    expect(hud.getSnapshot().phase).toBe('WALLET_RECEIVED');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('is deferred like a price alert: during the undo countdown and the send, and behind another alert', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 15,
      hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
      callbacks: { onExecute: async () => ({ kind: 'NOT_EXECUTED', error: 'HL_ORDER_REJECTED', message: 'could not immediately match' }) },
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushWalletReceived(receivedEvent('wr_7'));
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    await wait(100);
    expect(hud.getSnapshot().phase).toBe('WALLET_RECEIVED');
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST'); // the wearer's own result is not lost
    hud.destroy();

    const b2 = new FakeBridge();
    const h2 = makeHud(b2);
    await h2.init();
    await h2.pushGuardianAlert(guardianAlert());
    await h2.pushWalletReceived(receivedEvent('wr_8'));
    expect(h2.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(b2.text('main')).toContain('1 more alert waiting');
    b2.doubleTap();
    await wait();
    expect(h2.getSnapshot().phase).toBe('WALLET_RECEIVED');
    h2.destroy();
  });

  it('busy mode holds it and the catch-up summary shows it', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.setBusy(true);
    await hud.pushWalletReceived(receivedEvent('wr_9'));
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('BUSY');
    expect(snap.walletReceived).toBeNull();
    expect(snap.heldReceived).toBe(1);
    expect(mainLines(bridge)[0]).toBe('Held: 1 payment in');
    assertFrameFits(bridge);
    await hud.setBusy(false);
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('CATCH_UP');
    expect(mainLines(bridge)).toEqual(['1 payment in', 'RECEIVED 180 USDC on Arbitrum (Trust)']);
    assertFrameFits(bridge);
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(hud.getSnapshot().heldReceived).toBe(0);
    hud.destroy();
  });

  it('the gate describes a Trust draft and flags an address from the chat', () => {
    const d: SmartDraft = {
      id: 3,
      label: 'x',
      hudLine: '3. PAY 50 USDC (arb) to 0x1234...5678 via Trust',
      actionType: 'GRAM_TRANSFER_AND_TG_REPLY',
      orderSpec: {
        venue: 'TRUST_WALLET',
        coin: 'ETH',
        isBuy: true,
        notionalUsd: 50,
        limitPx: 1,
        markPx: 1,
        leverage: 1,
        reduceOnly: false,
        estimatedSlippageBps: 0,
        payment: { chain: 'arbitrum', chainLabel: 'Arbitrum', asset: 'USDC', amount: '50', recipient: '0x1234567890AbcdEF1234567890aBcdef12345678', recipientSource: 'MESSAGE' },
      },
      telegramReplyText: 'Glint: settling',
      source: 'AI_PRESET',
    };
    expect(describeDraft(d)).toBe('PAY 50 USDC (Arbitrum) to 0x1234...5678 via Trust');
    expect(protectionLine(d)).toBe('ADDRESS FROM CHAT, check it in Trust Wallet');
    expect(protectionLine({ ...d, orderSpec: { ...d.orderSpec!, payment: { ...d.orderSpec!.payment!, recipientSource: 'CONFIG' } } })).toBe('TO your configured payee; you sign in Trust Wallet');
    // A paper payment (the server default) never talks about signing.
    const paper = { ...d, orderSpec: { ...d.orderSpec!, paper: true } };
    expect(protectionLine(paper)).toBe('ADDRESS FROM CHAT, check it (paper payment)');
    expect(protectionLine({ ...paper, orderSpec: { ...paper.orderSpec, payment: { ...paper.orderSpec.payment!, recipientSource: 'CONFIG' } } })).toBe('TO your configured payee (paper payment)');
  });

  it('the realtime client subscribes to wallet_received', () => {
    expect(STREAM_EVENTS).toContain('wallet_received');
  });
});

/* ------------------------------ release audit ----------------------------- */

/** A Bluetooth write that takes a while, like the native bridge. */
class SlowBridge extends FakeBridge {
  async textContainerUpgrade(u: Parameters<FakeBridge['textContainerUpgrade']>[0]): Promise<boolean> {
    await wait(50);
    return super.textContainerUpgrade(u);
  }
}

describe('release audit: undo countdown', () => {
  it('undo during a tick write and a re-arm never run two timer chains: the undo window is always the full 3 s', async () => {
    const bridge = new SlowBridge();
    let executedAt = 0;
    let executeCalls = 0;
    const TICK = 300;
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      callbacks: {
        onExecute: async (): Promise<ExecuteOutcome> => {
          executeCalls++;
          executedAt = Date.now();
          return { kind: 'NOT_EXECUTED', error: 'X', message: 'x' };
        },
      },
      undoSeconds: 3,
      undoTickMs: TICK,
      hudWriteIntervalMs: 0,
    });
    await hud.init();
    bridge.tap(); await wait(250);
    bridge.tap(); await wait(400);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    bridge.tap(); // arm
    // wait until tick 1 has decremented (its header write is now in flight)
    while (hud.getSnapshot().countdownRemaining !== 2) await wait(2);
    bridge.doubleTap(); // undo while the tick's write is awaited
    await wait(120);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    const rearm = Date.now();
    bridge.tap(); // re-arm
    await wait(TICK * 3 + 600);
    expect(executeCalls).toBe(1);
    expect(executedAt - rearm).toBeGreaterThanOrEqual(TICK * 3);
    hud.destroy();
  }, 10000);

  it('destroy() during a tick write: the countdown never resumes and nothing is sent', async () => {
    const bridge = new SlowBridge();
    const onExecute = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'NOT_EXECUTED', error: 'X', message: 'x' }));
    const hud = new GlintHudController({
      bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION },
      callbacks: { onExecute }, undoTickMs: 100, hudWriteIntervalMs: 0,
    });
    await hud.init();
    bridge.tap(); await wait(200);
    bridge.tap(); await wait(300);
    bridge.tap();
    while (hud.getSnapshot().countdownRemaining !== 2) await wait(2);
    hud.destroy();
    await wait(600);
    expect(onExecute).not.toHaveBeenCalled();
  }, 5000);
});

describe('release audit: alerts never take a tap meant for another frame', () => {
  it('a guardian alert that arrives on the safety gate waits: the tap starts the countdown, the alert follows the result', async () => {
    const bridge = new FakeBridge();
    const onClosePosition = vi.fn(async () => ({ kind: 'NOT_EXECUTED' as const, error: 'X', message: 'x' }));
    const onExecute = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'NOT_EXECUTED', error: 'X', message: 'x' }));
    const hud = makeHud(bridge, { onClosePosition, onExecute });
    await hud.init();
    bridge.tap(); await wait();
    bridge.tap(); await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    void hud.pushGuardianAlert(guardianAlert()); // arrives a moment before the wearer's tap
    await wait(2);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    expect(bridge.text('ftr')).toContain('1 alert waiting');
    bridge.tap(); await wait(80);
    expect(onClosePosition).not.toHaveBeenCalled();
    expect(onExecute).toHaveBeenCalledTimes(1);
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT'); // shown right after the result
    hud.destroy();
  });

  it('alerts wait on the drafts and the thread frames too, and come once the wearer leaves them', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    bridge.tap(); await wait();
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    await hud.pushPriceAlert(priceEvent('pa_hold'));
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    bridge.doubleTap(); await wait();
    expect(hud.getSnapshot().phase).toBe('PRICE_ALERT');
    hud.destroy();
  });

  it('an alert held during the countdown stays held on the gate after an undo, and shows when the gate is left', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 1000, hudWriteIntervalMs: 0, interruptTapGuardMs: 0,
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushGuardianAlert(guardianAlert());
    bridge.doubleTap(); await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    bridge.doubleTap(); await wait();
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    hud.destroy();
  });

  it('a tap within 700 ms of an alert appearing is ignored; a later tap acts on it', async () => {
    vi.useFakeTimers();
    const bridge = new FakeBridge();
    const onClosePosition = vi.fn(async () => ({ kind: 'NOT_EXECUTED' as const, error: 'X', message: 'x' }));
    // Default options: the guard is on unless a test turns it off.
    const hud = new GlintHudController({ bridge, signals: getInitialHydratedSignals(), pairing: { ...DEFAULT_PAIRING_SESSION }, callbacks: { onClosePosition }, hudWriteIntervalMs: 0 });
    await hud.init();
    await hud.pushGuardianAlert(guardianAlert());
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    await vi.advanceTimersByTimeAsync(300);
    bridge.tap(); await settle();
    bridge.doubleTap(); await settle();
    expect(onClosePosition).not.toHaveBeenCalled();
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    await vi.advanceTimersByTimeAsync(500);
    bridge.tap(); await settle();
    expect(onClosePosition).toHaveBeenCalledTimes(1);
    hud.destroy();
  });

  it('an alert held during voice capture is shown when the routed wallet frame opens', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {
      onTranscribePcm: async () => ({ ok: true, text: 'wallet', engine: 't', ms: 1 }),
      onWallet: async () => ({ ok: true, wallet: makeWallet(1) }),
    });
    await hud.init();
    await hud.handleBridgeEvent({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT } } as never);
    await hud.handleBridgeEvent({ audioEvent: { audioPcm: new Uint8Array(3200) } } as never);
    expect(hud.getSnapshot().phase).toBe('VOICE_CAPTURE');
    await hud.pushGuardianAlert(guardianAlert());
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    await hud.handleBridgeEvent({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_RELEASE_EVENT } } as never);
    await wait(50);
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(hud.getSnapshot().queuedAlerts).toBe(0);
    hud.destroy();
  });
});

describe('release audit: signal card header', () => {
  it('always shows the card index: the chat title is shortened first, then the handle', async () => {
    const bridge = new FakeBridge();
    const signals = getInitialHydratedSignals();
    const hud = makeHud(bridge, {}, signals);
    await hud.init();
    for (let i = 0; i < signals.length; i++) {
      const hdr = bridge.text('hdr') ?? '';
      expect(hdr.endsWith(` ${i + 1}/${signals.length}`)).toBe(true);
      expect(getTextWidth(hdr)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
      bridge.swipe('down'); await wait();
    }
    const long = liveSignal(77);
    long.signal = { ...long.signal, senderHandle: '@AVeryLongTelegramHandleThatNeverEnds_2026', chatTitle: 'An Extremely Long Chat Title For Testing The Fit' };
    await hud.pushSignal(long);
    const hdr = bridge.text('hdr') ?? '';
    expect(hdr.endsWith(`1/${signals.length + 1}`)).toBe(true);
    expect(getTextWidth(hdr)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
    hud.destroy();
  });
});

describe('release audit: realtime link', () => {
  class FakeES {
    static all: FakeES[] = [];
    readyState = 0;
    closed = false;
    listeners = new Map<string, (ev: MessageEvent) => void>();
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      FakeES.all.push(this);
    }
    addEventListener(name: string, cb: (ev: MessageEvent) => void) {
      this.listeners.set(name, cb);
    }
    close() {
      this.closed = true;
      this.readyState = 2;
    }
    hello() {
      this.readyState = 1;
      this.listeners.get('hello')?.({ data: '{}' } as MessageEvent);
    }
    fail(closed: boolean) {
      this.readyState = closed ? 2 : 0;
      this.onerror?.();
    }
  }

  it('a stream the browser gave up on (CLOSED) is reopened with backoff 2 s doubling to 30 s, reset on success', async () => {
    vi.useFakeTimers();
    FakeES.all = [];
    const statuses: string[] = [];
    const poll = vi.fn(async () => true);
    const conn = connectRealtime({
      onEvent: () => undefined,
      onStatus: (s) => statuses.push(s),
      poll,
      eventSourceCtor: FakeES as unknown as typeof EventSource,
    });
    expect(FakeES.all).toHaveLength(1);
    FakeES.all[0].hello();
    expect(statuses.at(-1)).toBe('LIVE');
    // A transient error the browser retries itself: no new EventSource.
    FakeES.all[0].fail(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(FakeES.all).toHaveLength(1);
    expect(poll).toHaveBeenCalled();
    // The proxy answered 500: the browser closes the stream for good.
    FakeES.all[0].fail(true);
    expect(FakeES.all[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(FakeES.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeES.all).toHaveLength(2);
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      const before = FakeES.all.length;
      FakeES.all.at(-1)!.fail(true);
      let waited = 0;
      while (FakeES.all.length === before) {
        await vi.advanceTimersByTimeAsync(1_000);
        waited += 1_000;
      }
      delays.push(waited);
    }
    expect(delays).toEqual([4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    FakeES.all.at(-1)!.hello();
    expect(statuses.at(-1)).toBe('LIVE');
    FakeES.all.at(-1)!.fail(true);
    const n = FakeES.all.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeES.all).toHaveLength(n + 1); // back to 2 s after a success
    conn.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeES.all).toHaveLength(n + 1);
  });
});
