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
  HUD_MENU_ITEMS,
  WALLET_REFRESH_MS,
  clockLabel,
  explorerRef,
  signalKeyOf,
  type CloseOutcome,
  type DigestView,
  type GlintHudPhase,
  type HudGuardianAlert,
  type HudSnapshot,
} from './hud/glint_hud.ts';
import {
  connectRealtime,
  createGlintApi,
  toAskOutcome,
  toCloseOutcome,
  toExecuteOutcome,
  toPreviewOutcome,
  toPriceAlertListOutcome,
  toPriceAlertOutcome,
  toThreadOutcome,
  toTranscribeOutcome,
  toWalletOutcome,
  type RealtimeStatus,
} from './hud/glint_api.ts';
import { G2_DISPLAY, generateSparklineRawData, sanitizeForG2Font } from './hud/pretext_layout.ts';
import { secondOpinionForSignal } from './domain/second_opinion.ts';
import { LIQ_METER } from './domain/wallet_view.ts';
import { isHlTestnetExplorerUrl } from './miniapp/api_types.ts';
import type { ExecutionReceipt, HydratedSignal, PairingSession, SafetyCheckItem, SmartDraft } from './types/glint.ts';
import type {
  AskAnswer,
  AssistSource,
  OpinionFactor,
  PriceAlert,
  PriceAlertEvent,
  RecordSizing,
  SecondOpinion,
  ThreadAssist,
  WalletPosition,
  WalletView,
} from './types/glint_plus.ts';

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
let digest: DigestView | null = null;

/** Wallet section: the console reads GET /api/wallet itself (the HUD only keeps a wallet while its frame is open). */
let walletView: WalletView | null = null;
let walletFailure: { error: string; message: string } | null = null;
let walletLoading = false;
const WALLET_SECTION_REFRESH_MS = 30_000;

/** Price alerts as the server lists them (GET /api/alerts, then the `alerts` stream event). */
let priceAlerts: PriceAlert[] = [];
let priceAlertsFailure: string | null = null;

/** Last failed question / thread summary, kept after the glasses left the notice frame. */
let askFailure: { question: string; code: string; message: string } | null = null;
let threadFailure: { code: string; message: string } | null = null;

/** Second opinion the server returned with the last safety preview (for the draft's own direction). */
let gateOpinion: { signalId: string; opinion: SecondOpinion | null } | null = null;

/** Signal cards whose second opinion detail is open (the feed is re-rendered on every price update). */
const openOpinionKeys = new Set<string>();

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
  if (h.source === 'MANUAL_INJECT') return '<span class="tag tag--manual signal__tag">Manual</span>';
  if (h.demo || h.source === 'DEMO_SEED') return '<span class="tag tag--demo signal__tag">Demo</span>';
  return '<span class="tag signal__tag">Telegram</span>';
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

function flashHtml(id: string, html: string, kind: 'ok' | 'err' | 'muted' = 'muted'): void {
  const el = $(id);
  if (!el) return;
  el.className = `form-msg ${kind}`;
  el.innerHTML = html;
}

const SESSION_CODES = new Set(['SESSION_REQUIRED', 'SESSION_INVALID']);

/**
 * A refusal from the server, as HTML: its own message and code. For an unpaired device the plain
 * instruction comes first, because the server's sentence is written for API clients.
 */
function refusalHtml(code: string, message: string): string {
  const said = `${esc(message || 'No reason given.')} <code>${esc(code)}</code>`;
  return SESSION_CODES.has(code)
    ? `This device is not paired. Pair it in <a href="#pair-title">4 Pairing</a>. <span class="muted">The server said: ${said}</span>`
    : said;
}

/** Formats a USD price for the companion (mono, thousands separators, no trailing noise). */
function usd(v: number | null | undefined, digits?: number): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return 'n/a';
  const n = Number(v);
  const d = digits ?? (Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : 4);
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d })}`;
}

/** A dollar amount with cents ("$312.40"), for balances. */
function dollars(v: number): string {
  return `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function signedPct(v: number): string {
  const s = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${s}${Math.abs(v).toFixed(1)}%`;
}

function signedUsd(v: number): string {
  const s = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${s}${usd(Math.abs(v), 2)}`;
}

