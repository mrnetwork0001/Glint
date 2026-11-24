/// <reference types="vite/client" />
/**
 * Glint glasses app entry + desktop "browser twin" companion.
 *
 * - Inside the Even Hub WebView the HUD drives the real G2 glasses through the SDK bridge.
 * - In a desktop browser the same HUD renders into a 576x288 twin and the buttons emulate the ring.
 *
 * Nothing here fabricates results: receipts, order ids, explorer links, transcripts and safety
 * results all come from the Glint backend. When the backend is down the HUD says so.
 */
import { EventSourceType, utf8ByteLength } from '@evenrealities/even_hub_sdk';
import { getTextWidth, measureTextWrap } from '@evenrealities/pretext';
import { InteractiveBrowserBridge } from './hud/bridge_adapter.ts';
import {
  GlintHudController,
  explorerRef,
  signalKeyOf,
  telegramStatusLine,
  type CloseOutcome,
  type DigestView,
  type HudGuardianAlert,
  type HudSnapshot,
} from './hud/glint_hud.ts';
import {
  connectRealtime,
  createGlintApi,
  toCloseOutcome,
  toExecuteOutcome,
  toPreviewOutcome,
  toTranscribeOutcome,
  type RealtimeStatus,
} from './hud/glint_api.ts';
import { G2_DISPLAY, generateSparklineRawData, sanitizeForG2Font } from './hud/pretext_layout.ts';
import { isHlTestnetExplorerUrl } from './miniapp/api_types.ts';
import type { ExecutionReceipt, HydratedSignal, PairingSession } from './types/glint.ts';

const API_BASE: string = (import.meta.env?.VITE_GLINT_API_BASE as string | undefined) ?? '';
const api = createGlintApi({ base: API_BASE });
const bridge = new InteractiveBrowserBridge();

const UNPAIRED: PairingSession = {
  code: '',
  paired: false,
  telegramHandle: '',
  telegramChatTitle: '',
  hlTestnetAgentAddress: '',
  pairedAt: 0,
  demo: false,
  telegramUserId: null,
  hlTestnetAccountAddress: '',
};

let pairing: PairingSession = UNPAIRED;
let pairingMode = 'UNKNOWN';
let health: Record<string, unknown> | null = null;
let healthError: string | null = null;
let realtime: RealtimeStatus = 'CONNECTING';
let receipts: ExecutionReceipt[] = [];
let guardianAlerts: HudGuardianAlert[] = [];
let lastSnap: HudSnapshot | null = null;

/* --------------------------------- helpers -------------------------------- */

