import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FakeBridge, lintManifest, scanUrls } from '@maticsh/testing';
import { getAdvW, getTextWidth } from '@evenrealities/pretext';
import { AudioInputSource, AudioSpeakerRole, OsEventTypeList } from '@evenrealities/even_hub_sdk';
import manifest from '../app.json';
import {
  DEFAULT_PAIRING_SESSION,
  UNPAIRED_SESSION,
  getInitialHydratedSignals,
} from '../src/domain/default_signals.ts';
import { evaluateSafetyGate } from '../src/domain/safety_gate.ts';
import { compileVoiceCommand, isBearishQuestion, polyNoMatchesSignal } from '../src/domain/voice_compiler.ts';
import { draftFingerprint } from '../src/domain/draft_fingerprint.ts';
import {
  GlintHudController,
  explorerRef,
  undoHeaderLine,
  HUD_MENU_ITEMS,
  type ExecuteOutcome,
  type ExecuteRequest,
  type GlintHudCallbacks,
  type HudGuardianAlert,
  type PreviewOutcome,
} from '../src/hud/glint_hud.ts';
import {
  connectRealtime,
  createGlintApi,
  executeBody,
  pcmChunksToBase64,
  toCloseOutcome,
  toExecuteOutcome,
  toPreviewOutcome,
  toTranscribeOutcome,
  type ApiResult,
} from '../src/hud/glint_api.ts';
import { floatToPcm16Downsampled } from '../src/hud/browser_mic.ts';
import {
  G2_DISPLAY,
  fitG2Line,
  generateSparklineRawData,
  hasFirmwareGlyph,
  sanitizeForG2Font,
  wrapG2Lines,
} from '../src/hud/pretext_layout.ts';
import type { ExecutionReceipt, HydratedSignal, SafetyGateEvaluation } from '../src/types/glint.ts';

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));

const TX_HASH = `0x${'ab'.repeat(32)}`;

function makeReceipt(overrides: Partial<ExecutionReceipt> = {}): ExecutionReceipt {
  const safety: SafetyGateEvaluation = {
    passed: true,
    rejectCode: null,
    hudSummaryLine: 'RISK PASS: 9/9 CHECKS | 2.0x <= 2.0x | $250 | SERVER MARK',
    checks: [],
    evaluatedAtUs: 5,
    markSource: 'SERVER_LIVE',
    referenceMarkPx: 1684.6,
  };
  return {
    executionId: 'exe_1',
    timestamp: Date.now(),
    signalId: '-1001:42',
    signalMessageId: 42,
    signalChatId: '-1001',
    demoSignal: false,
    draftId: 1,
    draftSource: 'AI_PRESET',
    actionType: 'HL_ORDER_AND_TG_REPLY',
    venue: 'HYPERLIQUID_TESTNET',
    coin: 'ETH',
    sideLabel: 'LONG',
    notionalUsd: 250,
    status: 'FILLED',
    oid: '123456789',
    explorerUrl: `https://app.hyperliquid-testnet.xyz/explorer/tx/${TX_HASH}`,
    txHash: TX_HASH,
    fillPx: 1684.9,
    serverMarkPx: 1684.6,
    hlExecutedLiveTestnet: true,
    hl: {
      status: 'filled',
      ok: true,
      error: null,
      detail: null,
      oid: 123456789,
      oids: [123456789, 2, 3],
      avgPx: 1684.9,
      totalSz: 0.1484,
      requestedSz: '0.1484',
      markPx: 1684.6,
      limitPx: '1688.8',
      takeProfitPx: '1735.1',
      stopLossPx: '1659.3',
      leverage: { type: 'isolated', value: 2, applied: true },
      legs: [],
      warnings: [],
      txHash: TX_HASH,
      explorerUrl: `https://app.hyperliquid-testnet.xyz/explorer/tx/${TX_HASH}`,
      accountExplorerUrl: null,
    },
    paper: null,
    ton: null,
    telegram: {
      attempted: true,
      delivered: true,
      messageId: 77,
      replyToMessageId: 42,
      chatId: '-1001',
      error: null,
      skippedReason: null,
    },
    telegramDeliveredLive: true,
    telegramReplySent: 'In. Long ETH',
    telegramChatTitle: 'Alpha Desk',
    telegramSenderHandle: '@MacroDesk',
    safetySummary: safety.hudSummaryLine,
    safety,
    warnings: [],
    ...overrides,
  };
}