/** Sentence-case label for a HUD input source ("R1 RING" -> "Ring"). */
function inputLabel(raw: string): string {
  const known: Record<string, string> = {
    'R1 RING': 'Ring',
    'TEMPLE R': 'Right temple',
    'TEMPLE L': 'Left temple',
    'G2 MIC (SELF)': 'Glasses mic',
    'G2 OS MENU': 'Glasses menu',
  };
  if (known[raw]) return known[raw];
  const s = raw.toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/* ----------------------------------- HUD ---------------------------------- */

const hud = new GlintHudController({
  bridge,
  signals: [],
  pairing,
  callbacks: {
    onStateChange: (snap) => {
      lastSnap = snap;
      trackAssistNotices(snap);
      renderHudTwin(snap);
    },
    onPreview: async (req) => {
      const r = await api.preview(req);
      // The preview also carries the second opinion for the direction this draft trades.
      const opinion = (r.data as { secondOpinion?: SecondOpinion | null } | null)?.secondOpinion;
      gateOpinion = r.ok && opinion !== undefined ? { signalId: req.signalId, opinion } : null;
      return toPreviewOutcome(r);
    },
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
    // The signal on screen (null when voice is used without one) is not needed for transcription.
    onTranscribePcm: async (chunks, _hydrated) => toTranscribeOutcome(await api.transcribe(chunks)),
    onWallet: async () => toWalletOutcome(await api.wallet()),
    onAsk: async (question, focusSignalId) => toAskOutcome(await api.ask(question, focusSignalId)),
    onThreadAssist: async (signalId) => toThreadOutcome(await api.threadAssist(signalId)),
    onCreatePriceAlert: async (text, focusSignalId) => toPriceAlertOutcome(await api.createAlert(text, focusSignalId)),
  },
});

/* --------------------------------- rendering ------------------------------- */

const WORDMARK = `
  <svg class="wordmark__mark" viewBox="0 0 22 14" aria-hidden="true">
    <rect x="0.75" y="0.75" width="20.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.5" />
    <rect x="12.5" y="4" width="5.5" height="6" class="wordmark__pixel" />
  </svg>
  <span class="wordmark__name">Glint</span>`;

/** Gesture notation, as on the landing page: the ring's touch strip, the contact point (orange dot) and the motion. */
const STRIP = '<rect x="3" y="14" width="74" height="20" rx="10" class="g-strip" />';
const GLYPHS: Record<string, string> = {
  tap: `${STRIP}<circle cx="40" cy="24" r="8.5" class="g-ring" /><circle cx="40" cy="24" r="3.6" class="g-dot" />`,
  double: `${STRIP}<circle cx="40" cy="24" r="8.5" class="g-ring" /><circle cx="40" cy="24" r="13" class="g-ring" /><circle cx="40" cy="24" r="3.6" class="g-dot" />`,
  next: `${STRIP}<circle cx="20" cy="24" r="3.6" class="g-dot" /><path d="M27 24 H59 M54 19.5 L59.5 24 L54 28.5" class="g-ring" />`,
  prev: `${STRIP}<circle cx="60" cy="24" r="3.6" class="g-dot" /><path d="M53 24 H21 M26 19.5 L20.5 24 L26 28.5" class="g-ring" />`,
  hold: `${STRIP}<circle cx="40" cy="24" r="10" class="g-ring g-ring--dash" /><path d="M40 14 V8" class="g-ring" /><circle cx="40" cy="24" r="3.6" class="g-dot" />`,
};

function padButton(
  id: string,
  glyph: string,
  n: string,
  label: string,
  sub: string,
  opts: { subId?: string; cls?: string; pressed?: boolean } = {}
): string {
  const svg = GLYPHS[glyph];
  return `<button type="button" class="pad__btn ${opts.cls ?? ''}${svg ? '' : ' pad__btn--text'}" id="${id}"${opts.pressed !== undefined ? ` aria-pressed="${opts.pressed}"` : ''}>
    ${svg ? `<svg class="pad__glyph" viewBox="0 0 80 48" aria-hidden="true">${svg}</svg>` : ''}
    <span class="pad__name"><span class="pad__n" aria-hidden="true">${n}</span>${label}</span>
    <span class="pad__sub"${opts.subId ? ` id="${opts.subId}"` : ''}>${sub}</span>
  </button>`;
}

/** Section head: orange number, condensed title, optional meta on the right. */
function head(n: string, title: string, id: string, meta = ''): string {
  return `<div class="head">
    <h2 class="head__title" id="${id}"><span class="head__n">${n}</span>${title}</h2>
    ${meta}
  </div>`;
}

/** The five frames of the main flow, named as on the landing page (Detail A, A.1 to A.5). */
const FLOW_STEPS = ['Glance', 'Drafts', 'Check', 'Undo', 'Result'];

/** The glasses menu (the OS menu of the Even app): the same 5 items, ids and order as on the glasses. */
const MENU_ITEMS = HUD_MENU_ITEMS.map((m) => ({ item: m.itemID, label: m.itemName }));

const ASK_EXAMPLES = ['How is my ETH?', 'What did I miss?', 'Is this caller any good?'];
const ALERT_COINS = ['ETH', 'SOL', 'BTC', 'TON'] as const;

const ARROW_BACK = '<svg class="btn__arw" viewBox="0 0 14 10" aria-hidden="true"><path d="M14 5 H2 M6 1 L1.5 5 L6 9" /></svg>';

function renderShell(): void {
  const root = $('app');
  if (!root) return;
  const native = bridge.isNativeEvenWebView;
  root.innerHTML = `
    <a class="skip-link" href="#main">Skip to content</a>
    <header class="nav">
      <div class="nav__inner">
        <div class="nav__brand">
          <a class="wordmark" href="/landing/">${WORDMARK}</a>
          <span class="wordmark__doc">Glasses console</span>
        </div>
        <div class="nav__status" id="pills" role="status" aria-label="Connection status"></div>
        <a class="btn btn--ghost btn--sm nav__manual" href="/landing/">${ARROW_BACK}<span class="nav__manual-long">Operating manual</span><span class="nav__manual-short">Manual</span></a>
      </div>
    </header>

    <main class="page" id="main">
      <section class="console" aria-labelledby="console-title">
        <div class="console__guides" aria-hidden="true">${'<span></span>'.repeat(12)}</div>
        <span class="crop crop--tl" aria-hidden="true"></span>
        <span class="crop crop--tr" aria-hidden="true"></span>
        <div class="console__kicker">
          <h1 id="console-title">Glasses console</h1>
          <p>${native ? 'Even G2, live display' : 'Browser copy of the G2 display'}<span class="console__sep" aria-hidden="true"> · </span><span class="console__note">Testnet and paper trades only</span></p>
        </div>

        <div class="console__grid">
          <figure class="stage" aria-labelledby="display-title">
            ${head('1', 'Display', 'display-title', '<p class="head__meta phase"><span class="label">Frame</span><span class="phase__name" id="phase-label"></span></p>')}
            <div class="plate">
              <p class="plate__label">Detail A<span aria-hidden="true"> · </span>${native ? 'display on the glasses, live' : 'display area, live'}</p>
              <div class="plate__row">
                <div class="g2" role="img" aria-label="Glasses display" aria-describedby="g2-text">
                  <div class="g2__screen" aria-hidden="true">
                    <div class="g2__hdr" id="g2-hdr"></div>
                    <canvas id="g2-spk-canvas" class="g2__spk" width="${G2_DISPLAY.SPARKLINE_WIDTH}" height="${G2_DISPLAY.SPARKLINE_HEIGHT}"></canvas>
                    <div class="g2__main" id="g2-main"></div>
                    <div class="g2__ftr" id="g2-ftr"></div>
                  </div>
                </div>
                <div class="dim dim--v" aria-hidden="true"><span class="dim__line"></span><span class="dim__t">${G2_DISPLAY.HEIGHT} px</span></div>
              </div>
              <div class="dim dim--h" aria-hidden="true"><span class="dim__line"></span><span class="dim__t">${G2_DISPLAY.WIDTH} px</span></div>
            </div>
            <p class="sr-only" id="g2-text" aria-live="polite"></p>
            <ol class="steps" id="flow-steps" aria-label="Where you are in the flow">
              ${FLOW_STEPS.map((s, i) => `<li><span class="steps__n">A.${i + 1}</span>${s}<span class="steps__bar" aria-hidden="true"></span></li>`).join('')}
            </ol>
            <figcaption class="figcap">
              <span class="figcap__n">Fig. 1</span>
              <span class="figcap__body">
                <span class="figcap__live" id="hud-outcome" aria-live="polite"></span>
                <span class="telemetry" id="telemetry"></span>
              </span>
            </figcaption>
          </figure>

          <section class="controls" aria-labelledby="controls-title">
            ${head('2', 'Controls', 'controls-title', '<p class="head__meta" id="input-src"></p>')}
            <p class="sub-label" id="pad-title"><span class="sub-label__n">2.1</span>Ring and temple gestures</p>
            <div class="pad" role="group" aria-labelledby="pad-title">
              ${padButton('btn-tap', 'tap', 'a', 'Tap', '', { subId: 'tap-sub', cls: 'pad__btn--primary' })}
              ${padButton('btn-double-tap', 'double', 'b', 'Double tap', '', { subId: 'double-sub' })}
              ${padButton('btn-swipe-down', 'next', 'c↓', 'Swipe down', '', { subId: 'down-sub' })}
              ${padButton('btn-swipe-up', 'prev', 'c↑', 'Swipe up', '', { subId: 'up-sub' })}
              ${padButton('btn-voice-hold', 'hold', 'd', 'Hold to talk', 'Click to start', { subId: 'mic-sub', pressed: false })}
            </div>
            <p class="figcap figcap--sm"><span class="figcap__n">Fig. 2</span><span class="figcap__body">Gesture notation from the manual: the orange dot is the contact point on the ring's touch strip. The line under each gesture says what it does in the frame on the display.</span></p>
            <p class="form-msg" id="mic-status"></p>
          </section>

          <section class="panel" aria-labelledby="panel-title">
            <h3 class="sr-only" id="panel-title">Controls, continued</h3>
            <div class="panel__col">
              <p class="sub-label" id="menu-title"><span class="sub-label__n">2.2</span>Glasses menu</p>
              <div class="pad pad--menu" role="group" aria-labelledby="menu-title">
                ${MENU_ITEMS.map((m) => padButton(`btn-menu-${m.item}`, '', String(m.item), m.label, '', { subId: `menu-sub-${m.item}`, cls: 'pad__btn--menu' })).join('')}
              </div>
              <p class="hint">The five items of the menu on the glasses, in the same order. Everything else is a gesture in 2.1.</p>
            </div>

            <div class="panel__col">
              <label class="sub-label" for="typed-input"><span class="sub-label__n">2.3</span>Type a command or a question</label>
              <div class="field">
                <span class="field__prompt" aria-hidden="true">&gt;</span>
                <input type="text" id="typed-input" class="input input--cmd" maxlength="200" autocomplete="off" spellcheck="false" placeholder="long eth 100" aria-describedby="typed-hint" />
                <button type="button" class="btn btn--primary" id="btn-typed">Send</button>
              </div>
              <p class="form-msg" id="typed-msg" aria-live="polite"></p>
              <p class="hint" id="typed-hint">Takes what you would say: a trade or reply command, a question, or a price alert. It is marked as typed on the glasses. Orders and replies still wait for your tap.</p>
              <div class="suggestions" role="group" aria-label="Examples">
                <span class="label" aria-hidden="true">Try</span>
                ${['Long ETH 100', 'Close half', 'Bet 100 Yes', 'Reply Watching resistance first', 'How is my ETH?', 'Tell me when ETH hits 1700']
                  .map((t) => `<button type="button" class="suggestion" data-typed="${esc(t)}">${esc(t)}</button>`)
                  .join('')}
              </div>
            </div>

            <div class="panel__col">
              <p class="sub-label" id="busy-title"><span class="sub-label__n">2.4</span>Busy mode</p>
              <div id="busy" aria-live="polite"></div>
              <div class="actions" role="group" aria-labelledby="busy-title">
                <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-30">Busy for 30 min</button>
                <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-on">Busy until I turn it off</button>
                <button type="button" class="btn btn--ghost btn--sm" id="btn-busy-off">End busy mode</button>
              </div>
              <p class="hint">Only near-liquidation and stop alerts interrupt. Signals and other alerts are held and listed when it ends.</p>
            </div>
          </section>
        </div>
      </section>

      <section class="services" aria-labelledby="systems-title">
        <h2 class="sr-only" id="systems-title">Connected services</h2>
        <div id="health"></div>
      </section>

      <div class="workspace">
        <section class="sec" aria-labelledby="signals-title">
          ${head('3', 'Signals', 'signals-title', '<p class="head__meta" id="feed-count"></p>')}
          <div class="feed" id="feed"></div>

          <details class="disclosure inject">
            <summary><span class="disclosure__n">3.1</span>Add a test message</summary>
            <div class="inject__body">
              <p class="hint">Runs through the real server pipeline with live prices. It is marked Manual and never gets a Telegram reply.</p>
              <div>
                <label class="field-label" for="inj-text">Message</label>
                <textarea id="inj-text" class="input" rows="2" maxlength="1000" placeholder="ETH breaking out, going long now"></textarea>
              </div>
              <div class="suggestions" role="group" aria-label="Example messages">
                <span class="label" aria-hidden="true">Try</span>
                ${[
                  'ETH breaking out of the range, going long now',
                  'SOL looks weak here, shorting the bounce',
                  'BTC rejected at the highs, hedging short urgently',
                  'Can you settle 15 USDT for the audit invoice?',
                ]
                  .map((t) => `<button type="button" class="suggestion" data-inj="${esc(t)}" title="${esc(t)}">${esc(t.length > 30 ? `${t.slice(0, 28)}…` : t)}</button>`)
                  .join('')}
              </div>
              <div class="inject__row">
                <div>
                  <label class="field-label" for="inj-sender">Sender <span class="field-label__opt">optional</span></label>
                  <input type="text" id="inj-sender" class="input" maxlength="40" placeholder="@handle" />
                </div>
                <div>
                  <label class="field-label" for="inj-chat">Chat name <span class="field-label__opt">optional</span></label>
                  <input type="text" id="inj-chat" class="input" maxlength="40" placeholder="Alpha Desk" />
                </div>
                <button type="button" class="btn btn--primary" id="btn-inject">Add message</button>
              </div>
              <p class="form-msg" id="inj-msg" aria-live="polite"></p>
            </div>
          </details>
        </section>

        <div class="side">
          <section class="sec" aria-labelledby="pair-title">
            ${head('4', 'Pairing', 'pair-title', '<p class="head__meta" id="pair-mode"></p>')}
            <div class="pair-state" id="pair-status"></div>
            <div class="pair-form" id="pair-form">
              <label class="field-label" for="pair-input">Pairing code</label>
              <div class="field">
                <input type="text" id="pair-input" class="input input--code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123-456" aria-describedby="pair-msg" />
                <button type="button" class="btn btn--primary" id="btn-pair">Pair</button>
              </div>
            </div>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-unpair" hidden>Unpair this device</button>
            <p class="form-msg" id="pair-msg" aria-live="polite">Send /pair to the Glint bot in Telegram, or open the Glint Mini App, to get a code.</p>
          </section>

          <section class="sec" aria-labelledby="safety-title">
            ${head('5', 'Safety checks', 'safety-title', '<p class="head__meta" id="safety-src"></p>')}
            <div id="safety" aria-live="polite"></div>
          </section>
        </div>
      </div>

      <section class="sec sec--wide" aria-labelledby="wallet-title">
        ${head('6', 'Wallet', 'wallet-title', '<p class="head__meta" id="wallet-meta"></p>')}
        <p class="note-line">Read only. The same view opens on the glasses from the menu, or by saying "wallet".</p>
        <div id="wallet"></div>
        <div class="actions">
          <button type="button" class="btn btn--ghost btn--sm" id="btn-wallet-refresh">Refresh</button>
          <button type="button" class="btn btn--ghost btn--sm" id="btn-wallet-show">Show on glasses</button>
          <p class="form-msg" id="wallet-msg" aria-live="polite"></p>
        </div>
      </section>

      <div class="activity">
        <section class="sec" aria-labelledby="ask-title">
          ${head('7', 'Ask Glint', 'ask-title')}
          <p class="note-line">The assistant can only read data. It can never place an order.</p>
          <div class="suggestions suggestions--lead" role="group" aria-label="Example questions">
            <span class="label" aria-hidden="true">Ask</span>
            ${ASK_EXAMPLES.map((q) => `<button type="button" class="suggestion" data-ask="${esc(q)}">${esc(q)}</button>`).join('')}
          </div>
          <p class="form-msg" id="ask-msg" aria-live="polite"></p>
          <div id="ask-answer" class="ask__answer" aria-live="polite"></div>

          <div class="subsec">
            <p class="sub-label" id="thread-title"><span class="sub-label__n">7.1</span>Thread summary</p>
            <div id="thread" aria-live="polite"></div>
            <div class="actions">
              <button type="button" class="btn btn--ghost btn--sm" id="btn-thread">Summarize this chat</button>
              <p class="form-msg" id="thread-msg" aria-live="polite"></p>
            </div>
          </div>
        </section>

        <section class="sec" aria-labelledby="price-title">
          ${head('8', 'Price alerts', 'price-title', '<p class="head__meta"><span class="count" id="price-count"></span><span id="price-meta"></span></p>')}
          <p class="note-line">The server watches the price and interrupts the glasses when a level is crossed. By voice: “tell me when ETH hits 1700”.</p>
          <div id="price-alerts"></div>

          <div class="subsec">
            <p class="sub-label" id="alert-form-title"><span class="sub-label__n">8.1</span>Set an alert</p>
            <div class="alert-form" role="group" aria-labelledby="alert-form-title">
              <div>
                <label class="field-label" for="alert-coin">Coin</label>
                <select id="alert-coin" class="input">${ALERT_COINS.map((c) => `<option value="${c}">${c}</option>`).join('')}</select>
              </div>
              <div>
                <label class="field-label" for="alert-cond">When it</label>
                <select id="alert-cond" class="input">
                  <option value="above">goes above</option>
                  <option value="below">drops below</option>
                  <option value="hits">hits</option>
                </select>
              </div>
              <div>
                <label class="field-label" for="alert-price">Price, USD</label>
                <input type="text" id="alert-price" class="input mono" inputmode="decimal" autocomplete="off" maxlength="14" placeholder="1700" aria-describedby="alert-msg" />
              </div>
              <button type="button" class="btn btn--primary" id="btn-alert-create">Set alert</button>
            </div>
            <p class="form-msg" id="alert-msg" aria-live="polite"></p>
          </div>
        </section>
      </div>

      <section class="sec sec--wide" aria-labelledby="receipts-title">
        ${head('9', 'Receipts', 'receipts-title', '<p class="head__meta"><span class="count" id="receipt-count"></span></p>')}
        <p class="note-line">Every receipt comes from the server. Nothing here is simulated.</p>
        <div id="receipts"></div>
      </section>

      <div class="activity">
        <section class="sec" aria-labelledby="guardian-title">
          ${head('10', 'Position alerts', 'guardian-title', '<p class="head__meta"><span class="count" id="guardian-open"></span><span id="guardian-count"></span></p>')}
          <p class="note-line">The server watches your Hyperliquid testnet positions and sends alerts here and to the glasses.</p>
          <div id="guardian"></div>
        </section>
        <section class="sec" aria-labelledby="digest-title">
          ${head('11', 'Digest', 'digest-title', '<p class="head__meta"><span class="count" id="digest-count"></span></p>')}
          <p class="note-line">Chatter that was kept off the glasses. Choose Digest in the glasses menu (2.2) to see it there.</p>
          <div id="digest"></div>
        </section>
      </div>
    </main>

    <footer class="footer page">
      <div class="footer__inner">
        <svg class="reg" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="4.5" /><path d="M8 0.5 V15.5 M0.5 8 H15.5" /></svg>
        <span>Glint glasses console. Orders go to Hyperliquid testnet; Polymarket actions are paper trades. No real money moves.</span>
        <a href="/landing/#safety">Read 3.0 Safety</a>
      </div>
    </footer>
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
    img.data[p] = Math.round(val * 0.3);
    img.data[p + 1] = Math.round(val * 0.94);
    img.data[p + 2] = Math.round(val * 0.56);
    img.data[p + 3] = val > 0 ? 255 : 0;
  }
  ctx.clearRect(0, 0, w, h);
  ctx.putImageData(img, 0, 0);
}

let lastSparkKey = '';

/** Plain-language name of each HUD frame. */
const PHASE_NAMES: Record<GlintHudPhase, string> = {
  GLANCE_READ: 'Glance',
  INTENT_WRITE: 'Choose a draft',
  VOICE_CAPTURE: 'Listening',
  VOICE_TRANSCRIBING: 'Transcribing',
  SAFETY_GATE: 'Safety check',
  UNDO_COUNTDOWN: 'Undo window',
  EXECUTING: 'Sending',
  RECEIPT_TOAST: 'Result',
  GUARDIAN_ALERT: 'Position alert',
  DIGEST: 'Digest',
  WALLET: 'Wallet',
  ASKING: 'Asking Glint',
  ASK_ANSWER: 'Answer',
  THREAD_LOADING: 'Reading the chat',
  THREAD: 'Thread summary',
  PRICE_ALERT: 'Price alert',
  BUSY: 'Busy mode',
  CATCH_UP: 'While you were busy',
};

/** Which of the five flow steps a frame belongs to (-1 = off the main path). */
const PHASE_STEP: Record<GlintHudPhase, number> = {
  GLANCE_READ: 0,
  INTENT_WRITE: 1,
  VOICE_CAPTURE: 1,
  VOICE_TRANSCRIBING: 1,
  SAFETY_GATE: 2,
  UNDO_COUNTDOWN: 3,
  EXECUTING: 3,
  RECEIPT_TOAST: 4,
  GUARDIAN_ALERT: -1,
  DIGEST: -1,
  WALLET: -1,
  ASKING: -1,
  ASK_ANSWER: -1,
  THREAD_LOADING: -1,
  THREAD: -1,
  PRICE_ALERT: -1,
  BUSY: -1,
  CATCH_UP: -1,
};

/** A notice (alert set, busy mode, a failed question) uses the result frame but is not a result of the main flow. */
function isNoticeFrame(snap: HudSnapshot): boolean {
  return snap.phase === 'RECEIPT_TOAST' && snap.toast?.kind === 'NOTICE';
}

function phaseName(snap: HudSnapshot): string {
  if (isNoticeFrame(snap)) return 'Notice';
  if (snap.phase === 'GLANCE_READ' && snap.signalCount === 0) return 'Waiting';
  return PHASE_NAMES[snap.phase] ?? snap.phase;
}

function phaseStep(snap: HudSnapshot): number {
  return isNoticeFrame(snap) ? -1 : (PHASE_STEP[snap.phase] ?? -1);
}

/** Plain reasons for codes the HUD can veto on that are not one of the nine checks. */
const VETO_NAMES: Record<string, string> = {
  HL_NOT_CONFIGURED: 'Hyperliquid testnet trading is not set up on the server',
  TELEGRAM_REPLY_UNAVAILABLE: 'Telegram replies are not available for this message',
  LOCAL_CHECK_FAILED: 'A safety check failed',
  SERVER_CHECK_FAILED: 'A safety check failed on the server',
};

/** The gate frame's veto code, read from the HUD's own header ("SAFETY VETO | CODE"). */
function gateVeto(snap: HudSnapshot): string | null {
  if (snap.phase !== 'SAFETY_GATE') return null;
  return /^SAFETY VETO \| (.+)$/.exec(snap.headerText)?.[1]?.trim() ?? null;
}

/** What a failed check means, in words. */
const CHECK_FAILURES: Record<string, string> = {
  VENUE_TESTNET_OR_PAPER_ONLY: 'Only testnet, paper trades or wallet links are allowed',
  PAIRING_SESSION_ACTIVE: 'This device is not paired with Telegram',
  MAX_NOTIONAL_CAP: 'The order size is outside the limits',
  MAX_LEVERAGE_CAP: 'The leverage is over the limit',
  PRICE_SANITY_BAND: 'The price is too far from the market',
  SLIPPAGE_GUARD: 'Expected slippage is over the limit',
  PROTECTIVE_TPSL_ATTACHED: 'The stop-loss or take-profit is missing',
  DUPLICATE_REPLAY_GUARD: 'This exact action was already sent for this message',
  TELEGRAM_REPLY_SANITY: 'The reply is too short or too long',
};

function vetoText(code: string): string {
  return VETO_NAMES[code] ?? CHECK_FAILURES[code] ?? code;
}

/**
 * Frames in which the glasses start nothing new: no voice capture, no menu choice, no typed command.
 * Mirrors NO_ACTION_PHASES in src/hud/glint_hud.ts.
 */
const NO_ACTION_FRAMES: ReadonlySet<GlintHudPhase> = new Set([
  'UNDO_COUNTDOWN',
  'EXECUTING',
  'VOICE_TRANSCRIBING',
  'GUARDIAN_ALERT',
  'PRICE_ALERT',
  'ASKING',
  'THREAD_LOADING',
]);

/** Body lines of the display: the wallet frame pages its lines this many at a time. */
const HUD_BODY_LINES = 5;

/** Where "back" leads: the busy frame while busy mode is on, its summary right after, else the feed. */
function backLabel(snap: HudSnapshot): string {
  if (snap.busy.enabled) return 'Back to the busy frame';
  if (snap.held) return 'Back to the summary';
  return 'Back to signals';
}

interface PadHints {
  tap: string;
  double: string;
  down: string;
  up: string;
  /** True when that gesture changes nothing in this frame. */
  idle: { tap: boolean; double: boolean; swipe: boolean };
}

/** What each gesture does in the frame on the display (src/hud/glint_hud.ts: onSingleTap, onDoubleTap, onScroll). */
function padHints(snap: HudSnapshot): PadHints {
  const back = backLabel(snap);
  const none = 'No effect here';
  const h: PadHints = { tap: none, double: back, down: none, up: none, idle: { tap: true, double: false, swipe: true } };
  const tap = (text: string) => {
    h.tap = text;
    h.idle.tap = false;
  };
  const swipe = (down: string, up: string) => {
    h.down = down;
    h.up = up;
    h.idle.swipe = false;
  };
  switch (snap.phase) {
    case 'GLANCE_READ':
      // The first page of the app: the glasses keep double tap for their own exit dialog.
      h.double = 'Not used here. Glasses use it to exit';
      h.idle.double = true;
      if (snap.signalCount > 0) tap('Open the drafts');
      else h.tap = 'No signal to open yet';
      if (snap.signalCount > 1) swipe('Next signal', 'Previous signal');
      else h.down = h.up = snap.signalCount === 1 ? 'Only one signal' : 'No signals yet';
      break;
    case 'INTENT_WRITE':
      tap('Check this draft');
      swipe('Next draft', 'Previous draft');
      break;
    case 'VOICE_CAPTURE':
      tap('Stop and transcribe');
      h.double = 'Cancel the recording';
      break;
    case 'VOICE_TRANSCRIBING':
      h.tap = 'Transcribing';
      h.double = 'Cancel';
      break;
    case 'SAFETY_GATE':
      if (gateVeto(snap)) h.tap = 'Blocked. Nothing to send';
      else tap('Send, with 3 s to undo');
      h.double = gateVeto(snap) ? back : 'Cancel. Nothing is sent';
      break;
    case 'UNDO_COUNTDOWN':
      h.tap = 'Ignored during the countdown';
      h.double = 'Undo. Nothing is sent';
      break;
    case 'EXECUTING':
      h.tap = 'Waiting for the server';
      h.double = 'Too late to undo';
      h.idle.double = true;
      break;
    case 'RECEIPT_TOAST':
      if (snap.toast?.kind === 'RECEIPT' && snap.toast.receipt.status === 'PROTECTION_FAILED') {
        tap('Close the position');
      } else {
        tap(back);
        swipe(back, back);
      }
      break;
    case 'GUARDIAN_ALERT':
      tap('Close the position');
      h.double = 'Dismiss the alert';
      break;
    case 'PRICE_ALERT':
      tap('Dismiss the alert');
      h.double = 'Dismiss the alert';
      break;
    case 'DIGEST':
      tap(back);
      swipe(back, back);
      break;
    case 'WALLET':
      tap(back);
      if ((snap.wallet?.hudLines.length ?? 0) > HUD_BODY_LINES) swipe('Next page', 'Previous page');
      else h.down = h.up = 'One page only';
      break;
    case 'ASKING':
      h.tap = 'Waiting for the answer';
      h.double = 'Cancel the question';
      break;
    case 'ASK_ANSWER':
      tap(back);
      break;
    case 'THREAD_LOADING':
      h.tap = 'Reading the chat';
      h.double = 'Cancel the summary';
      break;
    case 'THREAD':
      tap('Take this reply to the safety check');
      swipe('Next reply', 'Previous reply');
      break;
    case 'BUSY':
      h.tap = 'Ignored in busy mode';
      h.double = 'End busy mode';
      break;
    case 'CATCH_UP': {
      const next = snap.held && snap.held.alerts > 0 ? 'Continue to the held alerts' : 'Continue to signals';
      tap(next);
      h.double = next;
      break;
    }
    default:
      break;
  }
  return h;
}

/** One calm sentence under the display: what is happening now, and honest failure states. */
function outcomeHtml(snap: HudSnapshot): string {
  const t = snap.toast;
  if (t?.kind === 'FAILED') {
    const unknown = t.outcome.kind === 'UNKNOWN';
    return `<span class="tag ${unknown ? 'tag--warn' : 'tag--bad'}">${unknown ? 'Outcome unknown' : 'Not executed'}</span>${esc(t.outcome.message || t.outcome.error)}${
      unknown ? ' Check the receipts before trying again.' : ''
    }`;
  }
  if (t?.kind === 'VOICE_ERROR') return `<span class="tag tag--bad">Voice failed</span>${esc(t.message || t.error)}`;
  if (t?.kind === 'CLOSED') return `<span class="tag">Close sent</span>See the result on the display.`;
  if (t?.kind === 'RECEIPT') {
    const r = t.receipt;
    const bad = r.status === 'PROTECTION_FAILED' || r.status === 'PROTECTION_FAILED_CLOSED';
    return `<span class="tag ${bad ? 'tag--bad' : 'tag--ok'}">${esc(statusLabel(r.status))}</span>${receiptTitle(r)}. The receipt is below.`;
  }
  // A notice sends nothing to an exchange or to Telegram: the server's or the HUD's own sentence.
  if (t?.kind === 'NOTICE' && snap.phase === 'RECEIPT_TOAST') {
    if (t.tone !== 'ERROR') return esc(t.message);
    const code = /: ([A-Z0-9_]+)$/.exec(t.title)?.[1] ?? '';
    return `<span class="tag tag--bad">Not done</span>${
      SESSION_CODES.has(code) ? 'This device is not paired. <a href="#pair-title">Pair it in 4 Pairing</a>' : esc(t.message)
    }`;
  }
  switch (snap.phase) {
    case 'GLANCE_READ':
      return snap.signalCount
        ? `The newest message, with the live price, your position, the odds and a second opinion.${pairing.paired ? '' : ' Pair this device before you can send anything.'}`
        : 'Waiting for a message you can act on. Hold to ask a question; the wallet is in the glasses menu.';
    case 'INTENT_WRITE':
      return 'Swipe to move between drafts. Tap to run the safety checks.';
    case 'VOICE_CAPTURE':
      return 'Listening. Click Hold to talk again to send the audio.';
    case 'VOICE_TRANSCRIBING':
      return 'Turning your words into text.';
    case 'SAFETY_GATE': {
      const veto = gateVeto(snap);
      return veto
        ? `<span class="tag tag--bad">Blocked</span>${esc(vetoText(veto))}. Nothing will be sent. Double tap to go back. <a href="#safety-title">See the checks</a>`
        : 'Tap to send. You get three seconds to undo. <a href="#safety-title">See the checks</a>';
    }
    case 'UNDO_COUNTDOWN':
      return `Sending in <span class="mono">${snap.countdownRemaining}</span> s. Double tap to undo.`;
    case 'EXECUTING':
      return 'Sent to the server. Waiting for the exchange.';
    case 'GUARDIAN_ALERT':
      return 'A position needs attention. Tap to close it, double tap to dismiss.';
    case 'DIGEST':
      return 'Messages kept off the display. Tap to go back.';
    case 'WALLET':
      return `The wallet frame, read again every <span class="mono">${WALLET_REFRESH_MS / 1000}</span> s while it is open. Tap to go back. <a href="#wallet-title">See 6 Wallet</a>`;
    case 'ASKING':
      return 'Glint is reading live data to answer. It cannot place an order. Double tap to cancel.';
    case 'ASK_ANSWER':
      return 'The answer, in up to three lines. Tap to go back. <a href="#ask-title">See 7 Ask Glint</a>';
    case 'THREAD_LOADING':
      return 'Reading the recent messages of this chat. Nothing is sent to Telegram. Double tap to cancel.';
    case 'THREAD':
      return 'Swipe to pick a reply. A tap takes it to the safety checks; nothing is sent before that.';
    case 'PRICE_ALERT':
      return 'A price alert you set has fired. Tap or double tap to dismiss it.';
    case 'BUSY':
      return 'Busy mode. Only urgent position alerts interrupt; everything else is held. Double tap to end it.';
    case 'CATCH_UP':
      return 'What was held while you were busy. Tap to continue.';
    default:
      return '';
  }
}

function renderHudTwin(snap: HudSnapshot): void {
  const hdr = $('g2-hdr');
  const main = $('g2-main');
  const ftr = $('g2-ftr');
  if (hdr) hdr.textContent = snap.headerText;
  if (main) main.textContent = snap.mainText;
  if (ftr) ftr.textContent = snap.footerText;
  const srText = $('g2-text');
  if (srText) srText.textContent = `${snap.headerText}. ${snap.mainText.replace(/\n/g, '. ')}. ${snap.footerText}`;
  const sparkKey = `${snap.activeSignalKey}:${snap.sparklinePoints.join(',')}`;
  if (sparkKey !== lastSparkKey) {
    lastSparkKey = sparkKey;
    drawSparkline(snap.sparklinePoints);
  }

  const lines = snap.mainText.split('\n');
  const maxLinePx = Math.max(0, ...lines.map((l) => getTextWidth(l)));
  const wrap = measureTextWrap(snap.mainText, G2_DISPLAY.CONTENT_WIDTH);
  const dropped = sanitizeForG2Font(snap.mainText).replacedGlyphs.length;
  setHtml(
    'telemetry',
    `<span>Widest line <b>${maxLinePx}/${G2_DISPLAY.CONTENT_WIDTH} px</b></span>
     <span>Lines <b>${wrap.lineCount}</b></span>
     <span>Payload <b>${utf8ByteLength(snap.mainText)}/${G2_DISPLAY.MAX_CREATE_BYTES} B</b></span>
     <span>Unsupported glyphs <b>${dropped}</b></span>`
  );
  const phaseLabel = $('phase-label');
  if (phaseLabel) phaseLabel.textContent = phaseName(snap);
  const step = phaseStep(snap);
  document.querySelectorAll<HTMLElement>('#flow-steps li').forEach((li, i) => {
    if (i === step) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  setHtml('hud-outcome', outcomeHtml(snap));
  const inputSrc = $('input-src');
  if (inputSrc) inputSrc.textContent = `Last input: ${inputLabel(snap.lastInputSourceLabel)}`;

  renderPad(snap);
  const micStatus = $('mic-status');
  if (micStatus) {
    micStatus.textContent = bridge.micError
      ? `Microphone: ${bridge.micError}`
      : bridge.isNativeEvenWebView
        ? 'Voice uses the glasses microphone and server speech-to-text.'
        : 'Voice uses this computer’s microphone and server speech-to-text.';
    micStatus.className = `form-msg ${bridge.micError ? 'err' : ''}`;
  }

  renderPills(snap);
  renderFeed(snap);
  renderSafety(snap);
  renderBusy(snap);
  renderAsk(snap);
  renderThread(snap);
  adoptHudWallet(snap);
}

/** Labels of the gesture pad and the glasses menu for the frame on the display. */
function renderPad(snap: HudSnapshot): void {
  const hints = padHints(snap);
  const blocked = NO_ACTION_FRAMES.has(snap.phase);
  const set = (btnId: string, subId: string, text: string, idle: boolean) => {
    const sub = $(subId);
    if (sub && sub.textContent !== text) sub.textContent = text;
    $(btnId)?.classList.toggle('is-idle', idle);
  };
  set('btn-tap', 'tap-sub', hints.tap, hints.idle.tap);
  set('btn-double-tap', 'double-sub', hints.double, hints.idle.double);
  set('btn-swipe-down', 'down-sub', hints.down, hints.idle.swipe);
  set('btn-swipe-up', 'up-sub', hints.up, hints.idle.swipe);

  const hold = snap.micActive
    ? `Recording ${(snap.pcmBytesCaptured / 32_000).toFixed(1)} s. Click to send`
    : blocked
      ? 'Not available now'
      : snap.phase === 'ASK_ANSWER'
        ? 'Click to ask again'
        : 'Click to start';
  set('btn-voice-hold', 'mic-sub', hold, blocked && !snap.micActive);
  $('btn-voice-hold')?.setAttribute('aria-pressed', String(snap.micActive));

  const menu: Record<number, string> = {
    1: snap.micActive ? 'Listening now' : 'Start listening',
    2: 'Balances and positions',
    3: snap.activeSignalKey ? 'Summary and replies' : 'Needs a signal first',
    4: snap.busy.enabled ? 'On. Choose to end it' : 'Off. Choose to start',
    5: snap.digestCount ? `${snap.digestCount} held back` : 'Messages held back',
  };
  for (const m of MENU_ITEMS) set(`btn-menu-${m.item}`, `menu-sub-${m.item}`, blocked ? 'Not available now' : menu[m.item], blocked);
}


/** A status line with a small printed marker: ink square (ok), orange square (warn), orange triangle (bad), hollow (idle). */
function status(dot: 'ok' | 'warn' | 'bad' | 'idle' | 'neutral', label: string): string {
  return `<span class="status status--${dot}"><span class="mk mk--${dot}" aria-hidden="true"></span>${label}</span>`;
}

function renderPills(snap: HudSnapshot | null): void {
  const device = bridge.isNativeEvenWebView
    ? snap?.connected
      ? status('ok', `Glasses connected <span class="mono">${esc(snap.batteryLevel)}%</span>`)
      : status('bad', 'Glasses not connected')
    : status('neutral', 'Browser copy');
  const rt =
    realtime === 'LIVE'
      ? status('ok', 'Live updates')
      : realtime === 'OFFLINE'
        ? status('bad', 'Updates offline')
        : realtime === 'POLLING'
          ? status('warn', 'Updates every few seconds')
          : status('idle', realtime === 'RECONNECTING' ? 'Reconnecting' : 'Connecting');
  const pair = pairing.paired
    ? status('ok', `Paired <span class="nav__handle">${esc(pairing.telegramHandle.split(' ')[0])}</span>`)
    : status('warn', 'Not paired');
  setHtml('pills', `<span class="nav__device${bridge.isNativeEvenWebView ? '' : ' nav__device--browser'}">${device}</span>${rt}${pair}${health?.demoMode ? '<span class="tag tag--demo nav__demo">Demo data</span>' : ''}`);
}

function renderFeed(snap: HudSnapshot): void {
  const signals = hud.getSignals();
  const count = $('feed-count');
  if (count) count.textContent = `${signals.length} on the glasses${snap.digestCount ? ` · ${snap.digestCount} held back` : ''}`;
  if (signals.length === 0) {
    setHtml('feed', `<p class="empty">No signals yet. Post a message with a ticker and a direction in a Telegram group Glint follows, or add a test message below.</p>`);
    return;
  }
  setHtml(
    'feed',
    signals
      .slice(0, 8)
      .map((h, i) => {
        const key = signalKeyOf(h);
        const hl = h.hyperliquid;
        const poly = h.polymarket;
        const selected = key === snap.activeSignalKey;
        const live = hl.liveSource && hl.markPx > 0;
        const px =
          hl.tradable === false
            ? `<span class="signal__coin">${esc(hl.coin)}</span> <span class="muted">not on testnet</span>`
            : live
              ? `<span class="signal__coin">${esc(hl.coin)}</span> ${usd(hl.markPx)} <span class="${hl.change24hPct >= 0 ? 'pos' : 'neg'}">${signedPct(hl.change24hPct)}</span>`
              : `<span class="signal__coin">${esc(hl.coin)}</span> <span class="muted">no price</span>`;
        const pos = hl.openPosition;
        const posText =
          pos.side !== 'FLAT'
            ? `<span>${pos.side === 'LONG' ? 'Long' : 'Short'} <span class="mono">${esc(pos.leverage)}×</span> <span class="mono ${pos.unrealizedPnl >= 0 ? 'pos' : 'neg'}">${signedUsd(pos.unrealizedPnl)}</span></span>`
            : '';
        const tr = h.trackRecord;
        const track = tr && tr.total > 0 ? `${tr.green} of ${tr.total} calls green over ${tr.windowDays} days` : 'No graded calls yet';
        const odds =
          poly.liveSource && poly.yesPriceCents > 0
            ? `Polymarket ${polymarketLink(poly.url, `${poly.yesPriceCents}¢ yes · ${poly.question}`)}`
            : poly.status === 'NO_MARKET'
              ? 'No matching Polymarket question'
              : 'Polymarket odds unavailable';
        return `
          <div class="signal" data-signal-key="${esc(key)}" tabindex="0"${selected ? ' aria-current="true"' : ''} aria-label="Show ${esc(h.signal.senderHandle)}'s message on the glasses">
            <span class="signal__i" aria-hidden="true">${String(i + 1).padStart(2, '0')}</span>
            <div class="signal__body">
              <div class="signal__top">
                <span class="signal__who">${tagFor(h)}<span class="signal__sender">${esc(h.signal.senderHandle)}</span><span class="signal__chat">${esc(h.signal.chatTitle)}</span>${selected ? '<span class="signal__on">On display</span>' : ''}</span>
                <span class="signal__px mono">${px}</span>
              </div>
              <p class="signal__text">${esc(h.signal.distilledText)}</p>
              <p class="signal__meta"><span>${esc(track)}</span>${posText}<span>${odds}</span></p>
              ${opinionDisclosure(h, key)}
            </div>
          </div>`;
      })
      .join('')
  );
}

/* ------------------------- second opinion and sizing ------------------------ */

const VERDICT_NAMES: Record<SecondOpinion['verdict'], { text: string; dot: 'ok' | 'warn' | 'bad' | 'idle' }> = {
  SUPPORTS: { text: 'Supports', dot: 'ok' },
  MIXED: { text: 'Mixed', dot: 'warn' },
  AGAINST: { text: 'Against', dot: 'bad' },
  NO_DATA: { text: 'No data', dot: 'idle' },
};

const FACTOR_NAMES: Record<OpinionFactor['id'], string> = {
  CALLER: 'Caller record',
  FUNDING: 'Funding',
  ODDS: 'Polymarket odds',
  MOMENTUM: '24h momentum',
  POSITION: 'Open position',
};

const STANCE_NAMES: Record<OpinionFactor['stance'], { text: string; dot: 'ok' | 'bad' | 'idle' | null }> = {
  FOR: { text: 'For', dot: 'ok' },
  AGAINST: { text: 'Against', dot: 'bad' },
  NEUTRAL: { text: 'Neutral', dot: 'idle' },
  NA: { text: 'No data', dot: null },
};

const TIER_NAMES: Record<RecordSizing['tier'], string> = {
  PROVEN: 'proven caller',
  MIXED: 'mixed record',
  WEAK: 'weak record',
  UNPROVEN: 'unproven caller',
};

/** "0.25" -> "0.25×", "1" -> "1×". */
function times(multiplier: number): string {
  return `${Number(multiplier.toFixed(2))}×`;
}

/** One row per factor: name, stance, and the server's own sentence. */
function factorRows(o: SecondOpinion): string {
  return o.factors
    .map((f) => {
      const st = STANCE_NAMES[f.stance] ?? STANCE_NAMES.NA;
      return `<tr class="factors__row factors__row--${esc(f.stance.toLowerCase())}">
        <th scope="row">${esc(FACTOR_NAMES[f.id] ?? f.id)}</th>
        <td class="factors__stance"><span class="result${st.dot ? '' : ' result--none'}">${st.dot ? `<span class="mk mk--${st.dot}" aria-hidden="true"></span>` : ''}${st.text}</span></td>
        <td>${esc(f.detail)}</td>
      </tr>`;
    })
    .join('');
}

function verdictHtml(o: SecondOpinion): string {
  const v = VERDICT_NAMES[o.verdict] ?? VERDICT_NAMES.NO_DATA;
  return status(v.dot, v.text);
}

/** True when the card has a one-tap Hyperliquid entry: only then does a size apply. */
function hasEntryDraft(h: HydratedSignal): boolean {
  return h.smartDrafts.some((d) => d.actionType === 'HL_ORDER_AND_TG_REPLY');
}

/**
 * Second opinion and size of one signal: verdict and size on one line, the factors and the sizing
 * reason behind a disclosure. Everything shown is what the server sent with the card.
 */
function opinionDisclosure(h: HydratedSignal, key: string): string {
  const o = h.secondOpinion ?? null;
  const z = hasEntryDraft(h) ? (h.sizing ?? null) : null;
  if (!o && !z) return '';
  const dir = o ? (o.direction === 'LONG' ? 'long' : 'short') : '';
  const opinion = o
    ? `<span class="opinion__item"><span class="label">Second opinion</span>${verdictHtml(o)}</span>`
    : `<span class="opinion__item"><span class="label">Second opinion</span><span class="muted">None, the message has no direction</span></span>`;
  const size = z
    ? `<span class="opinion__item"><span class="label">Size</span><span class="mono">${usd(z.notionalUsd, 0)}</span><span class="opinion__why">${
        z.enabled ? `${times(z.multiplier)} of ${usd(z.baseNotionalUsd, 0)}, ${esc(TIER_NAMES[z.tier] ?? z.tier.toLowerCase())}` : 'sizing by record is off'
      }</span></span>`
    : '';
  const sizeRow = z
    ? `<tr><th scope="row">Entry size</th><td class="factors__stance"><span class="mono">${usd(z.notionalUsd, 0)}</span></td><td>${
        z.enabled ? `<span class="mono">${times(z.multiplier)}</span> of the <span class="mono">${usd(z.baseNotionalUsd, 0)}</span> default. ` : ''
      }${esc(z.reason)}</td></tr>`
    : '';
  return `<details class="disclosure opinion" data-opinion-key="${esc(key)}"${openOpinionKeys.has(key) ? ' open' : ''}>
      <summary>${opinion}${size}</summary>
      <table class="spec factors">
        <caption class="sr-only">Second opinion${dir ? ` on going ${dir} ${esc(o?.coin)}` : ''} and entry size</caption>
        <tbody>${o ? factorRows(o) : ''}${sizeRow}</tbody>
      </table>
    </details>`;
}

/**
 * Second opinion for the draft on the safety gate, when it is a Hyperliquid entry. In order: the
 * one the server sent with the preview (computed for the draft's own direction), the same rule
 * applied to the card the browser holds, then the card's own opinion.
 */
function gateSecondOpinion(snap: HudSnapshot): { opinion: SecondOpinion; from: string } | null {
  const d = snap.activeDraft;
  const spec = d?.orderSpec;
  if (!d || d.actionType !== 'HL_ORDER_AND_TG_REPLY' || !spec || !snap.activeSignalKey) return null;
  const dir = spec.isBuy ? 'LONG' : 'SHORT';
  const fits = (o: SecondOpinion | null | undefined): o is SecondOpinion => Boolean(o) && o!.direction === dir && o!.coin === spec.coin;
  if (gateOpinion && gateOpinion.signalId === snap.activeSignalKey && fits(gateOpinion.opinion)) {
    return { opinion: gateOpinion.opinion, from: 'From the server, for this draft' };
  }
  const h = hud.getSignals().find((s) => signalKeyOf(s) === snap.activeSignalKey);
  if (!h || spec.coin !== h.hyperliquid.coin) return null;
  const local = secondOpinionForSignal(h, dir);
  if (fits(local)) return { opinion: local, from: 'Worked out from the signal on the display' };
  return fits(h.secondOpinion) ? { opinion: h.secondOpinion, from: 'The signal’s own' } : null;
}

/** Plain names for the server's safety checks (src/domain/safety_gate.ts ids). */
const CHECK_NAMES: Record<string, string> = {
  VENUE_TESTNET_OR_PAPER_ONLY: 'Testnet, paper or wallet link only',
  PAIRING_SESSION_ACTIVE: 'Paired with Telegram',
  MAX_NOTIONAL_CAP: 'Order size within limits',
  MAX_LEVERAGE_CAP: 'Leverage within limit',
  PRICE_SANITY_BAND: 'Price close to market',
  SLIPPAGE_GUARD: 'Slippage under limit',
  PROTECTIVE_TPSL_ATTACHED: 'Stop-loss and take-profit attached',
  DUPLICATE_REPLAY_GUARD: 'Not already sent',
  TELEGRAM_REPLY_SANITY: 'Reply length makes sense',
};

const VENUE_NAMES: Record<string, string> = {
  HYPERLIQUID_TESTNET: 'Hyperliquid testnet',
  POLYMARKET_PAPER: 'Polymarket paper trade',
  GRAM_WALLET_TON: 'TON wallet link, you sign',
  TELEGRAM_ONLY: 'Telegram reply only',
};

/** Server detail, with the id-heavy ones put into words. Numbers are kept as the server sent them. */
function checkDetail(c: SafetyCheckItem, d: SmartDraft | null): string {
  if (c.id === 'VENUE_TESTNET_OR_PAPER_ONLY' && c.passed) return VENUE_NAMES[d?.orderSpec?.venue ?? 'TELEGRAM_ONLY'] ?? c.detail;
  if (c.id === 'DUPLICATE_REPLAY_GUARD') return c.passed ? 'This action has not been sent for this message yet' : 'This exact action was just sent for this message';
  return c.detail.replace(/<=/g, '≤').replace(/\+\/-/g, '±');
}

function describeDraftPlain(d: SmartDraft): string {
  const o = d.orderSpec;
  switch (d.actionType) {
    case 'HL_ORDER_AND_TG_REPLY':
      return `${o?.isBuy ? 'Long' : 'Short'} <span class="mono">${usd(o?.notionalUsd, 0)}</span> ${esc(o?.coin)} at <span class="mono">${esc(o?.leverage ?? 1)}×</span> on Hyperliquid testnet`;
    case 'HL_CLOSE_AND_TG_REPLY':
      return `Close <span class="mono">${Math.round((o?.closeFraction ?? 1) * 100)}%</span> of the ${esc(o?.coin)} position`;
    case 'POLY_PAPER_AND_TG_REPLY':
      return `Paper bet <span class="mono">${usd(o?.notionalUsd, 0)}</span> on ${o?.isBuy ? 'yes' : 'no'}. No real money`;
    case 'GRAM_TRANSFER_AND_TG_REPLY':
      return `TON payment link for <span class="mono">${esc(o?.notionalUsd)}</span>. You sign in your own wallet`;
    default:
      return 'Telegram reply only, no order';
  }
}

/** The nine checks as a table, numbered and with their ids, as in the landing page's Table 3.2. */
function checksTable(rows: Array<{ id: string; name: string; detail: string; result: 'pass' | 'fail' | 'none' }>): string {
  const word = { pass: 'Pass', fail: 'Fail', none: 'Not run' };
  return `<div class="table-wrap"><table class="checks">
    <caption><span class="cap__n">Table 5</span>In the order they run. One failure blocks the action.</caption>
    <thead><tr><th scope="col">No.</th><th scope="col">Check</th><th scope="col" class="num">Result</th></tr></thead>
    <tbody>${rows
      .map(
        (c, i) => `<tr class="checks__row checks__row--${c.result}">
        <td class="checks__n">${i + 1}</td>
        <th scope="row">${esc(c.name)}<code>${esc(c.id)}</code>${c.detail ? `<span class="checks__detail">${esc(c.detail)}</span>` : ''}</th>
        <td class="num"><span class="result result--${c.result}"><span class="mk mk--${c.result === 'pass' ? 'ok' : c.result === 'fail' ? 'bad' : 'idle'}" aria-hidden="true"></span>${word[c.result]}</span></td>
      </tr>`
      )
      .join('')}</tbody>
  </table></div>`;
}

function renderSafety(snap: HudSnapshot): void {
  const src = $('safety-src');
  const ev = snap.safetyEvaluation;
  if (src) src.textContent = ev ? (snap.safetySource === 'SERVER' ? 'Checked by the server' : 'Preview. The server checks again') : 'Not run yet';
  if (!ev) {
    setHtml(
      'safety',
      `<p class="verdict verdict--none">Open a draft and tap to run the checks. Nothing is sent unless every one passes.</p>
       ${checksTable(Object.keys(CHECK_NAMES).map((id) => ({ id, name: CHECK_NAMES[id], detail: '', result: 'none' as const })))}`
    );
    return;
  }
  const d = snap.activeDraft;
  const passed = ev.checks.filter((c) => c.passed).length;
  const failed = ev.checks.find((c) => !c.passed);
  const veto = gateVeto(snap);
  const verdict = ev.passed
    ? `<p class="verdict verdict--pass"><span class="mk mk--ok" aria-hidden="true"></span>All ${ev.checks.length} checks passed</p>${
        veto ? `<p class="verdict verdict--fail"><span class="mk mk--bad" aria-hidden="true"></span>Still blocked: ${esc(vetoText(veto))}</p>` : ''
      }`
    : `<p class="verdict verdict--fail"><span class="mk mk--bad" aria-hidden="true"></span>Blocked: ${esc(failed ? CHECK_FAILURES[failed.id] ?? failed.name : 'a check failed')}<span class="verdict__count">${passed} of ${ev.checks.length} passed</span></p>`;
  const second = gateSecondOpinion(snap);
  setHtml(
    'safety',
    `${d ? `<p class="draft-line"><span class="label">${esc(draftOrigin(snap, d))}</span><span>${describeDraftPlain(d)}${suggestedReplyText(snap, d)}</span></p>` : ''}
     ${verdict}
     ${checksTable(ev.checks.map((c) => ({ id: c.id, name: CHECK_NAMES[c.id] ?? c.name, detail: checkDetail(c, d), result: c.passed ? 'pass' : 'fail' })))}
     ${
       second
         ? `<div class="subsec">
              <p class="sub-label"><span class="sub-label__n">5.1</span>Second opinion on this entry</p>
              <p class="draft-line"><span class="label">${second.opinion.direction === 'LONG' ? 'Long' : 'Short'} ${esc(second.opinion.coin)}</span>${verdictHtml(second.opinion)}<span class="opinion__why">${esc(second.from)}</span></p>
              <table class="spec factors">
                <caption class="sr-only">Second opinion factors</caption>
                <tbody>${factorRows(second.opinion)}</tbody>
              </table>
              <p class="hint">Advice only. It is not one of the checks and never blocks or allows an action.</p>
            </div>`
         : ''
     }`
  );
}

/** Where the draft on the gate came from: a preset, your voice, the typed field, or a reply Glint suggested. */
function draftOrigin(snap: HudSnapshot, d: SmartDraft): string {
  if (d.source !== 'VOICE_STT') return `Draft ${snap.selectedDraftIndex + 1}`;
  if (snap.voiceSource === 'SUGGESTED') return 'Suggested reply, picked by you';
  if (snap.voiceSource === 'TYPED') return 'Typed command';
  return 'Spoken draft';
}

/** The text of a suggested reply: the wearer picked it but did not write it, so it is shown in full. */
function suggestedReplyText(snap: HudSnapshot, d: SmartDraft): string {
  if (d.source !== 'VOICE_STT' || snap.voiceSource !== 'SUGGESTED' || !d.telegramReplyText) return '';
  const by = snap.thread ? ` and was suggested by ${esc(engineInProse(snap.thread.source))}` : '';
  return `. It reads <q>${esc(d.telegramReplyText)}</q>${by}.`;
}

/* ------------------------------- busy mode -------------------------------- */

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/** The held items as the glasses list them. Their first line only repeats the counts, so it is left out. */
function heldItemLines(hudLines: string[]): string {
  const items = hudLines.slice(1);
  return items.map((l) => `<li>${esc(l)}</li>`).join('');
}

/** 2.4: the busy state the glasses hold, and what is held back because of it. */
function renderBusy(snap: HudSnapshot): void {
  const b = snap.busy;
  const state = !b.enabled
    ? status('idle', 'Off')
    : b.until !== null
      ? status('warn', `On until <span class="mono">${esc(clockLabel(b.until, Date.now()))}</span>`)
      : status('warn', 'On until turned off');
  const since = b.enabled && b.since !== null ? `<span class="busy__since">since <span class="mono">${esc(clockLabel(b.since, Date.now()))}</span></span>` : '';
  const held = snap.held;
  let heldHtml = '';
  if (held) {
    const total = held.signals + held.alerts + held.priceAlerts;
    const counts = [
      held.signals ? plural(held.signals, 'signal') : '',
      held.alerts ? plural(held.alerts, 'position alert') : '',
      held.priceAlerts ? plural(held.priceAlerts, 'price alert') : '',
    ]
      .filter(Boolean)
      .join(' · ');
    heldHtml =
      total === 0
        ? `<p class="busy__held"><span class="label">Held so far</span><span class="muted">Nothing yet</span></p>`
        : `<p class="busy__held"><span class="label">${b.enabled ? 'Held so far' : 'Held while you were busy'}</span><span>${esc(counts)}</span></p>
           <ul class="hudlines" aria-label="The newest, as listed on the glasses">${heldItemLines(held.hudLines)}</ul>
           ${b.enabled ? '' : '<p class="hint">Tap on the glasses to continue. The summary stays until then.</p>'}`;
  }
  setHtml('busy', `<p class="busy__state">${state}${since}</p>${heldHtml}`);
  const off = $('btn-busy-off') as HTMLButtonElement | null;
  if (off) off.disabled = !b.enabled;
}

/* ------------------------------- assistant -------------------------------- */

/** "Claude", "Groq", or the honest name of the fallback. */
function engineInProse(source: AssistSource): string {
  return source === 'CLAUDE' ? 'Claude' : source === 'ZEROG' ? 'a model on 0G Compute' : source === 'GROQ' ? 'Groq' : 'the rule-based fallback, not a language model';
}

/** Short tag for who answered. */
function sourceTag(source: AssistSource): string {
  const text = source === 'CLAUDE' ? 'Claude' : source === 'ZEROG' ? '0G' : source === 'GROQ' ? 'Groq' : 'Rules';
  return `<span class="tag">${text}</span>`;
}

/** The engine the server will use for the next answer (GET /api/health `assistant`). */
function engineLine(): string {
  if (!health) return `<span class="muted">${healthError ? 'Not known: the server is not reachable.' : 'Asking the server.'}</span>`;
  const a = (health.assistant ?? null) as { provider?: string; model?: string | null; configured?: boolean } | null;
  if (!a || typeof a.provider !== 'string') return '<span class="muted">The server did not report an engine.</span>';
  if (a.provider === 'CLAUDE' || a.provider === 'GROQ' || a.provider === 'ZEROG') {
    return `${a.provider === 'CLAUDE' ? 'Claude' : 'Groq'}${a.model ? `, model <code>${esc(a.model)}</code>` : ''}`;
  }
  // The health report does not say why no model is used (no key, or rules forced by the operator).
  return `Rule-based answers, no language model. <span class="muted">For model answers add <code>ANTHROPIC_API_KEY</code> or <code>GROQ_API_KEY</code> to .env.</span>`;
}

/** Remembers a failed question or summary after the wearer has tapped its notice away. */
function trackAssistNotices(snap: HudSnapshot): void {
  if (snap.phase === 'ASKING' || snap.askAnswer) askFailure = null;
  if (snap.phase === 'THREAD_LOADING' || snap.thread) threadFailure = null;
  const t = snap.toast;
  if (t?.kind !== 'NOTICE' || t.tone !== 'ERROR') return;
  const ask = /^ASK FAILED: (.+)$/.exec(t.title);
  if (ask) askFailure = { question: snap.lastVoiceTranscript, code: ask[1], message: t.message };
  const thread = /^THREAD FAILED: (.+)$/.exec(t.title);
  if (thread) threadFailure = { code: thread[1], message: t.message };
}

/** 7: the engine, and the last question with everything the server said about its answer. */
function renderAsk(snap: HudSnapshot | null): void {
  const a: AskAnswer | null = snap?.askAnswer ?? null;
  const row = (name: string, html: string) => `<tr><th scope="row">${name}</th><td>${html}</td></tr>`;
  let rows: string;
  if (snap?.phase === 'ASKING') {
    rows =
      row('Question', `<q>${esc(snap.lastVoiceTranscript)}</q>`) +
      row('Answer', '<span class="muted">Waiting for the server. A double tap on the glasses cancels it.</span>');
  } else if (askFailure) {
    rows =
      row('Question', `<q>${esc(askFailure.question)}</q>`) +
      row('Answer', `<span class="err">Not answered.</span> ${refusalHtml(askFailure.code, askFailure.message)}`);
  } else if (a) {
    const lines = a.lines.length ? a.lines : [a.answer];
    rows =
      row('Question', `<q>${esc(a.question)}</q>`) +
      row('Answer', `<ul class="hudlines" aria-label="As shown on the glasses">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`) +
      row(
        'Answered by',
        `${sourceTag(a.source)}${a.model ? `<code>${esc(a.model)}</code> ` : a.source === 'RULES' ? '<span class="muted">no language model</span> ' : ''}<span class="muted">in</span> <span class="mono">${esc(a.ms)} ms</span>`
      ) +
      row('Data read', a.toolsUsed.length ? a.toolsUsed.map((t) => `<code>${esc(t)}</code>`).join(', ') : '<span class="muted">No tool was used</span>') +
      (a.note ? row('Note', esc(a.note)) : '');
  } else {
    rows = row('Last question', '<span class="muted">None yet. Use an example above, type one in 2.3, or hold to talk.</span>');
  }
  setHtml(
    'ask-answer',
    `<table class="spec spec--compact">
      <caption class="sr-only">The assistant’s engine, and the last question with its answer</caption>
      <tbody>${row('Engine', engineLine())}${rows}</tbody>
    </table>`
  );
}

/** 7.1: the chat summary the glasses hold, and the three replies to pick from. */
function renderThread(snap: HudSnapshot): void {
  const t: ThreadAssist | null = snap.thread;
  let html: string;
  if (snap.phase === 'THREAD_LOADING') {
    html = `<p class="empty">Reading the recent messages of this chat. Nothing is sent to Telegram.</p>`;
  } else if (threadFailure) {
    html = `<p class="empty"><span class="err">No summary.</span> ${refusalHtml(threadFailure.code, threadFailure.message)}</p>`;
  } else if (t) {
    const onGate = snap.voiceSource === 'SUGGESTED' && (snap.phase === 'SAFETY_GATE' || snap.phase === 'UNDO_COUNTDOWN' || snap.phase === 'EXECUTING');
    const mark = snap.phase === 'THREAD' ? 'Selected' : onGate ? 'At the safety check' : '';
    html = `<p class="draft-line"><span class="label">Chat</span><span>${esc(t.chatTitle)}, ${plural(t.messageCount, 'message')} read</span>${sourceTag(t.source)}</p>
      <p class="thread__summary">${esc(t.summary)}</p>
      <ol class="replies" aria-label="Suggested replies">${t.replies
        .slice(0, 3)
        .map((r, i) => {
          const on = Boolean(mark) && i === snap.selectedReplyIndex;
          return `<li${on ? ' aria-current="true"' : ''}><span class="replies__n" aria-hidden="true">${i + 1}</span><span class="replies__text">${esc(r)}</span>${on ? `<span class="signal__on">${mark}</span>` : ''}</li>`;
        })
        .join('')}</ol>
      ${t.note ? `<p class="hint">${esc(t.note)}</p>` : ''}
      <p class="hint">${
        snap.phase === 'THREAD'
          ? 'Swipe to pick a reply. A tap takes it to the safety checks, then the undo window. Nothing is sent before that.'
          : 'To send one, open the summary on the glasses and pick it there. It still goes through the safety checks.'
      }</p>`;
  } else {
    html = `<p class="empty">No summary yet. It reads the recent messages in the chat of the signal on the display and suggests three replies.</p>`;
  }
  setHtml('thread', html);
}

/* --------------------------------- wallet --------------------------------- */

function shortAddress(a: string): string {
  return a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a;
}

const LIQ_NAMES: Record<WalletPosition['liqLevel'], string> = { SAFE: 'Safe', WATCH: 'Watch', DANGER: 'Danger', NA: 'No liquidation price' };

/** The server's ASCII meter, drawn as a bar with the same number of filled cells, and the text beside it. */
function meterHtml(p: WalletPosition): string {
  const cells = /^\[([#-]+)\]$/.exec(p.meter)?.[1];
  if (!cells) {
    // No liquidation price from Hyperliquid: an empty dashed frame, never a bar that could read as "at liquidation".
    return `<span class="meter-cell"><span class="meter meter--na" role="img" aria-label="${LIQ_NAMES.NA}"></span><span class="mono meter__ascii" aria-hidden="true">${esc(p.meter)}</span></span>`;
  }
  const filled = cells.split('#').length - 1;
  const level = p.liqLevel.toLowerCase();
  return `<span class="meter-cell">
    <span class="meter meter--${esc(level)}" role="img" aria-label="${filled} of ${cells.length} cells left before liquidation"><span class="meter__fill" style="width:${((filled / cells.length) * 100).toFixed(0)}%"></span></span>
    <span class="mono meter__ascii" aria-hidden="true">${esc(p.meter)}</span>
    <span class="meter__level meter__level--${esc(level)}">${LIQ_NAMES[p.liqLevel] ?? esc(p.liqLevel)}</span>
  </span>`;
}

function positionsTable(w: WalletView): string {
  if (w.status !== 'LIVE') return `<p class="empty">No positions to show${w.status === 'NOT_CONFIGURED' ? ' without an account' : ''}.</p>`;
  if (w.positions.length === 0) return `<p class="empty">No open positions on this account.</p>`;
  const cell = (label: string, html: string, cls = '') => `<td data-label="${label}"${cls ? ` class="${cls}"` : ''}>${html}</td>`;
  return `<div class="table-wrap"><table class="ledger ledger--positions">
    <caption><span class="cap__n">Table 6</span>Open positions, closest to liquidation first</caption>
    <thead><tr>
      <th scope="col">Coin</th><th scope="col">Side</th><th scope="col" class="num">Size</th><th scope="col" class="num">Entry</th><th scope="col" class="num">Mark</th>
      <th scope="col" class="num">PnL</th><th scope="col" class="num">Liq. price</th><th scope="col" class="num">Distance</th><th scope="col">Meter</th>
    </tr></thead>
    <tbody>${w.positions
      .map(
        (p) => `<tr class="${p.liqLevel === 'DANGER' ? 'is-alert' : ''}">
          <th scope="row" class="ledger__what mono">${esc(p.coin)}</th>
          ${cell('Side', `${p.side === 'LONG' ? 'Long' : 'Short'} <span class="mono">${esc(p.leverage)}×</span>`)}
          ${cell('Size', esc(p.size), 'num mono')}
          ${cell('Entry', usd(p.entryPx), 'num mono')}
          ${cell('Mark', p.markPx === null ? 'n/a' : usd(p.markPx), 'num mono')}
          ${cell('PnL', `<span class="${p.unrealizedPnlUsd > 0 ? 'pos' : p.unrealizedPnlUsd < 0 ? 'neg' : ''}">${signedUsd(p.unrealizedPnlUsd)}</span>`, 'num mono')}
          ${cell('Liq. price', p.liquidationPx === null ? 'n/a' : usd(p.liquidationPx), 'num mono')}
          ${cell('Distance', p.liqDistancePct === null ? 'n/a' : `${p.liqDistancePct.toFixed(1)}%`, 'num mono')}
          ${cell('Meter', meterHtml(p), 'ledger__meter')}
        </tr>`
      )
      .join('')}</tbody>
  </table></div>
  <p class="figcap figcap--sm"><span class="figcap__n">Fig. 3</span><span class="figcap__body">Liquidation meter. A full bar is ${LIQ_METER.fullAtPct}% or more from the liquidation price; an empty one is at it. The brackets are the same meter as the glasses print it.</span></p>`;
}

/** 6: account figures, positions with the liquidation meter, TON balance. Honest when something is not set. */
function renderWallet(): void {
  const meta = $('wallet-meta');
  const w = walletView;
  if (!w) {
    if (meta) meta.textContent = '';
    setHtml(
      'wallet',
      walletFailure
        ? `<p class="empty"><span class="err">The wallet could not be read.</span> ${esc(walletFailure.message)} <code>${esc(walletFailure.error)}</code> No balances are shown.</p>`
        : `<p class="empty">Reading the wallet from the server.</p>`
    );
    return;
  }
  if (meta) {
    const state = w.status === 'LIVE' ? status('ok', 'Live') : w.status === 'UNAVAILABLE' ? status('bad', 'Unavailable') : status('idle', 'Not set up');
    meta.innerHTML = `${state}<span class="head__sep" aria-hidden="true"> · </span>Hyperliquid testnet<span class="head__sep" aria-hidden="true"> · </span>read ${esc(new Date(w.fetchedAt).toLocaleTimeString())}`;
  }
  const env = (name: string) => `<code>${name}</code>`;
  const account =
    w.status === 'NOT_CONFIGURED'
      ? `No Hyperliquid account set. Add ${env('HL_TESTNET_ACCOUNT_ADDRESS')} to .env.`
      : w.status === 'UNAVAILABLE'
        ? `<span class="err">Hyperliquid did not answer.</span> ${esc(w.error ?? 'No reason given')}. No balances are shown.`
        : `<span class="mono" title="${esc(w.account ?? '')}">${esc(shortAddress(w.account ?? ''))}</span>`;
  const money = (v: number | null, signed = false) =>
    v === null
      ? '<span class="muted">n/a</span>'
      : signed
        ? `<span class="mono ${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${v > 0 ? '+' : v < 0 ? '−' : ''}${dollars(Math.abs(v))}</span>`
        : `<span class="mono">${dollars(v)}</span>`;
  const t = w.ton;
  const ton =
    t.status === 'NOT_CONFIGURED'
      ? `No TON wallet set. Add ${env('GLINT_TON_WALLET_ADDRESS')} to .env.`
      : t.status === 'UNAVAILABLE'
        ? `<span class="err">Balance unavailable.</span> ${esc(t.error ?? 'No reason given')}. No balance is shown.`
        : `<span class="mono">${esc(t.balanceTon ?? 'n/a')} TON</span>${t.usdValue !== null ? ` <span class="muted">about</span> <span class="mono">${dollars(t.usdValue)}</span>` : ''}${
            t.address ? `<span class="ledger__sub mono" title="${esc(t.address)}">${esc(shortAddress(t.address))}</span>` : ''
          }`;
  const figures =
    w.status === 'LIVE'
      ? `<tr><th scope="row">Account value</th><td>${money(w.accountValueUsd)}</td></tr>
         <tr><th scope="row">Margin used</th><td>${money(w.marginUsedUsd)}</td></tr>
         <tr><th scope="row">Unrealized PnL</th><td>${money(w.totalUnrealizedPnlUsd, true)}</td></tr>`
      : '';
  setHtml(
    'wallet',
    `<div class="wallet">
      <table class="spec spec--compact wallet__account">
        <caption class="sr-only">Account figures and TON balance</caption>
        <tbody>
          <tr><th scope="row">Account</th><td>${account}</td></tr>
          ${figures}
          <tr><th scope="row">TON balance</th><td>${ton}</td></tr>
        </tbody>
      </table>
      <div class="wallet__positions">${positionsTable(w)}</div>
    </div>`
  );
}

/** While the wallet frame is open the glasses read the wallet every 10 s: show the newer of the two reads. */
function adoptHudWallet(snap: HudSnapshot): void {
  const w = snap.wallet;
  if (!w || (walletView && walletView.fetchedAt >= w.fetchedAt)) return;
  walletView = w;
  walletFailure = null;
  renderWallet();
}

/* ------------------------------ price alerts ------------------------------ */

const ALERT_STATUS: Record<PriceAlert['status'], { text: string; cls: string }> = {
  ACTIVE: { text: 'Active', cls: '' },
  TRIGGERED: { text: 'Fired', cls: 'tag--signal' },
  CANCELLED: { text: 'Cancelled', cls: 'tag--off' },
  EXPIRED: { text: 'Expired', cls: 'tag--off' },
};

function renderAlerts(): void {
  const active = priceAlerts.filter((a) => a.status === 'ACTIVE').length;
  const count = $('price-count');
  if (count) count.textContent = active ? `${active}` : '';
  const meta = $('price-meta');
  const pa = (health?.priceAlerts ?? null) as { pollMs?: number; lastError?: string | null } | null;
  if (meta) meta.textContent = pa?.pollMs ? `${active} active · checked every ${Math.round(pa.pollMs / 1000)} s` : `${active} active`;
  // The watcher's own fault report: alerts cannot fire while the price check is failing.
  const checkFault = pa?.lastError ? `<p class="fault"><span class="err">The last price check failed.</span> ${esc(pa.lastError)}</p>` : '';
  if (priceAlertsFailure && priceAlerts.length === 0) {
    setHtml('price-alerts', `<p class="empty"><span class="err">The alert list could not be read.</span> ${esc(priceAlertsFailure)}</p>`);
    return;
  }
  if (priceAlerts.length === 0) {
    setHtml('price-alerts', `${checkFault}<p class="empty">No price alerts. Set one below, or say it to the glasses.</p>`);
    return;
  }
  const now = Date.now();
  setHtml(
    'price-alerts',
    `${checkFault}<div class="table-wrap"><table class="ledger ledger--price">
      <caption><span class="cap__n">Table 8</span>Active alerts and the latest that ended, newest first</caption>
      <thead><tr><th scope="col">Set</th><th scope="col">Coin</th><th scope="col">Condition</th><th scope="col">Status</th><th scope="col">Fired at</th><th scope="col"><span class="sr-only">Action</span></th></tr></thead>
      <tbody>${priceAlerts
        .map((a) => {
          const st = ALERT_STATUS[a.status] ?? { text: a.status, cls: '' };
          const fired =
            a.status === 'TRIGGERED' && a.triggeredPx !== null
              ? `<span class="ledger__lead">Fired at </span><span class="mono">${usd(a.triggeredPx)}</span>${a.triggeredAt !== null ? `<span class="ledger__sub mono">${esc(clockLabel(a.triggeredAt, now))}</span>` : ''}`
              : a.status === 'ACTIVE'
                ? `<span class="muted">Not yet</span><span class="ledger__sub">expires <span class="mono">${esc(clockLabel(a.expiresAt, now))}</span></span>`
                : '<span class="muted">Did not fire</span>';
          return `<tr>
            <td class="ledger__time"><time class="mono" datetime="${esc(new Date(a.createdAt).toISOString())}">${esc(clockLabel(a.createdAt, now))}</time></td>
            <th scope="row" class="ledger__coin mono">${esc(a.coin)}</th>
            <td class="ledger__what">${a.direction === 'ABOVE' ? 'Above' : 'Below'} <span class="mono">${usd(a.targetPx)}</span>${
              a.createdPx !== null ? `<span class="ledger__sub">was <span class="mono">${usd(a.createdPx)}</span> when set</span>` : ''
            }</td>
            <td class="ledger__status"><span class="tag ${st.cls}">${st.text}</span></td>
            <td class="ledger__fired">${fired}</td>
            <td class="ledger__act">${a.status === 'ACTIVE' ? `<button type="button" class="btn btn--ghost btn--sm" data-cancel-alert="${esc(a.id)}" aria-label="Cancel the ${esc(a.coin)} alert at ${esc(usd(a.targetPx))}">Cancel</button>` : ''}</td>
          </tr>`;
        })
        .join('')}</tbody>
    </table></div>`
  );
}

function statusLabel(s: ExecutionReceipt['status']): string {
  const map: Record<string, string> = {
    FILLED: 'Filled',
    RESTING: 'On the book',
    PROTECTION_FAILED: 'Stop-loss rejected',
    PROTECTION_FAILED_CLOSED: 'Stop-loss rejected, closed',
    LINK_READY: 'Wallet link ready',
    PAPER_LOGGED: 'Paper trade logged',
    REPLY_SENT: 'Reply sent',
  };
  return map[s] ?? s;
}

function sideLabel(s: ExecutionReceipt['sideLabel']): string {
  const map: Record<string, string> = {
    LONG: 'Long',
    SHORT: 'Short',
    CLOSE: 'Close',
    PAPER_YES: 'Paper bet on yes',
    PAPER_NO: 'Paper bet on no',
    PAY: 'Pay',
    REPLY: 'Reply',
  };
  return map[s] ?? s;
}

/** "Long $250 ETH", "Paper bet on no · $100", "Reply". */
function receiptTitle(r: ExecutionReceipt): string {
  const amount = r.notionalUsd ? `<span class="mono">${usd(r.notionalUsd, 0)}</span>` : '';
  if (r.paper) return `${esc(sideLabel(r.sideLabel))}${amount ? ` · ${amount}` : ''}`;
  return [esc(sideLabel(r.sideLabel)), amount, r.sideLabel === 'REPLY' ? '' : esc(r.coin)].filter(Boolean).join(' ');
}

function telegramLine(r: ExecutionReceipt): string {
  const t = r.telegram;
  if (t.delivered) return `Replied in ${esc(r.telegramChatTitle)} <span class="mono">msg ${esc(t.messageId ?? '?')}</span>`;
  if (t.attempted) return `<span class="err">Telegram reply failed: ${esc(t.error ?? 'unknown error')}</span>`;
  const why: Record<string, string> = {
    DEMO_SIGNAL: 'demo message',
    MANUAL_SIGNAL: 'test message',
    TELEGRAM_NOT_CONFIGURED: 'Telegram bot not set up',
  };
  return `No Telegram reply (${esc(t.skippedReason ? why[t.skippedReason] ?? t.skippedReason.toLowerCase().replace(/_/g, ' ') : 'not attempted')})`;
}

function renderReceipts(): void {
  const count = $('receipt-count');
  if (count) count.textContent = receipts.length ? `${receipts.length}` : '';
  if (receipts.length === 0) {
    setHtml('receipts', `<p class="empty">Nothing sent yet. A receipt appears here once the server has sent an order, a paper trade, a wallet link or a reply.</p>`);
    return;
  }
  setHtml(
    'receipts',
    `<div class="table-wrap"><table class="ledger ledger--receipts">
      <caption><span class="cap__n">Table 9</span>${receipts.length === 1 ? 'The latest receipt' : `Latest ${Math.min(receipts.length, 6)} receipts, newest first`}</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Status</th><th scope="col">Venue and reply</th></tr></thead>
      <tbody>${receipts
        .slice(0, 6)
        .map((r) => {
          const bad = r.status === 'PROTECTION_FAILED' || r.status === 'PROTECTION_FAILED_CLOSED';
          const venue = r.hl
            ? `Hyperliquid testnet · order <span class="mono">${esc(r.oid ?? 'n/a')}</span> · ${
                r.fillPx !== null ? `filled at <span class="mono">${usd(r.fillPx)}</span>` : 'not filled'
              } · ${explorerLink(r.explorerUrl, explorerRef(r.txHash, r.explorerUrl))}`
            : r.paper
              ? `${polymarketLink(r.paper.url, r.paper.question)} · ${esc(r.paper.side === 'YES' ? 'Yes' : 'No')} at <span class="mono">${esc(r.paper.priceCents)}¢</span> · paper trade, no real bet`
              : r.ton
                ? `TON link ready · ${r.ton.dmDelivered ? 'sent to your Telegram DMs' : 'not sent to your DMs'}`
                : 'Telegram only';
          return `<tr class="${bad ? 'is-alert' : ''}">
            <td class="ledger__time"><time class="mono" datetime="${esc(new Date(r.timestamp).toISOString())}">${esc(new Date(r.timestamp).toLocaleTimeString())}</time></td>
            <th scope="row" class="ledger__what">${receiptTitle(r)}${r.demoSignal ? ' <span class="tag tag--demo">Demo</span>' : ''}</th>
            <td class="ledger__status"><span class="tag ${bad ? 'tag--bad' : 'tag--ok'}">${esc(statusLabel(r.status))}</span></td>
            <td class="ledger__detail">
              <p>${venue}</p>
              ${r.ton ? `<p>${tonLinks(r.ton.tonkeeperUrl, r.ton.tonUri)}</p>` : ''}
              <p class="ledger__tg">${telegramLine(r)}</p>
              ${r.warnings.length ? `<p class="warn">${esc(r.warnings.join(' · '))}</p>` : ''}
            </td>
          </tr>`;
        })
        .join('')}</tbody>
    </table></div>`
  );
}

function renderGuardian(): void {
  const open = guardianAlerts.filter((a) => !a.resolved);
  const count = $('guardian-count');
  const openCount = $('guardian-open');
  if (openCount) openCount.textContent = open.length ? `${open.length}` : '';
  const g = (health?.integrations as Record<string, Record<string, unknown>> | undefined)?.guardian;
  if (count) count.textContent = g ? (g.enabled ? `On · ${open.length} open` : 'Off, no testnet account') : '';
  setHtml(
    'guardian',
    guardianAlerts.length
      ? `<div class="table-wrap"><table class="ledger ledger--alerts">
          <caption class="sr-only">Position alerts, newest first</caption>
          <thead><tr><th scope="col">Time</th><th scope="col">Alert</th><th scope="col">State</th></tr></thead>
          <tbody>${guardianAlerts
            .slice(0, 4)
            .map(
              (a) => `<tr class="${a.resolved ? '' : 'is-alert'}">
                <td class="ledger__time"><time class="mono">${esc(new Date(a.at).toLocaleTimeString())}</time></td>
                <th scope="row" class="ledger__what"><span class="mono">${esc(a.hudLine)}</span><span class="ledger__sub">${esc(a.severity.toLowerCase())} · ${esc(a.kind.toLowerCase().replace(/_/g, ' '))}</span></th>
                <td class="ledger__status"><span class="tag ${a.resolved ? '' : 'tag--bad'}">${a.resolved ? 'Handled' : 'Open'}</span></td>
              </tr>`
            )
            .join('')}</tbody>
        </table></div>`
      : `<p class="empty">No alerts. You will see one here if a position gets close to liquidation or crosses your profit or loss line.</p>`
  );
}

function renderDigest(): void {
  const count = $('digest-count');
  if (count) count.textContent = digest?.totalCount ? `${digest.totalCount}` : '';
  setHtml(
    'digest',
    digest && digest.totalCount > 0
      ? `<div class="table-wrap"><table class="ledger ledger--digest">
          <caption class="sr-only">Messages held back, per chat</caption>
          <thead><tr><th scope="col">Chat</th><th scope="col" class="num">Held</th></tr></thead>
          <tbody>${digest.chats
            .map(
              (c) => `<tr>
                <th scope="row" class="ledger__what">${esc(c.chatTitle)}<span class="ledger__sub mono">${esc(c.hudLine)}</span></th>
                <td class="num mono">${esc(c.count)}<span class="sr-only"> message${c.count === 1 ? '' : 's'}</span></td>
              </tr>`
            )
            .join('')}</tbody>
        </table></div>`
      : `<p class="empty">Nothing held back. Messages without a trade or payment in them land here instead of on the glasses.</p>`
  );
}

function renderHealth(): void {
  if (!health) {
    setHtml(
      'health',
      `<div class="warning">
        <svg class="warning__sign" viewBox="0 0 52 46" aria-hidden="true"><path d="M26 3 L49.5 43 H2.5 Z" class="warning__tri" /><path d="M26 16 V30" class="warning__bang" /><circle cx="26" cy="36.5" r="2.6" class="warning__dot" /></svg>
        <div class="warning__body">
          <p class="warning__word">Warning</p>
          <p class="warning__title">Can’t reach the Glint server${API_BASE ? ` at <span class="mono">${esc(API_BASE)}</span>` : ''}. Nothing can be sent.</p>
          <p class="warning__detail mono">${esc(healthError ?? 'No response')}</p>
        </div>
        <button type="button" class="btn btn--primary btn--sm warning__action" id="btn-health">Try again</button>
      </div>`
    );
    renderPills(lastSnap);
    renderAsk(lastSnap);
    return;
  }
  const i = (health.integrations ?? {}) as Record<string, Record<string, unknown>>;
  const tg = i.telegram ?? {};
  const hl = i.hyperliquid ?? {};
  const pm = i.polymarket ?? {};
  const stt = i.stt ?? {};
  const ton = i.ton ?? {};
  const guardian = i.guardian ?? {};
  const assistant = ((health.assistant ?? i.assistant) ?? {}) as { provider?: string; model?: string | null };
  const tonWallet = ((health.tonWallet ?? i.tonWallet) ?? {}) as { configured?: boolean };
  const usesModel = assistant.provider === 'CLAUDE' || assistant.provider === 'GROQ' || assistant.provider === 'ZEROG';
  const limits = (health.limits ?? {}) as { effective?: Record<string, number>; orderProtection?: Record<string, number> };
  const eff = limits.effective ?? {};
  const prot = limits.orderProtection ?? {};
  const env = (name: string) => `<code>${name}</code>`;

  type Dot = 'ok' | 'warn' | 'bad' | 'idle';
  const items: Array<{ name: string; dot: Dot; state: string; detail: string }> = [
    {
      name: 'Telegram',
      dot: !tg.configured ? 'idle' : tg.lastError ? 'bad' : tg.live ? (tg.canReadAllGroupMessages === false ? 'warn' : 'ok') : 'warn',
      state: !tg.configured ? 'Not set up' : tg.live ? 'Live' : 'Not live',
      detail: tg.configured
        ? `${tg.live ? 'Reading messages' : `State: ${esc(String(tg.state ?? 'unknown').toLowerCase())}`}${tg.botUsername ? ` as <span class="mono">@${esc(tg.botUsername)}</span>` : ''} · following ${esc((tg.followedChatIds as unknown[] | undefined)?.length ?? 0)} chat(s)${
            tg.canReadAllGroupMessages === false ? ' · <span class="warn">privacy mode is on, so the bot cannot read group messages</span>' : ''
          }${tg.lastError ? ` · <span class="err">${esc(tg.lastError)}</span>` : ''}`
        : `No bot token. Set ${env('TELEGRAM_BOT_TOKEN')} on the server.`,
    },
    {
      name: 'Hyperliquid testnet',
      dot: hl.lastError ? 'bad' : hl.tradingConfigured && hl.marketDataLive ? 'ok' : hl.tradingConfigured || hl.marketDataLive ? 'warn' : 'idle',
      state: hl.tradingConfigured ? 'Trading on' : 'Trading off',
      detail: `Trading ${hl.tradingConfigured ? '<span class="ok">set up</span>' : '<span class="warn">not set up</span>'} · account ${
        hl.accountAddress ? `<span class="mono">${esc(String(hl.accountAddress).slice(0, 10))}…</span>` : 'none'
      } · prices ${hl.marketDataLive ? '<span class="ok">live</span>' : '<span class="warn">stale</span>'}${hl.lastError ? ` · <span class="err">${esc(hl.lastError)}</span>` : ''}`,
    },
    {
      name: 'Polymarket',
      dot: pm.lastError ? 'bad' : pm.live ? 'ok' : 'warn',
      state: pm.live ? 'Live odds' : 'Odds not live',
      detail: `Odds ${pm.live ? '<span class="ok">live</span>' : '<span class="warn">not live</span>'}. Read only: bets are paper trades.${pm.lastError ? ` <span class="err">${esc(pm.lastError)}</span>` : ''}`,
    },
    {
      name: 'Speech-to-text',
      dot: stt.configured ? 'ok' : 'idle',
      state: stt.configured ? 'Ready' : 'Not set up',
      detail: stt.configured ? `Engines: ${esc((stt.engines as string[] | undefined)?.join(', '))}` : `Set ${env('GROQ_API_KEY')} on the server. Typed commands still work.`,
    },
    {
      name: 'Assistant',
      dot: usesModel ? 'ok' : 'idle',
      state: assistant.provider === 'CLAUDE' ? 'Claude' : assistant.provider === 'ZEROG' ? '0G Compute' : assistant.provider === 'GROQ' ? 'Groq' : 'Rules',
      detail: usesModel
        ? `Answers questions with ${assistant.provider === 'CLAUDE' ? 'Claude' : 'Groq'}${assistant.model ? `, model <span class="mono">${esc(assistant.model)}</span>` : ''}. Read only: it cannot place an order.`
        : `Rule-based answers, no language model. For model answers set ${env('ANTHROPIC_API_KEY')} or ${env('GROQ_API_KEY')} on the server.`,
    },
    {
      name: 'TON payments',
      dot: ton.recipientConfigured ? 'ok' : 'idle',
      state: ton.recipientConfigured ? 'Ready' : 'No default recipient',
      detail: ton.recipientConfigured ? 'Default recipient set.' : 'Payment links need a recipient in the message, or a default on the server.',
    },
    {
      name: 'TON wallet',
      dot: tonWallet.configured ? 'ok' : 'idle',
      state: tonWallet.configured ? 'Set' : 'Not set',
      detail: tonWallet.configured
        ? 'Your own wallet address is set. Its balance is read for 6 Wallet, nothing more.'
        : `No wallet address. Set ${env('GLINT_TON_WALLET_ADDRESS')} on the server to see the balance in 6 Wallet.`,
    },
    {
      name: 'Position alerts',
      dot: guardian.enabled ? 'ok' : 'idle',
      state: guardian.enabled ? 'On' : 'Off',
      detail: guardian.enabled
        ? `Checking every <span class="mono">${esc(Math.round(Number(guardian.pollMs ?? 0) / 1000))} s</span>`
        : 'Off until a Hyperliquid testnet account is set up.',
    },
  ];
  const limitsLine = `Up to <span class="mono">${usd(eff.maxNotionalUsd, 0)}</span> per order · <span class="mono">${esc(eff.maxLeverage)}×</span> leverage · <span class="mono">${esc(
    (Number(eff.maxSlippageBps) / 100).toFixed(2)
  )}%</span> slippage · take-profit <span class="mono">+${esc(prot.takeProfitPct)}%</span>, stop-loss <span class="mono">−${esc(prot.stopLossPct)}%</span>`;
  const wasOpen = ($('health-details') as HTMLDetailsElement | null)?.open ?? false;
  setHtml(
    'health',
    `<div class="table-wrap"><table class="services__table">
      <caption><span class="cap__n">Services</span>As the server reports them, refreshed every 20 s</caption>
      <thead><tr>${items.map((it) => `<th scope="col">${esc(it.name)}</th>`).join('')}</tr></thead>
      <tbody><tr>${items
        .map((it) => `<td data-label="${esc(it.name)}" title="${esc(it.detail.replace(/<[^>]+>/g, ''))}">${status(it.dot, esc(it.state))}</td>`)
        .join('')}</tr></tbody>
    </table></div>
    <div class="services__foot">
      <details class="disclosure" id="health-details"${wasOpen ? ' open' : ''}>
        <summary>Details and limits</summary>
        <table class="spec">
          <caption class="sr-only">Service details and order limits</caption>
          <tbody>
            ${items.map((it) => `<tr><th scope="row">${esc(it.name)}</th><td>${it.detail}</td></tr>`).join('')}
            <tr><th scope="row">Limits</th><td>${limitsLine}</td></tr>
          </tbody>
        </table>
      </details>
      <button type="button" class="btn btn--ghost btn--sm services__refresh" id="btn-health">Refresh</button>
    </div>`
  );
  renderPills(lastSnap);
  renderGuardian();
  renderAsk(lastSnap);
  renderAlerts();
}

function renderPairing(): void {
  const mode = $('pair-mode');
  if (mode) mode.innerHTML = pairingMode === 'DEMO_BYPASS' ? '<span class="tag tag--demo">Demo pairing</span>' : '';
  setHtml(
    'pair-status',
    pairing.paired
      ? `<p class="pair-state__title">${status('ok', `Paired with ${esc(pairing.telegramHandle)}`)}${pairing.demo ? '<span class="tag tag--demo">Demo</span>' : ''}</p>
         <dl class="kv">
           <div><dt>Chat</dt><dd>${esc(pairing.telegramChatTitle) || '<span class="muted">none</span>'}</dd></div>
           ${pairing.hlTestnetAgentAddress ? `<div><dt>Trading key</dt><dd class="mono">${esc(pairing.hlTestnetAgentAddress.slice(0, 10))}…</dd></div>` : ''}
           <div><dt>Code</dt><dd class="mono">${esc(pairing.code)}</dd></div>
         </dl>`
      : `<p class="pair-state__title">${status('warn', 'Not paired')}</p>
         <p class="pair-state__text">${
           pairingMode === 'DEMO_BYPASS'
             ? 'Demo mode, no Telegram bot. Enter the code printed in the server log.'
             : 'Nothing can be sent until this device is paired with your Telegram account.'
         }</p>`
  );
  const form = $('pair-form');
  if (form) form.hidden = pairing.paired;
  const unpair = $('btn-unpair');
  if (unpair) unpair.hidden = !pairing.paired;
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
  const view = d as DigestView | null;
  if (view && typeof view.totalCount === 'number' && Array.isArray(view.chats)) {
    digest = view;
    renderDigest();
    await hud.setDigest(view);
  }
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

/** GET /api/wallet for section 6. A failed read replaces the last view: stale balances are never left on the page. */
async function loadWallet(): Promise<void> {
  if (walletLoading) return;
  walletLoading = true;
  const r = toWalletOutcome(await api.wallet());
  walletLoading = false;
  if (r.ok) {
    walletView = r.wallet;
    walletFailure = null;
  } else {
    walletView = null;
    walletFailure = { error: r.error, message: r.message };
  }
  renderWallet();
}

function applyAlerts(list: unknown): void {
  if (!Array.isArray(list)) return;
  priceAlerts = (list as PriceAlert[]).filter((a) => a && typeof a.id === 'string' && typeof a.coin === 'string' && typeof a.targetPx === 'number');
  priceAlertsFailure = null;
  renderAlerts();
}

async function loadAlerts(): Promise<void> {
  const r = toPriceAlertListOutcome(await api.listAlerts());
  if (r.ok) {
    applyAlerts(r.alerts);
  } else {
    priceAlertsFailure = `${r.message} (${r.error})`;
    renderAlerts();
  }
}

function onStreamEvent(event: string, data: unknown): void {
  switch (event) {
    case 'hello':
      // (Re)connected: resync anything missed while the stream was down.
      void loadSignals();
      void loadAlerts();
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
    case 'price_alert': {
      // A price alert the wearer set has fired: the HUD shows it (or holds it while busy).
      const e = data as PriceAlertEvent;
      void hud.pushPriceAlert(e);
      if (e?.alert?.id) applyAlerts(priceAlerts.map((a) => (a.id === e.alert.id ? e.alert : a)));
      break;
    }
    case 'alerts':
      // The whole list, sent after every create, cancel, trigger and expiry.
      applyAlerts((data as { alerts?: unknown } | null)?.alerts);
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
  for (const m of MENU_ITEMS) $(`btn-menu-${m.item}`)?.addEventListener('click', () => bridge.emitMenuClick(m.item));

  /** Why the glasses will not start something new right now, or null when they will. */
  const busyFrame = (): string | null =>
    lastSnap && NO_ACTION_FRAMES.has(lastSnap.phase) ? `The glasses are in the middle of something (${phaseName(lastSnap).toLowerCase()}). Try again after it.` : null;

  // Typed commands take the same route as speech: the HUD classifies them (trade, question,
  // price alert, wallet, busy mode, thread summary) before anything is compiled.
  const runTyped = (text: string) => {
    const t = text.trim();
    if (t.length < 2) return;
    const blocked = busyFrame();
    flash('typed-msg', blocked ?? '', blocked ? 'err' : 'muted');
    if (!blocked) void hud.applyVoiceTranscript(t, 'TYPED');
  };
  $('btn-typed')?.addEventListener('click', () => runTyped(($('typed-input') as HTMLInputElement | null)?.value ?? ''));
  $('typed-input')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') runTyped((e.target as HTMLInputElement).value);
  });

  // 2.4 Busy mode: the state lives on the glasses (and survives a reload through their storage).
  $('btn-busy-30')?.addEventListener('click', () => void hud.setBusy(true, 30));
  $('btn-busy-on')?.addEventListener('click', () => void hud.setBusy(true, null));
  $('btn-busy-off')?.addEventListener('click', () => void hud.setBusy(false));

  // 6 Wallet
  $('btn-wallet-refresh')?.addEventListener('click', async () => {
    flash('wallet-msg', 'Reading the wallet...');
    await loadWallet();
    flash('wallet-msg', walletFailure ? '' : `Read at ${new Date().toLocaleTimeString()}. It also refreshes every ${WALLET_SECTION_REFRESH_MS / 1000} s.`);
  });
  $('btn-wallet-show')?.addEventListener('click', () => {
    const blocked = busyFrame();
    if (blocked) {
      flash('wallet-msg', blocked, 'err');
      return;
    }
    void hud.openWallet();
    flashHtml('wallet-msg', 'The wallet frame is on the display. <a href="#display-title">See 1 Display</a>');
  });

  // 7.1 Thread summary
  $('btn-thread')?.addEventListener('click', () => {
    const blocked = busyFrame();
    if (blocked || !lastSnap?.activeSignalKey) {
      flash('thread-msg', blocked ?? 'No signal on the display to summarize.', 'err');
      return;
    }
    flash('thread-msg', '');
    void hud.openThreadAssist();
  });

  // 8.1 Set an alert. The server parses the sentence, the same way it parses a spoken one.
  const createAlert = async () => {
    const coin = ($('alert-coin') as HTMLSelectElement | null)?.value ?? '';
    const cond = ($('alert-cond') as HTMLSelectElement | null)?.value ?? '';
    const raw = (($('alert-price') as HTMLInputElement | null)?.value ?? '').trim().replace(/[$,\s]/g, '');
    const price = Number(raw);
    if (!raw || !Number.isFinite(price) || price <= 0) {
      flash('alert-msg', 'Enter a price above 0, in US dollars.', 'err');
      return;
    }
    flash('alert-msg', 'Asking the server to watch this price...');
    const r = toPriceAlertOutcome(await api.createAlert(`alert me when ${coin} ${cond} ${raw}`, lastSnap?.activeSignalKey ?? null));
    if (r.ok) {
      flash('alert-msg', `Alert set: ${r.alert.hudLine}.`, 'ok');
      const input = $('alert-price') as HTMLInputElement | null;
      if (input) input.value = '';
      void loadAlerts();
    } else {
      flashHtml('alert-msg', `<span class="err">No alert was set.</span> ${refusalHtml(r.error, r.message)}`);
    }
  };
  $('btn-alert-create')?.addEventListener('click', () => void createAlert());
  $('alert-price')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') void createAlert();
  });


  $('btn-pair')?.addEventListener('click', async () => {
    const code = (($('pair-input') as HTMLInputElement | null)?.value ?? '').trim();
    flash('pair-msg', 'Verifying...');
    const r = await api.pair(code);
    if (r.ok && r.data) {
      await applyPairing((r.data as { pairing?: PairingSession }).pairing);
      const warning = (r.data as { warning?: string }).warning;
      flash('pair-msg', warning ? `Paired in demo mode. ${warning}` : `Paired as ${pairing.telegramHandle}.`, warning ? 'muted' : 'ok');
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
    if (target.closest('#btn-health')) {
      void loadHealth(true);
      return;
    }
    const typed = target.closest<HTMLElement>('[data-typed]');
    if (typed) {
      runTyped(typed.dataset.typed ?? '');
      return;
    }
    const ask = target.closest<HTMLElement>('[data-ask]');
    if (ask) {
      const blocked = busyFrame();
      flash('ask-msg', blocked ?? '', blocked ? 'err' : 'muted');
      if (!blocked) void hud.ask(ask.dataset.ask ?? '', 'TYPED');
      return;
    }
    const cancel = target.closest<HTMLElement>('[data-cancel-alert]');
    if (cancel?.dataset.cancelAlert) {
      void cancelAlert(cancel.dataset.cancelAlert);
      return;
    }
    const inj = target.closest<HTMLElement>('[data-inj]');
    if (inj) {
      const ta = $('inj-text') as HTMLTextAreaElement | null;
      if (ta) ta.value = inj.dataset.inj ?? '';
      return;
    }
    // Links and the second opinion disclosure inside a card do not move the display.
    if (target.closest('a') || target.closest('.opinion')) return;
    const card = target.closest<HTMLElement>('[data-signal-key]');
    if (card?.dataset.signalKey) void hud.focusSignal(card.dataset.signalKey);
  });
  document.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if ((e.key === 'Enter' || e.key === ' ') && target.matches('[data-signal-key]') && target.dataset.signalKey) {
      e.preventDefault();
      void hud.focusSignal(target.dataset.signalKey);
    }
  });
  // `toggle` does not bubble: remember which second opinions are open across feed re-renders.
  document.addEventListener(
    'toggle',
    (e) => {
      const d = e.target as HTMLDetailsElement;
      const key = d.dataset?.opinionKey;
      if (!key) return;
      if (d.open) openOpinionKeys.add(key);
      else openOpinionKeys.delete(key);
    },
    true
  );
}

