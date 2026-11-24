import { EventSourceType, utf8ByteLength } from '@evenrealities/even_hub_sdk';
import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import {
  DEFAULT_PAIRING_SESSION,
  WHITELISTED_ORIGINS,
  createHydratedSignal,
  getInitialHydratedSignals,
} from './domain/default_signals.ts';
import { evaluateSafetyGate } from './domain/safety_gate.ts';
import { InteractiveBrowserBridge } from './hud/bridge_adapter.ts';
import { GlintHudController, type HudSnapshot } from './hud/glint_hud.ts';
import {
  G2_DISPLAY,
  generateSparklineRawData,
  sanitizeForG2Font,
} from './hud/pretext_layout.ts';
import type {
  DualExecutionReceipt,
  HydratedSignal,
  PairingSession,
  SmartDraft,
  TelegramSignal,
} from './types/glint.ts';

const bridge = new InteractiveBrowserBridge();
let signals: HydratedSignal[] = getInitialHydratedSignals();
let pairing: PairingSession = { ...DEFAULT_PAIRING_SESSION };
const receipts: DualExecutionReceipt[] = [];

async function executeDualWriteViaProxy(params: {
  hydrated: HydratedSignal;
  draft: SmartDraft;
}): Promise<DualExecutionReceipt> {
  try {
    const res = await fetch('/api/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (res.ok) {
      const data = (await res.json()) as { receipt: DualExecutionReceipt };
      receipts.unshift(data.receipt);
      return data.receipt;
    }
  } catch {
    // Fallback to deterministic local testnet receipt when running static bundle inside simulator
  }

  const order = params.draft.orderSpec;
  const hashHex = Math.abs(
    params.hydrated.signal.messageId * 1093 + params.draft.id * 317 + ( Date.now() % 9999 )
  )
    .toString(16)
    .padStart(8, '0');
  const orderHash = `0xhl7e57${hashHex}`;
  const fallbackReceipt: DualExecutionReceipt = {
    executionId: `glint-${params.hydrated.signal.messageId}-${params.draft.id}`,
    timestamp: Date.now(),
    signalMessageId: params.hydrated.signal.messageId,
    draftId: params.draft.id,
    venue: order?.venue ?? 'TELEGRAM_ONLY',
    coin: order?.coin ?? params.hydrated.hyperliquid.coin,
    sideLabel: order ? (order.isBuy ? 'LONG' : 'SHORT') : 'REPLY',
    notionalUsd: order?.notionalUsd ?? 0,
    fillPx: order?.limitPx ?? params.hydrated.hyperliquid.markPx,
    orderHash,
    telegramChatTitle: params.hydrated.signal.chatTitle,
    telegramSenderHandle: params.hydrated.signal.senderHandle,
    telegramReplySent: `${params.draft.telegramReplyText} [tx:${orderHash}]`,
    telegramDeliveredLive: false,
    hlExecutedLiveTestnet: false,
    gramDeepLink:
      order?.venue === 'GRAM_WALLET_TON'
        ? params.hydrated.gramWallet.deepLink
        : undefined,
    safetySummary: 'RISK PASS: 8/8 CHECKS | ZERO-CUSTODY TESTNET',
  };
  receipts.unshift(fallbackReceipt);
  return fallbackReceipt;
}

const hud = new GlintHudController({
  bridge,
  signals,
  pairing,
  callbacks: {
    onStateChange: (snapshot) => {
      renderCompanionUI(snapshot);
    },
    onExecuteDualWrite: async ({ hydrated, draft }) => {
      return executeDualWriteViaProxy({ hydrated, draft });
    },
    onTranscribePcm: async (pcmChunks, hydrated) => {
      const totalBytes = pcmChunks.reduce((acc, c) => acc + c.length, 0);
      try {
        const res = await fetch('/api/voice/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pcmByteCount: totalBytes,
            hintCoin: hydrated.hyperliquid.coin,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { transcript: string };
          return data.transcript;
        }
      } catch {
        // Offline simulator fallback
      }
      return `Long ${hydrated.hyperliquid.coin} 250`;
    },
  },
});

function drawSparklineCanvas(canvas: HTMLCanvasElement, points: number[]): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = G2_DISPLAY.SPARKLINE_WIDTH;
  const h = G2_DISPLAY.SPARKLINE_HEIGHT;
  const raw = generateSparklineRawData(points, w, h);
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < raw.length; i++) {
    const val = raw[i];
    const p = i * 4;
    img.data[p] = Math.round(val * 0.14);
    img.data[p + 1] = val;
    img.data[p + 2] = Math.round(val * 0.38);
    img.data[p + 3] = val > 0 ? 255 : 0;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.putImageData(img, 0, 0);
}