function esc(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function $(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function setHtml(id: string, html: string): void {
  const el = $(id);
  if (el && el.innerHTML !== html) el.innerHTML = html;
}

/** Renders a Hyperliquid TESTNET explorer link, or plain text for anything else. */
function explorerLink(url: string | null | undefined, label: string): string {
  return url && isHlTestnetExplorerUrl(url)
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`
    : esc(label);
}

function polymarketLink(url: string | null | undefined, label: string): string {
  try {
    const u = url ? new URL(url) : null;
    if (u && u.protocol === 'https:' && (u.hostname === 'polymarket.com' || u.hostname.endsWith('.polymarket.com'))) {
      return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
    }
  } catch {
    // fall through
  }
  return esc(label);
}

/** Wallet links built by the server (Tonkeeper universal link + ton:// URI); anything else is dropped. */
function tonLinks(tonkeeperUrl: string, tonUri: string): string {
  const out: string[] = [];
  try {
    const u = new URL(tonkeeperUrl);
    if (u.protocol === 'https:' && u.hostname === 'app.tonkeeper.com') {
      out.push(`<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">Open in Tonkeeper</a>`);
    }
  } catch {
    // ignore
  }
  if (/^ton:\/\/transfer\//.test(tonUri)) out.push(`<a href="${esc(tonUri)}">ton:// wallet link</a>`);
  return out.join(' · ') || 'no valid wallet link';
}

function tagFor(h: HydratedSignal): string {
  if (h.source === 'MANUAL_INJECT') return '<span class="tag tag-manual">MANUAL</span>';
  if (h.demo || h.source === 'DEMO_SEED') return '<span class="tag tag-demo">DEMO</span>';
  return '<span class="tag tag-live">LIVE TG</span>';
}

function upsertReceipt(r: ExecutionReceipt): void {
  receipts = [r, ...receipts.filter((x) => x.executionId !== r.executionId)].slice(0, 30);
  renderReceipts();
}

function flash(id: string, text: string, kind: 'ok' | 'err' | 'muted' = 'muted'): void {
  const el = $(id);
  if (!el) return;
  el.className = `form-msg ${kind}`;
  el.textContent = text;
}

/* ----------------------------------- HUD ---------------------------------- */

const hud = new GlintHudController({
  bridge,
  signals: [],
  pairing,
  callbacks: {
    onStateChange: (snap) => {
      lastSnap = snap;
      renderHudTwin(snap);
    },
    onPreview: async (req) => toPreviewOutcome(await api.preview(req)),
    onExecute: async (req) => {
      const out = toExecuteOutcome(await api.execute(req));
      if (out.kind === 'RECEIPT') upsertReceipt(out.receipt);
      return out;
    },
    onClosePosition: async (req): Promise<CloseOutcome> => {
      const r = req.alertId ? await api.guardianClose(req.alertId) : await api.closePosition(req.coin, req.fraction);
      if (r.ok && req.alertId) {
        guardianAlerts = guardianAlerts.map((a) => (a.alertId === req.alertId ? { ...a, resolved: true } : a));
        renderGuardian();
      }
      return toCloseOutcome(r, req.coin, req.fraction);
    },
    onTranscribePcm: async (chunks) => toTranscribeOutcome(await api.transcribe(chunks)),
  },
});

/* --------------------------------- rendering ------------------------------- */

function renderShell(): void {
  const root = $('app');
  if (!root) return;
  root.innerHTML = `
    <div class="glint-shell">
      <header class="topbar">
        <div class="brand-group">
          <div class="brand-dot"></div>
          <div>
            <div class="brand-title">GLINT // EVEN G2 HUD</div>
            <div class="brand-sub">Telegram message → Hyperliquid testnet + Polymarket context → one-tap action + threaded Telegram reply</div>
          </div>
        </div>
        <div class="badge-row" id="pills"></div>
      </header>

      <section class="hud-stage">
        <div class="glasses-bezel">
          <div class="bezel-meta">
            <span>${bridge.isNativeEvenWebView ? 'EVEN G2 (LIVE BRIDGE)' : 'BROWSER TWIN (576 × 288, no glasses connected)'}</span>
            <span id="phase-label"></span>
          </div>
          <div class="g2-waveguide">
            <div class="g2-container-hdr" id="g2-hdr"></div>
            <canvas id="g2-spk-canvas" class="g2-container-spk" width="${G2_DISPLAY.SPARKLINE_WIDTH}" height="${G2_DISPLAY.SPARKLINE_HEIGHT}"></canvas>
            <div class="g2-container-main" id="g2-main"></div>
            <div class="g2-container-ftr" id="g2-ftr"></div>
          </div>
          <div class="pretext-telemetry" id="telemetry"></div>
        </div>

        <div class="controls-panel">
          <div class="panel-heading"><span>R1 ring / temple emulation</span><span id="input-src"></span></div>
          <div class="gesture-grid">
            <button class="btn-hardware primary" id="btn-tap">[TAP]<sub id="tap-sub"></sub></button>
            <button class="btn-hardware" id="btn-double-tap">[2x TAP]<sub>Back / cancel / UNDO</sub></button>
            <button class="btn-hardware" id="btn-swipe-down">[SWIPE DOWN]<sub>Next signal / draft</sub></button>
            <button class="btn-hardware" id="btn-swipe-up">[SWIPE UP]<sub>Previous signal / draft</sub></button>
            <button class="btn-hardware" id="btn-voice-hold">[HOLD] Mic<sub id="mic-sub">Click to start, click again to send</sub></button>
            <button class="btn-hardware" id="btn-digest">[MENU] Digest<sub>Messages held back</sub></button>
          </div>
          <div class="form-msg muted" id="mic-status"></div>

          <div class="voice-box">
            <div class="panel-heading">
              <span>TYPED COMMAND (fallback, not speech-to-text)</span>
              <span>Sent as typed text</span>
            </div>
            <div class="voice-input-row">
              <input type="text" id="typed-input" class="input-dark" maxlength="160" placeholder='e.g. "Long ETH 250", "Close half", "Bet 100 Yes"' />
              <button class="btn-hardware primary" id="btn-typed">Use typed command</button>
            </div>
            <div class="chip-row">
              ${['Long ETH 250', 'Short BTC 300', 'Close half', 'Bet 100 Yes', 'Reply Watching resistance first']
                .map((t) => `<button class="chip-btn" data-typed="${esc(t)}">${esc(t)}</button>`)
                .join('')}
            </div>
          </div>
        </div>
      </section>

      <section class="bottom-grid">
        <div class="controls-panel">
          <div class="panel-heading"><span>Integrations (from /api/health)</span><button class="chip-btn" id="btn-health">Refresh</button></div>
          <div id="health" class="card-list"></div>
          <div class="panel-heading"><span>Pairing</span><span id="pair-mode"></span></div>
          <div class="item-card" id="pair-status"></div>
          <div class="voice-input-row">
            <input type="text" id="pair-input" class="input-dark" inputmode="numeric" maxlength="7" placeholder="6-digit code (NNN-NNN)" />
            <button class="btn-hardware primary" id="btn-pair">Pair</button>
            <button class="btn-hardware" id="btn-unpair">Unpair</button>
          </div>
          <div class="form-msg muted" id="pair-msg">Get a code: send /pair to the Glint bot in Telegram, or open the Glint Mini App.</div>
        </div>

        <div class="controls-panel">
          <div class="panel-heading"><span>Signal feed</span><span id="feed-count"></span></div>
          <div class="card-list" id="feed"></div>
          <div class="panel-heading"><span>Inject a test message (labelled MANUAL)</span><span>No Telegram reply</span></div>
          <textarea id="inj-text" class="input-dark" rows="2" maxlength="1000" placeholder="Message text with a ticker, e.g. ETH breaking out, going long now"></textarea>
          <div class="voice-input-row">
            <input type="text" id="inj-sender" class="input-dark" maxlength="40" placeholder="@sender (optional)" />
            <input type="text" id="inj-chat" class="input-dark" maxlength="40" placeholder="Chat title (optional)" />
            <button class="btn-hardware primary" id="btn-inject">Inject</button>
          </div>
          <div class="chip-row">
            ${[
              'ETH breaking out of the range, going long now',
              'SOL looks weak here, shorting the bounce',
              'BTC rejected at the highs, hedging short urgently',
              'Can you settle 15 USDT for the audit invoice?',
            ]
              .map((t) => `<button class="chip-btn" data-inj="${esc(t)}">${esc(t.slice(0, 28))}...</button>`)
              .join('')}
          </div>
          <div class="form-msg muted" id="inj-msg">Injected messages go through the real server pipeline (parser, noise filter, live market data) but are labelled MANUAL and are never replied to in Telegram.</div>
        </div>

        <div class="controls-panel">
          <div class="panel-heading"><span>Safety gate</span><span id="safety-src"></span></div>
          <div class="card-list" id="safety"></div>
          <div class="panel-heading"><span>Receipts (server)</span><span id="receipt-count"></span></div>
          <div class="card-list" id="receipts"></div>
          <div class="panel-heading"><span>Position guardian</span><span id="guardian-count"></span></div>
          <div class="card-list" id="guardian"></div>
        </div>
      </section>
    </div>
  `;
  bindStaticEvents();
}

function drawSparkline(points: number[]): void {
  const canvas = $('g2-spk-canvas') as HTMLCanvasElement | null;
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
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

let lastSparkKey = '';

function renderHudTwin(snap: HudSnapshot): void {
  const hdr = $('g2-hdr');
  const main = $('g2-main');
  const ftr = $('g2-ftr');
  if (hdr) hdr.textContent = snap.headerText;
  if (main) main.textContent = snap.mainText;
  if (ftr) ftr.textContent = snap.footerText;
  const sparkKey = `${snap.activeSignalKey}:${snap.sparklinePoints.join(',')}`;
  if (sparkKey !== lastSparkKey) {
    lastSparkKey = sparkKey;
    drawSparkline(snap.sparklinePoints);
  }

  const lines = snap.mainText.split('\n');
  const maxLinePx = Math.max(0, ...lines.map((l) => getTextWidth(l)));
  const wrap = measureTextWrap(snap.mainText, G2_DISPLAY.CONTENT_WIDTH);
  setHtml(
    'telemetry',
    `<span>Max line: <strong>${maxLinePx}px / ${G2_DISPLAY.CONTENT_WIDTH}px</strong></span>
     <span>Lines: <strong>${wrap.lineCount} (${wrap.height}px)</strong></span>
     <span>Payload: <strong>${utf8ByteLength(snap.mainText)} / ${G2_DISPLAY.MAX_CREATE_BYTES} B</strong></span>
     <span>Dropped glyphs: <strong>${sanitizeForG2Font(snap.mainText).replacedGlyphs.length}</strong></span>`
  );
  const phaseLabel = $('phase-label');
  if (phaseLabel) phaseLabel.textContent = `FRAME: ${snap.phase}`;
  const inputSrc = $('input-src');
  if (inputSrc) inputSrc.textContent = `Last input: ${snap.lastInputSourceLabel}`;

  const tapSub: Record<string, string> = {
    GLANCE_READ: 'Open the 3 drafts',
    INTENT_WRITE: 'Open the safety gate',
    VOICE_CAPTURE: 'Stop mic and transcribe',
    SAFETY_GATE: 'Execute (3 s undo window)',
    UNDO_COUNTDOWN: '(ignored: 2x tap to undo)',
    EXECUTING: '(waiting for server)',
    GUARDIAN_ALERT: 'CLOSE POSITION',
    RECEIPT_TOAST: snap.toast?.kind === 'RECEIPT' && snap.toast.receipt.status === 'PROTECTION_FAILED' ? 'CLOSE POSITION' : 'Back to feed',
    DIGEST: 'Back to feed',
    VOICE_TRANSCRIBING: '(transcribing)',
  };
  const tap = $('tap-sub');
  if (tap) tap.textContent = tapSub[snap.phase] ?? '';
  const micSub = $('mic-sub');
  if (micSub) micSub.textContent = snap.micActive ? `REC ${(snap.pcmBytesCaptured / 32_000).toFixed(1)}s - click to send` : 'Click to start, click again to send';
  const micStatus = $('mic-status');
  if (micStatus) {
    micStatus.textContent = bridge.micError
      ? `Mic: ${bridge.micError}`
      : bridge.isNativeEvenWebView
        ? 'Mic: G2 glasses microphone (16 kHz PCM) → server speech-to-text'
        : 'Mic: this computer\'s microphone, converted to G2 PCM (16 kHz) → server speech-to-text';
    micStatus.className = `form-msg ${bridge.micError ? 'err' : 'muted'}`;
  }

  renderPills(snap);
  renderFeed(snap);
  renderSafety(snap);
}

function renderPills(snap: HudSnapshot | null): void {
  const device = bridge.isNativeEvenWebView
    ? `G2 ${snap?.connected ? 'CONNECTED' : 'NOT CONNECTED'}${snap?.connected ? ` | ${snap.batteryLevel}%` : ''}`
    : 'BROWSER TWIN';
  const pair = pairing.paired
    ? `PAIRED ${pairing.telegramHandle}${pairing.demo ? ' (DEMO)' : ''}`
    : 'NOT PAIRED';
  const rtClass = realtime === 'LIVE' ? 'active' : realtime === 'OFFLINE' ? 'warn' : '';
  setHtml(
    'pills',
    `<span class="status-pill ${snap?.connected ? 'active' : ''}">${esc(device)}</span>
     <span class="status-pill ${rtClass}">REALTIME: ${esc(realtime)}</span>
     <span class="status-pill ${pairing.paired ? 'active' : 'warn'}">${esc(pair)}</span>
     ${health?.demoMode ? '<span class="status-pill warn">DEMO SEEDS ON</span>' : ''}`
  );
}

function renderFeed(snap: HudSnapshot): void {
  const signals = hud.getSignals();
  const count = $('feed-count');
  if (count) count.textContent = `${signals.length} on HUD · ${snap.digestCount} in digest`;
  if (signals.length === 0) {
    setHtml('feed', `<div class="item-card muted">No signals yet. Post a message with a ticker and a direction in a followed Telegram group, or inject one below.</div>`);
    return;
  }
  setHtml(
    'feed',
    signals
      .slice(0, 8)
      .map((h) => {
        const key = signalKeyOf(h);
        const hl = h.hyperliquid;
        const poly = h.polymarket;
        const px = hl.tradable === false ? 'not tradable on testnet' : hl.liveSource && hl.markPx > 0 ? `$${hl.markPx}` : 'price N/A';
        const odds =
          poly.liveSource && poly.yesPriceCents > 0
            ? polymarketLink(poly.url, `${poly.yesPriceCents}c ${poly.question}`)
            : `odds N/A (${esc(poly.status ?? 'UNAVAILABLE')})`;
        return `
          <div class="item-card ${key === snap.activeSignalKey ? 'selected' : ''}" data-signal-key="${esc(key)}">
            <div class="item-card-header">
              <span>${tagFor(h)} ${esc(h.signal.senderHandle)} · ${esc(h.signal.chatTitle)}</span>
              <span>${esc(hl.coin)} ${esc(px)}</span>
            </div>
            <div>"${esc(h.signal.distilledText)}"</div>
            <div class="card-meta">Track: ${esc(h.trackRecord?.hudLabel ?? 'no graded calls')} · Polymarket: ${odds}</div>
          </div>`;
      })
      .join('')
  );
}

function renderSafety(snap: HudSnapshot): void {
  const src = $('safety-src');
  const ev = snap.safetyEvaluation;
  if (src) src.textContent = ev ? (snap.safetySource === 'SERVER' ? 'SERVER CHECK (authoritative)' : 'LOCAL PREVIEW (server re-checks)') : '';
  if (!ev) {
    setHtml('safety', `<div class="item-card muted">Open a draft and tap to see the server's safety checks here.</div>`);
    return;
  }
  setHtml(
    'safety',
    ev.checks
      .map(
        (c) => `<div class="check-row" title="${esc(c.detail)}">
          <span>${esc(c.name)}</span>
          <span class="${c.passed ? 'check-pass' : 'check-fail'}">${c.passed ? 'PASS' : 'BLOCK'}</span>
        </div>`
      )
      .join('')
  );
}

function renderReceipts(): void {
  const count = $('receipt-count');
  if (count) count.textContent = `${receipts.length}`;
  if (receipts.length === 0) {
    setHtml('receipts', `<div class="item-card muted">No executions yet. Every receipt shown here comes from the server.</div>`);
    return;
  }
  setHtml(
    'receipts',
    receipts
      .slice(0, 6)
      .map((r) => {
        const hlLine = r.hl
          ? `oid ${esc(r.oid ?? 'n/a')} · ${r.fillPx !== null ? `fill $${esc(r.fillPx)}` : 'not filled'} · ${explorerLink(r.explorerUrl, explorerRef(r.txHash, r.explorerUrl))}`
          : r.paper
            ? `PAPER ONLY ${esc(r.paper.side)} @ ${esc(r.paper.priceCents)}c (no real bet)`
            : r.ton
              ? `TON link ready · ${r.ton.dmDelivered ? 'sent to your DM' : 'not sent to DM'}`
              : 'Telegram only';
        return `<div class="item-card ${r.status === 'PROTECTION_FAILED' || r.status === 'PROTECTION_FAILED_CLOSED' ? 'alert' : ''}">
          <div class="item-card-header">
            <span>${esc(r.status)} · ${esc(r.sideLabel)} ${r.notionalUsd ? `$${esc(r.notionalUsd)} ` : ''}${esc(r.coin)}${r.demoSignal ? ' <span class="tag tag-demo">DEMO</span>' : ''}</span>
            <span>${esc(new Date(r.timestamp).toLocaleTimeString())}</span>
          </div>
          <div class="card-meta">${hlLine}</div>
          ${r.ton ? `<div class="card-meta">${tonLinks(r.ton.tonkeeperUrl, r.ton.tonUri)}</div>` : ''}
          <div class="card-meta">${esc(telegramStatusLine(r.telegram, r.telegramChatTitle))}</div>
          ${r.warnings.length ? `<div class="card-meta warn">${esc(r.warnings.join(' | '))}</div>` : ''}
        </div>`;
      })
      .join('')
  );
}

function renderGuardian(): void {
  const open = guardianAlerts.filter((a) => !a.resolved);
  const count = $('guardian-count');
  const g = (health?.integrations as Record<string, Record<string, unknown>> | undefined)?.guardian;
  if (count) count.textContent = g ? (g.enabled ? `ON · ${open.length} open` : 'OFF (no account)') : '';
  setHtml(
    'guardian',
    guardianAlerts.length
      ? guardianAlerts
          .slice(0, 4)
          .map((a) => `<div class="item-card ${a.resolved ? '' : 'alert'}"><div class="item-card-header"><span>${esc(a.severity)} ${esc(a.kind)}</span><span>${a.resolved ? 'handled' : 'open'}</span></div><div>${esc(a.hudLine)}</div></div>`)
          .join('')
      : `<div class="item-card muted">No alerts. The server polls your Hyperliquid testnet positions and pushes liquidation / PnL alerts here and to the glasses.</div>`
  );
}

function yesNo(v: unknown, yes = 'yes', no = 'no'): string {
  return v ? `<span class="ok">${yes}</span>` : `<span class="err">${no}</span>`;
}

function renderHealth(): void {
  if (!health) {
    setHtml('health', `<div class="item-card err">Backend unreachable${API_BASE ? ` at ${esc(API_BASE)}` : ''}: ${esc(healthError ?? 'no response')}. Nothing can be executed.</div>`);
    renderPills(lastSnap);
    return;
  }
  const i = (health.integrations ?? {}) as Record<string, Record<string, unknown>>;
  const tg = i.telegram ?? {};
  const hl = i.hyperliquid ?? {};
  const pm = i.polymarket ?? {};
  const stt = i.stt ?? {};
  const ton = i.ton ?? {};
  const guardian = i.guardian ?? {};
  const limits = (health.limits ?? {}) as { effective?: Record<string, number>; orderProtection?: Record<string, number> };
  const eff = limits.effective ?? {};
  const prot = limits.orderProtection ?? {};
  const rows: Array<[string, string]> = [
    [
      'Telegram bot',
      tg.configured
        ? `${yesNo(tg.live, 'polling live', String(tg.state ?? 'not live'))}${tg.botUsername ? ` @${esc(tg.botUsername)}` : ''}${tg.canReadAllGroupMessages === false ? ' <span class="warn">privacy mode ON: bot cannot read group messages</span>' : ''} · following ${esc((tg.followedChatIds as unknown[] | undefined)?.length ?? 0)} chat(s)${tg.lastError ? ` <span class="err">${esc(tg.lastError)}</span>` : ''}`
        : '<span class="err">not configured (TELEGRAM_BOT_TOKEN)</span>',
    ],
    [
      'Hyperliquid testnet',
      `trading ${yesNo(hl.tradingConfigured, 'configured', 'NOT configured')} · account ${hl.accountAddress ? esc(String(hl.accountAddress).slice(0, 10)) + '...' : '<span class="err">none</span>'} · market data ${yesNo(hl.marketDataLive, 'live', 'stale')}${hl.lastError ? ` <span class="err">${esc(hl.lastError)}</span>` : ''}`,
    ],
    ['Polymarket odds', `${yesNo(pm.live, 'live', 'not live')} (read-only; trades are paper)${pm.lastError ? ` <span class="err">${esc(pm.lastError)}</span>` : ''}`],
    ['Speech-to-text', stt.configured ? `<span class="ok">${esc((stt.engines as string[] | undefined)?.join(', '))}</span>` : '<span class="err">not configured (GROQ_API_KEY)</span>'],
    ['TON payments', ton.recipientConfigured ? '<span class="ok">recipient configured</span>' : '<span class="warn">no default recipient</span>'],
    ['Guardian', guardian.enabled ? `<span class="ok">polling every ${esc(Math.round(Number(guardian.pollMs ?? 0) / 1000))}s</span>` : '<span class="warn">off (no account)</span>'],
    [
      'Limits',
      `max $${esc(eff.maxNotionalUsd)} · ${esc(eff.maxLeverage)}x · ${esc(eff.maxSlippageBps)} bps · auto TP +${esc(prot.takeProfitPct)}% / SL -${esc(prot.stopLossPct)}%`,
    ],
  ];
  setHtml('health', rows.map(([k, v]) => `<div class="health-row"><span>${esc(k)}</span><span>${v}</span></div>`).join(''));
  renderPills(lastSnap);
  renderGuardian();
}

function renderPairing(): void {
  const mode = $('pair-mode');
  if (mode) mode.textContent = `mode: ${pairingMode}`;
  setHtml(
    'pair-status',
    pairing.paired
      ? `<div class="item-card-header"><span>PAIRED ${pairing.demo ? '<span class="tag tag-demo">DEMO</span>' : ''}</span><span>${esc(pairing.code)}</span></div>
         <div class="card-meta">${esc(pairing.telegramHandle)} · ${esc(pairing.telegramChatTitle)}${pairing.hlTestnetAgentAddress ? ` · HL agent ${esc(pairing.hlTestnetAgentAddress.slice(0, 10))}...` : ''}</div>`
      : `<div class="item-card-header"><span>NOT PAIRED</span><span></span></div><div class="card-meta">${
          pairingMode === 'DEMO_BYPASS'
            ? 'DEMO mode (no Telegram bot): enter the code printed in the server console.'
            : 'The safety gate blocks every action until a Telegram code is verified on this device.'
        }</div>`
  );
  renderPills(lastSnap);
}

/* ---------------------------------- data ---------------------------------- */

async function applyPairing(p: PairingSession | undefined | null): Promise<void> {
  if (!p) return;
  // The server's session belongs to the device that paired (it holds the token). Anywhere else the
  // glasses show NOT PAIRED, matching what the server's safety gate will decide.
  if (!p.paired) api.clearSession();
  pairing = p.paired && !api.hasSession() ? { ...p, paired: false } : p;
  renderPairing();
  await hud.updatePairing(p);
}

async function applyDigest(d: unknown): Promise<void> {
  const digest = d as DigestView | null;
  if (digest && typeof digest.totalCount === 'number' && Array.isArray(digest.chats)) await hud.setDigest(digest);
}

async function applySignals(list: HydratedSignal[]): Promise<void> {
  // Oldest first, so the newest ends up on top (and on screen when the wearer is idle).
  for (const h of [...list].reverse()) await hud.pushSignal(h);
}

async function loadSignals(): Promise<boolean> {
  const r = await api.signals(false);
  if (!r.ok || !r.data) return false;
  const d = r.data as { signals?: HydratedSignal[]; pairing?: PairingSession; executions?: ExecutionReceipt[]; digest?: unknown };
  if (Array.isArray(d.signals)) await applySignals(d.signals);
  await applyPairing(d.pairing);
  await applyDigest(d.digest);
  if (Array.isArray(d.executions)) {
    for (const e of [...d.executions].reverse()) upsertReceipt(e);
  }
  return true;
}

async function loadHealth(probe = false): Promise<void> {
  const r = await api.health(probe);
  if (r.ok && r.data) {
    health = r.data;
    healthError = null;
    pairingMode = String(health.pairingMode ?? 'UNKNOWN');
    await applyPairing(health.pairing as PairingSession | undefined);
  } else {
    health = null;
    healthError = `${r.error}: ${r.message}`;
  }
  renderHealth();
}

async function loadGuardian(): Promise<void> {
  const r = await api.guardian();
  if (!r.ok || !r.data) return;
  const alerts = ((r.data as { alerts?: HudGuardianAlert[] }).alerts ?? []).slice(0, 20);
  guardianAlerts = alerts;
  renderGuardian();
  const fresh = Date.now() - 10 * 60_000;
  for (const a of [...alerts].reverse()) if (!a.resolved && a.at >= fresh) await hud.pushGuardianAlert(a);
}

function onStreamEvent(event: string, data: unknown): void {
  switch (event) {
    case 'hello':
      // (Re)connected: resync anything missed while the stream was down.
      void loadSignals();
      break;
    case 'signal':
      void hud.pushSignal(data as HydratedSignal);
      break;
    case 'digest':
      void applyDigest(data);
      break;
    case 'execution':
      upsertReceipt(data as ExecutionReceipt);
      break;
    case 'pairing':
      // Someone may have paired another device: re-check that our token is still the valid one.
      void (api.hasSession() ? api.getPair() : Promise.resolve(null)).then(() => applyPairing(data as PairingSession));
      break;
    case 'guardian': {
      const a = data as HudGuardianAlert;
      guardianAlerts = [a, ...guardianAlerts.filter((x) => x.alertId !== a.alertId)].slice(0, 20);
      renderGuardian();
      void hud.pushGuardianAlert(a);
      break;
    }
    case 'position_closed':
      void loadGuardian();
      break;
    default:
      break;
  }
}

/* --------------------------------- events --------------------------------- */

function bindStaticEvents(): void {
  const gesture = (id: string, g: Parameters<InteractiveBrowserBridge['emitGesture']>[0]) =>
    $(id)?.addEventListener('click', () => bridge.emitGesture(g, EventSourceType.TOUCH_EVENT_FROM_RING));
  gesture('btn-tap', 'TAP');
  gesture('btn-double-tap', 'DOUBLE_TAP');
  gesture('btn-swipe-down', 'SWIPE_DOWN');
  gesture('btn-swipe-up', 'SWIPE_UP');
  $('btn-voice-hold')?.addEventListener('click', () => {
    bridge.emitGesture(lastSnap?.micActive ? 'HOLD_RELEASE' : 'HOLD_START', EventSourceType.TOUCH_EVENT_FROM_GLASSES_R);
  });
  $('btn-digest')?.addEventListener('click', () => bridge.emitMenuClick(5));

  const runTyped = (text: string) => {
    const t = text.trim();
    if (t.length >= 2) void hud.applyVoiceTranscript(t, 'TYPED');
  };
  $('btn-typed')?.addEventListener('click', () => runTyped(($('typed-input') as HTMLInputElement | null)?.value ?? ''));
  $('typed-input')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') runTyped((e.target as HTMLInputElement).value);
  });

  $('btn-health')?.addEventListener('click', () => void loadHealth(true));

  $('btn-pair')?.addEventListener('click', async () => {
    const code = (($('pair-input') as HTMLInputElement | null)?.value ?? '').trim();
    flash('pair-msg', 'Verifying...');
    const r = await api.pair(code);
    if (r.ok && r.data) {
      await applyPairing((r.data as { pairing?: PairingSession }).pairing);
      const warning = (r.data as { warning?: string }).warning;
      flash('pair-msg', warning ? `Paired (DEMO): ${warning}` : `Paired as ${pairing.telegramHandle}`, warning ? 'muted' : 'ok');
    } else {
      flash('pair-msg', `Pairing failed: ${r.error}${r.message ? ` - ${r.message}` : ''}`, 'err');
    }
  });
  $('btn-unpair')?.addEventListener('click', async () => {
    const r = await api.unpair();
    if (r.ok && r.data) {
      await applyPairing((r.data as { pairing?: PairingSession }).pairing);
      flash('pair-msg', 'Unpaired.');
    } else {
      flash('pair-msg', `Unpair failed: ${r.error}`, 'err');
    }
  });

  $('btn-inject')?.addEventListener('click', async () => {
    const rawText = (($('inj-text') as HTMLTextAreaElement | null)?.value ?? '').trim();
    const senderHandle = (($('inj-sender') as HTMLInputElement | null)?.value ?? '').trim() || undefined;
    const chatTitle = (($('inj-chat') as HTMLInputElement | null)?.value ?? '').trim() || undefined;
    if (rawText.length < 2) {
      flash('inj-msg', 'Type a message first.', 'err');
      return;
    }
    flash('inj-msg', 'Sending through the server pipeline...');
    const r = await api.inject({ rawText, senderHandle, chatTitle });
    if (r.ok && r.data) {
      const h = (r.data as { hydrated?: HydratedSignal }).hydrated;
      if (h) await hud.pushSignal(h);
      flash('inj-msg', 'Injected (MANUAL). It will not be replied to in Telegram.', 'ok');
    } else {
      flash('inj-msg', `Inject failed: ${r.error}${r.message ? ` - ${r.message}` : ''}`, 'err');
    }
  });

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const typed = target.closest<HTMLElement>('[data-typed]');
    if (typed) {
      runTyped(typed.dataset.typed ?? '');
      return;
    }
    const inj = target.closest<HTMLElement>('[data-inj]');
    if (inj) {
      const ta = $('inj-text') as HTMLTextAreaElement | null;
      if (ta) ta.value = inj.dataset.inj ?? '';
      return;
    }
    if (target.closest('a')) return;
    const card = target.closest<HTMLElement>('[data-signal-key]');
    if (card?.dataset.signalKey) void hud.focusSignal(card.dataset.signalKey);
  });
}

/* -------------------------------- bootstrap ------------------------------- */

async function bootstrap(): Promise<void> {
  renderShell();
  renderReceipts();
  renderPairing();
  renderGuardian();
  await hud.init();
  // Drop a stored session token the server no longer knows (e.g. after a server restart).
  if (api.hasSession()) await api.getPair();
  await Promise.all([loadHealth(), loadSignals().catch(() => false)]);
  await loadGuardian();
  connectRealtime({
    base: API_BASE,
    onEvent: onStreamEvent,
    onStatus: (s) => {
      realtime = s;
      void hud.setLinkStatus(s);
      renderPills(lastSnap);
    },
    poll: loadSignals,
  });
  setInterval(() => void loadHealth(), 20_000);
}

void bootstrap();