async function cancelAlert(id: string): Promise<void> {
  flash('alert-msg', 'Cancelling...');
  const r = toPriceAlertOutcome(await api.cancelAlert(id));
  if (r.ok) {
    flash('alert-msg', `Cancelled the ${r.alert.coin} alert ${r.alert.direction === 'ABOVE' ? 'above' : 'below'} ${usd(r.alert.targetPx)}.`);
    void loadAlerts();
  } else {
    flashHtml('alert-msg', `<span class="err">Not cancelled.</span> ${refusalHtml(r.error, r.message)}`);
  }
}

/* -------------------------------- bootstrap ------------------------------- */

async function bootstrap(): Promise<void> {
  renderShell();
  renderReceipts();
  renderPairing();
  renderGuardian();
  renderDigest();
  renderWallet();
  renderAlerts();
  renderAsk(null);
  await hud.init();
  // Drop a stored session token the server no longer knows (e.g. after a server restart).
  if (api.hasSession()) await api.getPair();
  await Promise.all([loadHealth(), loadSignals().catch(() => false)]);
  await loadGuardian();
  void loadWallet();
  void loadAlerts();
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
  setInterval(() => {
    if (!document.hidden) void loadWallet();
  }, WALLET_SECTION_REFRESH_MS);
}

void bootstrap();