function serverPreviewPass(req: ExecuteRequest): PreviewOutcome {
  return {
    ok: true,
    preview: {
      safety: {
        passed: true,
        rejectCode: null,
        hudSummaryLine: 'RISK PASS: 9/9 CHECKS | 2.0x <= 2.0x | $250 | SERVER MARK',
        checks: [],
        evaluatedAtUs: 3,
        markSource: 'SERVER_LIVE',
        referenceMarkPx: 1684.6,
      },
      draft: req.draft,
      serverMarkPx: 1684.6,
      hlConfigured: true,
      telegramReply: { available: true },
    },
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

function assertFrameFits(bridge: FakeBridge): void {
  const hdr = bridge.text('hdr') ?? '';
  expect(getTextWidth(hdr)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
  for (const name of ['main', 'ftr']) {
    for (const line of (bridge.text(name) ?? '').split('\n')) {
      expect(getTextWidth(line)).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
    }
  }
  for (const name of ['hdr', 'main', 'ftr']) {
    for (const ch of bridge.text(name) ?? '') expect(hasFirmwareGlyph(ch)).toBe(true);
  }
  expect((bridge.text('main') ?? '').split('\n').length).toBeLessThanOrEqual(6);
}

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

describe('Glint Even G2 HUD — SDK, pretext and store review', () => {
  it('passes @maticsh/testing lintManifest with zero errors or warnings', () => {
    const issues = lintManifest(manifest, {
      sdkVersion: '0.0.16',
      usedPermissions: ['network', 'g2-microphone'],
    });
    expect(issues).toEqual([]);
  });

  it('sanitizes missing firmware glyphs and fits lines within the 576x288 pixel budgets', () => {
    expect(getAdvW('✓'.codePointAt(0)!)).toBe(0);
    const cleaned = sanitizeForG2Font('✓ Executed ▸ ETH 68¢ — ✗ Cancel');
    expect(cleaned.replacedGlyphs.length).toBeGreaterThan(0);
    for (const ch of cleaned.text) expect(hasFirmwareGlyph(ch)).toBe(true);

    const longLine =
      'TG @MacroDesk: ETH breaking 3,450 resistance after spot ETF inflow surge — adding 2x long exposure on Hyperliquid Testnet immediately';
    expect(getTextWidth(fitG2Line(longLine, G2_DISPLAY.CONTENT_WIDTH))).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
  });

  it('word-wraps server messages into at most N lines that each fit', () => {
    const msg =
      'Hyperliquid testnet execution is not configured (HL_TESTNET_AGENT_PRIVATE_KEY + HL_TESTNET_ACCOUNT_ADDRESS). No order was sent. ' +
      'This sentence keeps going so that it definitely needs truncation on the last line of the HUD.';
    const lines = wrapG2Lines(msg, G2_DISPLAY.CONTENT_WIDTH, 3);
    expect(lines.length).toBe(3);
    for (const l of lines) expect(getTextWidth(l)).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
    expect(wrapG2Lines('short', 552, 3)).toEqual(['short']);
  });

  it('draws a real sparkline, and never a made-up curve when there is no price history', () => {
    const raw = generateSparklineRawData([3310, 3342, 3380, 3410, 3452.4]);
    expect(raw.length).toBe(G2_DISPLAY.SPARKLINE_WIDTH * G2_DISPLAY.SPARKLINE_HEIGHT);
    expect(raw.some((v) => v === 255)).toBe(true);
    const empty = generateSparklineRawData([]);
    expect(empty.some((v) => v > 64)).toBe(false);
  });

  it('runs read -> drafts -> server gate -> 3 s undo countdown -> real receipt, sending only ids', async () => {
    const bridge = new FakeBridge();
    const executed: ExecuteRequest[] = [];
    const hud = makeHud(bridge, {
      onPreview: async (req) => serverPreviewPass(req),
      onExecute: async (req): Promise<ExecuteOutcome> => {
        executed.push(req);
        return { kind: 'RECEIPT', receipt: makeReceipt() };
      },
    });

    await hud.init();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.text('hdr')).toContain('[DEMO] @MacroDesk');
    expect(bridge.text('main')).toContain('ETH: no live price');
    // Nothing live on the seeded card: the verdict says so first. Three lines: verdict, message, price.
    expect((bridge.text('main') ?? '').split('\n')[0]).toBe('NO DATA: nothing to check this call against');
    expect((bridge.text('main') ?? '').split('\n')).toHaveLength(3);
    expect(bridge.text('main')).not.toContain('Odds');
    // The feed never advertises a double tap: the glasses reserve it there for their exit dialog.
    expect(bridge.text('ftr')).toBe('TAP drafts  SWIPE next  HOLD voice | CONNECTING');
    // Short menu (Even: at most 10 items, and users do not want a long one): 5 items, in this order.
    expect(bridge.menuLabels).toEqual(['Voice command', 'Wallet', 'Thread summary', 'Busy mode', 'Digest']);
    expect(HUD_MENU_ITEMS.map((m) => m.itemID)).toEqual([1, 2, 3, 4, 5]);
    assertFrameFits(bridge);

    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    expect(bridge.text('main')).toContain('> 1. HL TESTNET:');

    bridge.swipe('down');
    await wait();
    expect(hud.getSnapshot().selectedDraftIndex).toBe(1);
    bridge.swipe('up');
    await wait();

    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().safetySource).toBe('SERVER');
    expect(bridge.text('hdr')).toContain('CONFIRM | SERVER CHECKED');
    expect(bridge.text('main')).toMatch(/AUTO TP \+3% \(~\$[\d.]+\) \/ SL -1\.5% \(~\$[\d.]+\)/);
    // The safety line is whole (it used to run off the display) and the footer says what a tap sends.
    expect(bridge.text('main')).toContain('SERVER: RISK PASS: 9/9 CHECKS');
    // The record and the odds the card leaves out are on the gate, before anything is confirmed.
    expect(bridge.text('main')).toContain('caller has no graded calls | Odds');
    expect(bridge.text('main')).not.toContain('...');
    expect(bridge.text('ftr')).toBe('TAP send (3s undo)  2x TAP cancel');
    assertFrameFits(bridge);

    bridge.tap();
    await wait(1);
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(bridge.text('hdr')).toBe('SENDING IN 3..');
    expect(bridge.text('ftr')).toBe('2x TAP UNDO (nothing sent yet)');
    expect(executed).toHaveLength(0);
    assertFrameFits(bridge);

    await wait(60);
    expect(executed).toHaveLength(1);
    expect(executeBody(executed[0])).toEqual({ signalId: 'demo:901', draftId: 1 });
    const snap = hud.getSnapshot();
    expect(snap.phase).toBe('RECEIPT_TOAST');
    expect(snap.lastReceipt?.oid).toBe('123456789');
    expect(bridge.text('hdr')).toContain('FILLED LONG ETH | oid 123456789');
    expect(bridge.text('main')).toContain('Explorer: tx 0xabab...abab');
    expect(bridge.text('main')).toContain('TP $1735.1 / SL $1659.3 attached');
    expect(bridge.text('main')).toContain('TG: reply sent to Alpha Desk (msg 77)');
    expect(bridge.text('ftr')).toBe('TAP back to feed | CONNECTING');
    assertFrameFits(bridge);

    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('double tap during the countdown undoes: nothing is sent', async () => {
    const bridge = new FakeBridge();
    const onExecute = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'RECEIPT', receipt: makeReceipt() }));
    const hud = makeHud(bridge, { onExecute });
    await hud.init();
    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(bridge.text('main')).toContain('LOCAL CHECK');
    bridge.tap();
    await wait(1);
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    bridge.doubleTap();
    await wait(1);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(bridge.text('hdr')).toBe('UNDONE - NOTHING WAS SENT');
    await wait(60);
    expect(onExecute).not.toHaveBeenCalled();
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('shows an honest NOT EXECUTED toast without a backend or on a server error (no fake receipt)', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    await wait(60);
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(hud.getSnapshot().lastReceipt).toBeNull();
    expect(bridge.text('hdr')).toBe('NOT EXECUTED: NO_BACKEND');
    expect(bridge.text('main')).toContain('Nothing was sent.');
    expect(bridge.text('main')).not.toMatch(/0x|RISK PASS|oid/);
    hud.destroy();

    const bridge2 = new FakeBridge();
    const hud2 = makeHud(bridge2, {
      onExecute: async () =>
        toExecuteOutcome({
          ok: false,
          status: 503,
          data: { ok: false, error: 'HL_NOT_CONFIGURED' },
          error: 'HL_NOT_CONFIGURED',
          message: 'Hyperliquid testnet execution is not configured. No order was sent.',
          network: 'OK',
        }),
    });
    await hud2.init();
    for (let i = 0; i < 3; i++) {
      bridge2.tap();
      await wait(2);
    }
    await wait(60);
    expect(bridge2.text('hdr')).toBe('NOT EXECUTED: HL_NOT_CONFIGURED');
    expect(bridge2.text('main')).toContain('Hyperliquid testnet execution is not configured');
    assertFrameFits(bridge2);
    bridge2.assertNoViolations();
    hud2.destroy();
  });

  it('blocks the tap when the server gate vetoes, and stops a running countdown on a late veto', async () => {
    const bridge = new FakeBridge();
    const onExecute = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'RECEIPT', receipt: makeReceipt() }));
    const hud = makeHud(bridge, {
      onPreview: async () => ({ ok: false, error: 'HL_COIN_NOT_TRADABLE', message: 'not tradable', unreachable: false }),
      onExecute,
    });
    await hud.init();
    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(bridge.text('hdr')).toBe('SAFETY VETO | HL_COIN_NOT_TRADABLE');
    expect(bridge.text('ftr')).toBe('2x TAP back');
    bridge.tap();
    await wait(40);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(onExecute).not.toHaveBeenCalled();
    hud.destroy();

    // Late veto: preview resolves after the countdown started.
    let resolvePreview: (v: PreviewOutcome) => void = () => undefined;
    const bridge2 = new FakeBridge();
    const onExecute2 = vi.fn(async (): Promise<ExecuteOutcome> => ({ kind: 'RECEIPT', receipt: makeReceipt() }));
    const hud2 = new GlintHudController({
      bridge: bridge2,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 20, hudWriteIntervalMs: 0,
      callbacks: { onPreview: () => new Promise((r) => (resolvePreview = r)), onExecute: onExecute2 },
    });
    await hud2.init();
    bridge2.tap();
    await wait(2);
    bridge2.tap();
    await wait(2);
    expect(bridge2.text('main')).toContain('CHECKING WITH SERVER');
    bridge2.tap();
    await wait(2);
    expect(hud2.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    resolvePreview({ ok: false, error: 'PAIRING_SESSION_ACTIVE', message: 'unpaired', unreachable: false });
    await wait(100);
    expect(hud2.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(onExecute2).not.toHaveBeenCalled();
    hud2.destroy();
  });

  it('blocks locally when unpaired', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({ bridge, signals: getInitialHydratedSignals(), pairing: { ...UNPAIRED_SESSION }, undoTickMs: 5, hudWriteIntervalMs: 0 });
    await hud.init();
    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(bridge.text('hdr')).toBe('SAFETY VETO | PAIRING_SESSION_ACTIVE');
    hud.destroy();
  });

  it('PROTECTION_FAILED receipt warns and offers a one-tap close', async () => {
    const bridge = new FakeBridge();
    const onClosePosition = vi.fn(async () => toCloseOutcome({
      ok: true, status: 200, network: 'OK', error: '', message: '',
      data: { ok: true, coin: 'ETH', fraction: 1, oid: '555', explorerUrl: null, txHash: null, fillPx: 1680.1 },
    }, 'ETH', 1));
    const hud = makeHud(bridge, {
      onExecute: async () => ({ kind: 'RECEIPT', receipt: makeReceipt({ status: 'PROTECTION_FAILED', warnings: ['HL_TPSL_REJECTED: bad trigger'] }) }),
      onClosePosition,
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    await wait(60);
    expect(bridge.text('hdr')).toBe('FILLED, TP/SL FAILED | oid 123456789');
    expect(bridge.text('main')).toContain('WARNING: TP/SL REJECTED');
    expect(bridge.text('ftr')).toContain('CLOSE POSITION NOW');
    bridge.tap();
    await wait(20);
    expect(onClosePosition).toHaveBeenCalledWith({ coin: 'ETH', fraction: 1 });
    expect(bridge.text('hdr')).toBe('CLOSED 100% ETH | oid 555');
    assertFrameFits(bridge);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('PROTECTION_FAILED_CLOSED receipt says the entry was closed again (no close offered)', async () => {
    const bridge = new FakeBridge();
    const closeHl = { ...makeReceipt().hl!, oid: 777, avgPx: 1679.9 };
    const hud = makeHud(bridge, {
      onExecute: async () => ({ kind: 'RECEIPT', receipt: makeReceipt({ status: 'PROTECTION_FAILED_CLOSED', protectionClose: closeHl, warnings: ['AUTO_CLOSED_UNPROTECTED: x'] }) }),
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    await wait(60);
    expect(bridge.text('hdr')).toBe('TP/SL FAILED: CLOSED AGAIN | oid 123456789');
    expect(bridge.text('main')).toContain('CLOSE oid 777');
    expect(bridge.text('main')).toContain('No open risk left');
    expect(bridge.text('ftr')).not.toContain('CLOSE POSITION NOW');
    assertFrameFits(bridge);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('guardian alert interrupts: tap closes via the server, 2x tap dismisses; lines fit the HUD', async () => {
    const bridge = new FakeBridge();
    const closes: unknown[] = [];
    const hud = makeHud(bridge, {
      onClosePosition: async (req) => {
        closes.push(req);
        return { kind: 'CLOSED', result: { coin: 'ETH', fraction: 1, oid: '987', explorerUrl: null, txHash: TX_HASH, fillPx: 1631.5 } };
      },
    });
    await hud.init();

    await hud.pushGuardianAlert(guardianAlert());
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    expect(bridge.text('hdr')).toBe('GUARDIAN CRITICAL | ETH NEAR LIQUIDATION');
    expect(bridge.text('main')).toContain('ETH LONG 3.1% from liq $1,631 - TAP CLOSE');
    expect(bridge.text('main')).toContain('reduce-only SELL 0.1484 ETH');
    expect(bridge.text('ftr')).toBe('TAP CLOSE POSITION  2x TAP dismiss');
    assertFrameFits(bridge);

    // A repeated alert id is ignored.
    await hud.pushGuardianAlert(guardianAlert());
    expect(hud.getSnapshot().queuedAlerts).toBe(0);

    bridge.tap();
    await wait(20);
    expect(closes).toEqual([{ coin: 'ETH', fraction: 1, alertId: 'g_1_ETH_LIQ_NEAR' }]);
    expect(bridge.text('hdr')).toBe('CLOSED 100% ETH | oid 987');
    expect(bridge.text('main')).toContain(`Explorer: ${explorerRef(TX_HASH, null)}`);

    bridge.tap();
    await wait();
    await hud.pushGuardianAlert(
      guardianAlert({ alertId: 'g_2', kind: 'PNL_STOP', severity: 'WARN', hudLine: 'BTC SHORT -$85 stop hit - TAP CLOSE', suggestedAction: { coin: 'BTC', fraction: 1, isBuy: true, size: 0.00321, reduceOnly: true } })
    );
    expect(bridge.text('hdr')).toBe('GUARDIAN WARN | BTC STOP LEVEL HIT');
    assertFrameFits(bridge);
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(closes).toHaveLength(1);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('defers guardian alerts while the undo countdown runs', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      undoTickMs: 15, hudWriteIntervalMs: 0,
      callbacks: { onExecute: async () => ({ kind: 'NOT_EXECUTED', error: 'HL_ORDER_REJECTED', message: 'could not immediately match' }) },
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    await hud.pushGuardianAlert(guardianAlert({ alertId: 'g_9' }));
    expect(hud.getSnapshot().phase).toBe('UNDO_COUNTDOWN');
    expect(hud.getSnapshot().queuedAlerts).toBe(1);
    await wait(100);
    // After the (failed) execution toast the queued alert takes over.
    expect(hud.getSnapshot().phase).toBe('GUARDIAN_ALERT');
    hud.destroy();
  });

  it('undo countdown and guardian frame lines stay inside the pixel budgets', () => {
    for (const n of [3, 2, 1]) {
      const line = fitG2Line(undoHeaderLine(n), G2_DISPLAY.HEADER_WIDTH);
      expect(line).toBe(undoHeaderLine(n));
      expect(getTextWidth(line)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
    }
    const worst = fitG2Line('GUARDIAN CRITICAL | DOGE NEAR LIQUIDATION', G2_DISPLAY.HEADER_WIDTH);
    expect(getTextWidth(worst)).toBeLessThanOrEqual(G2_DISPLAY.HEADER_WIDTH);
  });

  it('recovers via rebuildPageContainer when the WebView reloads with a page from before', async () => {
    const bridge = new FakeBridge({ pageFromBefore: true });
    const hud = makeHud(bridge);
    await hud.init();
    expect(bridge.text('main')).toContain('ETH: no live price');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('sends real captured PCM to speech-to-text and compiles the transcript into the gate', async () => {
    const bridge = new FakeBridge();
    let received: Uint8Array[] = [];
    const hud = makeHud(bridge, {
      onTranscribePcm: async (chunks) => {
        received = chunks;
        return { ok: true, text: 'Long ETH 300.', engine: 'groq-whisper-large-v3-turbo', ms: 210 };
      },
    });
    await hud.init();
    bridge.hold();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_CAPTURE');
    expect(bridge.audioOpen).toBe(true);
    bridge.emit({
      audioEvent: {
        audioPcm: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
        source: AudioInputSource.Glasses,
        direction: 0,
        speakerRole: AudioSpeakerRole.Self,
      } as never,
    });
    expect(hud.getSnapshot().pcmBytesCaptured).toBe(8);
    bridge.release();
    await wait(15);
    expect(bridge.audioOpen).toBe(false);
    expect(received).toHaveLength(1);
    expect(Array.from(received[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().activeDraft?.orderSpec?.notionalUsd).toBe(300);
    expect(bridge.text('main')).toContain('BUY $300 ETH');
    expect(bridge.text('main')).toContain('VOICE: "Long ETH 300."');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('shows an honest voice error frame (no canned transcript)', async () => {
    const bridge = new FakeBridge();
    const onTranscribePcm = vi.fn(async () => ({ ok: false as const, error: 'STT_NOT_CONFIGURED', message: 'No speech-to-text engine configured' }));
    const hud = makeHud(bridge, { onTranscribePcm });
    await hud.init();

    // No audio at all: fails locally, nothing sent.
    bridge.hold();
    await wait();
    bridge.release();
    await wait();
    expect(bridge.text('hdr')).toBe('VOICE FAILED: AUDIO_EMPTY');
    expect(onTranscribePcm).not.toHaveBeenCalled();

    bridge.hold();
    await wait();
    bridge.emit({ audioEvent: { audioPcm: new Uint8Array(640).fill(9), source: AudioInputSource.Glasses, direction: 0, speakerRole: AudioSpeakerRole.Self } as never });
    bridge.release();
    await wait(15);
    expect(bridge.text('hdr')).toBe('VOICE FAILED: STT_NOT_CONFIGURED');
    expect(bridge.text('main')).toContain('GROQ_API_KEY');
    expect(hud.getSnapshot().activeDraft?.source).not.toBe('VOICE_STT');
    assertFrameFits(bridge);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('labels typed commands as typed, not speech', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    await hud.applyVoiceTranscript('Short BTC 300', 'TYPED');
    expect(bridge.text('main')).toContain('TYPED (not speech): "Short BTC 300"');
    hud.destroy();
  });

  it('realtime signals: a new message takes the glasses only while idle, never mid-action', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge);
    await hud.init();
    const base = getInitialHydratedSignals()[0];
    const live = (id: number, text: string): HydratedSignal => ({
      ...base,
      signalId: `-1001:${id}`,
      demo: false,
      source: 'LIVE_TELEGRAM',
      trackRecord: { sender: '@MacroDesk', green: 7, red: 3, total: 10, pending: 0, winRatePct: 70, avgMovePct: 1.2, windowDays: 30, hudLabel: '@MacroDesk 7/10 green 30d' },
      signal: { ...base.signal, chatId: '-1001', chatTitle: 'Alpha Desk', messageId: id, distilledText: text },
    });

    await hud.pushSignal(live(42, 'ETH reclaiming the range high, long'));
    expect(hud.getSnapshot().activeSignalKey).toBe('-1001:42');
    // A live Telegram card needs no tag; [DEMO] and [MANUAL] mark the ones that are not.
    expect(bridge.text('hdr')).toBe('@MacroDesk | Alpha Desk 1/5');
    // The verdict is the first line and carries the caller's record, so there is no separate record line.
    expect((bridge.text('main') ?? '').split('\n')[0]).toBe('EVIDENCE FOR: caller 7/10');
    expect(bridge.text('main')).not.toContain('Call LONG |');

    bridge.tap();
    await wait();
    bridge.tap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    await hud.pushSignal(live(43, 'Second message while in the gate'));
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().activeSignalKey).toBe('-1001:42');
    expect(hud.getSnapshot().signalCount).toBe(6);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('renders an idle frame with no signals and a digest frame from the menu', async () => {
    const bridge = new FakeBridge();
    const hud = makeHud(bridge, {}, []);
    await hud.init();
    expect(bridge.text('hdr')).toBe('GLINT | WAITING FOR SIGNALS');
    expect((bridge.text('main') ?? '').split('\n')).toEqual(['No signals yet.', 'Post a ticker and a direction in a followed chat.', 'Hold to ask a question or set a price alert.']);
    expect(bridge.text('ftr')).toBe('HOLD voice  MENU wallet, busy, digest | CONNECTING');
    bridge.tap();
    bridge.swipe('down');
    bridge.doubleTap(); // reserved by the glasses on the first page: Glint does nothing
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.text('hdr')).toBe('GLINT | WAITING FOR SIGNALS');
    // Hold works with no signal on screen (questions, wallet, price alerts need none); 2x tap cancels.
    bridge.hold();
    await wait();
    expect(hud.getSnapshot().phase).toBe('VOICE_CAPTURE');
    bridge.doubleTap();
    await wait();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.audioOpen).toBe(false);
    await hud.setDigest({ totalCount: 5, chats: [{ chatTitle: 'Alpha Desk', count: 5, hudLine: 'Alpha Desk: 5 msgs | ETH x3, SOL x1' }] });
    bridge.menu(5);
    await wait();
    expect(hud.getSnapshot().phase).toBe('DIGEST');
    expect(bridge.text('hdr')).toBe('DIGEST | 5 low-signal messages');
    expect(bridge.text('ftr')).toBe('TAP back to feed');
    expect(bridge.text('main')).toBe('Alpha Desk: 5 msgs | ETH x3, SOL x1');
    assertFrameFits(bridge);
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('enforces the deterministic safety gate rules (oversize notional, replay)', () => {
    const hydrated = getInitialHydratedSignals()[0];
    const validDraft = compileVoiceCommand('Long ETH 250', hydrated.signal, hydrated.hyperliquid, hydrated.polymarket, hydrated.gramWallet);
    const passEval = evaluateSafetyGate({ hydrated, draft: validDraft, pairing: DEFAULT_PAIRING_SESSION });
    expect(passEval.passed).toBe(true);
    expect(passEval.markSource).toBe('CLIENT_PREVIEW');

    const oversize = compileVoiceCommand('Long ETH 900', hydrated.signal, hydrated.hyperliquid, hydrated.polymarket, hydrated.gramWallet);
    const failNotional = evaluateSafetyGate({ hydrated, draft: oversize, pairing: DEFAULT_PAIRING_SESSION });
    expect(failNotional.rejectCode).toBe('MAX_NOTIONAL_CAP');

    const replaySet = new Set<string>([`${hydrated.signal.messageId}:${validDraft.id}:${validDraft.label}`]);
    const failReplay = evaluateSafetyGate({ hydrated, draft: validDraft, pairing: DEFAULT_PAIRING_SESSION, recentExecutionKeys: replaySet });
    expect(failReplay.rejectCode).toBe('DUPLICATE_REPLAY_GUARD');
  });

  it('an explicit reply verb always compiles to a Telegram reply, whatever words follow', () => {
    const h = getInitialHydratedSignals()[0];
    const compile = (t: string) => compileVoiceCommand(t, h.signal, h.hyperliquid, h.polymarket, h.gramWallet);
    for (const [spoken, body] of [
      ['reply No thanks, I will close if it breaks.', 'No thanks, I will close if it breaks.'],
      ['reply no thanks', 'no thanks'],
      ['tell him I would short this, not long it', 'I would short this, not long it'],
      ['say yes send 100 usdt later', 'yes send 100 usdt later'],
      ['message exit plan?', 'exit plan?'],
    ] as const) {
      const d = compile(spoken);
      expect(d.actionType).toBe('TG_REPLY_ONLY');
      expect(d.orderSpec).toBeUndefined();
      expect(d.telegramReplyText).toBe(body);
    }
    // Without a reply verb the same words are still commands.
    expect(compile('close half').actionType).toBe('HL_CLOSE_AND_TG_REPLY');
    expect(compile('bet 100 yes').actionType).toBe('POLY_PAPER_AND_TG_REPLY');
  });

  it('passes @maticsh/testing scanUrls on the built dist/ bundle when present', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (!fs.existsSync(distDir)) return;
    const collectFiles = (dir: string, re: RegExp): Array<{ path: string; text: string }> => {
      const out: Array<{ path: string; text: string }> = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectFiles(full, re));
        else if (re.test(entry.name)) out.push({ path: path.relative(process.cwd(), full), text: fs.readFileSync(full, 'utf8') });
      }
      return out;
    };
    const findings = scanUrls({
      files: collectFiles(distDir, /\.(html|js|css|json)$/i),
      manifest,
      source: collectFiles(path.resolve(process.cwd(), 'src'), /\.(ts|js)$/i),
    });
    expect(findings).toEqual([]);
  });
});

describe('Glint backend client (mocked fetch)', () => {
  const res = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  it('posts only signalId + draftId (+ voiceTranscript) to /api/execute', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const api = createGlintApi({
      base: 'http://127.0.0.1:8787/',
      fetchImpl: async (url, init) => {
        calls.push({ url, body: JSON.parse(String(init?.body)) });
        return res(200, { ok: true, receipt: makeReceipt() });
      },
    });
    const hydrated = getInitialHydratedSignals()[0];
    const out = toExecuteOutcome(await api.execute({ hydrated, signalId: 'demo:901', draft: hydrated.smartDrafts[0], draftId: 1 }));
    expect(out.kind).toBe('RECEIPT');
    await api.execute({ hydrated, signalId: 'demo:901', draft: hydrated.smartDrafts[0], draftId: 'voice', voiceTranscript: 'Long SOL 200' });
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:8787/api/execute',
      body: { signalId: 'demo:901', draftId: 1, draftFingerprint: draftFingerprint(hydrated.smartDrafts[0]) },
    });
    expect(calls[1].body).toEqual({
      signalId: 'demo:901',
      draftId: 'voice',
      voiceTranscript: 'Long SOL 200',
      draftFingerprint: draftFingerprint(hydrated.smartDrafts[0]),
    });
    // The fingerprint names the action, never a price.
    expect(draftFingerprint(hydrated.smartDrafts[0])).toMatch(/^HL_ORDER_AND_TG_REPLY\|HYPERLIQUID_TESTNET\|ETH\|B\|\$250\|2x$/);
  });

  it('keeps the device session token from /api/pair and sends it as Bearer until the server drops it', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    let store: string | null = null;
    const tokenStore = { get: () => store, set: (t: string | null) => void (store = t) };
    const token = 'ab'.repeat(32);
    const api = createGlintApi({
      tokenStore,
      fetchImpl: async (url, init) => {
        const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
        seen.push({ url, auth });
        if (url.endsWith('/api/pair') && init?.method === 'POST') return res(200, { ok: true, pairing: { paired: true }, sessionToken: token });
        if (url.endsWith('/api/signals/inject')) return res(401, { ok: false, error: 'SESSION_INVALID', message: 'pair again' });
        return res(200, { ok: true });
      },
    });
    expect(api.hasSession()).toBe(false);
    await api.pair('482913');
    expect(api.hasSession()).toBe(true);
    await api.health();
    expect(seen.at(-1)?.auth).toBe(`Bearer ${token}`);
    await api.inject({ rawText: 'ETH long' });
    expect(api.hasSession()).toBe(false);
    await api.health();
    expect(seen.at(-1)?.auth).toBeNull();
  });

  it('maps failures pessimistically: unreachable = not executed, HL_REQUEST_FAILED / timeout = unknown', async () => {
    const down = createGlintApi({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    const hydrated = getInitialHydratedSignals()[0];
    const req = { hydrated, signalId: 'demo:901', draft: hydrated.smartDrafts[0], draftId: 1 as const };
    expect(toExecuteOutcome(await down.execute(req))).toMatchObject({ kind: 'NOT_EXECUTED', error: 'BACKEND_UNREACHABLE' });

    const r = (status: number, error: string): ApiResult => ({ ok: false, status, data: { ok: false, error }, error, message: 'x', network: 'OK' });
    expect(toExecuteOutcome(r(502, 'HL_REQUEST_FAILED')).kind).toBe('UNKNOWN');
    expect(toExecuteOutcome(r(500, 'INTERNAL')).kind).toBe('UNKNOWN');
    expect(toExecuteOutcome(r(503, 'HL_NOT_CONFIGURED')).kind).toBe('NOT_EXECUTED');
    expect(toExecuteOutcome(r(400, 'MAX_NOTIONAL_CAP'))).toMatchObject({ kind: 'NOT_EXECUTED', error: 'MAX_NOTIONAL_CAP' });
    expect(toExecuteOutcome({ ok: false, status: 0, data: null, error: 'TIMEOUT', message: 't', network: 'TIMEOUT' }).kind).toBe('UNKNOWN');
    expect(toExecuteOutcome({ ok: true, status: 200, data: { ok: true }, error: '', message: '', network: 'OK' }).kind).toBe('UNKNOWN');

    const slow = createGlintApi({
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    });
    const t = await slow.request('/api/health', {}, 10);
    expect(t.network).toBe('TIMEOUT');

    expect(toPreviewOutcome({ ok: false, status: 0, data: null, error: 'BACKEND_UNREACHABLE', message: '', network: 'UNREACHABLE' })).toMatchObject({ ok: false, unreachable: true });
    expect(toPreviewOutcome(r(404, 'SIGNAL_NOT_FOUND'))).toMatchObject({ ok: false, unreachable: false, error: 'SIGNAL_NOT_FOUND' });
    expect(toTranscribeOutcome(r(503, 'STT_NOT_CONFIGURED'))).toEqual({ ok: false, error: 'STT_NOT_CONFIGURED', message: 'x' });
    expect(toTranscribeOutcome({ ok: true, status: 200, data: { ok: true, transcript: ' Long ETH 250 ', engine: 'groq-whisper-large-v3-turbo', ms: 180 }, error: '', message: '', network: 'OK' }))
      .toEqual({ ok: true, text: 'Long ETH 250', engine: 'groq-whisper-large-v3-turbo', ms: 180 });
  });

  it('sends captured PCM as one base64 string to /api/voice/transcribe', async () => {
    const a = new Uint8Array([0, 1, 2, 250]);
    const b = new Uint8Array([255, 128]);
    const b64 = pcmChunksToBase64([a, b]);
    expect(Array.from(Buffer.from(b64, 'base64'))).toEqual([0, 1, 2, 250, 255, 128]);
    let sent: unknown = null;
    const api = createGlintApi({ fetchImpl: async (_u, init) => { sent = JSON.parse(String(init?.body)); return res(503, { ok: false, error: 'STT_NOT_CONFIGURED', message: 'none' }); } });
    const out = toTranscribeOutcome(await api.transcribe([a, b]));
    expect(sent).toEqual({ pcmBase64: b64, sampleRate: 16000 });
    expect(out).toEqual({ ok: false, error: 'STT_NOT_CONFIGURED', message: 'none' });
  });

  it('subscribes to /api/stream and falls back to polling when the stream drops', async () => {
    class FakeES {
      static last: FakeES | null = null;
      listeners = new Map<string, (ev: MessageEvent) => void>();
      onerror: (() => void) | null = null;
      closed = false;
      constructor(public url: string) {
        FakeES.last = this;
      }
      addEventListener(name: string, cb: (ev: MessageEvent) => void) {
        this.listeners.set(name, cb);
      }
      emit(name: string, data: unknown) {
        this.listeners.get(name)?.({ data: JSON.stringify(data) } as MessageEvent);
      }
      close() {
        this.closed = true;
      }
    }
    const statuses: string[] = [];
    const events: Array<[string, unknown]> = [];
    let polls = 0;
    const conn = connectRealtime({
      base: 'http://127.0.0.1:8787',
      onEvent: (e, d) => events.push([e, d]),
      onStatus: (s) => statuses.push(s),
      poll: async () => {
        polls++;
        return true;
      },
      pollMs: 5,
      eventSourceCtor: FakeES as unknown as typeof EventSource,
    });
    const es = FakeES.last!;
    expect(es.url).toBe('http://127.0.0.1:8787/api/stream');
    es.emit('hello', { signalCount: 0 });
    es.emit('signal', { signalId: '-1001:42' });
    expect(statuses).toEqual(['CONNECTING', 'LIVE']);
    expect(events[1]).toEqual(['signal', { signalId: '-1001:42' }]);
    es.onerror?.();
    await wait(20);
    expect(statuses).toContain('RECONNECTING');
    expect(statuses.at(-1)).toBe('POLLING');
    expect(polls).toBeGreaterThan(0);
    es.emit('hello', {});
    const before = polls;
    await wait(20);
    expect(statuses.at(-1)).toBe('LIVE');
    expect(polls).toBe(before);
    conn.close();
    expect(es.closed).toBe(true);
  });

  it('converts browser mic audio to 16 kHz s16le like the G2 mic', () => {
    const input = new Float32Array(4800).fill(0.5); // 100 ms at 48 kHz
    const pcm = floatToPcm16Downsampled(input, 48_000);
    expect(pcm.length).toBe(1600 * 2);
    const view = new DataView(pcm.buffer);
    expect(view.getInt16(0, true)).toBe(Math.round(0.5 * 0x7fff));
    expect(floatToPcm16Downsampled(new Float32Array([-1]), 16_000)).toEqual(new Uint8Array([0x00, 0x80]));
  });

  it('formats explorer references without inventing a hash', () => {
    expect(explorerRef(TX_HASH, null)).toBe('tx 0xabab...abab');
    expect(explorerRef(null, `https://app.hyperliquid-testnet.xyz/explorer/address/0x${'1'.repeat(40)}`)).toBe('account 0x1111...1111 (tx not indexed yet)');
    expect(explorerRef(null, null)).toBe('n/a');
  });
});

describe('review fixes: draft direction, leverage of open positions', () => {
  it('the Polymarket paper draft agrees with the signal direction', () => {
    expect(isBearishQuestion('Will Ethereum dip to $1,500 by December 31, 2026?')).toBe(true);
    expect(isBearishQuestion('Will Bitcoin reach $100k in 2026?')).toBe(false);
    // bullish signal: NO on a bearish question, YES on a bullish one (and the reverse for SHORT)
    expect(polyNoMatchesSignal('Will Ethereum dip to $1,500?', true)).toBe(true);
    expect(polyNoMatchesSignal('Will Bitcoin reach $100k?', true)).toBe(false);
    expect(polyNoMatchesSignal('Will Ethereum dip to $1,500?', false)).toBe(false);
    expect(polyNoMatchesSignal('Will Bitcoin reach $100k?', false)).toBe(true);
  });

  it('the leverage cap counts the leverage of a position already open in that coin', () => {
    const h = getInitialHydratedSignals()[0];
    const draft = h.smartDrafts.find((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY')!;
    const pairing = { ...UNPAIRED_SESSION, paired: true, code: '482-913', telegramHandle: '@me' };
    const flat = evaluateSafetyGate({ hydrated: h, draft, pairing, openPositionLeverage: 0 });
    expect(flat.checks.find((c) => c.id === 'MAX_LEVERAGE_CAP')?.passed).toBe(true);
    const hot = evaluateSafetyGate({ hydrated: h, draft, pairing, openPositionLeverage: 20 });
    const lev = hot.checks.find((c) => c.id === 'MAX_LEVERAGE_CAP')!;
    expect(lev.passed).toBe(false);
    expect(lev.detail).toMatch(/20\.0x exceeds 3\.0x cap \(open ETH position is 20\.0x\)/);
  });
});

describe('release audit: the unprotected-position frame', () => {
  it('hold, the menu, a companion click and an alert never replace it; tap closes, 2x tap keeps it open', async () => {
    const bridge = new FakeBridge();
    const onClosePosition = vi.fn(async () => ({ kind: 'NOT_EXECUTED' as const, error: 'X', message: 'x' }));
    const hud = makeHud(bridge, {
      onExecute: async () => ({ kind: 'RECEIPT', receipt: makeReceipt({ status: 'PROTECTION_FAILED', warnings: ['HL_TPSL_REJECTED: bad trigger'] }) }),
      onClosePosition,
      onWallet: async () => ({ ok: false, error: 'X', message: 'x' }),
    });
    await hud.init();
    for (let i = 0; i < 3; i++) {
      bridge.tap();
      await wait(2);
    }
    await wait(60);
    const hdr = 'FILLED, TP/SL FAILED | oid 123456789';
    expect(bridge.text('hdr')).toBe(hdr);
    await hud.handleBridgeEvent({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT } } as never);
    for (const itemID of [1, 2, 3, 4, 5]) await hud.handleBridgeEvent({ menuItemClickEvent: { itemID } } as never);
    await hud.focusSignal(hud.getSnapshot().activeSignalKey!);
    await hud.openWallet();
    await hud.ask('how is my eth');
    await hud.applyVoiceTranscript('wallet');
    await hud.pushGuardianAlert(guardianAlert());
    bridge.swipe('down');
    await wait();
    let snap = hud.getSnapshot();
    expect(snap.phase).toBe('RECEIPT_TOAST');
    expect(snap.micActive).toBe(false);
    expect(snap.busy.enabled).toBe(false);
    expect(bridge.text('hdr')).toBe(hdr);
    expect(snap.queuedAlerts).toBe(1);
    // 2x tap keeps the position open and leaves; the alert that waited comes next.
    bridge.doubleTap();
    await wait();
    snap = hud.getSnapshot();
    expect(snap.phase).toBe('GUARDIAN_ALERT');
    expect(onClosePosition).not.toHaveBeenCalled();
    hud.destroy();
  });
});