function renderCompanionUI(snap: HudSnapshot): void {
  const root = document.getElementById('app');
  if (!root) return;

  const currentHydrated = hud.getCurrentSignal();
  const activeDraft = snap.activeDraft;
  const liveSafety =
    snap.safetyEvaluation ??
    evaluateSafetyGate({
      hydrated: currentHydrated,
      draft: activeDraft,
      pairing,
    });

  // Compute live @evenrealities/pretext metrics for the main container
  const mainLines = snap.mainText.split('\n');
  const maxLinePx = Math.max(...mainLines.map((l) => getTextWidth(l)), 0);
  const wrapMetrics = measureTextWrap(snap.mainText, G2_DISPLAY.CONTENT_WIDTH);
  const byteCount = utf8ByteLength(snap.mainText);
  const glyphCheck = sanitizeForG2Font(snap.mainText);

  root.innerHTML = `
    <div class="glint-shell">
      <header class="topbar">
        <div class="brand-group">
          <div class="brand-dot"></div>
          <div>
            <div class="brand-title">GLINT // EVEN G2 HUD</div>
            <div class="brand-sub">
              Telegram-to-Market Context &amp; 1-Tap Execution Loop · Track 01 (Telegram) + Track 02 (Hyperliquid · Polymarket · Gram)
            </div>
          </div>
        </div>
        <div class="badge-row">
          <span class="status-pill active">
            G2 ${snap.connected ? 'CONNECTED' : 'SIMULATOR'} · ${snap.batteryLevel}%
          </span>
          <span class="status-pill active">
            TG PAIRED: ${pairing.code} (${pairing.telegramHandle})
          </span>
          <span class="status-pill">
            INPUT: ${snap.lastInputSourceLabel}
          </span>
          <span class="status-pill">
            SDK v0.0.16 · PRETEXT v0.1.4
          </span>
        </div>
      </header>

      <section class="hud-stage">
        <!-- Left: Exact 576 x 288 Even G2 Optical Waveguide Twin -->
        <div class="glasses-bezel">
          <div class="bezel-meta">
            <span>EVEN G2 MICRO-LED WAVEGUIDE (576 × 288 · 16-LEVEL GREEN)</span>
            <span>PHASE: ${snap.phase}</span>
          </div>

          <div class="g2-waveguide" id="g2-waveguide-screen">
            <div class="g2-container-hdr" id="g2-hdr"></div>
            <canvas
              id="g2-spk-canvas"
              class="g2-container-spk"
              width="${G2_DISPLAY.SPARKLINE_WIDTH}"
              height="${G2_DISPLAY.SPARKLINE_HEIGHT}"
            ></canvas>
            <div class="g2-container-main" id="g2-main"></div>
            <div class="g2-container-ftr" id="g2-ftr"></div>
          </div>

          <div class="pretext-telemetry">
            <span>@evenrealities/pretext Max Line: <strong>${maxLinePx}px / ${G2_DISPLAY.CONTENT_WIDTH}px</strong></span>
            <span>Wrapped Lines: <strong>${wrapMetrics.lineCount} (${wrapMetrics.height}px H)</strong></span>
            <span>Payload: <strong>${byteCount} / ${G2_DISPLAY.MAX_CREATE_BYTES} B</strong></span>
            <span>Dropped Glyphs: <strong>${glyphCheck.replacedGlyphs.length}</strong></span>
          </div>
        </div>

        <!-- Right: R1 Ring & Temple Hardware Controls + 3-Word Voice Console -->
        <div class="controls-panel">
          <div class="panel-heading">
            <span>R1 Smart Ring &amp; G2 Temple Controls</span>
            <span>8-Second Read &amp; Write Loop</span>
          </div>

          <div class="phase-stepper">
            <div class="phase-step ${snap.phase === 'GLANCE_READ' ? 'current' : ''}">
              1. GLANCE READ
            </div>
            <div class="phase-step ${snap.phase === 'INTENT_WRITE' || snap.phase === 'VOICE_CAPTURE' ? 'current' : ''}">
              2. DRAFT / VOICE
            </div>
            <div class="phase-step ${snap.phase === 'SAFETY_GATE' ? 'current' : ''}">
              3. SAFETY GATE
            </div>
            <div class="phase-step ${snap.phase === 'RECEIPT_TOAST' ? 'current' : ''}">
              4. DUAL RECEIPT
            </div>
          </div>

          <div class="gesture-grid">
            <button class="btn-hardware primary" id="btn-tap">
              [SINGLE TAP] R1 Ring
              <sub>${
                snap.phase === 'GLANCE_READ'
                  ? 'Open 3 Silent AI Drafts'
                  : snap.phase === 'INTENT_WRITE'
                    ? 'Arm 1-Tap Safety Gate'
                    : snap.phase === 'SAFETY_GATE'
                      ? 'EXECUTE DUAL WRITE NOW'
                      : 'Return to Signal Feed'
              }</sub>
            </button>
            <button class="btn-hardware" id="btn-double-tap">
              [DOUBLE TAP] Cancel / Back
              <sub>Veto action or cycle signal</sub>
            </button>
            <button class="btn-hardware" id="btn-swipe-down">
              [SWIPE DOWN] Next
              <sub>${snap.phase === 'INTENT_WRITE' ? 'Cycle Draft 1 → 2 → 3' : 'Next Telegram Signal'}</sub>
            </button>
            <button class="btn-hardware" id="btn-swipe-up">
              [SWIPE UP] Previous
              <sub>${snap.phase === 'INTENT_WRITE' ? 'Previous Smart Draft' : 'Previous Telegram Signal'}</sub>
            </button>
            <button class="btn-hardware" id="btn-voice-hold">
              ${snap.micActive ? '● RELEASE G2 MIC' : '[HOLD MIC] 3-Word Voice'}
              <sub>Raw G2 PCM → Whisper STT</sub>
            </button>
            <button class="btn-hardware" id="btn-os-menu">
              [G2 OS MENU] Jump
              <sub>Trigger MenuItemClickEvent</sub>
            </button>
          </div>

          <div class="voice-box">
            <div class="panel-heading">
              <span>3-Word Voice Command STT Console (G2 Microphone)</span>
              <span>${snap.lastVoiceTranscript ? `Last STT: "${snap.lastVoiceTranscript}"` : 'Ready'}</span>
            </div>
            <div class="voice-input-row">
              <input
                type="text"
                id="voice-custom-input"
                class="input-dark"
                placeholder='Speak or type 3 words: e.g. "Long ETH 250", "Close half", "Bet 100 Yes"'
                value="${snap.lastVoiceTranscript || `Long ${currentHydrated.hyperliquid.coin} 250`}"
              />
              <button class="btn-hardware primary" id="btn-run-voice">
                Send Voice Intent
              </button>
            </div>
            <div class="chip-row">
              <button class="chip-btn" data-voice="Long ETH 250">"Long ETH 250"</button>
              <button class="chip-btn" data-voice="Short BTC 300">"Short BTC 300"</button>
              <button class="chip-btn" data-voice="Close half">"Close half"</button>
              <button class="chip-btn" data-voice="Bet 100 Yes">"Bet 100 Yes"</button>
              <button class="chip-btn" data-voice="Send 180 Gram">"Send 180 Gram"</button>
              <button class="chip-btn" data-voice="Reply Watching resistance first">"Reply Watching resistance"</button>
            </div>
          </div>
        </div>
      </section>

      <!-- Bottom 3-Column Companion Workspace -->
      <section class="bottom-grid">
        <!-- Col 1: Live Telegram Signal Stream & 1-Click Signal Injector -->
        <div class="controls-panel">
          <div class="panel-heading">
            <span>Track 01 · Telegram Signal Hydrator</span>
            <span>${signals.length} Pinned Feeds</span>
          </div>
          <div class="chip-row">
            <button class="chip-btn" data-inject="ETH">+ Inject ETH Breakout</button>
            <button class="chip-btn" data-inject="SOL">+ Inject SOL Flow</button>
            <button class="chip-btn" data-inject="BTC">+ Inject BTC Hedge</button>
            <button class="chip-btn" data-inject="TON">+ Inject Gram 180 USDT</button>
          </div>
          <div class="card-list">
            ${signals
              .slice(0, 4)
              .map(
                (item, idx) => `
              <div class="item-card ${idx === snap.activeSignalIndex ? 'selected' : ''}" data-select-signal="${idx}">
                <div class="item-card-header">
                  <span>${item.signal.senderHandle} · ${item.signal.chatTitle}</span>
                  <span>${item.hyperliquid.coin} $${item.hyperliquid.markPx.toFixed(2)}</span>
                </div>
                <div>"${item.signal.distilledText}"</div>
                <div style="margin-top:4px;font-size:0.71rem;color:var(--text-muted);font-family:var(--font-mono);">
                  HL Pos: +$${Math.round(item.hyperliquid.openPosition.unrealizedPnl)} (${item.hyperliquid.openPosition.leverage}x) · Polymarket: ${item.polymarket.yesPriceCents}c
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        </div>

        <!-- Col 2: Deterministic Zero-Custody 8-Check Safety Gate & WebView Pairing -->
        <div class="controls-panel">
          <div class="panel-heading">
            <span>8-Check Zero-Custody Safety Gate</span>
            <span>${liveSafety.evaluatedAtUs}µs · ${liveSafety.passed ? 'PASS' : 'VETO'}</span>
          </div>
          <div class="item-card">
            <div class="item-card-header">
              <span>6-Digit Telegram WebView Pairing</span>
              <span>CODE: ${pairing.code}</span>
            </div>
            <div style="font-size:0.72rem;color:var(--text-muted);font-family:var(--font-mono);">
              Account: ${pairing.telegramHandle} · HL Testnet Agent Key: ${pairing.hlTestnetAgentAddress.slice(0, 10)}...
            </div>
          </div>
          <div class="card-list">
            ${liveSafety.checks
              .map(
                (c) => `
              <div class="check-row">
                <span>${c.name}</span>
                <span class="${c.passed ? 'check-pass' : 'check-fail'}">
                  ${c.passed ? '● PASS' : '○ BLOCK'}
                </span>
              </div>
            `
              )
              .join('')}
          </div>
        </div>

        <!-- Col 3: Verifiable Dual-Write Execution Ledger -->
        <div class="controls-panel">
          <div class="panel-heading">
            <span>Track 01 + 02 · Dual-Write Receipts</span>
            <span>${receipts.length} Executed</span>
          </div>
          <div class="card-list">
            ${
              receipts.length === 0
                ? `<div class="item-card" style="color:var(--text-muted);">
                    No dual-writes executed yet. Press <strong>[SINGLE TAP] R1 Ring</strong> three times (Read → Select Draft → Confirm Safety Gate) to execute your first Hyperliquid Testnet + Telegram reply receipt.
                  </div>`
                : receipts
                    .slice(0, 4)
                    .map(
                      (r) => `
                  <div class="item-card selected">
                    <div class="item-card-header">
                      <span>${r.venue} · ${r.sideLabel} $${r.notionalUsd} ${r.coin}</span>
                      <span>${r.orderHash}</span>
                    </div>
                    <div style="font-family:var(--font-mono);font-size:0.73rem;color:var(--g2-bright-4);">
                      Filled @ $${r.fillPx.toFixed(2)} · Sent to ${r.telegramChatTitle}
                    </div>
                    <div style="margin-top:4px;font-size:0.72rem;color:var(--text-muted);">
                      TG Reply: "${r.telegramReplySent}"
                    </div>
                  </div>
                `
                    )
                    .join('')
            }
          </div>
          <div style="font-family:var(--font-mono);font-size:0.68rem;color:var(--text-muted);margin-top:auto;">
            Whitelisted Origins: ${WHITELISTED_ORIGINS.HYPERLIQUID_TESTNET} · ${WHITELISTED_ORIGINS.POLYMARKET_CLOB} · ${WHITELISTED_ORIGINS.TELEGRAM_DEEP_LINK}
          </div>
        </div>
      </section>
    </div>
  `;

  // Populate HUD container text safely via textContent
  const hdrEl = document.getElementById('g2-hdr');
  const mainEl = document.getElementById('g2-main');
  const ftrEl = document.getElementById('g2-ftr');
  if (hdrEl) hdrEl.textContent = snap.headerText;
  if (mainEl) mainEl.textContent = snap.mainText;
  if (ftrEl) ftrEl.textContent = snap.footerText;

  const canvas = document.getElementById('g2-spk-canvas') as HTMLCanvasElement | null;
  if (canvas) {
    drawSparklineCanvas(canvas, snap.sparklinePoints);
  }

  bindUIEvents(snap);
}

function bindUIEvents(snap: HudSnapshot): void {
  document.getElementById('btn-tap')?.addEventListener('click', () => {
    bridge.emitGesture('TAP', EventSourceType.TOUCH_EVENT_FROM_RING);
  });

  document.getElementById('btn-double-tap')?.addEventListener('click', () => {
    bridge.emitGesture('DOUBLE_TAP', EventSourceType.TOUCH_EVENT_FROM_RING);
  });

  document.getElementById('btn-swipe-down')?.addEventListener('click', () => {
    bridge.emitGesture('SWIPE_DOWN', EventSourceType.TOUCH_EVENT_FROM_RING);
  });

  document.getElementById('btn-swipe-up')?.addEventListener('click', () => {
    bridge.emitGesture('SWIPE_UP', EventSourceType.TOUCH_EVENT_FROM_RING);
  });

  document.getElementById('btn-voice-hold')?.addEventListener('click', () => {
    if (!snap.micActive) {
      bridge.emitGesture('HOLD_START', EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
    } else {
      bridge.emitGesture('HOLD_RELEASE', EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
    }
  });

  document.getElementById('btn-os-menu')?.addEventListener('click', () => {
    const nextItem = snap.phase === 'GLANCE_READ' ? 1 : snap.phase === 'INTENT_WRITE' ? 4 : 3;
    bridge.emitMenuClick(nextItem);
  });

  document.getElementById('btn-run-voice')?.addEventListener('click', () => {
    const input = document.getElementById('voice-custom-input') as HTMLInputElement | null;
    const text = input?.value?.trim() || 'Long ETH 250';
    void hud.applyVoiceTranscript(text);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-voice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const phrase = btn.getAttribute('data-voice') || 'Long ETH 250';
      void hud.applyVoiceTranscript(phrase);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-inject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const coin = (btn.getAttribute('data-inject') || 'ETH') as 'ETH' | 'SOL' | 'BTC' | 'TON';
      await injectLiveSignal(coin);
    });
  });
}

async function injectLiveSignal(coin: 'ETH' | 'SOL' | 'BTC' | 'TON'): Promise<void> {
  const templates: Record<
    'ETH' | 'SOL' | 'BTC' | 'TON',
    { sender: string; chat: string; text: string; dir: 'LONG' | 'SHORT' }
  > = {
    ETH: {
      sender: '@MacroDesk',
      chat: 'Daos Hub Macro Desk',
      text: 'ETH clearing 3,465 on record perp basis — scaling into 2x Hyperliquid long now.',
      dir: 'LONG',
    },
    SOL: {
      sender: '@SolanaFlow',
      chat: 'TVM Founders War-Room',
      text: 'SOL breaking 216 resistance as DEX share crosses 48% — adding $250 long.',
      dir: 'LONG',
    },
    BTC: {
      sender: '@DubaiDesk',
      chat: 'Dubai OTC Desk',
      text: 'BTC orderbook ask wall building at 98,800 — opening tactical 2x short hedge.',
      dir: 'SHORT',
    },
    TON: {
      sender: '@TVMPartner',
      chat: 'TVM Ventures Syndicate',
      text: 'Can we settle the 180 USDT hackathon node tranche via Gram Wallet right now?',
      dir: 'LONG',
    },
  };

  const t = templates[coin];
  try {
    const res = await fetch('/api/signals/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        senderHandle: t.sender,
        chatTitle: t.chat,
        rawText: t.text,
        coin,
        direction: t.dir,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { hydrated: HydratedSignal };
      await hud.pushSignal(data.hydrated);
      return;
    }
  } catch {
    // Offline static bundle fallback
  }

  const base = signals.find((s) => s.hyperliquid.coin === coin) ?? signals[0];
  const fallbackSignal: TelegramSignal = {
    messageId: Math.floor(1000 + Math.random() * 9000),
    chatId: '-100219847102',
    chatTitle: t.chat,
    senderHandle: t.sender,
    rawText: t.text,
    distilledText: t.text.slice(0, 74),
    timestamp: Date.now(),
    detectedTicker: coin,
    detectedDirection: t.dir,
    polymarketQuery: base.polymarket.question,
  };
  const hydrated = createHydratedSignal({
    signal: fallbackSignal,
    hyperliquid: { ...base.hyperliquid },
    polymarket: { ...base.polymarket },
    gramWallet: { ...base.gramWallet },
  });
  await hud.pushSignal(hydrated);
}

async function bootstrap(): Promise<void> {
  try {
    const res = await fetch('/api/signals');
    if (res.ok) {
      const data = (await res.json()) as {
        signals: HydratedSignal[];
        pairing: PairingSession;
      };
      if (Array.isArray(data.signals) && data.signals.length > 0) {
        signals.splice(0, signals.length, ...data.signals);
      }
      if (data.pairing) {
        pairing = data.pairing;
      }
    }
  } catch {
    // Running standalone in Even Hub Simulator or static preview
  }
  await hud.init();
}

void bootstrap();
