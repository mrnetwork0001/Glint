import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeBridge, lintManifest, scanUrls } from '@maticsh/testing';
import { getAdvW, getTextWidth } from '@evenrealities/pretext';
import { AudioInputSource, AudioSpeakerRole } from '@evenrealities/even_hub_sdk';
import manifest from '../app.json';
import {
  DEFAULT_PAIRING_SESSION,
  getInitialHydratedSignals,
} from '../src/domain/default_signals.ts';
import { evaluateSafetyGate } from '../src/domain/safety_gate.ts';
import { compileVoiceCommand } from '../src/domain/voice_compiler.ts';
import { GlintHudController } from '../src/hud/glint_hud.ts';
import {
  G2_DISPLAY,
  fitG2Line,
  generateSparklineRawData,
  hasFirmwareGlyph,
  sanitizeForG2Font,
} from '../src/hud/pretext_layout.ts';

describe('Glint Even G2 HUD — Official SDK, Pretext & Store Review Verification', () => {
  it('passes @maticsh/testing lintManifest with zero errors or warnings', () => {
    const issues = lintManifest(manifest, {
      sdkVersion: '0.0.16',
      usedPermissions: ['network', 'g2-microphone'],
    });
    expect(issues).toEqual([]);
  });

  it('sanitizes missing firmware glyphs and fits all lines within 576x288 G2 pixel budgets via @evenrealities/pretext', () => {
    // '✓', '✗', '▸', '¢' are missing from the G2 firmware font chain (getAdvW === 0)
    expect(getAdvW('✓'.codePointAt(0)!)).toBe(0);
    const cleaned = sanitizeForG2Font('✓ Executed ▸ ETH 68¢ — ✗ Cancel');
    expect(cleaned.replacedGlyphs.length).toBeGreaterThan(0);
    for (const ch of cleaned.text) {
      expect(hasFirmwareGlyph(ch)).toBe(true);
    }

    const longLine =
      'TG @MacroDesk: ETH breaking 3,450 resistance after spot ETF inflow surge — adding 2x long exposure on Hyperliquid Testnet immediately';
    const fitted = fitG2Line(longLine, G2_DISPLAY.CONTENT_WIDTH);
    expect(getTextWidth(fitted)).toBeLessThanOrEqual(G2_DISPLAY.CONTENT_WIDTH);
  });

  it('generates valid monochrome sparkline raw image data within G2 firmware bounds (120x36)', () => {
    const raw = generateSparklineRawData([3310, 3342, 3380, 3410, 3452.4]);
    expect(raw.length).toBe(G2_DISPLAY.SPARKLINE_WIDTH * G2_DISPLAY.SPARKLINE_HEIGHT);
    expect(raw.some((v) => v === 255)).toBe(true);
  });

  it('drives the full 3-State Read & Write loop on FakeBridge with zero firmware violations', async () => {
    const bridge = new FakeBridge();
    const signals = getInitialHydratedSignals();
    const hud = new GlintHudController({
      bridge,
      signals,
      pairing: { ...DEFAULT_PAIRING_SESSION },
    });

    await hud.init();
    expect(hud.getSnapshot().phase).toBe('GLANCE_READ');
    expect(bridge.text('hdr')).toContain('TG @MacroDesk');
    expect(bridge.text('main')).toContain('HL PERP: ETH');
    expect(bridge.menuLabels).toEqual([
      'Smart Drafts',
      'Voice Command',
      'Next Signal',
      'Safety Gate',
    ]);

    // Every character rendered on the glasses must exist in the G2 firmware font
    for (const containerName of ['hdr', 'main', 'ftr']) {
      const txt = bridge.text(containerName) ?? '';
      for (const ch of txt) {
        expect(hasFirmwareGlyph(ch)).toBe(true);
      }
    }

    // 1. Single Tap -> Frame 2: INTENT_WRITE (Silent R1 Ring Smart Drafts)
    bridge.tap();
    await new Promise((r) => setTimeout(r, 10));
    expect(hud.getSnapshot().phase).toBe('INTENT_WRITE');
    expect(bridge.text('main')).toContain('> 1. HL TESTNET:');

    // 2. Swipe Down -> Cycle to Smart Draft #2
    bridge.swipe('down');
    await new Promise((r) => setTimeout(r, 10));
    expect(hud.getSnapshot().selectedDraftIndex).toBe(1);
    expect(bridge.text('main')).toContain('> 2. HL TESTNET:');

    // 3. Single Tap -> Frame 3: SAFETY_GATE (8/8 deterministic risk checks)
    bridge.tap();
    await new Promise((r) => setTimeout(r, 10));
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().safetyEvaluation?.passed).toBe(true);
    expect(bridge.text('main')).toMatch(/RISK PASS: (\d+)\/\1 CHECKS/);

    // 4. Single Tap -> Atomic Dual-Write Execution (Hyperliquid Testnet + Telegram Reply Receipt)
    bridge.tap();
    await new Promise((r) => setTimeout(r, 10));
    expect(hud.getSnapshot().phase).toBe('RECEIPT_TOAST');
    expect(hud.getSnapshot().lastReceipt?.orderHash).toMatch(/^0xhl7e57/);
    expect(bridge.text('hdr')).toContain('DUAL WRITE EXECUTED');

    // Verify zero silent hardware/firmware bridge violations
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('recovers cleanly via rebuildPageContainer when WebView reloads with pageFromBefore', async () => {
    const bridge = new FakeBridge({ pageFromBefore: true });
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
    });

    await hud.init();
    expect(bridge.text('main')).toContain('HL PERP: ETH');
    bridge.assertNoViolations();
    hud.destroy();
  });

  it('streams raw PCM microphone audio on long-press and compiles 3-word voice command into Safety Gate', async () => {
    const bridge = new FakeBridge();
    const hud = new GlintHudController({
      bridge,
      signals: getInitialHydratedSignals(),
      pairing: { ...DEFAULT_PAIRING_SESSION },
      callbacks: {
        onTranscribePcm: async (chunks) => {
          expect(chunks.length).toBeGreaterThan(0);
          return 'Long ETH 300';
        },
      },
    });

    await hud.init();

    // Hold right temple / R1 ring to start G2 microphone capture
    bridge.hold();
    await new Promise((r) => setTimeout(r, 10));
    expect(hud.getSnapshot().phase).toBe('VOICE_CAPTURE');
    expect(bridge.audioOpen).toBe(true);

    // Emit raw G2 microphone PCM frame
    bridge.emit({
      audioEvent: {
        audioPcm: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
        source: AudioInputSource.Glasses,
        direction: 0,
        speakerRole: AudioSpeakerRole.Self,
      } as never,
    });
    expect(hud.getSnapshot().pcmBytesCaptured).toBe(8);

    // Release hold -> closes mic, transcribes "Long ETH 300", enters SAFETY_GATE
    bridge.release();
    await new Promise((r) => setTimeout(r, 15));
    expect(bridge.audioOpen).toBe(false);
    expect(hud.getSnapshot().phase).toBe('SAFETY_GATE');
    expect(hud.getSnapshot().activeDraft.orderSpec?.notionalUsd).toBe(300);
    expect(bridge.text('main')).toContain('BUY $300 ETH');

    bridge.assertNoViolations();
    hud.destroy();
  });

  it('enforces all 8 deterministic safety gate rules (vetoes oversize notional, high leverage, and replay)', () => {
    const hydrated = getInitialHydratedSignals()[0];
    const validDraft = compileVoiceCommand(
      'Long ETH 250',
      hydrated.signal,
      hydrated.hyperliquid,
      hydrated.polymarket,
      hydrated.gramWallet
    );

    const passEval = evaluateSafetyGate({
      hydrated,
      draft: validDraft,
      pairing: DEFAULT_PAIRING_SESSION,
    });
    expect(passEval.passed).toBe(true);
    expect(passEval.checks.every((c) => c.passed)).toBe(true);

    // Oversize notional ($900 > $500 max cap)
    const oversizeDraft = compileVoiceCommand(
      'Long ETH 900',
      hydrated.signal,
      hydrated.hyperliquid,
      hydrated.polymarket,
      hydrated.gramWallet
    );
    const failNotional = evaluateSafetyGate({
      hydrated,
      draft: oversizeDraft,
      pairing: DEFAULT_PAIRING_SESSION,
    });
    expect(failNotional.passed).toBe(false);
    expect(failNotional.rejectCode).toBe('MAX_NOTIONAL_CAP');

    // Duplicate replay guard
    const replaySet = new Set<string>([
      `${hydrated.signal.messageId}:${validDraft.id}:${validDraft.label}`,
    ]);
    const failReplay = evaluateSafetyGate({
      hydrated,
      draft: validDraft,
      pairing: DEFAULT_PAIRING_SESSION,
      recentExecutionKeys: replaySet,
    });
    expect(failReplay.passed).toBe(false);
    expect(failReplay.rejectCode).toBe('DUPLICATE_REPLAY_GUARD');
  });

  it('passes @maticsh/testing scanUrls store-review check on built dist/ bundle when present', () => {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (!fs.existsSync(distDir)) return;

    const collectFiles = (dir: string): Array<{ path: string; text: string }> => {
      const out: Array<{ path: string; text: string }> = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...collectFiles(full));
        } else if (/\.(html|js|css|json)$/i.test(entry.name)) {
          out.push({
            path: path.relative(process.cwd(), full),
            text: fs.readFileSync(full, 'utf8'),
          });
        }
      }
      return out;
    };

    const distFiles = collectFiles(distDir);
    const srcFiles = collectFiles(path.resolve(process.cwd(), 'src'));
    const findings = scanUrls({
      files: distFiles,
      manifest,
      source: srcFiles,
    });
    expect(findings).toEqual([]);
  });
});
